// 把對照（第二家）的字分給主稿的每一句：看「文字」也看「時間」。
// 只看時間會整批錯位：Gemini 的字時間比 ElevenLabs 早 0.05–0.15 秒，每句的第一個字都掉到上一句，
// 兩家明明一樣也會被當成不一致，白白送去判斷。這裡用編輯距離對齊兩家的字（只在 1.5 秒內找），
// 對得上的字跟著主稿的字走；對不上的字（多出來的）才看時間，而且先扣掉兩家平均的時間差。
import type { LineRecord, TimedWord } from "./types";
import { type NormalizeOptions, normalizeTokens } from "./normalize";

type Unit = { key: string; mid: number; word: number };

const WINDOW = 1.5;
const GAP = 0.7;

function unitsOf(words: TimedWord[], norm: NormalizeOptions): Unit[] {
  const out: Unit[] = [];
  words.forEach((w, i) => {
    const toks = normalizeTokens(w.text, { ...norm, replacements: undefined, dropFillers: false });
    const dur = Math.max(0, w.end - w.start);
    toks.forEach((key, k) => out.push({ key, mid: w.start + (dur * (k + 0.5)) / toks.length, word: i }));
  });
  return out;
}

/** 對齊兩串單位，回傳 b 的每個單位對到 a 的第幾個（-1 是多出來的）。a、b 都要依時間排好。 */
export function alignUnits(a: { key: string; mid: number }[], b: { key: string; mid: number }[], windowSec = WINDOW): number[] {
  const n = a.length;
  const m = b.length;
  const map = new Array<number>(m).fill(-1);
  if (!n || !m) return map;
  const lo = new Int32Array(n + 1);
  const hi = new Int32Array(n + 1);
  for (let i = 0, p = 0, q = 0; i <= n; i++) {
    if (i > 0) while (p < m && b[p].mid < a[i - 1].mid - windowSec) p++;
    const until = i < n ? a[i].mid + windowSec : Infinity;
    while (q < m && b[q].mid <= until) q++;
    lo[i] = p;
    hi[i] = Math.max(q, p);
  }
  const back: Uint8Array[] = [];
  let prev = new Float64Array(0);
  for (let i = 0; i <= n; i++) {
    const w = hi[i] - lo[i] + 1;
    const cur = new Float64Array(w).fill(Infinity);
    const bk = new Uint8Array(w);
    for (let j = lo[i]; j <= hi[i]; j++) {
      const c = j - lo[i];
      if (i === 0 && j === 0) {
        cur[c] = 0;
        continue;
      }
      if (i > 0 && j >= lo[i - 1] && j <= hi[i - 1]) {
        const v = prev[j - lo[i - 1]] + GAP;
        if (v < cur[c]) [cur[c], bk[c]] = [v, 1];
      }
      if (c > 0) {
        const v = cur[c - 1] + GAP;
        if (v < cur[c]) [cur[c], bk[c]] = [v, 2];
      }
      if (i > 0 && j > 0 && j - 1 >= lo[i - 1] && j - 1 <= hi[i - 1]) {
        const dt = Math.abs(a[i - 1].mid - b[j - 1].mid);
        const v = prev[j - 1 - lo[i - 1]] + (a[i - 1].key === b[j - 1].key ? 0.1 * dt : 1 + 0.3 * dt);
        if (v <= cur[c]) [cur[c], bk[c]] = [v, 3];
      }
    }
    back.push(bk);
    prev = cur;
  }
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const s = back[i][j - lo[i]];
    if (s === 3) map[--j] = --i;
    else if (s === 1) i--;
    else if (s === 2) j--;
    else break;
  }
  return map;
}

/** 每一句分到對照的哪些字（句子的位置 → 字）。main 是斷句用的主稿逐字結果。 */
export function assignWords(lines: LineRecord[], main: TimedWord[], words: TimedWord[], norm: NormalizeOptions = {}): TimedWord[][] {
  const out: TimedWord[][] = lines.map(() => []);
  if (!lines.length) return out;
  const A = [...main].sort((x, y) => x.start - y.start);
  const B = [...words].sort((x, y) => x.start - y.start);
  const lineAt = (t: number) => {
    let l = 0;
    let h = lines.length - 1;
    while (l < h) {
      const k = (l + h + 1) >> 1;
      if (lines[k].start <= t + 0.0015) l = k;
      else h = k - 1;
    }
    return l;
  };
  const ua = unitsOf(A, norm);
  const ub = unitsOf(B, norm);
  const aLine = A.map((w) => lineAt(w.start));
  const map = alignUnits(ua, ub);
  const diffs = map.flatMap((x, j) => (x >= 0 && ua[x].key === ub[j].key ? [ub[j].mid - ua[x].mid] : [])).sort((x, y) => x - y);
  const offset = diffs.length ? diffs[diffs.length >> 1] : 0;
  // 每個字：第一個對得上的單位決定它屬於哪一句
  const lineOf = new Array<number>(B.length).fill(-1);
  for (const exact of [true, false])
    map.forEach((x, j) => {
      if (x < 0 || lineOf[ub[j].word] >= 0 || (exact && ua[x].key !== ub[j].key)) return;
      lineOf[ub[j].word] = aLine[ua[x].word];
    });
  let last = -1;
  const nextKnown = new Array<number>(B.length).fill(-1);
  for (let i = B.length - 1, k = -1; i >= 0; i--) {
    if (lineOf[i] >= 0) k = lineOf[i];
    nextKnown[i] = k;
  }
  B.forEach((w, i) => {
    let li = lineOf[i];
    if (li < 0) {
      const mid = (w.start + w.end) / 2 - offset;
      if (!/[\p{L}\p{N}]/u.test(w.text) && last >= 0) li = last;
      else {
        li = lineAt(mid);
        // 主稿沒有字的地方（離最近的句子一秒以上）不算進任何一句
        if (mid < lines[0].start - 1 || mid > lines[li].end + 1) li = -1;
        else {
          if (last >= 0) li = Math.max(li, last);
          if (nextKnown[i] >= 0) li = Math.min(li, nextKnown[i]);
        }
      }
    }
    if (li < 0) return;
    out[li].push(w);
    last = Math.max(last, li);
  });
  return out;
}
