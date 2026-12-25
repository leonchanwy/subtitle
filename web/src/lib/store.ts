// 這台電腦的瀏覽器裡的儲存空間：一個 IndexedDB 資料庫，兩個存放區。
//   history：做過的字幕紀錄（見 history.ts）
//   kv：其他小資料（例如影音轉字幕的自動存檔、之後的切點表），值可以是任何 JSON
// IndexedDB 不能用時（例如某些無痕模式）退回 localStorage；連 localStorage 都不能用就只放在記憶體，關掉分頁就不見。
// 儲存層做成可替換的介面，測試時換成記憶體版本。

export type StoreName = "history" | "kv";
export type BackendKind = "indexeddb" | "localstorage" | "memory";

export interface Backend {
  kind: BackendKind;
  get(store: StoreName, key: string): Promise<unknown>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
  /** 列出某個存放區的所有資料；prefix 只留 key 開頭相同的 */
  entries(store: StoreName, prefix?: string): Promise<[string, unknown][]>;
  /** 有幾筆：不用把內容都讀出來 */
  count(store: StoreName): Promise<number>;
}

const DB_NAME = "atsub";
const DB_VERSION = 1;
const STORES: StoreName[] = ["history", "kv"];

/** 只放在記憶體：測試用，也是最後的退路 */
export function memoryBackend(): Backend {
  const data: Record<StoreName, Map<string, unknown>> = { history: new Map(), kv: new Map() };
  // 存進去和拿出來都複製一份，行為和真的資料庫一樣（改拿出來的物件不會改到存的）
  const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  return {
    kind: "memory",
    async get(s, k) {
      return copy(data[s].get(k));
    },
    async put(s, k, v) {
      data[s].set(k, copy(v));
    },
    async delete(s, k) {
      data[s].delete(k);
    },
    async clear(s) {
      data[s].clear();
    },
    async entries(s, prefix = "") {
      return [...data[s]].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, copy(v)]);
    },
    count: async (s) => data[s].size,
  };
}

const LS_PREFIX = "atsub.store.";

/** 退回 localStorage：空間小（大約 5 MB），但至少重新整理後還在 */
export function localStorageBackend(ls: Storage = localStorage): Backend {
  const full = (s: StoreName, k = "") => `${LS_PREFIX}${s}.${k}`;
  const keys = (s: StoreName, prefix = "") => {
    const out: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k?.startsWith(full(s, prefix))) out.push(k);
    }
    return out;
  };
  return {
    kind: "localstorage",
    async get(s, k) {
      const raw = ls.getItem(full(s, k));
      return raw === null ? undefined : JSON.parse(raw);
    },
    async put(s, k, v) {
      ls.setItem(full(s, k), JSON.stringify(v));
    },
    async delete(s, k) {
      ls.removeItem(full(s, k));
    },
    async clear(s) {
      for (const k of keys(s)) ls.removeItem(k);
    },
    count: async (s) => keys(s).length,
    async entries(s, prefix = "") {
      const out: [string, unknown][] = [];
      for (const k of keys(s, prefix)) {
        try {
          out.push([k.slice(full(s).length), JSON.parse(ls.getItem(k) ?? "null")]);
        } catch {
          // 壞掉的資料略過
        }
      }
      return out;
    },
  };
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** 真正的 IndexedDB；打不開就丟出錯誤，由 openBackend 改用別的 */
export async function indexedDbBackend(idb: IDBFactory = indexedDB): Promise<Backend> {
  const connect = () => new Promise<IDBDatabase>((resolve, reject) => {
    const open = idb.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      for (const s of STORES) if (!open.result.objectStoreNames.contains(s)) open.result.createObjectStore(s);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("資料庫被其他分頁佔住"));
    // 有些瀏覽器的無痕模式既不成功也不失敗，等太久就當作不能用
    setTimeout(() => reject(new Error("打開資料庫逾時")), 8000);
  });
  let db = await connect();
  /** 硬碟滿了之類的狀況，瀏覽器會把連線整個關掉，之後每次都失敗：重新連一次再試 */
  const begin = async (s: StoreName, mode: IDBTransactionMode) => {
    try {
      return db.transaction(s, mode);
    } catch (e) {
      if ((e as DOMException)?.name !== "InvalidStateError") throw e;
      db = await connect();
      return db.transaction(s, mode);
    }
  };
  const tx = async (s: StoreName, mode: IDBTransactionMode) => (await begin(s, mode)).objectStore(s);
  const write = async (s: StoreName, fn: (os: IDBObjectStore) => void) => {
    const t = await begin(s, "readwrite");
    return new Promise<void>((resolve, reject) => {
      fn(t.objectStore(s));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error("寫入被中止，可能是空間不夠"));
    });
  };
  return {
    kind: "indexeddb",
    get: async (s, k) => req((await tx(s, "readonly")).get(k)),
    put: (s, k, v) => write(s, (os) => os.put(v, k)),
    delete: (s, k) => write(s, (os) => os.delete(k)),
    clear: (s) => write(s, (os) => os.clear()),
    count: async (s) => req((await tx(s, "readonly")).count()),
    async entries(s, prefix = "") {
      const os = await tx(s, "readonly");
      const range = prefix ? IDBKeyRange.bound(prefix, prefix + "\uffff") : undefined;
      const [ks, vs] = await Promise.all([req(os.getAllKeys(range)), req(os.getAll(range))]);
      return ks.map((k, i) => [String(k), vs[i]] as [string, unknown]);
    },
  };
}

function localStorageWorks(): boolean {
  try {
    const k = `${LS_PREFIX}test`;
    localStorage.setItem(k, "1");
    localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

/**
 * 上次資料庫暫時打不開（別的分頁佔住、逾時）時存在 localStorage 的，搬回資料庫。不搬的話，下次資料庫打得開，那幾筆就再也看不到。
 * 只有存進去了、或資料庫裡同一份比較新，才刪掉 localStorage 那份；分不出來的（例如正在做的是另一集）兩份都留著。
 */
export async function bringBack(db: Backend, ls: Backend): Promise<void> {
  type Dated = { id?: unknown; updatedAt?: unknown; savedAt?: unknown } | null;
  const at = (v: Dated) => Number(v?.updatedAt ?? v?.savedAt ?? NaN);
  for (const s of STORES) {
    for (const [k, v] of await ls.entries(s)) {
      if (v == null) continue; // 讀不出來的不動
      try {
        const now = (await db.get(s, k)) as Dated | undefined;
        if (now !== undefined) {
          const same = now?.id !== undefined && now.id === (v as Dated)?.id;
          if (!same || !Number.isFinite(at(now)) || !Number.isFinite(at(v as Dated))) continue;
        }
        if (now === undefined || at(v as Dated) > at(now)) await db.put(s, k, v);
        await ls.delete(s, k);
      } catch {
        // 這一筆下次再搬
      }
    }
  }
}

/** 依序試 IndexedDB、localStorage、記憶體 */
export async function openBackend(): Promise<Backend> {
  if (typeof indexedDB !== "undefined") {
    try {
      const db = await indexedDbBackend();
      if (typeof localStorage !== "undefined") await bringBack(db, localStorageBackend()).catch(() => {});
      return db;
    } catch {
      // 改用下一個
    }
  }
  if (typeof localStorage !== "undefined" && localStorageWorks()) return localStorageBackend();
  return memoryBackend();
}

let current: Promise<Backend> | null = null;

function backend(): Promise<Backend> {
  return (current ??= openBackend());
}

/** 測試用：換成指定的儲存層（傳 null 回到預設） */
export function setBackend(b: Backend | null) {
  current = b ? Promise.resolve(b) : null;
}

/** 現在用的是哪一種儲存 */
export async function storageKind(): Promise<BackendKind> {
  return (await backend()).kind;
}

export async function get<T = unknown>(store: StoreName, key: string): Promise<T | undefined> {
  return (await (await backend()).get(store, key)) as T | undefined;
}
export async function put(store: StoreName, key: string, value: unknown): Promise<void> {
  await (await backend()).put(store, key, value);
  if (store === "history") void keepStorage();
}

let asked = false;
/** 請瀏覽器不要在硬碟快滿時自己清掉紀錄（Chrome 自己決定、不會跳視窗）。做好第一份字幕才問，一次就好 */
async function keepStorage(): Promise<void> {
  if (asked) return;
  asked = true;
  try {
    if (!(await navigator.storage?.persisted?.())) await navigator.storage?.persist?.();
  } catch {
    // 有些瀏覽器不提供
  }
}
export async function remove(store: StoreName, key: string): Promise<void> {
  return (await backend()).delete(store, key);
}
export async function clear(store: StoreName): Promise<void> {
  return (await backend()).clear(store);
}
export async function list<T = unknown>(store: StoreName, prefix?: string): Promise<[string, T][]> {
  return (await (await backend()).entries(store, prefix)) as [string, T][];
}

// ---------- kv：任意 JSON 值 ----------

export const kvGet = <T = unknown>(key: string) => get<T>("kv", key);
export const kvSet = (key: string, value: unknown) => put("kv", key, value);
export const kvDelete = (key: string) => remove("kv", key);
/** 列出 key 開頭是 prefix 的所有資料，例如 kvList("cut.") */
export const kvList = <T = unknown>(prefix = "") => list<T>("kv", prefix);

// ---------- 佔用空間 ----------

/** 一筆資料大約佔多少位元組（以 JSON 長度估算，中文字算 3 個位元組） */
export function sizeOf(value: unknown): number {
  const s = JSON.stringify(value) ?? "";
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return n;
}

export type StorageUsage = {
  kind: BackendKind;
  /** Audit 網頁版自己存的資料大約多大（紀錄加上其他小資料） */
  bytes: number;
  /** 瀏覽器給這個網站的空間（知道的話） */
  quota?: number;
  /** 瀏覽器說這個網站已經用了多少（包含網站程式的快取） */
  usage?: number;
};

export const countOf = async (store: StoreName): Promise<number> => (await backend()).count(store);

/** quick：不逐筆算大小（紀錄多的時候要好幾秒），用瀏覽器自己說的用量 */
export async function estimateUsage(quick = false): Promise<StorageUsage> {
  const b = await backend();
  let bytes = 0;
  if (!quick || b.kind !== "indexeddb") for (const s of STORES) for (const [k, v] of await b.entries(s)) bytes += k.length + sizeOf(v);
  let quota: number | undefined;
  let usage: number | undefined;
  try {
    const est = await navigator.storage?.estimate?.();
    quota = est?.quota;
    usage = est?.usage;
  } catch {
    // 有些瀏覽器不提供
  }
  // localStorage 只有大約 5 MB，不管瀏覽器說整個網站有多少
  if (b.kind === "localstorage") quota = 5 * 1024 * 1024;
  if (b.kind === "localstorage") usage = bytes;
  return { kind: b.kind, bytes, quota, usage };
}

/** 「1.2 MB」 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}
