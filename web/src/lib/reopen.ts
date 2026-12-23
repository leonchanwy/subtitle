// 從「紀錄」把做過的一集打開接著做；放影片的時候也用來認「這支做過了」。
import { type HistoryEntry, listHistory, setPendingOpen } from "./history";
import { saveSuspects } from "./pipeline/suspect";
import { loadTeaser, saveTeaser } from "./pipeline/teaser";
import { textOf } from "./workSrt";
import { type SavedWork, archiveWork, loadWork, sameFile, saveWork, videoKey, workName, workSaved, workState } from "./work";

/**
 * 影音轉字幕放回自動存檔，到影音轉字幕頁重新選同一支影片就回到校對步驟（同一個分頁裡影片還在就直接回去）；
 * 翻譯和錯字修正把結果帶到那一頁。
 */
export async function openEntry(e: HistoryEntry): Promise<string> {
  if (e.data?.kind !== "transcribe") {
    setPendingOpen(e);
    return e.tool === "translate" ? "#/translate" : "#/correct";
  }
  const d = e.data;
  const id = e.id.replace(/^transcribe-/, "");
  const now = loadWork();
  // 自動存檔就是這一集，而且不比紀錄那一版舊：用自動存檔的（比較完整，有逐字時間），不要蓋掉後來改的
  if (now && now.id === id && (now.savedAt >= (e.workAt ?? e.updatedAt - 5000) || textOf(now) === textOf(d))) return "#/transcribe/4";
  // 現在的自動存檔是別份工作：先放進紀錄。放不進去就不要換，不然那一集就不見了
  if (now && now.id !== id)
    await archiveWork(now, { all: true, copy: workState().newer }).catch(() => {
      throw new Error(`「${workName(now)}」還沒存進紀錄（瀏覽器的空間滿了）。先回去下載那一集，或刪掉用不到的紀錄，再打開這一筆。`);
    });
  const { kind: _, teaser, ...rest } = d;
  if (teaser?.length && !loadTeaser(videoKey(d))) saveTeaser(videoKey(d), teaser);
  saveWork({ ...rest, id, step: 4, result: d.result ?? null, second: d.second ?? null, downloaded: d.downloaded ?? true, ...(e.watched ? { watched: e.watched } : {}) });
  await workSaved();
  return "#/transcribe/4";
}

/** 這支影片以前做過、現在不在自動存檔裡的那一筆；同一支做過好幾次就拿最近的 */
export async function madeBefore(f: File): Promise<HistoryEntry | null> {
  const list = await listHistory().catch(() => []);
  return list.filter((e) => e.data?.kind === "transcribe" && e.data.cues.length && sameFile(f, e.data)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

/** 同一支影片重新匯出過（大小、時間不一樣）再接著做：片頭預告、Claude 找的怪句子跟著搬過去 */
export function bringNotes(w: Pick<SavedWork, "fileName" | "fileSize" | "fileModified">, f: File, suspects: (id: string) => Parameters<typeof saveSuspects>[1]): void {
  const [from, to] = [videoKey(w), videoKey({ fileName: f.name, fileSize: f.size, fileModified: f.lastModified })];
  if (from === to) return;
  const plan = loadTeaser(from);
  if (plan && !loadTeaser(to)) saveTeaser(to, plan);
  const odd = suspects(from);
  if (odd.length && !suspects(to).length) saveSuspects(to, odd);
}
