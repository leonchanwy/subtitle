// 「看一遍」實際花了多久、停下來值不值得：自動記，不用多按任何東西。
// 只存在這台電腦（自動存檔和「紀錄」），匯出紀錄時一起帶走。要回答的是：
// 網站標的、請 Claude 找的，停下來有幾成真的改了；兩邊都沒標、自己聽到才改的還有多少；一集到底看多久。
import type { StopFrom } from "./watch";

/** 一句的結果。from 是誰標的（標了但沒等到自動停就先改的也算），空的：沒有人標，自己聽到就改了。was：改之前的字，復原或打回原樣就不算改 */
export type WatchedLine = { id: string; t: number; from: StopFrom[]; did: "ok" | "edit"; /** 停在這句多久（秒） */ sec?: number; was?: string };
export type WatchLog = { /** 實際在看的秒數：離開、放著不動的不算 */ sec: number; lines: WatchedLine[] };

export const NO_WATCH: WatchLog = { sec: 0, lines: [] };
/** 停著不動超過這麼久就當作離開了 */
export const IDLE = 60;

/** 記一句。同一句記兩次：改過就是改過；從停下來的那次開始算，誰標的不會不見 */
export function noteLine(log: WatchLog, { now: text, ...x }: WatchedLine & { /** 改成什麼 */ now?: string }): WatchLog {
  const old = log.lines.find((l) => l.id === x.id);
  const was = old?.was ?? x.was;
  // 改來改去又打回原本的字：不算改
  if (x.did === "edit" && was !== undefined && text === was) return (old?.from ?? x.from).length ? put(log, { ...x, from: old?.from.length ? old.from : x.from, did: "ok" }) : drop(log, x.id);
  const sec = x.sec === undefined ? old?.sec : Math.round(Math.min(IDLE, x.sec));
  const now: WatchedLine = { id: x.id, t: old?.t ?? Math.round(x.t * 10) / 10, from: old?.from.length ? old.from : x.from, did: old?.did === "edit" ? "edit" : x.did, ...(sec === undefined ? {} : { sec }), ...(was === undefined ? {} : { was }) };
  return put(log, now);
}
const put = (log: WatchLog, x: WatchedLine): WatchLog => ({ ...log, lines: [...log.lines.filter((l) => l.id !== x.id), x] });
const drop = (log: WatchLog, id: string): WatchLog => ({ ...log, lines: log.lines.filter((l) => l.id !== id) });
/** 按了復原：退回原本的字的那幾句，改過不算（會再停一次的，看那次怎麼答） */
export function undoLines(log: WatchLog, cues: { id?: string; start: number; text: string }[]): WatchLog {
  const now = new Map(cues.map((c) => [c.id ?? c.start.toFixed(2), c.text]));
  const back = log.lines.filter((l) => l.did === "edit" && l.was !== undefined && now.get(l.id) === l.was);
  return back.length ? { ...log, lines: log.lines.filter((l) => !back.includes(l)) } : log;
}
/** 按了重做：字又變成改過的，復原時拿掉的那幾筆放回來 */
export function redoLines(log: WatchLog, undone: WatchedLine[], cues: { id?: string; start: number; text: string }[]): WatchLog {
  const now = new Map(cues.map((c) => [c.id ?? c.start.toFixed(2), c.text]));
  const last = [...new Map(undone.map((l) => [l.id, l])).values()];
  const back = last.filter((l) => l.was !== undefined && now.has(l.id) && now.get(l.id) !== l.was && !log.lines.some((x) => x.id === l.id));
  return back.length ? { ...log, lines: [...log.lines, ...back] } : log;
}
export const addSeconds = (log: WatchLog, sec: number): WatchLog => (sec > 0 ? { ...log, sec: Math.round(log.sec + sec) } : log);

export type WatchCount = { stops: number; fixed: number; own: number; claude: { stops: number; fixed: number } };
export function countWatch(log: WatchLog): WatchCount {
  const stopped = log.lines.filter((l) => l.from.length);
  const by = (list: WatchedLine[]) => ({ stops: list.length, fixed: list.filter((l) => l.did === "edit").length });
  return { ...by(stopped), own: log.lines.filter((l) => !l.from.length && l.did === "edit").length, claude: by(stopped.filter((l) => l.from.includes("claude"))) };
}

/** 給人看的一句話；看不到一分鐘的不說 */
export function watchSays(log: WatchLog | undefined, more = false): string {
  if (!log || log.sec < 60) return "";
  const n = countWatch(log);
  return [
    `看了 ${Math.round(log.sec / 60)} 分鐘`,
    n.stops ? `停 ${n.stops} 次改了 ${n.fixed} 句` : "",
    more && n.claude.stops ? `其中 Claude 找的 ${n.claude.stops} 次改了 ${n.claude.fixed} 句` : "",
    n.own ? `自己聽到再改 ${n.own} 句` : "",
  ]
    .filter(Boolean)
    .join("，");
}
