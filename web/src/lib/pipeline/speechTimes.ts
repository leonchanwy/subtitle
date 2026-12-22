// 字幕的時間不等於講話的時間：開頭結尾會貼齊鏡頭切換（最多移 0.5 秒）、會補空檔、會多留一點。
// 剪短片要切在真正開口和講完的地方，不然第一個字會被切掉。拿轉錄的逐字時間對回去；對不上的照字幕的時間。
import type { Word } from "../transcribe";

type Said = { start: number; end: number };
/** 最多往前後找這麼遠（秒）：比自動貼齊鏡頭會移的多一點 */
const REACH = 0.6;
const HEAD = 5;
const chars = (s: string) => [...s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")];

/** 兩串字照順序一樣的有幾個（最長共同子序列） */
function common(a: string[], b: string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const next = [0];
    for (let j = 0; j < b.length; j++) next.push(x === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]));
    row = next;
  }
  return row[b.length];
}

/** 每一句真正講話的時間。text 要用原話（講什麼語言寫什麼），翻譯過的對不回去 */
export function speechTimes(lines: (Said & { text: string })[], words: Word[]): Said[] {
  const toks = words.filter((w) => w.end > w.start && chars(w.text).length).map((w) => ({ start: w.start, end: w.end, chars: chars(w.text) }));
  /** 從第 i 個字往後（或往前）收集 n 個字 */
  const read = (i: number, n: number, step: 1 | -1) => {
    const out: string[] = [];
    for (let j = i; j >= 0 && j < toks.length && out.length < n; j += step) out.push(...(step > 0 ? toks[j].chars : [...toks[j].chars].reverse()));
    return out.slice(0, n);
  };
  const first = (t: number) => {
    let [a, b] = [0, toks.length];
    while (a < b) {
      const m = (a + b) >> 1;
      if (toks[m].start < t) a = m + 1;
      else b = m;
    }
    return a;
  };
  const like = (want: string[], got: string[]) => (want.length ? common(want, got) / want.length : 0);
  const near = (t: number, at: number) => 1 - (0.25 * Math.abs(t - at)) / REACH;
  /** 一句的開頭（step 1）或結尾（step -1）落在哪個字；對不上回傳 null */
  const find = (at: number, text: string[], step: 1 | -1): number | null => {
    const want = text.slice(0, HEAD);
    let best: { score: number; t: number } | null = null;
    for (let i = Math.max(0, first(at - REACH) - 2); i < toks.length && toks[i].start <= at + REACH; i++) {
      const t = step > 0 ? toks[i].start : toks[i].end;
      if (Math.abs(t - at) > REACH) continue;
      const got = read(i, want.length, step);
      if (got[0] !== want[0]) continue;
      const score = like(want, got) - 1 + near(t, at);
      if (score > (best?.score ?? 0.5)) best = { score, t };
    }
    return best?.t ?? null;
  };
  /** 接著講的兩句：前一句的尾巴和這一句的開頭一起比，錯一兩個字也認得出分界 */
  const split = (at: number, tail: string[], head: string[]): number | null => {
    const [a, b] = [tail.slice(0, HEAD), head.slice(0, HEAD)];
    let best: { score: number; i: number } | null = null;
    for (let i = Math.max(1, first(at - REACH)); i < toks.length && toks[i].start <= at + REACH; i++) {
      const score = like(a, read(i - 1, a.length, -1)) + like(b, read(i, b.length, 1)) - 1 + near(toks[i].start, at);
      if (score > (best?.score ?? 1.2)) best = { score, i };
    }
    return best?.i ?? null;
  };
  const text = lines.map((l) => chars(l.text));
  const back = text.map((t) => [...t].reverse());
  const out = lines.map((l, i) => ({ start: text[i].length ? (find(l.start, text[i], 1) ?? l.start) : l.start, end: text[i].length ? (find(l.end, back[i], -1) ?? l.end) : l.end }));
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].start - lines[i - 1].end > REACH || !text[i].length || !text[i - 1].length) continue;
    const k = split(lines[i].start, back[i - 1], text[i]);
    if (k === null) continue;
    out[i].start = toks[k].start;
    out[i - 1].end = toks[k - 1].end;
  }
  out.forEach((o, i) => {
    if (o.end - o.start <= 0.05) Object.assign(o, { start: lines[i].start, end: lines[i].end });
  });
  // 兩句不能重疊：對歪了就用原本的分界
  for (let i = 1; i < out.length; i++) {
    if (out[i].start >= out[i - 1].end - 0.001 || lines[i].start < lines[i - 1].end - 0.001) continue;
    const mid = Math.min(lines[i].end, Math.max(lines[i - 1].start, (out[i].start + out[i - 1].end) / 2));
    out[i].start = out[i - 1].end = mid;
  }
  return out;
}
