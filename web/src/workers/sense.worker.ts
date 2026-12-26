// 聽寫模型在背景跑，一個 worker 一份模型。特徵、解碼、切句都在 lib/sense（有測試），這裡只負責開模型和收送。
import * as ort from "onnxruntime-web/wasm";
import cmvn from "../lib/sense/cmvn.json";
import { type Cue, toCues } from "../lib/sense/cut";
import { greedy, langOf, senseFeatures, wordsOf } from "../lib/sense/feats";
import { type Manifest, readModel } from "../lib/sense/store";

export type SenseIn = { type: "open"; manifest: Manifest } | { type: "hear"; id: number; pcm: Float32Array; offset: number };
export type SenseOut = { type: "ready" } | { type: "heard"; id: number; cues: Cue[]; words?: Cue[]; /** 認出來的語言 */ lang?: string } | { type: "error"; id?: number; message: string };

const post = (m: SenseOut) => (self as unknown as Worker).postMessage(m);
let session: ort.InferenceSession | null = null;
let tokens: string[] = [];
const int = (v: number) => new ort.Tensor("int32", Int32Array.of(v), [1]);

self.onmessage = async (e: MessageEvent<SenseIn>) => {
  const m = e.data;
  try {
    if (m.type === "open") {
      // 多開幾個 worker 比一個開多執行緒簡單：不用整個網站改成隔離模式
      ort.env.wasm.numThreads = 1;
      const got = await readModel(m.manifest);
      tokens = got.tokens;
      session = await ort.InferenceSession.create(got.model, { executionProviders: ["wasm"], enableCpuMemArena: false });
      // 開好就用不到原檔了：不等瀏覽器自己收，一個省下兩百多 MB
      (got.model.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer?.(0);
      post({ type: "ready" });
      return;
    }
    const f = senseFeatures(m.pcm, cmvn);
    if (!f) return post({ type: "heard", id: m.id, cues: [] });
    const [x, len, lang, norm] = session!.inputNames;
    // 0 是自己認語言，14 是加標點、把數字寫成阿拉伯數字
    const r = await session!.run({ [x]: new ort.Tensor("float32", f.data, [1, f.frames, 560]), [len]: int(f.frames), [lang]: int(0), [norm]: int(14) });
    const out = r[session!.outputNames[0]];
    const said = greedy(out.data as Float32Array, out.dims[1], tokens);
    const until = m.offset + m.pcm.length / 16000;
    const cues = toCues(said, m.offset, until);
    const heardLang = langOf(out.data as Float32Array, tokens);
    out.dispose();
    post({ type: "heard", id: m.id, cues, words: wordsOf(said, m.offset, until), lang: heardLang });
  } catch (err) {
    post({ type: "error", ...(m.type === "hear" && { id: m.id }), message: String((err as Error)?.message ?? err) });
  }
};
