// 在瀏覽器裡把影音檔轉成 16kHz 單聲道 WAV，再切成幾段，方便送到各家轉錄 API。
// 不用上傳到我們的伺服器，也不用 ffmpeg。

export const TARGET_SAMPLE_RATE = 16000;

export type AudioChunk = { blob: Blob; offsetSec: number; durationSec: number };

/** 讀檔並解碼成 16kHz 單聲道的取樣資料。影片檔也可以（瀏覽器能播的格式都行）。 */
export async function decodeToMono16k(file: Blob): Promise<Float32Array> {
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
