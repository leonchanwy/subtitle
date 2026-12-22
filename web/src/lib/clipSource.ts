// 「挑短片」獨立頁用的字幕：從 SRT、Premiere 專案檔、或以前在網站做好的拿，不用重新轉錄。
import { hashId } from "./history";
import type { Highlight } from "./pipeline/highlights";
import type { PrSequence } from "./prproj";
import { cleanText, parseSrt } from "./srt";

/** 一句字幕；雙語的有兩行 */
export type ClipLine = { start: number; end: number; rows: string[] };
export type ClipSource = {
  name: string;
  lines: ClipLine[];
  /** 從專案檔拿的：長片時間軸的名字，Claude 不用猜是哪一條 */
  sequence?: string;
};

const CJK = /[\u3400-\u9fff]/;
const seconds = (t: string) => t.trim().replace(",", ".").split(":").reduce((n, x) => n * 60 + Number(x), 0);
const tidy = (lines: ClipLine[]) => lines.filter((l) => l.rows.length && l.end > l.start).sort((a, b) => a.start - b.start);
const rowsOf = (text: string) => cleanText(text).split("\n").map((r) => r.trim()).filter(Boolean);

export const linesFromSrt = (srt: string): ClipLine[] =>
  tidy(
    parseSrt(srt).map((s) => {
      const [start, end] = s.timestamp.split("-->").map(seconds);
      return { start, end, rows: rowsOf(s.text) };
    }),
  );
export const linesFromSequence = (s: PrSequence): ClipLine[] => tidy(s.cues.map((c) => ({ start: c.start, end: c.end, rows: rowsOf(c.text) })));

/** 給 AI 看、列在清單上的那一行：雙語的看中文 */
export const mainRow = (rows: string[]): string => rows.find((r) => CJK.test(r)) ?? rows[0] ?? "";

const LONG = 240;
const lastEnd = (s: PrSequence) => s.cues.reduce((n, c) => Math.max(n, c.end), 0);
/**
 * 專案裡哪幾條像長片，最像的排前面：夠長、字幕夠密的才算（只有幾句的是片段或字卡）。
 * 影片長度對得上的只有一條，就只回那一條，不用問人。片尾常有幾十秒沒有字幕。
 */
export const longSequences = (all: PrSequence[], video: number | null): PrSequence[] => {
  const some = all.filter((s) => s.cues.length > 1);
  const long = some.filter((s) => lastEnd(s) >= LONG && s.cues.length / lastEnd(s) > 0.1);
  const list = (long.length ? long : some).sort((a, b) => b.cues.length - a.cues.length);
  const same = video ? list.filter((s) => video - lastEnd(s) > -2 && video - lastEnd(s) < 60) : [];
  return same.length === 1 ? same : [...same, ...list.filter((s) => !same.includes(s))];
};

// ---------- 挑過的記起來：同一份字幕再打開，不用再付一次 ----------

const KEY = "atsub.clips";
const KEEP = 30;
type Saved = { id: string; at: number; list: Highlight[] };
const all = (): Saved[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === "string" && Array.isArray(x.list)) : [];
  } catch {
    return [];
  }
};
export const clipsId = (s: ClipSource): string => hashId("clips", ...s.lines.map((l) => `${l.start.toFixed(2)}|${l.rows.join("/")}`));
export const loadClips = (id: string): Highlight[] | null => all().find((x) => x.id === id)?.list ?? null;
export function saveClips(id: string, list: Highlight[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([{ id, at: Date.now(), list }, ...all().filter((x) => x.id !== id)].slice(0, KEEP)));
  } catch {
    // 存不下就算了：畫面上還在
  }
}
