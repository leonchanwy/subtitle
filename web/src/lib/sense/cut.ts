// 長錄音切成一段一段給模型聽，再把聽到的字排成一句一行。純函式，Node 也能跑。
import { type Token, joinTokens } from "./feats";

const RATE = 16000;
/** 一段最長、最短幾秒：太長吃記憶體，太短沒有上下文 */
const MAX_SEC = 15;
const MIN_SEC = 7;

export type Piece = { from: number; to: number };

/** 在 7 到 15 秒之間最安靜的地方切；整段沒聲音的不用聽。單位是取樣 */
export function pieces(pcm: Float32Array): Piece[] {
  const w = RATE / 10;
  const n = Math.ceil(pcm.length / w);
  const loud = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    const end = Math.min(pcm.length, (i + 1) * w);
    for (let k = i * w; k < end; k++) e += pcm[k] * pcm[k];
    loud[i] = Math.sqrt(e / Math.max(1, end - i * w));
  }
  const out: Piece[] = [];
  for (let a = 0; a < n; ) {
    let z = n;
    if (n - a > MAX_SEC * 10) {
      z = a + MAX_SEC * 10;
      let low = Infinity;
      for (let i = a + MIN_SEC * 10; i < a + MAX_SEC * 10; i++) {
        // 前後各看一格，不要切在字中間剛好小聲的一瞬間
        const v = loud[i - 1] + 2 * loud[i] + loud[i + 1];
        if (v < low) [low, z] = [v, i];
      }
    }
    let top = 0;
    for (let i = a; i < z; i++) top = Math.max(top, loud[i]);
    if (top > 0.004) out.push({ from: a * w, to: Math.min(pcm.length, z * w) });
    a = z;
  }
  return out;
}

export type Cue = { start: number; end: number; text: string };
const STOP = /[。？！?!]$|(?<!\d)\.$/;
const SOFT = /[，,、；;：:]$/;

/** 一段聽到的字 → 一句一行。標點、停一秒以上就換行；太長的在逗號換 */
export function toCues(tokens: Token[], offset: number, until: number): Cue[] {
  const out: Cue[] = [];
  let run: Token[] = [];
  const flush = (end: number) => {
    const text = joinTokens(run);
    if (/[\p{L}\p{N}]/u.test(text)) out.push({ start: offset + run[0].at, end: Math.max(offset + run[0].at + 0.3, end), text });
    run = [];
  };
  tokens.forEach((t, i) => {
    if (run.length && t.at - run[run.length - 1].at > 1) flush(offset + run[run.length - 1].at + 0.4);
    run.push(t);
    const next = tokens[i + 1];
    const end = next ? offset + next.at : until;
    const sofar = joinTokens(run);
    if (STOP.test(sofar) || (SOFT.test(sofar) && sofar.length >= 24)) flush(end);
  });
  if (run.length) flush(until);
  return out;
}

/** 這一段實際有聲音的秒數 */
function loudSec(pcm: Float32Array, { from, to }: Piece): number {
  const w = RATE / 10;
  let n = 0;
  for (let a = from; a < to; a += w) {
    let e = 0;
    const end = Math.min(to, a + w);
    for (let k = a; k < end; k++) e += pcm[k] * pcm[k];
    if (Math.sqrt(e / (end - a)) > 0.01) n++;
  }
  return n / 10;
}
/** 幾個字：中日韓一個字算一個，其他一個詞算一個 */
const units = (t: string) => t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{Script=Latin}\d'’]+/gu)?.length ?? 0;

/**
 * 聽不懂的幾段：有聲音卻幾乎沒寫出字，或整支片講中文、英文，突然有一段寫成韓文、日文。
 * 模型沒學過的語言（馬來語）就是這兩種樣子；配樂也是。它不會自己說聽不懂，所以要替它說。
 * 抓不到全部：有時會寫成像英文的怪字，看不出來。most 是有聲音的地方一半以上都這樣。
 */
export function oddPieces(pcm: Float32Array, heard: (Piece & { text: string; lang?: string })[]): { odd: Piece[]; most: boolean } {
  const all = heard.map((h) => ({ ...h, sec: loudSec(pcm, h) }));
  const total = all.reduce((n, h) => n + h.sec, 0);
  const cjk = (l?: string) => l === "ko" || l === "ja";
  const usual = all.reduce((n, h) => n + (cjk(h.lang) ? 0 : h.sec), 0) > total / 2;
  const odd = all.filter((h) => (h.sec >= 3 && units(h.text) / h.sec < 0.8) || (usual && cjk(h.lang) && h.sec >= 1));
  const joined: Piece[] = [];
  for (const { from, to } of odd) {
    const last = joined[joined.length - 1];
    if (last && from - last.to < RATE) last.to = to;
    else joined.push({ from, to });
  }
  return { odd: joined, most: odd.reduce((n, h) => n + h.sec, 0) >= total / 2 && odd.length > 0 };
}

/** 改過的文字稿還算不算電腦聽的：改幾個字算，整份換成自己的就不算 */
export function stillHeard(before: string, after: string): boolean {
  const words = (t: string) => t.split("\n").map((l) => l.trim()).filter((l) => l && !/^\d+$|-->/.test(l));
  const old = new Set(words(before));
  const now = words(after);
  return now.length > 0 && now.filter((l) => old.has(l)).length >= now.length / 2;
}

const two = (n: number, w = 2) => String(Math.floor(n)).padStart(w, "0");
const stamp = (t: number) => `${two(t / 3600)}:${two((t / 60) % 60)}:${two(t % 60)},${two((t * 1000) % 1000, 3)}`;
export const cuesToText = (cues: Cue[]) => cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join("\n");
