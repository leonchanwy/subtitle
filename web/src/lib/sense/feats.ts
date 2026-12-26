// SenseVoice 吃的聲音特徵：和 kaldi 的 fbank 一樣（80 個音高區、每 10 毫秒一格），七格疊一格、每次走六格。
// 數字要和訓練時一模一樣，差一點點就會聽錯很多字，所以測試拿原版工具的結果逐格比。
import { Fft } from "../live/sync";

const RATE = 16000;
const FRAME = 400;
const HOP = 160;
const SIZE = 512;
const BINS = 80;
const STACK = 7;
const STEP = 6;

const mel = (f: number) => 1127 * Math.log(1 + f / 700);

/** 每個音高區：從哪一格頻率開始、各佔多少 */
const filters = (() => {
  const lo = mel(20);
  const step = (mel(RATE / 2) - lo) / (BINS + 1);
  return Array.from({ length: BINS }, (_, b) => {
    const left = lo + b * step;
    const center = left + step;
    const right = center + step;
    let from = -1;
    const w: number[] = [];
    for (let i = 0; i < SIZE / 2; i++) {
      const m = mel((i * RATE) / SIZE);
      if (m <= left || m >= right) continue;
      if (from < 0) from = i;
      w.push(m <= center ? (m - left) / (center - left) : (right - m) / (right - center));
    }
    return { from, w };
  });
})();
const hamming = Float64Array.from({ length: FRAME }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));

export type Cmvn = { negMean: number[]; invStd: number[] };

/** 16kHz 單聲道（−1 到 1）→ 模型的輸入。太短回 null */
export function senseFeatures(pcm: Float32Array, { negMean, invStd }: Cmvn): { data: Float32Array; frames: number } | null {
  if (pcm.length < FRAME) return null;
  const n = Math.floor((pcm.length - FRAME) / HOP) + 1;
  const fb = new Float32Array(n * BINS);
  const fft = new Fft(SIZE);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const x = new Float64Array(FRAME);
  for (let f = 0; f < n; f++) {
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += x[i] = pcm[f * HOP + i] * 32768;
    mean /= FRAME;
    for (let i = 0; i < FRAME; i++) x[i] -= mean;
    for (let i = FRAME - 1; i > 0; i--) x[i] -= 0.97 * x[i - 1];
    x[0] -= 0.97 * x[0];
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = x[i] * hamming[i];
    fft.run(re, im);
    for (let b = 0; b < BINS; b++) {
      const { from, w } = filters[b];
      let e = 0;
      for (let k = 0; k < w.length; k++) e += w[k] * (re[from + k] * re[from + k] + im[from + k] * im[from + k]);
      fb[f * BINS + b] = Math.log(Math.max(e, 1.1920929e-7));
    }
  }
  // 疊七格：前面用第一格補三格，後面用最後一格補
  const frames = Math.ceil(n / STEP);
  const dim = BINS * STACK;
  const data = new Float32Array(frames * dim);
  for (let t = 0; t < frames; t++)
    for (let s = 0; s < STACK; s++) {
      const src = Math.min(n - 1, Math.max(0, t * STEP + s - (STACK - 1) / 2)) * BINS;
      for (let b = 0; b < BINS; b++) {
        const d = s * BINS + b;
        data[t * dim + d] = (fb[src + b] + negMean[d]) * invStd[d];
      }
    }
  return { data, frames };
}

/** 模型每一格輸出兩萬五千個字的分數 → 字和時間（秒，從這一段開頭算）。前四格是語言、情緒之類的標記，不要 */
export type Token = { text: string; at: number };
const FRAME_SEC = 0.06;
export function greedy(logits: Float32Array, frames: number, tokens: string[]): Token[] {
  const vocab = tokens.length;
  const out: Token[] = [];
  let prev = -1;
  for (let t = 0; t < frames; t++) {
    let best = 0;
    let top = -Infinity;
    for (let k = t * vocab, end = k + vocab, i = 0; k < end; k++, i++) if (logits[k] > top) [top, best] = [logits[k], i];
    if (best !== 0 && best !== prev && t >= 4) out.push({ text: tokens[best], at: (t - 4) * FRAME_SEC });
    prev = best;
  }
  return out;
}

/** 第一格是它認出來的語言：zh、en、yue、ja、ko；沒人講話是 nospeech */
export function langOf(logits: Float32Array, tokens: string[]): string {
  let best = 0;
  for (let i = 1; i < tokens.length; i++) if (logits[i] > logits[best]) best = i;
  return /^<\|(\w+)\|>$/.exec(tokens[best])?.[1] ?? "";
}

/** 一個字（英文一個詞）一格、有頭有尾：校對頁切句、和另一家比對都要。一格最長算 0.6 秒，後面是停頓 */
export function wordsOf(tokens: Token[], offset: number, until: number): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  tokens.forEach((t, i) => {
    const raw = t.text.replace(/<\|[^|]*\|>/g, "");
    const text = raw.replace(/▁/g, " ");
    if (!text.trim()) return;
    const start = offset + t.at;
    const next = tokens[i + 1];
    const end = Math.max(start, Math.min(start + 0.6, next ? offset + next.at : until));
    const last = out[out.length - 1];
    // 英文一個詞會拆成好幾塊（par＋k），開頭的那塊才有「▁」
    if (last && /^[a-z'’]/i.test(raw) && /[a-z'’]$/i.test(last.text)) Object.assign(last, { text: last.text + text, end });
    else out.push({ text, start, end });
  });
  return out;
}
/** 詞塊接成句子：▁ 是空格 */
export const joinTokens = (t: Token[]) =>
  t
    .map((x) => x.text)
    .join("")
    .replace(/▁/g, " ")
    .replace(/<\|[^|]*\|>/g, "")
    .replace(/\s+/g, " ")
    .trim();
