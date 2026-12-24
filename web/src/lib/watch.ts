// 「看一遍」：像看片一樣播整集，播到要人看的句子自動停下來。
// 這裡只有判斷，不碰畫面和播放器，之後可以整塊搬進 Premiere 插件。
import type { Issue } from "./checks";
import { type Suspect, suspectKey, suspectSays } from "./pipeline/suspect";
import { type ProofCue, SPEEDS, needsCheck as cueNeedsCheck, otherHearings } from "./proofread";

/**
 * 交片前檢查裡，值得停下來給人看的種類。
 * 「停留太短」「只有語助詞」「重疊」不停：兩集定稿自己也這樣切（一集 250 多句），停下來只會打斷人（2026-12-22 量過）。
 */
export const STOP_KINDS: ReadonlySet<Issue["kind"]> = new Set(["stuck", "intro", "zhLong", "simplified", "variant", "money"] as const);

/** 這句看過、說沒問題了：用時間加字認，改了字就要重新看 */
export const stopKey = (c: Pick<ProofCue, "start" | "text">) => `${c.start.toFixed(2)}|${c.text}`;

/** 只移了時間（貼齊鏡頭、復原）：說過沒問題的記號跟著搬到新的時間。舊的留著，再復原也認得；沒有要搬的就回傳原本那份 */
export function moveOk(ok: ReadonlySet<string>, before: ProofCue[], after: ProofCue[]): ReadonlySet<string> {
  if (!ok.size || before.length !== after.length) return ok;
  const moved = after.flatMap((c, i) => (c.start !== before[i].start && c.text === before[i].text && ok.has(stopKey(before[i])) ? [stopKey(c)] : []));
  return moved.length ? new Set([...ok, ...moved]) : ok;
}

function whyCheck(c: ProofCue): string {
  if (c.review && !c.review.resolved && c.review.reason) return c.review.reason;
  if (c.langUnsure) return "分不出這句講的是哪種語言";
  return otherHearings(c).length ? "幾種聽法不一樣" : "AI 對這句沒把握";
}

/** 誰標的：site 網站（各家聽到的不同、AI 沒把握）；check 交片前檢查；claude 請訂閱的 Claude 找的 */
export type StopFrom = "site" | "check" | "claude";
type Reason = { from: StopFrom; msg: string };

/**
 * 哪幾句要停、為什麼：AI 沒把握的，加上檢查找到的；看過的不再停。
 * suspects：請訂閱的 Claude 先看過，覺得怪的。
 * askLang：分不出是哪種語言要不要停。只有之後要補中文意思、要翻譯才有差；字幕就是照原話寫的話，「OK」是哪種語言沒有人在乎。
 */
export const stopsFor = (...a: Parameters<typeof stopReasons>): Map<number, string> => new Map([...stopReasons(...a)].map(([i, r]) => [i, r.map((x) => x.msg).join("；")]));
/** 這句是誰標的 */
export const stopFrom = (i: number, ...a: Parameters<typeof stopReasons>): StopFrom[] => [...new Set((stopReasons(...a).get(i) ?? []).map((x) => x.from))];

function stopReasons(cues: ProofCue[], issues: Issue[], done: ReadonlySet<string> = new Set(), askLang = true, suspects: Suspect[] = []): Map<number, Reason[]> {
  const needsCheck = (c: ProofCue) => cueNeedsCheck(askLang || !c.langUnsure ? c : { ...c, langUnsure: false });
  const why = new Map<number, Reason[]>();
  const add = (i: number, from: StopFrom, msg: string) => {
    const list = why.get(i) ?? [];
    if (!list.some((x) => x.msg === msg)) why.set(i, [...list, { from, msg }]);
  };
  cues.forEach((c, i) => needsCheck(c) && add(i, "site", whyCheck(c)));
  const odd = new Map(suspects.map((s) => [s.key, s]));
  if (odd.size) cues.forEach((c, i) => odd.has(suspectKey(c)) && add(i, "claude", suspectSays(odd.get(suspectKey(c))!)));
  for (const x of issues) if (STOP_KINDS.has(x.kind) && cues[x.i]) add(x.i, "check", x.kind === "zhLong" ? x.msg.replace(/^(\d+) 字，最多 (\d+) 字$/, "太長：$1 個字，最多 $2。要縮短按 Enter") : x.msg);
  return new Map([...why].filter(([i]) => needsCheck(cues[i]) || !done.has(stopKey(cues[i]))).sort((a, b) => a[0] - b[0]));
}

/** 播放頭從 prev 走到 now，經過了哪一句要停的句子的結尾；沒有就 -1 */
export function stopCrossed(cues: { end: number }[], stops: { has(i: number): boolean }, prev: number, now: number): number {
  if (!(now > prev)) return -1;
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= prev) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < cues.length && cues[i].end <= now; i++) if (stops.has(i)) return i;
  return -1;
}

/** 現在播到哪一句；句子之間的停頓算前一句（剛講完的那句），還沒到第一句就是第一句 */
export function lineAt(cues: { start: number }[], t: number): number {
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/** 看一遍預設 1.5 倍速：27 分鐘的片大約 18 分鐘看完。和清單的速度分開記 */
const SPEED_KEY = "atsub.watchRate";
export function loadWatchSpeed(): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    if ((SPEEDS as readonly number[]).includes(v)) return v;
  } catch {
    // 用預設值
  }
  return 1.5;
}
export function saveWatchSpeed(v: number) {
  try {
    localStorage.setItem(SPEED_KEY, String(v));
  } catch {
    // 存不了就算了
  }
}
/** 按一下換下一個速度，最快的再按回到最慢 */
export const nextSpeed = (v: number): number => SPEEDS[(SPEEDS as readonly number[]).indexOf(v) + 1] ?? SPEEDS[0];
