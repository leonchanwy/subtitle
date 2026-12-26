// 現場錄音的存放：邊錄邊存，每幾秒一小塊，放在這台電腦瀏覽器的資料庫（和其他資料分開一個）。
// 拍到一半當機，已經存進去的都還在。存不進去（硬碟滿、資料庫打不開）就先放記憶體，之後有機會再補存，畫面會一直提醒。
import { useSyncExternalStore } from "react";

const DB = "atsub-live";
const STORE = "chunks";
/** 還沒存進電腦的小塊。讀不出內容的先留原本的 Blob */
const memory = new Map<string, ArrayBuffer | Blob>();
const keyOf = (session: string, take: number, i: number) => `${session}/${take}/${String(i).padStart(6, "0")}`;
const mine = (session: string) => [...memory.keys()].filter((k) => k.startsWith(`${session}/`)).sort();

const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());
/** 這一場還有幾塊錄音只在記憶體：關掉分頁就不見 */
export const useUnsavedTape = (session: string) =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => mine(session).length,
  );
export const unsavedTape = (session: string) => mine(session).length;

let opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // 打不開的下次再試，不要一次失敗就整頁都不存
    const fail = () => {
      if (timer !== null) clearTimeout(timer);
      opening = null;
      resolve(null);
    };
    if (typeof indexedDB === "undefined") return fail();
    try {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => {
        if (timer !== null) clearTimeout(timer);
        const d = open.result;
        // 硬碟滿的時候瀏覽器會把連線整個關掉
        d.onclose = () => (opening = null);
        // 太慢才打開：前面已經當作打不開，這條留給之後用
        opening = Promise.resolve(d);
        resolve(d);
      };
      open.onerror = fail;
      open.onblocked = fail;
      timer = setTimeout(fail, 15_000);
    } catch {
      fail();
    }
  });
  return opening;
}
/** 開一筆交易；連線已經斷了就重連一次 */
async function begin(mode: IDBTransactionMode): Promise<IDBTransaction | null> {
  for (let i = 0; i < 2; i++) {
    const d = await db();
    if (!d) return null;
    try {
      // strict：真的寫進硬碟才算，突然斷電才不會掉更多
      return mode === "readwrite" ? d.transaction(STORE, mode, { durability: "strict" }) : d.transaction(STORE, mode);
    } catch {
      opening = null;
    }
  }
  return null;
}
const range = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);
const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error("寫入被中止，可能是空間不夠"));
  });
async function put(key: string, data: ArrayBuffer): Promise<boolean> {
  try {
    const t = await begin("readwrite");
    if (!t) return false;
    t.objectStore(STORE).put(data, key);
    await done(t);
    return true;
  } catch {
    return false;
  }
}

/** 存一小塊，順便把之前沒存進去的補上。回傳這一塊有沒有真的存進電腦；不會丟錯誤 */
export async function addChunk(session: string, take: number, i: number, blob: Blob): Promise<boolean> {
  const key = keyOf(session, take, i);
  const had = memory.size;
  memory.set(key, blob);
  await saveRest(session);
  if (memory.size !== had) tell();
  return !memory.has(key);
}

/** 把這一場還在記憶體的補存進電腦 */
export async function saveRest(session: string): Promise<void> {
  for (const k of mine(session)) {
    const v = memory.get(k);
    if (!v) continue;
    const data = v instanceof Blob ? await v.arrayBuffer().catch(() => null) : v;
    // 這一塊暫時讀不出來：留著下次再試，後面的照存
    if (!data) continue;
    if (memory.has(k)) memory.set(k, data);
    if (!(await put(k, data))) break;
    memory.delete(k);
  }
  tell();
}

/** 拿回整段錄音；沒有就 null。資料庫讀不到也要把記憶體裡的給出來 */
export async function readTake(session: string, take: number, mime: string): Promise<Blob | null> {
  const prefix = `${session}/${take}/`;
  const parts = new Map<string, BlobPart>();
  try {
    const t = await begin("readonly");
    if (t)
      await new Promise<void>((resolve, reject) => {
        const r = t.objectStore(STORE).openCursor(range(prefix));
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return resolve();
          parts.set(String(c.key), c.value as ArrayBuffer);
          c.continue();
        };
        r.onerror = () => reject(r.error);
      });
  } catch {
    // 下面還有記憶體的
  }
  for (const [k, v] of memory) if (k.startsWith(prefix)) parts.set(k, v);
  const keys = [...parts.keys()].sort();
  return keys.length ? new Blob(keys.map((k) => parts.get(k)!), { type: mime }) : null;
}

export async function dropTape(session: string): Promise<void> {
  for (const k of mine(session)) memory.delete(k);
  tell();
  const t = await begin("readwrite").catch(() => null);
  if (!t) return;
  t.objectStore(STORE).delete(range(`${session}/`));
  await done(t).catch(() => {});
}
