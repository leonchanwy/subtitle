// 在瀏覽器裡把影音檔轉成 16kHz 單聲道 WAV，再切成幾段，方便送到各家轉錄 API。
// 不用上傳到我們的伺服器，也不用 ffmpeg。

export const TARGET_SAMPLE_RATE = 16000;

export type AudioChunk = { blob: Blob; offsetSec: number; durationSec: number };

/** 讀不到聲音時的錯誤，訊息直接說出原因。 */
export class AudioReadError extends Error {}

/** 舊的做法：整個檔案讀進記憶體再交給瀏覽器解碼。只適合小檔案。 */
const WHOLE_FILE_LIMIT = 1.5 * 1024 ** 3;

/**
 * 把一段段的單聲道取樣邊收邊降到 16kHz，不用先把整條音軌放進記憶體。
 * 降頻時把每個輸出點附近的原始取樣平均起來（等於簡單的低通濾波），講話的聲音夠用。
 */
export class StreamResampler {
  private readonly ratio: number;
  private out: Float32Array;
  private outLen = 0;
  private pending = new Float32Array(0);
  /** pending[0] 在整條音軌裡的位置（原始取樣） */
  private pendingStart = 0;
  private started = false;

  constructor(
    private readonly srcRate: number,
    expectedSeconds: number,
    private readonly outRate = TARGET_SAMPLE_RATE,
  ) {
    this.ratio = srcRate / outRate;
    this.out = new Float32Array(Math.max(1, Math.ceil(expectedSeconds * outRate) + outRate));
  }

  /** startSec 是這段的開始時間（秒），用來處理開頭不是 0 的檔案。 */
  push(mono: Float32Array, startSec?: number) {
    if (!this.started) {
      this.started = true;
      const start = startSec ?? 0;
      // 開頭時間是負的（AAC 的前置取樣）：把 0 秒以前的部分丟掉
      if (start < 0) mono = mono.subarray(Math.min(mono.length, Math.round(-start * this.srcRate)));
      const first = Math.round(Math.max(0, start) * this.srcRate);
      this.pendingStart = first;
      this.outLen = Math.floor(first / this.ratio);
    }
    const merged = new Float32Array(this.pending.length + mono.length);
    merged.set(this.pending);
    merged.set(mono, this.pending.length);
    this.pending = merged;
    this.drain(false);
  }

  finish(): Float32Array {
    this.drain(true);
    return this.out.slice(0, this.outLen);
  }

  private write(v: number) {
    if (this.outLen >= this.out.length) {
      const grown = new Float32Array(Math.ceil(this.out.length * 1.25) + this.outRate);
      grown.set(this.out);
      this.out = grown;
    }
    this.out[this.outLen++] = v;
  }

  private drain(final: boolean) {
    const r = this.ratio;
    const p = this.pending;
    const end = this.pendingStart + p.length;
    const half = r > 1 ? r / 2 : 0;
    for (;;) {
      const center = this.outLen * r;
      if (center + half + 1 > end && !(final && center < end)) break;
      if (r > 1) {
        const a = Math.max(this.pendingStart, Math.floor(center - half));
        const b = Math.min(end, Math.max(a + 1, Math.floor(center + half)));
        let sum = 0;
        for (let i = a; i < b; i++) sum += p[i - this.pendingStart];
        this.write(sum / (b - a));
      } else {
        const i = Math.floor(center);
        const f = center - i;
        const x0 = p[Math.min(p.length - 1, Math.max(0, i - this.pendingStart))] ?? 0;
        const x1 = p[Math.min(p.length - 1, Math.max(0, i + 1 - this.pendingStart))] ?? x0;
        this.write(x0 + (x1 - x0) * f);
      }
    }
    // 留下之後還會用到的取樣
    const keepFrom = Math.max(this.pendingStart, Math.floor(this.outLen * r - half) - 1);
    const drop = Math.min(p.length, keepFrom - this.pendingStart);
    if (drop > 0) {
      this.pending = p.slice(drop);
      this.pendingStart += drop;
    }
  }
}

type Progress = (fraction: number) => void;

/**
 * 讀檔並解碼成 16kHz 單聲道的取樣資料。
 * mp4、mov、mkv、webm、mp3、wav 等會邊讀邊解，只取音軌，所以幾 GB 的影片也不會把記憶體吃光。
 * 其他格式退回瀏覽器內建的解碼（要整個檔案讀進記憶體，只適合 1.5 GB 以下）。
 */
export async function decodeToMono16k(file: Blob, onProgress?: Progress): Promise<Float32Array> {
  let streamError: unknown;
  try {
    const pcm = await decodeStreaming(file, onProgress);
    if (pcm) return pcm;
  } catch (e) {
    if (e instanceof AudioReadError) throw e;
    streamError = e;
  }
  if (file.size > WHOLE_FILE_LIMIT) {
    throw new AudioReadError(
      `這個檔案有 ${formatSize(file.size)}，格式又不是能邊讀邊解的 mp4、mov、mkv、webm，瀏覽器沒辦法整個載入。請在剪接軟體匯出 mp4（H.264＋AAC），或只匯出聲音（m4a、mp3、wav）。`,
    );
  }
  try {
    return await decodeWholeFile(file);
  } catch {
    const why = streamError instanceof Error && streamError.message ? `（${streamError.message}）` : "";
    throw new AudioReadError(`這個瀏覽器解不開這個檔案的聲音${why}。請改用 Chrome 或 Edge 最新版，或在剪接軟體只匯出聲音（m4a、mp3、wav）。`);
  }
}

/** 回傳 null 代表格式不認得，交給舊的做法。 */
async function decodeStreaming(file: Blob, onProgress?: Progress): Promise<Float32Array | null> {
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    try {
      await input.getFormat();
    } catch (e) {
      if (e instanceof mb.UnsupportedInputFormatError) return null;
      throw e;
    }
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new AudioReadError("這個檔案裡找不到聲音。請確認匯出時有包含音訊。");
    if (!(await track.canDecode())) {
      if (typeof AudioDecoder === "undefined" && file.size <= WHOLE_FILE_LIMIT) return null;
      const codec = (await track.getCodec()) ?? "未知格式";
      throw new AudioReadError(
        typeof AudioDecoder === "undefined"
          ? "這個瀏覽器不支援邊讀邊解聲音（WebCodecs），大檔案請改用 Chrome 或 Edge 最新版。"
          : `這個瀏覽器解不開這支影片的聲音格式（${codec}）。請在剪接軟體把聲音改成 AAC 再匯出，或只匯出聲音（m4a、mp3、wav）。`,
      );
    }
    const duration = Math.max(0.1, await track.computeDuration());
    const rate = await track.getSampleRate();
    const resampler = new StreamResampler(rate, duration);
    const sink = new mb.AudioSampleSink(track);
    let lastReport = -1;
    for await (const sample of sink.samples()) {
      try {
        const frames = sample.numberOfFrames;
        const ch = sample.numberOfChannels;
        const mono = new Float32Array(frames);
        const plane = new Float32Array(frames);
        for (let c = 0; c < ch; c++) {
          sample.copyTo(plane, { planeIndex: c, format: "f32-planar" });
          for (let i = 0; i < frames; i++) mono[i] += plane[i];
        }
        if (ch > 1) for (let i = 0; i < frames; i++) mono[i] /= ch;
        resampler.push(mono, sample.timestamp);
        const f = Math.min(1, (sample.timestamp + sample.duration) / duration);
        if (onProgress && f - lastReport >= 0.01) {
          lastReport = f;
          onProgress(f);
        }
      } finally {
        sample.close();
      }
    }
    onProgress?.(1);
    return resampler.finish();
  } finally {
    input.dispose();
  }
}

async function decodeWholeFile(file: Blob): Promise<Float32Array> {
  const data = await file.arrayBuffer();
  const Ctx: typeof AudioContext =
    window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(data);
  } finally {
    void ctx.close();
  }
  const length = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, length, TARGET_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination); // 多聲道會自動混成單聲道
  src.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** 16-bit PCM WAV。 */
export function encodeWav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * 找切段位置：每段最長 chunkSec 秒，盡量切在最後 searchSec 秒裡最安靜的地方，
 * 避免把一個字切成兩半。回傳切點（取樣位置），不含 0 和結尾。
 */
export function findCutPoints(
  samples: Float32Array,
  sampleRate: number,
  chunkSec: number,
  searchSec = Math.min(30, chunkSec / 4),
): number[] {
  const total = samples.length;
  const chunk = Math.floor(chunkSec * sampleRate);
  if (total <= chunk) return [];
  const win = Math.max(1, Math.floor(0.1 * sampleRate)); // 0.1 秒一格算音量
  const cuts: number[] = [];
  let start = 0;
  while (total - start > chunk) {
    const hardEnd = start + chunk;
    const searchFrom = Math.max(start + win, hardEnd - Math.floor(searchSec * sampleRate));
    let best = hardEnd;
    let bestEnergy = Infinity;
    for (let w = searchFrom; w + win <= hardEnd; w += win) {
      let e = 0;
      for (let i = w; i < w + win; i++) e += samples[i] * samples[i];
      if (e < bestEnergy) {
        bestEnergy = e;
        best = w + Math.floor(win / 2);
      }
    }
    cuts.push(best);
    start = best;
  }
  return cuts;
}

export function splitToChunks(samples: Float32Array, chunkSec: number, sampleRate = TARGET_SAMPLE_RATE): AudioChunk[] {
  const cuts = [0, ...findCutPoints(samples, sampleRate, chunkSec), samples.length];
  const chunks: AudioChunk[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const part = samples.subarray(cuts[i], cuts[i + 1]);
    chunks.push({ blob: encodeWav(part, sampleRate), offsetSec: cuts[i] / sampleRate, durationSec: part.length / sampleRate });
  }
  return chunks;
}
