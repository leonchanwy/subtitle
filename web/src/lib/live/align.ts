// 放 1A 進來 → 解出聲音 → 每一段現場錄音各自對。全部在瀏覽器裡做，聲音不會上傳。
import { decodeToMono16k } from "../audio";
import type { Session, SyncInfo } from "./notes";
import type { SyncResult } from "./sync";
import { readTake } from "./tape";

export type SyncIn = { type: "full"; pcm: Float32Array } | { type: "take"; pcm: Float32Array };
export type SyncOut = { type: "ready" } | { type: "progress"; value: number } | { type: "result"; result: SyncResult } | { type: "error"; message: string };

function worker(onProgress: (v: number) => void) {
  const w = new Worker(new URL("../../workers/livesync.worker.ts", import.meta.url), { type: "module" });
  const send = (m: SyncIn) =>
    new Promise<SyncResult | null>((resolve, reject) => {
      w.onmessage = (e: MessageEvent<SyncOut>) => {
        const r = e.data;
        if (r.type === "progress") onProgress(r.value);
        else if (r.type === "error") reject(new Error(r.message));
        else resolve(r.type === "result" ? r.result : null);
      };
      w.onerror = (e) => reject(new Error(e.message || "對齊程式打不開，請重新整理再試一次。"));
      w.postMessage(m, [m.pcm.buffer as ArrayBuffer]);
    });
  return { send, close: () => w.terminate() };
}

export async function alignSession(s: Session, file: File, onProgress: (value: number, label: string) => void): Promise<SyncInfo> {
  const takes = s.takes.filter((t) => t.bytes > 0);
  // 按過記號卻沒有錄音，對不了時間；什麼都沒有的，就是只拿 1A 來聽
  if (!takes.length && s.marks.length) throw new Error("這一場沒有錄音，沒辦法對時間。");
  onProgress(0, "讀 1A 的聲音");
  const full = await decodeToMono16k(file, (f) => onProgress(f * 0.5, "讀 1A 的聲音"));
  const fullSec = full.length / 16000;
  if (!takes.length) return { fullName: file.name, fullSec, at: Date.now(), takes: [] };
  let base = 0.5;
  const w = worker((v) => onProgress(base + (0.45 / takes.length) * v, "對時間"));
  try {
    onProgress(0.5, "對時間");
    await w.send({ type: "full", pcm: full });
    const out: SyncInfo["takes"] = [];
    for (const [k, t] of takes.entries()) {
      base = 0.55 + (0.45 / takes.length) * k;
      const blob = await readTake(s.id, t.n, t.mime);
      if (!blob) continue;
      // 錄到一半麥克風停過、電腦睡著過：中間補靜音，後面的星星才不會差那幾秒
      const pcm = await decodeToMono16k(blob, undefined, true);
      out.push({ n: t.n, result: (await w.send({ type: "take", pcm }))! });
    }
    if (!out.length) throw new Error("這台電腦找不到這一場的錄音。錄音只存在當時那台電腦，請用「帶走」匯出的檔案。");
    if (!out.some((t) => t.result.segments.length)) throw new Error("對不上：這個檔案和現場錄音沒有一樣的聲音。請確認是同一場的 1A，而且匯出時有聲音。");
    return { fullName: file.name, fullSec, at: Date.now(), takes: out };
  } finally {
    w.close();
  }
}
