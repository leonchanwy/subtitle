// 每一場的筆記存在這台電腦的瀏覽器（store.ts 的 kv，key 是 live.<編號>）；錄音另外存在 tape.ts。
// 改一次就存一次：拍到一半當機、關掉分頁，記過的都還在。存失敗的修改留著，過幾秒自己再存。
import { useEffect, useSyncExternalStore } from "react";
import { kvDelete, kvGet, kvList, kvSet, storageKind } from "../store";
import { type Session, goodId } from "./notes";
import { dropTape } from "./tape";

const PREFIX = "live.";
/** 文字稿存在哪：和筆記分開，按星星的時候不用每次重寫一大份 */
export const SHEET = "livesheet.";
type Change = (s: Session) => Session;
const cache = new Map<string, Session>();
/** 還沒存進資料庫的修改，照順序。第一次存失敗也不會丟 */
const pending = new Map<string, { create?: Session; changes: Change[] }>();
let all: Session[] = [];
let loaded = false;
let failed = false;
/** 資料庫打不開，退到別的地方存：以前的場次可能沒列出來 */
let detour = false;
const listeners = new Set<() => void>();
const tell = () => {
  all = [...cache.values()].sort((a, b) => b.createdAt - a.createdAt);
  listeners.forEach((f) => f());
};
const watch = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
export const useSaveFailed = () => useSyncExternalStore(watch, () => failed);
export const useDetour = () => useSyncExternalStore(watch, () => detour);

/** 同一場開在兩個分頁：一邊改了，另一邊跟著更新 */
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("atsub.live");
channel?.addEventListener("message", (e: MessageEvent<string>) => {
  void kvGet<Session>(PREFIX + e.data).then((s) => {
    // 這邊還有沒存完的：先不動，存完會換成合起來的那份
    if (pending.has(e.data)) return;
    if (s) cache.set(e.data, s);
    else if (!detour) cache.delete(e.data); // 退到別的地方存的時候找不到，多半是被另一個分頁搬回資料庫，不是刪了
    tell();
  });
});
// Node（測試）裡不要因為這條頻道一直不結束
(channel as unknown as { unref?: () => void } | null)?.unref?.();

/** 讀出來、改、存回去要一氣呵成：兩個分頁同時做會互相蓋掉 */
const alone = <T>(id: string, f: () => Promise<T>): Promise<T> => (navigator.locks ? (navigator.locks.request(`atsub.live.${id}`, f) as Promise<T>) : f());

let queue: Promise<unknown> = Promise.resolve();
const later = <T>(f: () => Promise<T>): Promise<T> => {
  const p = queue.then(f, f);
  queue = p.catch(() => {});
  return p;
};
let retry: ReturnType<typeof setTimeout> | null = null;

const save = (id: string): Promise<void> =>
  later(async () => {
    const todo = pending.get(id);
    if (!todo) return;
    try {
      await alone(id, async () => {
        let n = todo.changes.length;
        const base = todo.create ?? (await kvGet<Session>(PREFIX + id));
        // 退到別的地方存的時候，另一個分頁會把它搬回資料庫：這裡找不到不是刪了，照畫面上這份（改的都在裡面）存回去。當成刪了，錄音也會跟著清掉
        const moved = !base && detour ? cache.get(id) : undefined;
        if (moved) n = todo.changes.length;
        // 別的分頁把這一場刪了：不要又把它寫回來
        if (!base && !moved) {
          pending.delete(id);
          cache.delete(id);
          return tell();
        }
        const next = moved ?? todo.changes.slice(0, n).reduce((s, f) => f(s), base!);
        await kvSet(PREFIX + id, next);
        todo.changes.splice(0, n);
        delete todo.create;
        if (todo.changes.length || pending.get(id) !== todo) return;
        // 都存完了：畫面換成資料庫裡合起來的那份
        pending.delete(id);
        if (cache.has(id)) cache.set(id, next);
      });
      channel?.postMessage(id);
      if (failed && !pending.size) failed = false;
      tell();
    } catch {
      failed = true;
      tell();
      retry ??= setTimeout(() => {
        retry = null;
        for (const k of pending.keys()) void save(k);
      }, 4000);
    }
  });

export async function loadSessions(): Promise<Session[]> {
  await queue;
  detour = (await storageKind().catch(() => "memory")) !== "indexeddb" && typeof indexedDB !== "undefined";
  if (!detour) await bringBack();
  const rows = await kvList<Session>(PREFIX).catch(() => []);
  // 壞掉的一筆不要拖垮整頁
  for (const [, s] of rows) if (s?.v === 1 && goodId(s.id) && !cache.has(s.id)) cache.set(s.id, s);
  loaded = true;
  tell();
  return all;
}

/** 上次資料庫打不開時記在別的地方的，搬回來 */
async function bringBack() {
  try {
    const at = `atsub.store.kv.${PREFIX}`;
    for (const k of Object.keys(localStorage).filter((x) => x.startsWith(at))) {
      const s = JSON.parse(localStorage.getItem(k)!) as Session;
      const old = await kvGet<Session>(PREFIX + s?.id);
      // 兩邊都有就留比較新的：不能只因為資料庫有一份舊的，就把新的丟掉
      if (s?.v === 1 && goodId(s.id) && (!old || s.updatedAt > old.updatedAt)) await kvSet(PREFIX + s.id, s);
      localStorage.removeItem(k);
    }
  } catch {
    // 下次再搬
  }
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
  pending.set(s.id, { create: s, changes: [] });
  tell();
  return save(s.id);
}

/** 改一場：先改畫面，再排隊存起來 */
export function patchSession(id: string, fn: Change): Promise<void> {
  const now = cache.get(id);
  if (!now) return Promise.resolve();
  const at = Date.now();
  const change: Change = (s) => ({ ...fn(s), updatedAt: at });
  cache.set(id, change(now));
  const p = pending.get(id) ?? { changes: [] };
  p.changes.push(change);
  pending.set(id, p);
  tell();
  return save(id);
}

export async function dropSession(id: string): Promise<void> {
  cache.delete(id);
  pending.delete(id);
  tell();
  await later(async () => {
    await kvDelete(PREFIX + id);
    await kvDelete(SHEET + id);
    await dropTape(id);
    channel?.postMessage(id);
  });
}

/** 測試用：忘掉記憶體裡的 */
export function forgetForTests() {
  cache.clear();
  pending.clear();
  loaded = false;
  failed = false;
  tell();
}
