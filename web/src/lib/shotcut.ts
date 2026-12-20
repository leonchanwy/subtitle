// 對齊鏡頭切換：只看每個字幕斷點前後幾秒的畫面，找出切鏡頭的時間，再把斷點貼過去。
// 全部在瀏覽器裡做，不上傳影片。

export type Range = { start: number; end: number };
export type Sample = { t: number; score: number };
export type CueLike = { start: number; end: number; text: string };

/** 字幕的斷點：每句的開始和結束（相接的兩句共用一個斷點） */
export function breakpoints(cues: CueLike[]): number[] {
  const out: number[] = [];
  for (const c of cues) out.push(c.start, c.end);
  return [...new Set(out.map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b);
}

/** 每個斷點前後 window 秒，重疊的合成一段 */
export function searchRanges(points: number[], window: number, duration: number): Range[] {
  const out: Range[] = [];
  for (const p of points) {
    const r = { start: Math.max(0, p - window), end: Math.min(duration, p + window) };
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push(r);
  }
  return out;
}

/**
 * 從相鄰畫面的差異分數找出切鏡頭：分數夠高，而且比附近的分數高很多（避免把快速移動當成切鏡頭）。
 * samples 要依時間排好；t 是後一格畫面的時間，也就是新鏡頭的第一格。
 */
export function pickCuts(samples: Sample[], opts: { minScore?: number; ratio?: number; minGap?: number } = {}): number[] {
  const minScore = opts.minScore ?? 0.18;
  const ratio = opts.ratio ?? 3;
  const minGap = opts.minGap ?? 0.4;
  const cuts: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.score < minScore) continue;
    const near = samples.filter((o, j) => j !== i && Math.abs(o.t - s.t) <= 0.5).map((o) => o.score);
    near.sort((a, b) => a - b);
    const median = near.length ? near[Math.floor(near.length / 2)] : 0;
    const localMax = near.every((v) => v <= s.score);
    if (!localMax || s.score < median * ratio + 0.02) continue;
    if (cuts.length && s.t - cuts[cuts.length - 1] < minGap) continue;
    cuts.push(s.t);
  }
  return cuts;
}

/**
 * 把字幕的斷點貼到最近的切鏡頭（距離不超過 maxMove）。
 * 不會讓字幕重疊，也不會讓一句短於 minDuration；做不到就不移。
 * canMove：回傳 false 的斷點不動（例如附近的畫面還沒分析完）。
 */
export function snapToCuts<T extends CueLike>(
  cues: T[],
  cuts: number[],
  o: { maxMove: number; minDuration: number; canMove?: (t: number) => boolean },
): { cues: T[]; moved: number } {
  if (!cuts.length) return { cues, moved: 0 };
  const out = cues.map((c) => ({ ...c }));
  const nearest = (t: number) => {
    if (o.canMove && !o.canMove(t)) return null;
    let best: number | null = null;
    for (const c of cuts) if (Math.abs(c - t) <= o.maxMove && (best === null || Math.abs(c - t) < Math.abs(best - t))) best = c;
    return best;
  };
  let moved = 0;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const prev = i > 0 ? out[i - 1] : null;
    const next = i + 1 < out.length ? out[i + 1] : null;
    // 開始：和上一句相接就一起移；有空檔就只移開始
    const s = nearest(c.start);
    if (s !== null && Math.abs(s - c.start) > 0.001) {
      const joined = !!prev && Math.abs(prev.end - c.start) < 0.001;
      const okSelf = c.end - s >= o.minDuration;
      const okPrev = !prev || (joined ? s - prev.start >= o.minDuration : s >= prev.end);
      if (okSelf && okPrev) {
        if (joined && prev) prev.end = s;
        c.start = s;
        moved++;
      }
    }
    // 結束：和下一句相接的話留給下一句的開始處理
    const joinedNext = !!next && Math.abs(next.start - c.end) < 0.001;
    if (joinedNext) continue;
    const e = nearest(c.end);
    if (e !== null && Math.abs(e - c.end) > 0.001 && e - c.start >= o.minDuration && (!next || e <= next.start)) {
      c.end = e;
      moved++;
    }
  }
  return { cues: out, moved };
}

const W = 32;
const H = 18;

/** 一格畫面的指紋：縮成 32×18 的亮度格子，加上 16 格的亮度分布 */
function signature(ctx: CanvasRenderingContext2D, video: HTMLVideoElement): { grid: Float32Array; hist: Float32Array } {
  ctx.drawImage(video, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const grid = new Float32Array(W * H);
  const hist = new Float32Array(16);
  for (let i = 0; i < W * H; i++) {
    const y = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    grid[i] = y;
    hist[Math.min(15, Math.floor(y * 16))] += 1 / (W * H);
  }
  return { grid, hist };
}

function diff(a: { grid: Float32Array; hist: Float32Array }, b: { grid: Float32Array; hist: Float32Array }): number {
  let g = 0;
  for (let i = 0; i < a.grid.length; i++) g += Math.abs(a.grid[i] - b.grid[i]);
  let h = 0;
  for (let i = 0; i < a.hist.length; i++) h += Math.abs(a.hist[i] - b.hist[i]);
  return 0.5 * (g / a.grid.length) * 4 + 0.5 * (h / 2);
}

/**
 * 在指定的時間範圍裡找切鏡頭。用一個看不見的 video 播放這些片段（預設 4 倍速），每一格畫面算一次差異。
 * 播放卡住時改成一格一格跳著看（比較慢但一定有結果）。
 * 回傳切鏡頭的時間（新鏡頭第一格的時間，誤差大約一兩格）。
 */
export async function detectCuts(src: string, ranges: Range[], opts: { rate?: number; signal?: AbortSignal; onProgress?: (f: number) => void } = {}): Promise<number[]> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  // 放在畫面外：有些瀏覽器不會替沒放進頁面的影片解出畫面
  Object.assign(video.style, { position: "fixed", left: "-10000px", top: "0", width: "160px", height: "90px", opacity: "0", pointerEvents: "none" });
  document.body.appendChild(video);
  video.src = src;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("瀏覽器不支援畫面分析。");
  const abortErr = () => new DOMException("已停止", "AbortError");
  const total = ranges.reduce((s, r) => s + (r.end - r.start), 0) || 1;
  let doneSec = 0;
  const cuts: number[] = [];
  type RVFC = (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: RVFC }).requestVideoFrameCallback?.bind(video);

  const seekTo = (t: number) =>
    new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) return reject(abortErr());
      const done = () => {
        video.removeEventListener("seeked", done);
        resolve();
      };
      video.addEventListener("seeked", done);
      video.currentTime = t;
    });

  /** 播放模式：快，但有些環境播不動 */
  const scanByPlaying = (r: Range, samples: Sample[]) =>
    new Promise<boolean>((resolve, reject) => {
      let prev = signature(ctx, video);
      let last = performance.now();
      let finished = false;
      const end = (ok: boolean) => {
        if (finished) return;
        finished = true;
        clearInterval(watch);
        video.pause();
        resolve(ok);
      };
      const watch = window.setInterval(() => {
        if (opts.signal?.aborted) {
          finished = true;
          clearInterval(watch);
          video.pause();
          reject(abortErr());
        } else if (performance.now() - last > 3000) end(false); // 3 秒沒有新畫面：播放卡住了
      }, 500);
      const onFrame = (t: number) => {
        if (finished) return;
        last = performance.now();
        const cur = signature(ctx, video);
        samples.push({ t, score: diff(prev, cur) });
        prev = cur;
        opts.onProgress?.(Math.min(1, (doneSec + Math.max(0, t - r.start)) / total));
        if (t >= r.end || video.ended) return end(true);
        rvfc!((_n, meta) => onFrame(meta.mediaTime));
      };
      video.playbackRate = opts.rate ?? 4;
      rvfc!((_n, meta) => onFrame(meta.mediaTime));
      video.play().catch(() => end(false));
    });

  /** 跳格模式：每 1/15 秒看一格 */
  const scanBySeeking = async (r: Range, samples: Sample[]) => {
    const step = 1 / 15;
    await seekTo(r.start);
    let prev = signature(ctx, video);
    for (let t = r.start + step; t <= r.end + 1e-6; t += step) {
      await seekTo(t);
      const cur = signature(ctx, video);
      samples.push({ t: video.currentTime, score: diff(prev, cur) });
      prev = cur;
      opts.onProgress?.(Math.min(1, (doneSec + (t - r.start)) / total));
    }
  };

  /** 粗找的時間誤差可能有幾格：在前面 0.2 秒內每 1/30 秒看一格，找真正換鏡頭的那一格 */
  const refine = async (t: number): Promise<number> => {
    const step = 1 / 30;
    const from = Math.max(0, t - 0.15);
    await seekTo(from);
    let prev = signature(ctx, video);
    let best = t;
    let bestScore = -1;
    for (let x = from + step; x <= t + 0.05 + 1e-6; x += step) {
      await seekTo(x);
      const cur = signature(ctx, video);
      const sc = diff(prev, cur);
      if (sc > bestScore) {
        bestScore = sc;
        best = video.currentTime;
      }
      prev = cur;
    }
    return Math.round(best * 1000) / 1000;
  };

  try {
    if (video.readyState < 1) {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener("loadedmetadata", () => resolve(), { once: true });
        video.addEventListener("error", () => reject(new Error("瀏覽器讀不了這支影片的畫面。")), { once: true });
      });
    }
    let playing = !!rvfc;
    for (const r of ranges) {
      if (opts.signal?.aborted) throw abortErr();
      const samples: Sample[] = [];
      if (playing) {
        await seekTo(r.start);
        const ok = await scanByPlaying(r, samples);
        if (!ok) {
          console.info("[對齊鏡頭] 播放模式卡住，改成跳格模式");
          playing = false;
          samples.length = 0;
        }
      }
      if (!playing) await scanBySeeking(r, samples);
      for (const c of pickCuts(samples)) {
        const fine = await refine(c);
        cuts.push(fine);
      }
      doneSec += r.end - r.start;
    }
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }
  opts.onProgress?.(1);
  const out = [...new Set(cuts)].sort((a, b) => a - b);
  return out;
}
