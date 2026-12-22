// 對好 1A 之後，在背景找大家笑的地方，存進那一場。和聽寫一樣放在元件外面：換頁不會停。
// 這是順便做的：找不到、載不到都不擋人，最多說一聲。
import { useSyncExternalStore } from "react";
import type { LaughIn, LaughOut } from "../../workers/laugh.worker";
import { decodeToMono16k } from "../audio";
import type { Laugh } from "../laugh/find";
import { getSession, patchSession } from "./sessions";

type Now = { id: string; value: number; worker: Worker | null };
let now: Now | null = null;
const failed = new Set<string>();
let version = 0;
const watchers = new Set<() => void>();
const tell = () => {
  version++;
  watchers.forEach((f) => f());
};

export function useLaughing(id: string) {
  useSyncExternalStore(
    (f) => {
      watchers.add(f);
      return () => void watchers.delete(f);
    },
    () => version,
  );
  return { progress: now?.id === id ? now.value : null, failed: failed.has(id) };
}

export function stopLaughing(id?: string) {
  if (!now || (id && now.id !== id)) return;
  now.worker?.terminate();
  now = null;
  tell();
}

const listenFor = (me: Now, pcm: Float32Array) =>
  new Promise<Laugh[]>((resolve, reject) => {
    const w = (me.worker = new Worker(new URL("../../workers/laugh.worker.ts", import.meta.url), { type: "module" }));
    w.onmessage = (e: MessageEvent<LaughOut>) => {
      const m = e.data;
      if (m.type === "done") return resolve(m.laughs);
      if (m.type === "error") return reject(new Error(m.message));
      if (now !== me) return;
      me.value = m.value;
      tell();
    };
    w.onerror = (e) => reject(new Error(e.message || "打不開"));
    w.postMessage({ pcm } satisfies LaughIn, [pcm.buffer as ArrayBuffer]);
  });

/** 新的一次會取代還在跑的：換了 1A，舊的就沒用了 */
export async function findSessionLaughs(id: string, file: File): Promise<void> {
  stopLaughing();
  const me: Now = { id, value: 0, worker: null };
  now = me;
  failed.delete(id);
  tell();
  try {
    const pcm = await decodeToMono16k(file);
    if (now !== me) return;
    const laughs = await listenFor(me, pcm);
    if (now !== me) return;
    // 這段時間裡可能換了 1A 或刪掉那一場
    const s = getSession(id);
    if (s?.sync?.fullName === file.name) await patchSession(id, (x) => ({ ...x, ...(x.sync && { sync: { ...x.sync, laughs, laughsAt: Date.now() } }) }));
  } catch {
    if (now === me) failed.add(id);
  } finally {
    me.worker?.terminate();
    if (now === me) now = null;
    tell();
  }
}
