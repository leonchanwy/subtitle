// 現場錄音對 1A 的計算放在背景，畫面不會卡住。算法都在 lib/live/sync.ts（有測試），這裡只收送資料。
import { type Features, audioFeatures, syncToFull } from "../lib/live/sync";
import type { SyncIn, SyncOut } from "../lib/live/align";

let full: Features | null = null;
const post = (m: SyncOut) => (self as unknown as Worker).postMessage(m);

self.onmessage = (e: MessageEvent<SyncIn>) => {
  const m = e.data;
  try {
    if (m.type === "full") {
      full = audioFeatures(m.pcm);
      post({ type: "ready" });
    } else {
      const live = audioFeatures(m.pcm);
      post({ type: "result", result: syncToFull(live, full!, (value) => post({ type: "progress", value })) });
    }
  } catch (err) {
    post({ type: "error", message: String((err as Error)?.message ?? err) });
  }
};
