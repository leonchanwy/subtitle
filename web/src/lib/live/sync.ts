// 現場錄音對 1A：企劃的電腦在現場錄的聲音，和剪輯同步好的整場（1A）是同一段話，用聲音找出兩邊差幾秒。
// 做法：兩邊都換成「每 20 毫秒、八個音高區的大小聲變化」，回音、遠近、音量都不太影響；再滑動比對。
// 一段一段比（不是整條比一次），所以中途暫停、攝影機換卡少一段、兩台機器時鐘快慢不同都對得回來。
// 這個檔案不碰畫面也不碰網路，Node 可以直接跑（研究 011 用同一份程式考）。

/** 每秒幾格 */
export const FRAMES = 50;
const BANDS = 8;

export type Features = { frames: number; bands: Float32Array[] };
/** 現場錄音的一段（秒）對到 1A：1A 的時間 = 現場時間 + shift + drift ×（現場時間 − from） */
export type Segment = { from: number; to: number; shift: number; drift: number; score: number };
export type SyncResult = {
  segments: Segment[];
  /** 現場錄音有幾成對得上（0–1） */
  covered: number;
  /** 1A 有幾秒 */
  fullSec: number;
};

// ---------- 傅立葉轉換 ----------

export class Fft {
  readonly n: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  constructor(n: number) {
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  }
  /** 原地轉換；inverse 不除以 n（只比大小，不需要） */
  run(re: Float64Array, im: Float64Array, inverse = false) {
    const { n, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const a = re[i];
        re[i] = re[j];
        re[j] = a;
        const b = im[i];
        im[i] = im[j];
        im[j] = b;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = cos[t];
          const wi = inverse ? sin[t] : -sin[t];
          const p = i + k;
          const q = p + half;
          const xr = re[q] * wr - im[q] * wi;
          const xi = re[q] * wi + im[q] * wr;
          re[q] = re[p] - xr;
          im[q] = im[p] - xi;
          re[p] += xr;
          im[p] += xi;
        }
      }
    }
  }
}

// ---------- 聲音 → 特徵 ----------

/** 16kHz 單聲道 → 每 20 毫秒八個音高區的大小聲變化（減掉前後一秒的平均，再除以附近的起伏） */
export function audioFeatures(pcm: Float32Array, rate = 16000): Features {
  const hop = Math.round(rate / FRAMES);
  const size = 512;
  const frames = Math.max(0, Math.floor((pcm.length - size) / hop) + 1);
  const fft = new Fft(size);
  const win = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const edges = Array.from({ length: BANDS + 1 }, (_, b) => Math.round((200 * Math.pow(5500 / 200, b / BANDS) * size) / rate));
  for (let b = 1; b <= BANDS; b++) edges[b] = Math.max(edges[b], edges[b - 1] + 1);
  const bands = Array.from({ length: BANDS }, () => new Float32Array(frames));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  // 一次轉兩格（一格放實部、一格放虛部），省一半時間
  for (let f = 0; f < frames; f += 2) {
    const two = f + 1 < frames;
    for (let i = 0; i < size; i++) {
      re[i] = (pcm[f * hop + i] || 0) * win[i];
      im[i] = two ? (pcm[(f + 1) * hop + i] || 0) * win[i] : 0;
    }
    fft.run(re, im);
    for (let b = 0; b < BANDS; b++) {
      let e1 = 0;
      let e2 = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) {
        const m = size - k;
        const ar = (re[k] + re[m]) / 2;
        const ai = (im[k] - im[m]) / 2;
        const br = (im[k] + im[m]) / 2;
        const bi = (re[m] - re[k]) / 2;
        e1 += ar * ar + ai * ai;
        e2 += br * br + bi * bi;
      }
      bands[b][f] = Math.log(e1 + 1e-7);
      if (two) bands[b][f + 1] = Math.log(e2 + 1e-7);
    }
  }
  for (const x of bands) whiten(x);
  return { frames, bands };
}

/** 減掉前後半秒的平均（遠近、冷氣聲就不見了），再除以前後五秒的起伏（大聲小聲一樣重要） */
function whiten(x: Float32Array) {
  const n = x.length;
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + x[i];
  const d = new Float32Array(n);
  const near = FRAMES / 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - near);
    const b = Math.min(n, i + near + 1);
    d[i] = x[i] - (sum[b] - sum[a]) / (b - a);
  }
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + d[i] * d[i];
  const far = FRAMES * 5;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - far);
    const b = Math.min(n, i + far + 1);
    const sd = Math.sqrt((sum[b] - sum[a]) / (b - a));
    // 完全沒聲音的地方起伏是 0：給 0，不要放大雜訊
    x[i] = Math.max(-3, Math.min(3, d[i] / Math.max(sd, 0.15)));
  }
}

// ---------- 比對 ----------

/** 現場的 [a, a+len) 放在 1A 的 at 格，像不像（−1 到 1） */
function similarity(live: Features, full: Features, a: number, len: number, at: number): number {
  const from = Math.max(0, -at);
  const to = Math.min(len, full.frames - at, live.frames - a);
  if (to - from < len * 0.6) return 0;
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let b = 0; b < BANDS; b++) {
    const x = live.bands[b];
    const y = full.bands[b];
    for (let i = from; i < to; i++) {
      const p = x[a + i];
      const q = y[at + i];
      xy += p * q;
      xx += p * p;
      yy += q * q;
    }
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : 0;
}

/** 在整條 1A 裡找現場這一大段的位置：回傳最像的位置，和它比第二名突出多少 */
class Finder {
  private readonly fft: Fft;
  private readonly spec: { re: Float64Array; im: Float64Array }[] = [];
  private readonly full: Features;
  constructor(full: Features, chunk: number) {
    this.full = full;
    let n = 1024;
    while (n < full.frames + chunk) n *= 2;
    this.fft = new Fft(n);
    // 兩個音高區一組（一個放實部、一個放虛部），相關加起來剛好是兩組的和
    for (let b = 0; b < BANDS; b += 2) this.spec.push(this.transform(full, b, 0, full.frames));
  }
  private transform(f: Features, b: number, from: number, len: number) {
    const re = new Float64Array(this.fft.n);
    const im = new Float64Array(this.fft.n);
    const x = f.bands[b];
    const y = f.bands[b + 1];
    const end = Math.min(len, f.frames - from);
    for (let i = 0; i < end; i++) {
      re[i] = x[from + i];
      im[i] = y[from + i];
    }
    this.fft.run(re, im);
    return { re, im };
  }
  find(live: Features, from: number, len: number): { at: number; z: number; ratio: number } {
    const n = this.fft.n;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let b = 0; b < BANDS; b += 2) {
      const c = this.transform(live, b, from, len);
      const f = this.spec[b / 2];
      for (let i = 0; i < n; i++) {
        re[i] += f.re[i] * c.re[i] + f.im[i] * c.im[i];
        im[i] += f.im[i] * c.re[i] - f.re[i] * c.im[i];
      }
    }
    this.fft.run(re, im, true);
    // 位置可以是負的（現場比 1A 早開始錄），在尾巴那一頭
    const lo = -Math.floor(len / 2);
    const hi = this.full.frames - Math.floor(len / 2);
    const val = (at: number) => re[at < 0 ? at + n : at];
    let best = lo;
    let sum = 0;
    let sq = 0;
    for (let at = lo; at < hi; at++) {
      const v = val(at);
      if (v > val(best)) best = at;
      sum += v;
      sq += v * v;
    }
    const count = Math.max(1, hi - lo);
    const mean = sum / count;
    const sd = Math.sqrt(Math.max(1e-9, sq / count - mean * mean));
    let second = -Infinity;
    for (let at = lo; at < hi; at++) if (Math.abs(at - best) > FRAMES && val(at) > second) second = val(at);
    return { at: best, z: (val(best) - mean) / sd, ratio: (val(best) - mean) / Math.max(1e-9, second - mean) };
  }
}

const COARSE = 60 * FRAMES;
const FINE = 20 * FRAMES;
const STEP = 5 * FRAMES;
/** 在猜的位置前後多少格裡找 */
const SLACK = FRAMES;
/** 20 秒的一小段要多像才算對上；不同段話之間大約在 0.05 以內 */
const SAME = 0.14;

/** 在 at 附近找最像的位置 */
function refine(live: Features, full: Features, a: number, len: number, at: number, slack: number) {
  let best = { at, r: -1 };
  for (let k = at - slack; k <= at + slack; k++) {
    const r = similarity(live, full, a, len, k);
    if (r > best.r) best = { at: k, r };
  }
  return best;
}

export function syncToFull(live: Features, full: Features, onProgress?: (f: number) => void): SyncResult {
  if (live.frames < 8 * FRAMES || full.frames < 8 * FRAMES) return { segments: [], covered: 0, fullSec: full.frames / FRAMES };
  const coarse = Math.min(COARSE, live.frames);
  const finder = new Finder(full, coarse);
  // 先用一分鐘一段找出「差幾格」的候選；已經有的候選對得上就不用整條再找
  const shifts: number[] = [];
  const near = (s: number) => shifts.some((x) => Math.abs(x - s) <= SLACK);
  for (let a = 0; a < live.frames; a += coarse) {
    const from = Math.max(0, Math.min(a, live.frames - coarse));
    const known = shifts.some((s) => refine(live, full, from, coarse, from + s, SLACK).r >= SAME);
    if (!known) {
      const hit = finder.find(live, from, coarse);
      if (hit.z >= 8 && hit.ratio >= 1.25 && similarity(live, full, from, coarse, hit.at) >= SAME && !near(hit.at - from)) shifts.push(hit.at - from);
    }
    onProgress?.(Math.min(0.7, (0.7 * (a + coarse)) / live.frames));
  }
  if (!shifts.length) return { segments: [], covered: 0, fullSec: full.frames / FRAMES };

  // 再用 20 秒一段、每 5 秒走一步，量準每個地方差幾格
  const len = Math.min(FINE, live.frames);
  type Point = { t: number; shift: number; r: number } | null;
  const points: Point[] = [];
  let last = shifts[0];
  for (let a = 0; a + len <= live.frames; a += STEP) {
    let best = { at: 0, r: -1 };
    for (const s of new Set([last, ...shifts])) {
      const got = refine(live, full, a, len, a + s, SLACK);
      if (got.r > best.r) best = got;
    }
    if (best.r >= SAME) {
      last = best.at - a;
      points.push({ t: (a + len / 2) / FRAMES, shift: last / FRAMES, r: best.r });
    } else points.push(null);
    onProgress?.(0.7 + (0.3 * a) / live.frames);
  }

  // 差幾秒差不多的接成一段；中間聽不清楚的（企劃自己在講話）補起來
  const half = len / 2 / FRAMES;
  const groups: { t: number; shift: number; r: number }[][] = [];
  for (const p of points) {
    if (!p) continue;
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    if (prev && Math.abs(prev.shift - p.shift) <= 0.12 + (p.t - prev.t) * 0.0005) g.push(p);
    else groups.push([p]);
  }
  const solid = groups.filter((g) => g.length >= 2 || (points.length <= 2 && g[0].r >= SAME * 1.3));
  const segments = solid.map((g): Segment => {
    const { a, b } = line(g.map((p) => [p.t, p.shift]));
    const from = Math.max(0, g[0].t - half);
    const to = Math.min(live.frames / FRAMES, g[g.length - 1].t + half);
    return { from, to, shift: a + b * from, drift: b, score: g.reduce((x, p) => x + p.r, 0) / g.length };
  });
  // 兩段中間有斷點時，前一段的尾巴和後一段的頭會重疊：切在兩邊最後一次、第一次對上的中間
  for (let i = 1; i < segments.length; i++) {
    const p = segments[i - 1];
    const s = segments[i];
    if (p.to > s.from) {
      const cut = breakpoint(live, full, p, s);
      p.to = cut;
      s.shift += s.drift * (cut - s.from);
      s.from = cut;
    }
  }
  for (const s of segments) trim(live, full, s);
  const covered = segments.reduce((x, s) => x + Math.max(0, s.to - s.from), 0) / (live.frames / FRAMES);
  onProgress?.(1);
  return { segments: segments.filter((s) => s.to - s.from > 1), covered: Math.min(1, covered), fullSec: full.frames / FRAMES };
}

/** 現場第 i 格照這一段的差距放到 1A，像不像（越大越像，沒關係的話平均是 0） */
function gain(live: Features, full: Features, g: Segment, i: number): number {
  const k = Math.round(i + (g.shift + g.drift * (i / FRAMES - g.from)) * FRAMES);
  if (k < 0 || k >= full.frames || i < 0 || i >= live.frames) return 0;
  let v = 0;
  for (let b = 0; b < BANDS; b++) v += live.bands[b][i] * full.bands[b][k];
  return v;
}

/** 量的時候一次看 20 秒，所以一段的頭尾會多出幾秒其實沒對上的：從外面往裡面修到真的開始像的地方 */
function trim(live: Features, full: Features, s: Segment) {
  const a = Math.round(s.from * FRAMES);
  const z = Math.round(s.to * FRAMES);
  const edge = Math.min(FINE, (z - a) >> 1);
  let mean = 0;
  for (let i = a; i < z; i++) mean += gain(live, full, s, i);
  const bar = mean / Math.max(1, z - a) / 2;
  // 從 start 開始走 edge 格，累加「像不像減門檻」最低的地方，就是還沒對上的部分結束的地方
  const skip = (start: number, dir: 1 | -1) => {
    let sum = 0;
    let low = 0;
    let at = 0;
    for (let i = 0; i < edge; i++) {
      sum += gain(live, full, s, start + dir * i) - bar;
      if (sum < low) {
        low = sum;
        at = i + 1;
      }
    }
    return at / FRAMES;
  };
  const head = skip(a, 1);
  const tail = skip(z - 1, -1);
  s.shift += s.drift * head;
  s.from += head;
  s.to -= tail;
}

/** 兩段重疊的地方，在哪一秒換過去總分最高 */
function breakpoint(live: Features, full: Features, p: Segment, s: Segment): number {
  const from = Math.round(s.from * FRAMES);
  const to = Math.round(p.to * FRAMES);
  let sum = 0;
  let best = 0;
  let cut = from;
  for (let i = from; i < to; i++) {
    sum += gain(live, full, p, i) - gain(live, full, s, i);
    if (sum > best) {
      best = sum;
      cut = i + 1;
    }
  }
  return cut / FRAMES;
}

/** 直線：時鐘快慢不同，差幾秒會慢慢變。點太少或太短就當作不變；離群的先拿掉 */
function line(points: number[][]): { a: number; b: number } {
  const med = (v: number[]) => [...v].sort((x, y) => x - y)[v.length >> 1];
  const span = points[points.length - 1][0] - points[0][0];
  const mid = med(points.map((p) => p[1]));
  if (points.length < 12 || span < 180) return { a: mid, b: 0 };
  // Theil–Sen：前半和後半配對的斜率取中位數，不怕少數量錯的點
  const h = points.length >> 1;
  const b = med(points.slice(0, h).map((p, i) => (points[i + points.length - h][1] - p[1]) / (points[i + points.length - h][0] - p[0])));
  const slope = Math.max(-0.0005, Math.min(0.0005, b));
  return { a: med(points.map((p) => p[1] - slope * p[0])), b: slope };
}

/** 現場錄音的某一秒，在 1A 的哪一秒。1A 沒有這段（攝影機沒在錄、開拍前）就是 null */
export function toFull(t: number, r: SyncResult): number | null {
  const at = (s: Segment) => t + s.shift + s.drift * (t - s.from);
  const inside = r.segments.find((s) => t >= s.from && t <= s.to);
  if (inside) return Math.min(r.fullSec, Math.max(0, at(inside)));
  const first = r.segments[0];
  const last = r.segments[r.segments.length - 1];
  if (!first) return null;
  // 最前面和最後面常常沒人講話，量不到：只要還在 1A 裡面就照最近的一段算
  if (t < first.from) return first.from - t <= 30 && at(first) >= 0 ? at(first) : null;
  if (t > last.to) return t - last.to <= 30 && at(last) <= r.fullSec ? at(last) : null;
  // 中間的斷點（攝影機沒在錄）：只容忍幾秒
  const close = r.segments
    .map((s) => ({ s, d: t < s.from ? s.from - t : t - s.to }))
    .sort((x, y) => x.d - y.d)[0];
  return close.d <= 3 ? at(close.s) : null;
}
