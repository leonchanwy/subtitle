// 做到一半的那一集：已經付過錢的轉錄、送出去等 AI 寫的工作編號、當時填的設定，存在瀏覽器的資料庫。
// 關掉分頁、當機、按停止之後，選同一支影片就能接著做，不用再付一次。只留最近一份；不含任何 key。
import type { PipelineCheckpoint } from "./pipeline/run";
import type { ScriptState } from "./script";
import { kvDelete, kvGet, kvSet } from "./store";

/** 當時填的設定：重新打開頁面時要一起放回去，不然設定不同就接不上 */
export type PendingForm = { presetId: string; language: string; names: string; show: string; topic: string; extraPrompt: string; rangesText: string; plan: string; script?: ScriptState | null };

export type PendingRun = {
  v: 1;
  /** 影片和轉錄設定的指紋（Transcribe.tsx 的 paidKey），一樣才接得上 */
  key: string;
  fileName: string;
  fileSize: number;
  fileModified: number;
  savedAt: number;
  got: PipelineCheckpoint;
  /** 折扣通道送出去的工作：批次的指紋 → OpenAI 的編號 */
  jobs: Record<string, string>;
  form: PendingForm;
};

const KEY = "run.pending";
/** OpenAI 做好的結果不會一直留著；轉錄結果放太久多半也不需要了 */
const KEEP_MS = 3 * 24 * 3_600_000;

let queue: Promise<unknown> = Promise.resolve();
/** 依序存，後存的不會被先存的蓋掉；存不下（空間滿了）就算了，不擋流程 */
export function savePending(p: PendingRun): Promise<unknown> {
  queue = queue.then(() => kvSet(KEY, p)).catch(() => {});
  return queue;
}

export function clearPending(): Promise<unknown> {
  queue = queue.then(() => kvDelete(KEY)).catch(() => {});
  return queue;
}

export async function loadPending(now = Date.now()): Promise<PendingRun | null> {
  await queue;
  const p = await kvGet<PendingRun>(KEY).catch(() => undefined);
  if (!p || p.v !== 1 || !p.got || !p.form || now - p.savedAt > KEEP_MS) return null;
  return { ...p, jobs: p.jobs ?? {} };
}
