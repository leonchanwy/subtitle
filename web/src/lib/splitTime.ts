// 切開一句字幕時，切在那個字真正開口的那一刻。
// 以前照字數的比例分：中間停了一下、或前後講的速度不一樣，分界就會差半秒以上，人還要自己拖。
// 轉錄有每個字的時間就照它找；字改過、翻譯過、對不回去的，照舊用比例。
import { type Cue, type Word } from "./transcribe";
import { splitCue } from "./presets";

const letters = (s: string) => [...s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")];
/** 字幕的頭尾會貼齊鏡頭、補空檔，和講話的時間差一點：前後多看這麼多秒 */
const REACH = 0.6;
/** 切鏡離開口這麼近就切在切鏡上；切完每半至少留這麼長（和 Premiere 面板的對齊規則一樣） */
const SNAP = 0.6;
const SHORTEST = 0.4;
const r3 = (t: number) => Math.round(t * 1000) / 1000;

type Heard = { ch: string; start: number; end: number };

/** 這句附近聽到的字，一個字一格；英文一個詞就平均分 */
function heardAround(c: Cue, words: Word[]): Heard[] {
  let [lo, hi] = [0, words.length];
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (words[m].end < c.start - REACH) lo = m + 1;
    else hi = m;
  }
  const out: Heard[] = [];
  for (let i = lo; i < words.length && words[i].start <= c.end + REACH; i++) {
    const chars = letters(words[i].text);
    const step = Math.max(0, words[i].end - words[i].start) / Math.max(1, chars.length);
    chars.forEach((ch, k) => out.push({ ch, start: words[i].start + k * step, end: words[i].start + (k + 1) * step }));
  }
  return out;
}

/** 字幕的每個字對到聽到的哪一格（照順序、最多對上幾個）；沒對上是 -1 */
function match(text: string[], heard: Heard[]): number[] {
  const [n, m] = [text.length, heard.length];
  const best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = text[i] === heard[j].ch ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const out = new Array<number>(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (text[i] === heard[j].ch && best[i][j] === best[i + 1][j + 1] + 1) out[i++] = j++;
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** 至少要有一半的字對得上，才相信這句是照聽到的寫的 */
const trusted = (hit: number[]) => hit.filter((j) => j >= 0).length * 2 >= hit.length;

/** 在第 at 個字的前面切開，那個字是哪一刻開口；對不回去就 null */
function spokenAt(c: Cue, at: number, words: Word[]): number | null {
  const chars = [...c.text];
  const text = letters(c.text);
  const left = letters(chars.slice(0, at).join("")).length;
  if (!left || left >= text.length) return null;
  const heard = heardAround(c, words);
  const hit = match(text, heard);
  if (!heard.length || !trusted(hit)) return null;
  // 左半邊最後一個字對得上：它後面緊接著聽到的那一格就是右半邊的開頭（右邊的字改過、數字寫法不同也不怕）
  if (hit[left - 1] >= 0 && hit[left] < 0 && heard[hit[left - 1] + 1]) return heard[hit[left - 1] + 1].start;
  // 右半邊第一個對得上的字；它前面夾著改過的字，就往回數幾格聽到的，但不能數進左半邊
  let b = left;
  while (b < hit.length && hit[b] < 0) b++;
  if (b >= hit.length || b - left > 2) return null;
  const last = Math.max(-1, ...hit.slice(0, left));
  return heard[Math.max(last + 1, hit[b] - (b - left))].start;
}

const inside = (c: Cue, t: number) => t >= c.start + 0.1 && t <= c.end - 0.1;

/** 在第 at 個字的位置把一句拆成兩句：切在真正開口的時間，附近有切鏡就切在切鏡上 */
export function splitSpoken(c: Cue, at: number, words: Word[] = [], cuts: number[] = []): [Cue, Cue] | null {
  const r = splitCue(c, at);
  if (!r) return null;
  let t = words.length ? spokenAt(c, at, words) : null;
  if (t === null || !inside(c, t)) t = r[1].start;
  const cut = cuts.filter((x) => Math.abs(x - t!) <= SNAP && x - c.start >= SHORTEST && c.end - x >= SHORTEST).sort((x, y) => Math.abs(x - t!) - Math.abs(y - t!))[0];
  const mid = r3(cut ?? t);
  return [
    { ...r[0], end: mid },
    { ...r[1], start: mid },
  ];
}

/** 在播放的這一刻切：那時候講到第幾個字，就從那裡分 */
export function splitPlace(c: Cue, t: number, words: Word[]): number | null {
  const heard = heardAround(c, words);
  const hit = match(letters(c.text), heard);
  if (!heard.length || !trusted(hit)) return null;
  let k = hit.findIndex((j) => j >= 0 && heard[j].start >= t - 0.05);
  if (k <= 0) return null;
  // 前面連著幾個改過的字：照聽到的格數，這一刻之後才講的一起歸到右邊，不要把一個詞切成兩半
  for (let j = hit[k] - 1; k > 1 && hit[k - 1] < 0 && j >= 0 && heard[j].start >= t - 0.05; j--) k--;
  // 第 k 個「字母或字」在原文的哪裡（原文夾著空格、標點）
  let seen = 0;
  const chars = [...c.text];
  for (let i = 0; i < chars.length; i++) {
    if (seen === k && letters(chars[i]).length) return i;
    seen += letters(chars[i]).length;
  }
  return null;
}
