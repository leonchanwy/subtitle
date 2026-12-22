// 對好 1A 之後，在背景找大家笑的地方，存進那一場。和聽寫一樣放在元件外面：換頁不會停。
// 這是順便做的：找不到、載不到都不擋人，最多說一聲。
import { useSyncExternalStore } from "react";
import type { LaughIn, LaughOut } from "../../workers/laugh.worker";
import { decodeToMono16k } from "../audio";
import { setBusy } from "../busy";
import type { Laugh } from "../laugh/find";
import { getSession, patchSession } from "./sessions";

type Now = { id: string; value: number; worker: Worker | null };
let now: Now | null = null;
/** 排隊的：一次只找一場，換場不會把前一場的取消掉 */
let queue: { id: string; file: File }[] = [];
const failed = new Set<string>();
let version = 0;
const watchers = new Set<() => void>();
const tell = () => {
  version++;
  setBusy("laugh", !!now || queue.length > 0);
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
  return { progress: now?.id === id ? now.value : queue.some((q) => q.id === id) ? 0 : null, failed: failed.has(id) };
}

/** 那一場刪掉了，或換了 1A：舊的不用找了 */
export function stopLaughing(id: string) {
  queue = queue.filter((q) => q.id !== id);
  if (now?.id === id) {
    now.worker?.terminate();
    now = null;
    next();
  }
  tell();
}
function next() {
  const q = !now && queue.shift();
  if (q) void find(q.id, q.file);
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

export function findSessionLaughs(id: string, file: File) {
  stopLaughing(id);
  failed.delete(id);
  queue.push({ id, file });
  next();
  tell();
}

async function find(id: string, file: File): Promise<void> {
  const me: Now = { id, value: 0, worker: null };
  const at = getSession(id)?.sync?.at;
  now = me;
  tell();
  try {
    const pcm = await decodeToMono16k(file);
    if (now !== me) return;
    const laughs = await listenFor(me, pcm);
    if (now !== me) return;
    // 這段時間裡可能換了 1A 或刪掉那一場
    const s = getSession(id);
    if (s?.sync && s.sync.at === at) await patchSession(id, (x) => ({ ...x, ...(x.sync && { sync: { ...x.sync, laughs, laughsAt: Date.now() } }) }));
  } catch {
    if (now === me) failed.add(id);
  } finally {
    me.worker?.terminate();
    if (now === me) {
      now = null;
      next();
    }
    tell();
  }
}
