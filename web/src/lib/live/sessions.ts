// 每一場的筆記存在這台電腦的瀏覽器（store.ts 的 kv，key 是 live.<編號>）；錄音另外存在 tape.ts。
// 改一次就存一次：拍到一半當機、關掉分頁，記過的都還在。
import { useEffect, useSyncExternalStore } from "react";
import { kvDelete, kvGet, kvList, kvSet } from "../store";
import type { Session } from "./notes";
import { dropTape } from "./tape";

const PREFIX = "live.";
const cache = new Map<string, Session>();
let all: Session[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const tell = () => {
  all = [...cache.values()].sort((a, b) => b.createdAt - a.createdAt);
  listeners.forEach((f) => f());
};
const watch = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** 存檔失敗（空間不夠）：畫面要說 */
let failed: string | null = null;
export const useSaveError = () => useSyncExternalStore(watch, () => failed);

/** 同一場開在兩個分頁：一邊改了，另一邊跟著更新 */
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("atsub.live");
channel?.addEventListener("message", (e: MessageEvent<string>) => {
  void kvGet<Session>(PREFIX + e.data).then((s) => {
    if (s) cache.set(e.data, s);
    else cache.delete(e.data);
    tell();
  });
});
// Node（測試）裡不要因為這條頻道一直不結束
(channel as unknown as { unref?: () => void } | null)?.unref?.();

let queue: Promise<unknown> = Promise.resolve();
const later = <T>(f: () => Promise<T>): Promise<T> => {
  const p = queue.then(f, f);
  queue = p.catch(() => {});
  return p;
};
const write = (id: string, make: (now: Session | undefined) => Session | undefined) =>
  later(async () => {
    // 從資料庫拿最新的再改：另一個分頁可能也改過
    const next = make(await kvGet<Session>(PREFIX + id));
    if (!next) return;
    await kvSet(PREFIX + id, next);
    channel?.postMessage(id);
  }).then(
    () => {
      if (failed) {
        failed = null;
        tell();
      }
    },
    (e) => {
      failed = String((e as Error)?.message ?? e);
      tell();
    },
  );

export async function loadSessions(): Promise<Session[]> {
  await queue;
  const rows = await kvList<Session>(PREFIX).catch(() => []);
  for (const [, s] of rows) if (s?.v === 1 && !cache.has(s.id)) cache.set(s.id, s);
  loaded = true;
  tell();
  return all;
}

export function useSessions(): { list: Session[]; ready: boolean } {
  useEffect(() => {
    if (!loaded) void loadSessions();
  }, []);
  const list = useSyncExternalStore(watch, () => all);
  const ready = useSyncExternalStore(watch, () => loaded);
  return { list, ready };
}
export const getSession = (id: string) => cache.get(id);

export function addSession(s: Session): Promise<void> {
  cache.set(s.id, s);
  tell();
  return write(s.id, () => s);
}

/** 改一場：先改畫面，再排隊存起來 */
export function patchSession(id: string, fn: (s: Session) => Session): Promise<void> {
  const now = cache.get(id);
  if (!now) return Promise.resolve();
  const at = Date.now();
  const apply = (s: Session): Session => ({ ...fn(s), updatedAt: at });
  cache.set(id, apply(now));
  tell();
  return write(id, (saved) => apply(saved ?? now));
}

export async function dropSession(id: string): Promise<void> {
  cache.delete(id);
  tell();
  await later(async () => {
    await kvDelete(PREFIX + id);
    await dropTape(id);
    channel?.postMessage(id);
  });
}

/** 測試用：忘掉記憶體裡的 */
export function forgetForTests() {
  cache.clear();
  loaded = false;
  failed = null;
  tell();
}
