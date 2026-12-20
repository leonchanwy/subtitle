// 自動存檔：影音轉字幕的進度存在這台電腦的瀏覽器（localStorage），
// 重新整理、關掉分頁、網站出錯後都可以接著做，或至少把字幕下載回來。
// 影片檔本身太大存不了，接著做時要重新選同一個檔案。
import type { ReviewedCue } from "./review";
import { cuesToSrt, type ChunkResult } from "./transcribe";

export type SavedWork = {
  v: 1;
  savedAt: number;
  fileName: string;
  fileSize: number;
  fileModified: number;
  step: number;
  presetId: string;
  language: string;
  mode: string;
  cues: ReviewedCue[];
  /** 轉錄的原始結果；太大就不存（只影響重新斷句） */
  result?: ChunkResult | null;
  second?: ChunkResult | null;
  /** 這份字幕下載過了沒有 */
  downloaded: boolean;
};

const KEY = "atsub.work.transcribe";
const MAX_RAW = 1_500_000;

/** 同一個分頁裡切換頁面時留著影片檔，回來就不用重選 */
let keptFile: File | null = null;
export const keepFile = (f: File | null) => (keptFile = f);
export const getKeptFile = () => keptFile;

export function sameFile(f: File, w: Pick<SavedWork, "fileName" | "fileSize" | "fileModified">): boolean {
  return f.name === w.fileName && f.size === w.fileSize && (!w.fileModified || f.lastModified === w.fileModified);
}

export function saveWork(w: Omit<SavedWork, "v" | "savedAt">): boolean {
  if (!w.cues.length) return false;
  const full: SavedWork = { ...w, v: 1, savedAt: Date.now() };
  const raw = JSON.stringify({ r: full.result, s: full.second }).length;
  const attempts: SavedWork[] = raw > MAX_RAW ? [{ ...full, result: null, second: null }] : [full, { ...full, result: null, second: null }];
  for (const a of attempts) {
    try {
      localStorage.setItem(KEY, JSON.stringify(a));
      return true;
    } catch {
      // 空間不夠就少存一點：先拿掉原始結果，字幕一定要在
    }
  }
  return false;
}

export function loadWork(): SavedWork | null {
  try {
    const w = JSON.parse(localStorage.getItem(KEY) ?? "null") as SavedWork | null;
    if (w && w.v === 1 && Array.isArray(w.cues) && w.cues.length) return w;
  } catch {
    // 壞掉的存檔就當作沒有
  }
  return null;
}

export function clearWork() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // 不重要
  }
}

export function markDownloaded() {
  const w = loadWork();
  if (w) saveWork({ ...w, downloaded: true });
}

export function savedSrt(w: SavedWork): string {
  return cuesToSrt(w.cues);
}

export function workName(w: SavedWork): string {
  return w.fileName.replace(/\.[^.]+$/, "") || "subtitle";
}

/** 「12 月 20 日 14:05」 */
export function savedTime(w: SavedWork): string {
  const d = new Date(w.savedAt);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
