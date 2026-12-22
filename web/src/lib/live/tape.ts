// 現場錄音的存放：邊錄邊存，每幾秒一小塊，放在這台電腦瀏覽器的資料庫（和其他資料分開一個）。
// 拍到一半當機，已經存進去的都還在。資料庫不能用時只放在記憶體，關掉分頁就不見（畫面會提醒）。

const DB = "atsub-live";
const STORE = "chunks";
const memory = new Map<string, ArrayBuffer>();
const keyOf = (session: string, take: number, i: number) => `${session}/${take}/${String(i).padStart(6, "0")}`;

let opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
      open.onblocked = () => resolve(null);
      setTimeout(() => resolve(null), 3000);
    } catch {
      resolve(null);
    }
  });
  return opening;
}
const range = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);
const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error("寫入被中止，可能是空間不夠"));
  });

/** 存一小塊；回傳有沒有真的存進電腦（false 只在記憶體） */
export async function addChunk(session: string, take: number, i: number, blob: Blob): Promise<boolean> {
  const data = await blob.arrayBuffer();
  const d = await db();
  if (d) {
    try {
      const t = d.transaction(STORE, "readwrite");
      t.objectStore(STORE).put(data, keyOf(session, take, i));
      await done(t);
      return true;
    } catch {
      // 空間不夠：先留在記憶體，讓人還有機會下載
    }
  }
  memory.set(keyOf(session, take, i), data);
  return false;
}

/** 拿回整段錄音；沒有就 null */
export async function readTake(session: string, take: number, mime: string): Promise<Blob | null> {
  const prefix = `${session}/${take}/`;
  const parts = new Map<string, ArrayBuffer>();
  const d = await db();
  if (d) {
    await new Promise<void>((resolve, reject) => {
      const r = d.transaction(STORE).objectStore(STORE).openCursor(range(prefix));
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return resolve();
        parts.set(String(c.key), c.value as ArrayBuffer);
        c.continue();
      };
      r.onerror = () => reject(r.error);
    });
  }
  for (const [k, v] of memory) if (k.startsWith(prefix)) parts.set(k, v);
  const keys = [...parts.keys()].sort();
  return keys.length ? new Blob(keys.map((k) => parts.get(k)!), { type: mime }) : null;
}

export async function dropTape(session: string): Promise<void> {
  const prefix = `${session}/`;
  for (const k of [...memory.keys()]) if (k.startsWith(prefix)) memory.delete(k);
  const d = await db();
  if (!d) return;
  const t = d.transaction(STORE, "readwrite");
  t.objectStore(STORE).delete(range(prefix));
  await done(t);
}
