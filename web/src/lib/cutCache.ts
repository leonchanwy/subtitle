// 鏡頭切點表存在這台電腦的瀏覽器裡：同一支影片重開不用重算。
// 其他程式只透過 loadCuts、saveCuts 兩個函式存取，之後要換成 IndexedDB 只改這個檔案。

import { CUT_TABLE_VERSION, type CutTable } from "./cutscan";

const KEY = "atsub.cutTables";
/** 最多留幾支影片的切點表（切點表很小，一支大約幾 KB） */
export const MAX_TABLES = 10;

type Stored = CutTable & { savedAt: number };

function readAll(): Stored[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? (v.filter((x) => x && typeof x.fileKey === "string" && Array.isArray(x.cuts) && Array.isArray(x.scanned)) as Stored[]) : [];
  } catch {
    return [];
  }
}

/** 這支影片的切點表；沒有、或是舊版演算法算的，回傳 null */
export function loadCuts(fileKey: string): CutTable | null {
  const t = readAll().find((x) => x.fileKey === fileKey);
  if (!t || t.version !== CUT_TABLE_VERSION) return null;
  const { savedAt: _savedAt, ...table } = t;
  void _savedAt;
  return table;
}

/** 存一支影片的切點表（同一支會蓋掉舊的）；超過 MAX_TABLES 支就刪最久沒用的 */
export function saveCuts(table: CutTable): void {
  const rest = readAll().filter((x) => x.fileKey !== table.fileKey);
  const next: Stored[] = [{ ...table, cuts: table.cuts.map((c) => Math.round(c * 1000) / 1000), savedAt: Date.now() }, ...rest].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_TABLES);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 空間不夠：只留這一支再試一次
    try {
      localStorage.setItem(KEY, JSON.stringify(next.slice(0, 1)));
    } catch {
      // 存不了就算了，下次重算
    }
  }
}
