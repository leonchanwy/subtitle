// 整支影片的鏡頭切換表：影片一選好就在背景（Web Worker）解碼每一格畫面，縮成很小的亮度格子，
// 找出切鏡頭的時間。之後「對齊鏡頭」只要查表，不用再播影片。
// 這個檔案前半是純函式（可以在測試裡跑），後半是管理 worker 的控制器。

import { snapToCuts, type CueLike } from "./shotcut";

/** 演算法改了就加一，舊的切點表會重算 */
export const CUT_TABLE_VERSION = 1;

/** 縮圖格子的大小：32×18 的亮度 */
export const GRID_W = 32;
export const GRID_H = 18;

export type Range = [number, number];

export type CutTable = {
  /** 檔名＋大小＋修改時間 */
  fileKey: string;
  duration: number;
  /** 切鏡頭的時間（新鏡頭第一格），由小到大 */
  cuts: number[];
  /** 從 0 開始連續分析完的位置（秒） */
  scannedUntil: number;
  /** 已經分析過的範圍（多個 worker 分段掃，不一定從頭連續） */
  scanned: Range[];
  version: number;
};

export function fileKey(f: { name: string; size: number; lastModified?: number }): string {
  return `${f.name}|${f.size}|${f.lastModified ?? 0}`;
}

export const isVideoFile = (f: { name: string; type: string }) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|mxf|avi)$/i.test(f.name);

// ───────────── 一格畫面的指紋 ─────────────

export type Frame = {
  t: number;
  /** GRID_W×GRID_H 的亮度，0–1 */
  g: Float32Array;
  /** 16 格的亮度分布，加起來是 1 */
  h: Float32Array;
  /** 平均亮度 */
  mean: number;
};

export function makeFrame(t: number, g: Float32Array): Frame {
  const h = new Float32Array(16);
  let sum = 0;
  // 柔性分格：落在兩格之間的值分給兩格，畫面只是稍微變亮變暗時分布不會突然跳
  const w = 1 / g.length;
  for (let i = 0; i < g.length; i++) {
    const v = g[i];
    sum += v;
    const x = Math.min(15, Math.max(0, v * 16 - 0.5));
    const k = Math.floor(x);
    const f = x - k;
    h[k] += w * (1 - f);
    if (k < 15) h[k + 1] += w * f;
  }
  return { t, g, h, mean: sum / g.length };
}

/**
 * 從影像的亮度平面（Y）算出縮小的格子。每格只取樣部分像素（間隔 step），夠用又快。
 * bits 是每個取樣的位元數（8 或 10、12；10 位元以上每個取樣佔 2 bytes，little endian）。
 * 亮度用「有限範圍」（16–235）換成 0–1。
 */
export function gridFromLuma(
  buf: Uint8Array,
  plane: { offset: number; stride: number },
  width: number,
  height: number,
  bits = 8,
  gw = GRID_W,
  gh = GRID_H,
): Float32Array {
  const out = new Float32Array(gw * gh);
  const wide = bits > 8;
  const scale = 1 << (bits - 8);
  const lo = 16 * scale;
  const span = 219 * scale;
  const step = Math.max(1, Math.floor(Math.min(width / gw, height / gh) / 6));
  const view = wide ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : null;
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * height) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += step) {
        const row = plane.offset + y * plane.stride;
        if (view) for (let x = x0; x < x1; x += step) (sum += view.getUint16(row + x * 2, true)), n++;
        else for (let x = x0; x < x1; x += step) (sum += buf[row + x]), n++;
      }
      out[gy * gw + gx] = Math.min(1, Math.max(0, (sum / Math.max(1, n) - lo) / span));
    }
  }
  return out;
}

/** RGBA／BGRA（硬體解碼有時給這種格式）：算出亮度格子 */
export function gridFromRgba(
  buf: Uint8Array,
  plane: { offset: number; stride: number },
  width: number,
  height: number,
  order: "rgba" | "bgra",
  gw = GRID_W,
  gh = GRID_H,
): Float32Array {
  const out = new Float32Array(gw * gh);
  const [ri, bi] = order === "rgba" ? [0, 2] : [2, 0];
  const step = Math.max(1, Math.floor(Math.min(width / gw, height / gh) / 6));
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * height) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += step) {
        const row = plane.offset + y * plane.stride;
        for (let x = x0; x < x1; x += step) {
          const p = row + x * 4;
          sum += 0.299 * buf[p + ri] + 0.587 * buf[p + 1] + 0.114 * buf[p + bi];
          n++;
        }
      }
      out[gy * gw + gx] = sum / Math.max(1, n) / 255;
    }
  }
  return out;
}

/** 兩格畫面差多少（0 = 一樣）。和 shotcut.ts 原本的算法相同：亮度格子差一半、亮度分布差一半。 */
export function frameDiff(a: Frame, b: Frame): number {
  let g = 0;
  for (let i = 0; i < a.g.length; i++) g += Math.abs(a.g[i] - b.g[i]);
  let h = 0;
  for (let i = 0; i < 16; i++) h += Math.abs(a.h[i] - b.h[i]);
  return 0.5 * (g / a.g.length) * 4 + 0.5 * (h / 2);
}

// ───────────── 從一串畫面找出切鏡頭 ─────────────

export type FindOpts = {
  /** 硬切：分數至少要這麼高 */
  minScore?: number;
  /** 硬切：要比前後半秒的中位數高這麼多倍 */
  ratio?: number;
  /** 兩個切點至少隔多久（秒），太近的留分數高的 */
  minGap?: number;
  /** 溶接（交叉淡化）：前後各看多久（秒） */
  fadeSpan?: number;
};

/** 找切點需要前後多少秒的畫面當參考 */
export const CONTEXT_SEC = 1.5;

function lowerBound(frames: Frame[], t: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (frames[m].t < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * 後一格是不是只是前一格整體變亮或變暗（淡入淡出、曝光改變），不是換了畫面。
 * 把亮度依平均值等比例調整後再比，差很少就是。很暗的畫面比不出來，回傳 false。
 */
export function onlyBrightnessChanged(a: Frame, b: Frame): boolean {
  if (a.mean < 0.05 || b.mean < 0.05) return false;
  const r = b.mean / a.mean;
  let d = 0;
  for (let i = 0; i < a.g.length; i++) d += Math.abs(b.g[i] - a.g[i] * r);
  return d / a.g.length < 0.025;
}

/** 很暗、很平的畫面（黑畫面） */
const isBlack = (f: Frame) => f.mean < 0.035 && f.h[0] > 0.9;

/**
 * 從依時間排好的畫面找出切鏡頭，只回傳 from ≤ t < to 的切點；範圍外的畫面只當參考。
 * 四種情況：
 * 1. 硬切：相鄰兩格差很多，而且比附近半秒的差異高很多（避免把快速移動當成切鏡頭）。
 * 2. 閃光：連續幾格突然變很亮（或很暗）再恢復。前後是同一個畫面（拍到閃光燈）就不算切鏡頭；
 *    前後不同（閃白轉場）就算一個切點，放在新鏡頭出現的那一格。
 * 3. 黑畫面：淡出到黑、淡入，黑畫面開始和結束的那一格各算一個切點。
 * 4. 溶接：前後各 fadeSpan 秒的畫面差很多，但這段之前和之後的畫面都很穩定。切點放在中間。
 */
export function findCuts(frames: Frame[], from: number, to: number, opts: FindOpts = {}): number[] {
  const minScore = opts.minScore ?? 0.18;
  const ratio = opts.ratio ?? 3;
  const minGap = opts.minGap ?? 0.12;
  const span = opts.fadeSpan ?? 0.6;
  const n = frames.length;
  if (n < 2) return [];
  const s = new Float32Array(n);
  for (let i = 1; i < n; i++) s[i] = frameDiff(frames[i - 1], frames[i]);
  const ts = frames.map((f) => f.t);
  const inRange = (i: number) => frames[i].t >= from && frames[i].t < to;

  type Cand = { i: number; score: number; kind: "hard" | "black" | "fade" };
  // 先找出分數夠高、又比附近半秒高很多的格子
  const raw: number[] = [];
  for (let i = 1; i < n; i++) {
    if (s[i] < minScore || onlyBrightnessChanged(frames[i - 1], frames[i])) continue;
    const t = ts[i];
    const a = lowerBound(frames, t - 0.5);
    const b = lowerBound(frames, t + 0.5 + 1e-9);
    const near: number[] = [];
    for (let j = Math.max(1, a); j < b; j++) if (j !== i) near.push(s[j]);
    if (s[i] < median(near) * ratio + 0.02) continue;
    raw.push(i);
  }

  // 閃光：兩個高分相隔 0.4 秒以內，中間的畫面比兩邊亮很多（或暗很多）
  const drop = new Set<number>();
  for (let k = 0; k + 1 < raw.length; k++) {
    const i = raw[k];
    const j = raw[k + 1];
    if (ts[j] - ts[i] > 0.4) continue;
    let mid = 0;
    for (let x = i; x < j; x++) mid += frames[x].mean;
    mid /= j - i;
    const before = frames[i - 1].mean;
    const after = frames[j].mean;
    const flash = (mid - before > 0.2 && mid - after > 0.2) || (before - mid > 0.2 && after - mid > 0.2);
    if (!flash) continue;
    drop.add(i);
    if (frameDiff(frames[i - 1], frames[j]) < minScore) drop.add(j); // 同一個畫面：拍到閃光，不是切鏡頭
  }

  // 前後幾格裡最高的才算（同分取前面那格）
  const hard: number[] = [];
  const kept0 = raw.filter((i) => !drop.has(i));
  for (const i of kept0) {
    const t = ts[i];
    const near = kept0.filter((j) => j !== i && Math.abs(ts[j] - t) <= 0.12 + 1e-9);
    if (near.some((j) => s[j] > s[i] || (s[j] === s[i] && j < i))) continue;
    hard.push(i);
  }
  const cands: Cand[] = hard.map((i) => ({ i, score: s[i], kind: "hard" }));

  // 黑畫面的開始和結束
  for (let i = 1; i < n; i++) {
    const b0 = isBlack(frames[i - 1]);
    const b1 = isBlack(frames[i]);
    if (b0 !== b1) cands.push({ i, score: 0.5, kind: "black" });
  }

  // 溶接
  const at = (t: number) => {
    const k = lowerBound(frames, t);
    if (k >= n) return null;
    if (k > 0 && Math.abs(frames[k - 1].t - t) < Math.abs(frames[k].t - t)) return k - 1;
    return k;
  };
  const g = new Float32Array(n);
  const okFade = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = ts[i];
    if (t - 2 * span < ts[0] - 0.05 || t + 2 * span > ts[n - 1] + 0.05) continue;
    const p = at(t - span);
    const q = at(t + span);
    const pp = at(t - 2 * span);
    const qq = at(t + 2 * span);
    if (p === null || q === null || pp === null || qq === null) continue;
    g[i] = frameDiff(frames[p], frames[q]);
    const stable = Math.max(frameDiff(frames[pp], frames[p]), frameDiff(frames[q], frames[qq]));
    let maxStep = 0;
    for (let x = p + 1; x <= q; x++) maxStep = Math.max(maxStep, s[x]);
    if (g[i] >= 0.2 && g[i] >= stable * 2.5 + 0.02 && maxStep < minScore) okFade[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    if (!okFade[i]) continue;
    const a = lowerBound(frames, ts[i] - span);
    const b = lowerBound(frames, ts[i] + span + 1e-9);
    let best = true;
    for (let j = a; j < b; j++) if (j !== i && (g[j] > g[i] || (g[j] === g[i] && j < i))) best = false;
    if (!best) continue;
    // 附近已經有硬切，或是淡出淡入到黑畫面（黑畫面那邊會算），就不再算溶接
    if (cands.some((c) => Math.abs(ts[c.i] - ts[i]) <= (c.kind === "black" ? 2 * span : span))) continue;
    cands.push({ i, score: g[i], kind: "fade" });
  }

  // 太近的切點：留分數高的
  cands.sort((x, y) => x.i - y.i);
  const kept: Cand[] = [];
  for (const c of cands) {
    const last = kept[kept.length - 1];
    if (last && ts[c.i] - ts[last.i] < minGap) {
      if (c.score > last.score) kept[kept.length - 1] = c;
      continue;
    }
    kept.push(c);
  }
  return kept.filter((c) => inRange(c.i)).map((c) => Math.round(ts[c.i] * 1000) / 1000);
}

/**
 * 邊收畫面邊找切點（worker 裡用）。只留最近幾秒的畫面在記憶體。
 * 從 start 開始報切點；start 之前的畫面只當參考。
 */
export class CutFinder {
  private buf: Frame[] = [];
  private done: number;
  private readonly chunk: number;
  private readonly opts: FindOpts;
  constructor(start: number, chunk = 4, opts: FindOpts = {}) {
    this.chunk = chunk;
    this.opts = opts;
    this.done = start;
  }
  /** 已經確定（不會再變）的位置 */
  get doneUntil(): number {
    return this.done;
  }
  /** 放進一格畫面，回傳這次確定的新切點 */
  push(f: Frame): number[] {
    this.buf.push(f);
    if (f.t < this.done + this.chunk + CONTEXT_SEC) return [];
    const to = f.t - CONTEXT_SEC;
    return this.run(to);
  }
  /** 收完了：到 end 為止的切點全部確定（end 省略 = 全部） */
  flush(end = Infinity): number[] {
    const last = this.buf[this.buf.length - 1];
    const out = this.run(end);
    if (end === Infinity && last) this.done = Math.max(this.done, last.t);
    return out;
  }
  private run(to: number): number[] {
    if (to <= this.done) return [];
    const cuts = findCuts(this.buf, this.done, to, this.opts);
    this.done = Math.min(to, this.buf.length ? Math.max(this.done, to) : to);
    const keepFrom = lowerBound(this.buf, this.done - CONTEXT_SEC - 0.1);
    if (keepFrom > 0) this.buf = this.buf.slice(keepFrom);
    return cuts;
  }
}

// ───────────── 範圍的計算 ─────────────

/** 把範圍排好、重疊或相接的合併 */
export function mergeRanges(rs: Range[]): Range[] {
  const s = rs.filter((r) => r[1] > r[0]).map((r) => [r[0], r[1]] as Range).sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

/** 0 到 duration 之間，還沒分析的範圍 */
export function missingRanges(scanned: Range[], duration: number): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const [a, b] of mergeRanges(scanned)) {
    if (a > at + 0.05) out.push([at, Math.min(a, duration)]);
    at = Math.max(at, b);
  }
  if (duration - at > 0.05) out.push([at, duration]);
  return out;
}

/** 把要分析的範圍分給 n 個 worker：每段差不多長，太短（不到 minLen 秒）就不再切 */
export function splitRanges(rs: Range[], n: number, minLen = 60): Range[] {
  const total = rs.reduce((s, r) => s + r[1] - r[0], 0);
  const parts = Math.max(1, Math.min(n, Math.floor(total / minLen) || 1));
  const target = total / parts;
  const out: Range[] = [];
  for (const [a, b] of rs) {
    const k = Math.max(1, Math.round((b - a) / target));
    for (let i = 0; i < k; i++) out.push([a + ((b - a) * i) / k, i === k - 1 ? b : a + ((b - a) * (i + 1)) / k]);
  }
  return out;
}

/** [a, b] 是否整段都在已分析的範圍裡 */
export function covers(scanned: Range[], a: number, b: number): boolean {
  return mergeRanges(scanned).some((r) => r[0] <= a + 1e-6 && r[1] >= b - 1e-6);
}

export function scannedSeconds(scanned: Range[]): number {
  return mergeRanges(scanned).reduce((s, r) => s + r[1] - r[0], 0);
}

/** 從 0 開始連續分析完的位置 */
export function prefixUntil(scanned: Range[]): number {
  const m = mergeRanges(scanned);
  return m.length && m[0][0] <= 0.05 ? m[0][1] : 0;
}

export function isComplete(t: CutTable): boolean {
  return t.version === CUT_TABLE_VERSION && t.duration > 0 && missingRanges(t.scanned, t.duration).length === 0;
}

/** 合併切點：排好，0.1 秒內的視為同一個 */
export function mergeCuts(...lists: number[][]): number[] {
  const all = lists.flat().sort((a, b) => a - b);
  const out: number[] = [];
  for (const c of all) if (!out.length || c - out[out.length - 1] > 0.1) out.push(c);
  return out;
}

/** 依電腦的核心數決定幾個 worker：核心少或用電池時只用 1 個；最多 4 個，留一個核心給頁面 */
export function chooseWorkers(cores: number | undefined, onBattery = false): number {
  const c = cores ?? 2;
  if (onBattery || c <= 2) return 1;
  return Math.min(4, c - 1);
}

/** 估算剩下幾秒；剛開始還不準時回傳 null */
export function estimateEta(doneSec: number, totalSec: number, elapsedSec: number): number | null {
  if (elapsedSec < 3 || doneSec <= 0) return null;
  return Math.max(0, ((totalSec - doneSec) / doneSec) * elapsedSec);
}

/** 「約還要 N 分鐘」 */
export function etaText(sec: number | null): string {
  if (sec === null) return "正在估算剩下的時間";
  if (sec < 60) return "不到 1 分鐘";
  return `約還要 ${Math.ceil(sec / 60)} 分鐘`;
}

// ───────────── 查表對齊 ─────────────

export type SnapResult<T> = { cues: T[]; moved: number; changed: number; outside: number };

/**
 * 用切點表把字幕的斷點貼到附近的切鏡頭。
 * 只動「前後 maxMove 秒都已經分析過」的斷點（還沒分析的地方可能有更近的切點）。
 */
export function snapWithTable<T extends CueLike>(cues: T[], table: Pick<CutTable, "cuts" | "scanned">, o: { maxMove: number; minDuration: number }): SnapResult<T> {
  const margin = o.maxMove + 0.05;
  let outside = 0;
  const seen = new Set<number>();
  const canMove = (t: number) => {
    const ok = covers(table.scanned, Math.max(0, t - margin), t + margin);
    if (!ok && !seen.has(t)) (seen.add(t), outside++);
    return ok;
  };
  const r = snapToCuts(cues, table.cuts, { ...o, canMove });
  let changed = 0;
  for (let i = 0; i < cues.length; i++) if (Math.abs(r.cues[i].start - cues[i].start) > 0.0005 || Math.abs(r.cues[i].end - cues[i].end) > 0.0005) changed++;
  return { cues: r.cues, moved: r.moved, changed, outside };
}

/** 自動對齊要等到字幕涵蓋的範圍都分析過 */
export function readyFor(table: Pick<CutTable, "scanned" | "duration"> | null, cues: CueLike[], maxMove: number): boolean {
  if (!table || !cues.length) return false;
  const end = Math.min(table.duration || Infinity, cues[cues.length - 1].end + maxMove + 0.05);
  return covers(table.scanned, 0, end);
}

// ───────────── 控制器：管理 worker ─────────────

export type ScanStatus = "idle" | "probing" | "scanning" | "paused" | "done" | "failed" | "skipped";

export type ScanState = {
  status: ScanStatus;
  /** 0–1 */
  progress: number;
  etaSec: number | null;
  table: CutTable | null;
  /** 失敗或略過的原因（一行） */
  note?: string;
};

export type ScanCache = {
  load: (key: string) => CutTable | null;
  save: (t: CutTable) => void;
};

/** worker 回傳的訊息 */
export type WorkerOut =
  | { type: "meta"; duration: number; codec: string | null }
  | { type: "progress"; seg: number; doneUntil: number; cuts: number[] }
  | { type: "segdone"; seg: number; cuts: number[] }
  | { type: "error"; code: "no-video" | "cannot-decode" | "read" | "other"; message: string };

/** 給 worker 的訊息 */
export type WorkerIn =
  | { type: "probe"; file: Blob }
  | { type: "scan"; file: Blob; segs: { seg: number; start: number; end: number; last: boolean }[] }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "throttle"; on: boolean };

type Seg = { start: number; end: number; done: number; finished: boolean };

type CutScannerOpts = {
  onState: (s: ScanState) => void;
  cache: ScanCache;
  workers?: number;
  makeWorker?: () => Worker;
};

export class CutScanner {
  private workers: Worker[] = [];
  private segs: Seg[] = [];
  private cuts: number[] = [];
  private base: Range[] = [];
  private duration = 0;
  private startedAt = 0;
  private baseSec = 0;
  private lastSave = 0;
  private state: ScanState = { status: "idle", progress: 0, etaSec: null, table: null };
  private cancelled = false;
  private paused = false;
  private hidden = false;
  private readonly file: File;
  private readonly opts: CutScannerOpts;

  constructor(file: File, opts: CutScannerOpts) {
    this.file = file;
    this.opts = opts;
  }

  private emit(p: Partial<ScanState>) {
    this.state = { ...this.state, ...p };
    if (!this.cancelled) this.opts.onState(this.state);
  }

  private spawn(): Worker {
    const w = this.opts.makeWorker ? this.opts.makeWorker() : new Worker(new URL("../workers/cutscan.worker.ts", import.meta.url), { type: "module" });
    this.workers.push(w);
    if (this.hidden) w.postMessage({ type: "throttle", on: true } satisfies WorkerIn);
    return w;
  }

  private table(): CutTable {
    const scanned = mergeRanges([...this.base, ...this.segs.map((s) => [s.start, s.done] as Range)]);
    return { fileKey: fileKey(this.file), duration: this.duration, cuts: this.cuts, scanned, scannedUntil: prefixUntil(scanned), version: CUT_TABLE_VERSION };
  }

  async start() {
    if (!isVideoFile(this.file)) {
      this.emit({ status: "skipped", note: "這是音檔，沒有畫面可以分析鏡頭。" });
      return;
    }
    const key = fileKey(this.file);
    const cached = this.opts.cache.load(key);
    if (cached && cached.version === CUT_TABLE_VERSION && isComplete(cached)) {
      this.emit({ status: "done", progress: 1, etaSec: 0, table: cached });
      return;
    }
    this.emit({ status: "probing", progress: 0 });
    const first = this.spawn();
    let meta: { duration: number };
    try {
      meta = await new Promise((resolve, reject) => {
        first.onmessage = (e: MessageEvent<WorkerOut>) => {
          if (e.data.type === "meta") resolve(e.data);
          else if (e.data.type === "error") reject(e.data);
        };
        first.onerror = (e) => reject({ code: "other", message: e.message || "背景分析沒辦法啟動。" });
        first.postMessage({ type: "probe", file: this.file } satisfies WorkerIn);
      });
    } catch (e) {
      this.fail(e as { code?: string; message?: string });
      return;
    }
    if (this.cancelled) return;
    this.duration = meta.duration;
    const usable = cached && cached.version === CUT_TABLE_VERSION && Math.abs(cached.duration - meta.duration) < 0.5 ? cached : null;
    this.base = usable ? mergeRanges(usable.scanned) : [];
    this.cuts = usable ? usable.cuts.slice() : [];
    this.baseSec = scannedSeconds(this.base);
    const todo = missingRanges(this.base, this.duration);
    const n = Math.max(1, this.opts.workers ?? 1);
    const parts = splitRanges(todo, n);
    this.segs = parts.map(([a, b]) => ({ start: a, end: b, done: a, finished: false }));
    this.startedAt = performance.now();
    this.emit({ status: this.paused ? "paused" : "scanning", table: this.table(), progress: this.baseSec / this.duration });
    if (!parts.length) return this.finish();
    // 分段：段數比 worker 多時，每個 worker 依序做好幾段
    const per: number[][] = Array.from({ length: Math.min(n, parts.length) }, () => []);
    parts.forEach((_, i) => per[i % per.length].push(i));
    per.forEach((idxs, k) => {
      const w = k === 0 ? first : this.spawn();
      w.onmessage = (e: MessageEvent<WorkerOut>) => this.onMessage(e.data);
      w.onerror = (e) => this.fail({ code: "other", message: e.message });
      if (this.paused) w.postMessage({ type: "pause" } satisfies WorkerIn);
      w.postMessage({
        type: "scan",
        file: this.file,
        segs: idxs.map((i) => ({ seg: i, start: parts[i][0], end: parts[i][1], last: parts[i][1] >= this.duration - 0.05 })),
      } satisfies WorkerIn);
    });
  }

  private onMessage(m: WorkerOut) {
    if (this.cancelled) return;
    if (m.type === "error") return this.fail(m);
    if (m.type === "progress" || m.type === "segdone") {
      const s = this.segs[m.seg];
      if (!s) return;
      if (m.cuts.length) this.cuts = mergeCuts(this.cuts, m.cuts);
      if (m.type === "progress") s.done = Math.min(s.end, Math.max(s.done, m.doneUntil));
      else (s.done = s.end), (s.finished = true);
      const table = this.table();
      const doneSec = scannedSeconds(table.scanned);
      const elapsed = (performance.now() - this.startedAt) / 1000;
      this.emit({ table, progress: Math.min(1, doneSec / this.duration), etaSec: estimateEta(doneSec - this.baseSec, this.duration - this.baseSec, elapsed) });
      if (performance.now() - this.lastSave > 5000) {
        this.lastSave = performance.now();
        this.opts.cache.save(table);
      }
      if (this.segs.every((x) => x.finished)) this.finish();
    }
  }

  private finish() {
    const table = this.table();
    this.opts.cache.save(table);
    this.stopWorkers();
    this.emit({ status: "done", progress: 1, etaSec: 0, table });
  }

  private fail(e: { code?: string; message?: string }) {
    const partial = this.segs.length ? this.table() : null;
    if (partial && scannedSeconds(partial.scanned) > 0) this.opts.cache.save(partial);
    this.stopWorkers();
    const note =
      e.code === "no-video"
        ? "這個檔案裡沒有畫面，只有聲音。"
        : e.code === "cannot-decode"
          ? `這個瀏覽器解不開這支影片的畫面${e.message ? `（${e.message}）` : ""}，沒辦法分析鏡頭。`
          : `分析鏡頭時出了問題：${e.message ?? "不明原因"}`;
    this.emit({ status: "failed", note, table: partial, etaSec: null });
  }

  private stopWorkers() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    for (const w of this.workers) w.postMessage({ type: "pause" } satisfies WorkerIn);
    if (this.state.status === "scanning") this.emit({ status: "paused", etaSec: null });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    for (const w of this.workers) w.postMessage({ type: "resume" } satisfies WorkerIn);
    if (this.state.status === "paused") this.emit({ status: "scanning" });
  }

  /** 頁面不在前景時降速 */
  setHidden(hidden: boolean) {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    for (const w of this.workers) w.postMessage({ type: "throttle", on: hidden } satisfies WorkerIn);
  }

  cancel() {
    if (this.cancelled) return;
    const t = this.segs.length ? this.table() : null;
    if (t && this.state.status !== "done" && scannedSeconds(t.scanned) > 0) this.opts.cache.save(t);
    this.cancelled = true;
    this.stopWorkers();
  }
}
