// 背景分析鏡頭的 worker：用 mediabunny 讀影像軌、WebCodecs 解碼，每一格縮成 32×18 的亮度格子，
// 交給 cutscan.ts 的純函式找切點。這裡只做讀檔和解碼，判斷邏輯都在 cutscan.ts（有測試）。

import { CONTEXT_SEC, CutFinder, gridFromLuma, gridFromRgba, makeFrame, type WorkerIn, type WorkerOut } from "../lib/cutscan";

type Mb = typeof import("mediabunny");
type Track = Awaited<ReturnType<InstanceType<Mb["Input"]>["getPrimaryVideoTrack"]>>;
type Sample = InstanceType<Mb["VideoSample"]>;

let mb: Mb | null = null;
let input: InstanceType<Mb["Input"]> | null = null;
let track: Track = null;
let inputFile: Blob | null = null;
let streamReader = true;
let paused = false;
let throttled = false;
let wake: (() => void) | null = null;

const post = (m: WorkerOut) => (self as unknown as Worker).postMessage(m);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(file: Blob, useStreamReader: boolean) {
  mb ??= await import("mediabunny");
  input?.dispose();
  input = new mb.Input({ source: new mb.BlobSource(file, { useStreamReader }), formats: mb.ALL_FORMATS });
  inputFile = file;
  streamReader = useStreamReader;
  track = await input.getPrimaryVideoTrack();
}

/** 先用串流讀，失敗再改用一般讀法（和 audio.ts 一樣，某些環境串流讀會失敗） */
async function ensure(file: Blob) {
  if (input && inputFile === file) return;
  try {
    await open(file, true);
  } catch {
    await open(file, false);
  }
}

async function probe(file: Blob) {
  try {
    await ensure(file);
  } catch (e) {
    if (mb && e instanceof mb.UnsupportedInputFormatError) return post({ type: "error", code: "cannot-decode", message: "認不出檔案格式" });
    return post({ type: "error", code: "read", message: String((e as Error)?.message ?? e) });
  }
  if (!track) return post({ type: "error", code: "no-video", message: "" });
  let codec: string | null = null;
  try {
    codec = await track.getCodec();
    if (typeof VideoDecoder === "undefined" || !(await track.canDecode())) return post({ type: "error", code: "cannot-decode", message: codec ?? "未知格式" });
    const duration = await track.computeDuration();
    post({ type: "meta", duration, codec });
  } catch (e) {
    post({ type: "error", code: "read", message: String((e as Error)?.message ?? e) });
  }
}

let buf = new Uint8Array(0);

/** 一格畫面 → 亮度格子 */
async function toGrid(s: Sample): Promise<Float32Array | null> {
  const fmt = s.format ?? "";
  const w = s.visibleRect.width;
  const h = s.visibleRect.height;
  const rgb = /^(RGB|BGR)/.test(fmt);
  if (fmt && !rgb) {
    const size = s.allocationSize();
    if (buf.length < size) buf = new Uint8Array(size);
    const layout = await s.copyTo(buf);
    return gridFromLuma(buf, layout[0], w, h, /P12/.test(fmt) ? 12 : /P10/.test(fmt) ? 10 : 8);
  }
  // RGBA 系列，或瀏覽器內部格式：請瀏覽器轉成 RGBA
  const opt = (rgb ? {} : { format: "RGBA" }) as unknown as VideoFrameCopyToOptions;
  const size = s.allocationSize(opt);
  if (buf.length < size) buf = new Uint8Array(size);
  const layout = await s.copyTo(buf, opt);
  return gridFromRgba(buf, layout[0], w, h, /^BGR/.test(fmt) ? "bgra" : "rgba");
}

async function scanSeg(seg: { seg: number; start: number; end: number; last: boolean }, resumeFrom: number) {
  if (!mb || !track) throw new Error("影片還沒打開");
  const from = Math.max(0, resumeFrom - CONTEXT_SEC - 0.1);
  const to = seg.last ? undefined : seg.end + CONTEXT_SEC + 0.1;
  const finder = new CutFinder(resumeFrom);
  const sink = new mb.VideoSampleSink(track);
  let pending: number[] = [];
  let lastPost = performance.now();
  let sliceStart = performance.now();
  const keep = (cuts: number[]) => (seg.last ? cuts : cuts.filter((c) => c < seg.end));
  try {
    for await (const s of sink.samples(from, to)) {
      try {
        const g = await toGrid(s);
        if (g) pending.push(...keep(finder.push(makeFrame(s.timestamp, g))));
      } finally {
        s.close();
      }
      const now = performance.now();
      if (now - lastPost > 500) {
        post({ type: "progress", seg: seg.seg, doneUntil: Math.min(seg.end, finder.doneUntil), cuts: pending });
        pending = [];
        lastPost = now;
      }
      if (paused) {
        await new Promise<void>((r) => (wake = r));
        sliceStart = performance.now();
      }
      // 頁面不在前景：做 1 份休息 3 份，讓電腦不要那麼忙
      if (throttled) {
        if (performance.now() - sliceStart > 200) {
          await sleep(Math.min(2000, (performance.now() - sliceStart) * 3));
          sliceStart = performance.now();
        }
      }
    }
  } catch (e) {
    // 讀到一半失敗：先把確定的切點送出去，交給外面換讀法重試
    post({ type: "progress", seg: seg.seg, doneUntil: Math.min(seg.end, finder.doneUntil), cuts: pending });
    throw Object.assign(e as Error, { resumeFrom: finder.doneUntil });
  }
  pending.push(...keep(finder.flush(seg.last ? Infinity : seg.end)));
  post({ type: "segdone", seg: seg.seg, cuts: pending });
}

async function scan(file: Blob, segs: { seg: number; start: number; end: number; last: boolean }[]) {
  try {
    await ensure(file);
  } catch (e) {
    return post({ type: "error", code: "read", message: String((e as Error)?.message ?? e) });
  }
  if (!track) return post({ type: "error", code: "no-video", message: "" });
  for (const seg of segs) {
    let at = seg.start;
    for (let attempt = 0; ; attempt++) {
      try {
        await scanSeg(seg, at);
        break;
      } catch (e) {
        const resumeFrom = (e as { resumeFrom?: number }).resumeFrom;
        if (typeof resumeFrom === "number") at = Math.max(at, resumeFrom);
        // 串流讀失敗：改用一般讀法再試一次
        if (attempt === 0 && streamReader) {
          try {
            await open(file, false);
            continue;
          } catch {
            // 換讀法也打不開，往下回報
          }
        }
        return post({ type: "error", code: "read", message: String((e as Error)?.message ?? e) });
      }
    }
  }
}

self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const m = e.data;
  if (m.type === "probe") void probe(m.file);
  else if (m.type === "scan") void scan(m.file, m.segs);
  else if (m.type === "pause") paused = true;
  else if (m.type === "resume") {
    paused = false;
    wake?.();
    wake = null;
  } else if (m.type === "throttle") throttled = m.on;
};
