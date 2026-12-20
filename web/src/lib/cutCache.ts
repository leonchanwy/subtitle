// 鏡頭切點表存在這台電腦的瀏覽器裡：同一支影片重開不用重算。
// 和自動存檔、紀錄共用同一套儲存（lib/store.ts 的 kv，key 是 cuts）。
// 其他程式只透過 loadCuts、saveCuts 兩個同步函式存取：網站打開時 hydrateCuts 先把資料讀進記憶體，寫的時候在背景寫進資料庫。

import { CUT_TABLE_VERSION, type CutTable } from "./cutscan";
import { kvGet, kvSet } from "./store";

const LEGACY_KEY = "atsub.cutTables";
const KV_KEY = "cuts";
/** 最多留幾支影片的切點表（切點表很小，一支大約幾 KB） */
export const MAX_TABLES = 10;

type Stored = CutTable & { savedAt: number };

let tables: Stored[] | null = null;

function valid(v: unknown): Stored[] {
  return Array.isArray(v) ? (v.filter((x) => x && typeof x.fileKey === "string" && Array.isArray(x.cuts) && Array.isArray(x.scanned)) as Stored[]) : [];
}

function readLegacy(): Stored[] {
  try {
    return valid(JSON.parse(localStorage.getItem(LEGACY_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

function all(): Stored[] {
  if (!tables) tables = readLegacy();
  return tables;
}

/** 網站打開時呼叫：把切點表從資料庫讀進記憶體，舊版存在 localStorage 的搬過去 */
export async function hydrateCuts(): Promise<void> {
  const legacy = readLegacy();
  let stored: Stored[] = [];
  try {
    stored = valid(await kvGet(KV_KEY));
  } catch {
    // 讀不到就當作沒有
  }
  const byKey = new Map<string, Stored>();
  for (const t of [...stored, ...legacy, ...(tables ?? [])]) {
    const old = byKey.get(t.fileKey);
    if (!old || t.savedAt > old.savedAt) byKey.set(t.fileKey, t);
  }
  tables = [...byKey.values()].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_TABLES);
  if (legacy.length) {
    try {
      await kvSet(KV_KEY, tables);
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      // 搬不過去就下次再試
    }
  }
}

/** 這支影片的切點表；沒有、或是舊版演算法算的，回傳 null */
export function loadCuts(fileKey: string): CutTable | null {
  const t = all().find((x) => x.fileKey === fileKey);
  if (!t || t.version !== CUT_TABLE_VERSION) return null;
  const { savedAt: _savedAt, ...table } = t;
  void _savedAt;
  return table;
}

/** 存一支影片的切點表（同一支會蓋掉舊的）；超過 MAX_TABLES 支就刪最久沒用的 */
export function saveCuts(table: CutTable): void {
  const rest = all().filter((x) => x.fileKey !== table.fileKey);
  tables = [{ ...table, cuts: table.cuts.map((c) => Math.round(c * 1000) / 1000), savedAt: Date.now() }, ...rest].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_TABLES);
  void kvSet(KV_KEY, tables).catch(() => {
    // 存不了就算了，下次重算
  });
}

/** 測試用：清掉記憶體裡的那份 */
export function resetCutsForTests() {
  tables = null;
}
