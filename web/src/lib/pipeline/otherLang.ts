// 字幕第二行可以是好幾種語言：換語言時收起來、換回來不用重翻。不碰畫面，下載、自動存檔、紀錄都用這一份。
import type { OutLang } from "../output";
import type { Episode, LineRecord } from "./types";

type Stored = Pick<Episode, "lines" | "to" | "other" | "zhMain">;
const seenText = (l: LineRecord) => l.zh?.text?.trim() || l.source;
/** 第二行換成這種語言：以前翻過的拿回來（之後文字改過的標成要更新），沒翻過就是空的 */
export function linesFor(ep: Stored, to: OutLang): LineRecord[] {
  if ((ep.to ?? "ms") === to) return ep.lines;
  const kept = ep.other?.[to];
  return ep.lines.map((l) => {
    const k = kept?.[l.id];
    if (!k) return l.ms ? { ...l, ms: undefined } : l;
    const { from, ...t } = k;
    // 中文行不是定稿的字幕：後來只是補了中文意思，原話沒變就不用重翻
    const same = from === seenText(l) || (!ep.zhMain && from !== "" && from === l.source);
    return { ...l, ms: same ? t : { ...t, stale: true } };
  });
}
/** 這種語言寫好的放回去；原本那種語言的收起來。一句都沒寫成（key 不對、按了停止）就什麼都不動 */
export function withLines<T extends Stored>(ep: T, to: OutLang, lines: LineRecord[]): T {
  const old = ep.to ?? "ms";
  if (old === to) return { ...ep, lines };
  if (!lines.some((l) => l.ms?.text?.trim())) return ep;
  const keep = Object.fromEntries(ep.lines.filter((l) => l.ms?.text?.trim()).map((l) => [l.id, { ...l.ms!, from: l.ms!.stale ? "" : seenText(l) }]));
  const other = { ...ep.other, ...(Object.keys(keep).length ? { [old]: keep } : {}) };
  delete other[to];
  return { ...ep, to: to === "ms" ? undefined : to, other, lines };
}
