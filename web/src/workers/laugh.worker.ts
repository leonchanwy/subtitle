// 在背景聽整條 1A 哪裡在笑。模型是 Google 的 YAMNet（3 MB，跟網站一起），特徵和分段都在 lib/laugh（有測試）。
import * as ort from "onnxruntime-web/wasm";
import { type Laugh, findLaughs } from "../lib/laugh/find";
import { BINS, PATCH, STEP, frameCount, levelGain, logMel } from "../lib/laugh/mel";
import modelUrl from "../lib/laugh/yamnet-laugh.onnx?url";

export type LaughIn = { pcm: Float32Array };
export type LaughOut = { type: "progress"; value: number } | { type: "done"; laughs: Laugh[] } | { type: "error"; message: string };
const post = (m: LaughOut) => (self as unknown as Worker).postMessage(m);
/** 一次送幾格：太多吃記憶體，太少慢 */
const BATCH = 32;
/** 前五個輸出是五種笑聲 */
const KINDS = 5;

self.onmessage = async (e: MessageEvent<LaughIn>) => {
  try {
    const { pcm } = e.data;
    ort.env.wasm.numThreads = 1;
    const r = await fetch(modelUrl);
    if (!r.ok) throw new Error("載不到");
    const session = await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ["wasm"] });
    const gain = levelGain(pcm);
    const total = Math.max(0, Math.floor((frameCount(pcm.length) - PATCH) / STEP) + 1);
    const scores = new Float32Array(total);
    for (let i = 0; i < total; i += BATCH) {
      const n = Math.min(BATCH, total - i);
      const mel = logMel(pcm, gain, i * STEP, (n - 1) * STEP + PATCH);
      const x = new Float32Array(n * PATCH * BINS);
      for (let k = 0; k < n; k++) x.set(mel.subarray(k * STEP * BINS, (k * STEP + PATCH) * BINS), k * PATCH * BINS);
      const out = (await session.run({ mel: new ort.Tensor("float32", x, [n, 1, PATCH, BINS]) })).prob;
      const p = out.data as Float32Array;
      const width = p.length / n;
      for (let k = 0; k < n; k++) for (let c = 0; c < KINDS; c++) scores[i + k] = Math.max(scores[i + k], p[k * width + c]);
      out.dispose();
      post({ type: "progress", value: (i + n) / total });
    }
    post({ type: "done", laughs: findLaughs(scores) });
  } catch (err) {
    post({ type: "error", message: String((err as Error)?.message ?? err) });
  }
};
