// 這集的剪輯腳本或現場文字稿：人邊聽邊打的大意。給寫字幕的 AI（訂閱的 Claude、付費的「最準確」）猜聽錯的字用（compose.ts 的 episodeNotes）。
// 從 Premiere 來的由面板從這一集的 Drive 資料夾帶來；沒帶來、帶錯集可以自己貼，或不給 AI 看。不進紀錄（裡面有沒剪進去的話）。

/** title 是文件的名字；自己貼的沒有 */
export type EpisodeNotes = { title: string; text: string };

/** 太長就只留前面這麼多字：一集的現場文字稿大約七千字 */
export const NOTES_MAX = 30_000;

const LINE_MAX = 400;
const CUT = /.{1,400}(?=[。！？；，、\s]|$)[。！？；，、]?|.{1,400}/gu;

/** 從 Google 文件匯出來的字：表格的定位點、空行拿掉，省一半長度；內容一個字都不動 */
export function tidyNotes(text: string): string {
  const all = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n|\v/)
    .map((l) => l.replace(/[\t \u00a0]+/g, " ").trim())
    .filter(Boolean)
    // 整集黏成一行的：切開，不然題目分份給 Claude 時，那一份會大到它讀不完
    .flatMap((l) => (l.length > LINE_MAX ? (l.match(CUT) ?? []).map((x) => x.trim()).filter(Boolean) : l))
    .join("\n");
  return all.length > NOTES_MAX ? all.slice(0, Math.max(all.lastIndexOf("\n", NOTES_MAX), 0) || NOTES_MAX) : all;
}

/** 面板給的、分頁裡存著的：格式不對就當沒有 */
export function readNotes(v: unknown): EpisodeNotes | undefined {
  const n = v as Partial<EpisodeNotes> | null | undefined;
  const text = typeof n?.text === "string" ? tidyNotes(n.text) : "";
  return text ? { title: typeof n?.title === "string" ? n.title.trim().slice(0, 120) : "", text } : undefined;
}

const PICKED = "atsub.notesPicked";
type Picked = [video: string, notes: EpisodeNotes | null][];
const picks = (): Picked => {
  try {
    const v = JSON.parse(localStorage.getItem(PICKED) ?? "[]") as Picked;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
/** 人選過的：自己貼的那一份、null 是不要給 Claude 看；沒選過是 undefined，用面板帶來的 */
export function pickedNotes(video: string): EpisodeNotes | null | undefined {
  const hit = picks().find((p) => p[0] === video);
  return hit && (readNotes(hit[1]) ?? null);
}
/** 記住人選的：重新整理、關掉再從面板打開，不能又換回面板帶來的（可能是別集的）。只留最近三支影片 */
export function pickNotes(video: string, notes: EpisodeNotes | null) {
  const list: Picked = [[video, notes], ...picks().filter((p) => p[0] !== video)].slice(0, 3) as Picked;
  for (; list.length; list.pop()) {
    try {
      return localStorage.setItem(PICKED, JSON.stringify(list));
    } catch {
      // 存不下：少留一支再試
    }
  }
}
