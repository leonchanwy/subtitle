// 認笑聲的模型（YAMNet）吃的音高圖：25 毫秒一窗、每 10 毫秒一格、64 個音高區（125 到 7500 Hz），取對數。
// 算法和 Google 原版的模型檔裡那一段一樣，測試拿原版的數字逐格比，不要改。
import { Fft } from "../live/sync";

const RATE = 16000;
const FRAME = 400;
const HOP = 160;
const SIZE = 512;
export const BINS = 64;
/** 一次給模型 96 格（約一秒），每次走 50 格（半秒） */
export const PATCH = 96;
export const STEP = 50;

const mel = (f: number) => 1127 * Math.log(1 + f / 700);
const filters = (() => {
  const lo = mel(125);
  const step = (mel(7500) - lo) / (BINS + 1);
  return Array.from({ length: BINS }, (_, b) => {
    const left = lo + b * step;
    const right = left + 2 * step;
    let from = -1;
    const w: number[] = [];
    for (let i = 1; i <= SIZE / 2; i++) {
      const v = Math.min((mel((i * RATE) / SIZE) - left) / step, (right - mel((i * RATE) / SIZE)) / step);
      if (v <= 0) {
        if (from >= 0) break;
        continue;
      }
      if (from < 0) from = i;
      w.push(v);
    }
    return { from: Math.max(0, from), w };
  });
})();
const hann = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));

export const frameCount = (samples: number) => Math.max(0, Math.floor((samples - FRAME) / HOP) + 1);

/** 整條調到一樣大聲：沒混過音的 1A 通常比成片小聲，考過（研究 013）小聲一點反而準 */
export function levelGain(pcm: Float32Array): number {
  let e = 0;
  for (let i = 0; i < pcm.length; i++) e += pcm[i] * pcm[i];
  const rms = Math.sqrt(e / Math.max(1, pcm.length));
  return rms > 0 ? Math.min(16, Math.max(1 / 16, 0.028 / rms)) : 1;
}

/** 從第 from 格開始算 count 格，寫進 out */
export function logMel(pcm: Float32Array, gain: number, from: number, count: number): Float32Array {
  const out = new Float32Array(count * BINS);
  const fft = new Fft(SIZE);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const mag = new Float64Array(SIZE / 2 + 1);
  for (let f = 0; f < count; f++) {
    const start = (from + f) * HOP;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = pcm[start + i] * gain * hann[i];
    fft.run(re, im);
    for (let k = 0; k < mag.length; k++) mag[k] = Math.hypot(re[k], im[k]);
    for (let b = 0; b < BINS; b++) {
      const { from: a, w } = filters[b];
      let e = 0;
      for (let k = 0; k < w.length; k++) e += w[k] * mag[a + k];
      out[f * BINS + b] = Math.log(e + 0.001);
    }
  }
  return out;
}
