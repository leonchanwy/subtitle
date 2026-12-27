// 做到一半的影片：已經付過錢的轉錄、送出去等 AI 寫的工作、當時的設定，存在瀏覽器的資料庫。
// 關掉分頁、當機、按停止之後，選同一支影片就能接著做，不用再付一次。每支影片各一份；不含任何 key。
import type { Output } from "./output";
import { hashId } from "./history";
import type { SavedJob } from "./pipeline/compose";
import type { FlowPlan } from "./pipeline/deps";
import type { PipelineCheckpoint } from "./pipeline/run";
import type { Preset, PresetId } from "./presets";
import type { TimeRange } from "./ranges";
import type { ScriptState } from "./script";
import { kvDelete, kvList, kvSet, storageKind } from "./store";
import type { ProviderId } from "./transcribe";

export type WaitChoice = "now" | "2h" | "8h";

/**
 * 跑一次要用到的全部設定。接著做的時候照這份跑，不看畫面上現在的設定：
 * 等的時候改了名詞表、換了選項，已經送出去的才不會接不上、要重付一次。
 */
export type RunSetup = {
  presetId: PresetId;
  preset: Preset;
  /** 選的輸出語言（怎麼寫已經在 preset.writing 裡，這裡只給畫面用） */
  output?: Output;
  plan: FlowPlan;
  wait: WaitChoice;
  flex: boolean;
  budget: number | null;
  language: string;
  mixed: boolean;
  diarize: boolean;
  toTraditional: boolean;
  prompt: string;
  show: string;
  topic: string;
  extraPrompt: string;
  /** 這集人名，照使用者打的 */
  names: string;
  /** 名詞、人名、品牌、聽錯對照：名詞表、這集人名、腳本合起來的結果 */
  terms: string[];
  people: string[];
  brands: string[];
  replacements: [string, string][];
  rangesText: string;
  ranges: TimeRange[] | null;
  main: { id: ProviderId; model: string };
  second: { id: ProviderId; model: string } | null;
  third: boolean;
  listenBy: "openai" | "gemini" | null;
  /** 這集的文字稿，整份：給付費 AI 寫字幕時看。換了就要重寫；接著做時照原本那份，才不會重付 */
  notes?: string;
};

/** 腳本摘要：重新請 AI 摘要會寫得不一樣，所以用過的要留著 */
export type RunSummary = { text: string; by: string };

export type PendingRun = {
  v: 2;
  /** 影片加上轉錄用到的設定（transcriptKey） */
  key: string;
  fileName: string;
  fileSize: number;
  fileModified: number;
  savedAt: number;
  setup: RunSetup;
  summary: RunSummary;
  script: ScriptState | null;
  got: PipelineCheckpoint;
  /** 送去打折通道的：批次的指紋 → 編號，或已經拿回來的字 */
  jobs: Record<string, SavedJob>;
  /** 每一批都送出去了：剩下的只要等，不用再付錢 */
  parked: boolean;
  /** 從 Premiere 來的：檔案是面板給的，剪輯師電腦裡沒有，不要在「準備」頁叫人選同一支接著做 */
  premiere?: boolean;
};

const PREFIX = "run.pending.";
/** 轉錄結果放太久多半不需要了；OpenAI 那邊會留 30 天 */
const KEEP_MS = 7 * 24 * 3_600_000;
const idOf = (key: string) => PREFIX + hashId("p", key);

/** 轉錄用到的設定：影片、服務、名詞、時間範圍都一樣，之前轉錄好的才能接著用 */
export function transcriptKey(file: { name: string; size: number; lastModified: number }, s: RunSetup): string {
  return JSON.stringify([file.name, file.size, file.lastModified, s.main, s.second, s.third, s.language, s.prompt, s.diarize, s.terms, s.people, s.show, s.topic, s.ranges, s.presetId]);
}

/** 欄位照名字排好（裡層的也排）：網站更新後，同樣的設定欄位先後會變，不能因為這樣就說不一樣 */
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;

/** 除了等多久和費用上限，其他都一樣：送出去、寫好的才能接著用 */
export function sameSetup(a: RunSetup, b: RunSetup): boolean {
  const core = (s: RunSetup) => JSON.stringify(sorted({ ...s, output: null, wait: null, flex: null, budget: null }));
  return core(a) === core(b);
}

let queue: Promise<unknown> = Promise.resolve();
/** 依序存，後存的不會被先存的蓋掉。回傳有沒有真的存進去：存不下、或這個瀏覽器只能放在記憶體時是 false */
export function savePending(p: PendingRun): Promise<boolean> {
  const done = queue.then(async () => {
    await kvSet(idOf(p.key), p);
    return (await storageKind()) !== "memory";
  });
  queue = done.catch(() => {});
  return done.catch(() => false);
}

export function clearPending(key: string): Promise<unknown> {
  queue = queue.then(() => kvDelete(idOf(key))).catch(() => {});
  return queue;
}

/** 還能接著做的，新的在前；太舊、格式不對的順便清掉 */
export async function loadPendings(now = Date.now()): Promise<PendingRun[]> {
  await queue;
  const all = await kvList<PendingRun>(PREFIX).catch(() => []);
  const good: PendingRun[] = [];
  for (const [id, p] of all) {
    if (p?.v === 2 && p.got && p.setup && now - p.savedAt <= KEEP_MS) good.push({ ...p, jobs: p.jobs ?? {} });
    else void kvDelete(id).catch(() => {});
  }
  return good.sort((a, b) => b.savedAt - a.savedAt);
}

export class BusyElsewhereError extends Error {
  constructor() {
    super("這支影片正在另一個分頁做。請到那個分頁看，或先把它關掉再接著做（兩邊一起做會重複付錢）。");
    this.name = "BusyElsewhere";
  }
}
/** 做這支影片的時候占住：另一個分頁要做同一支就丟 BusyElsewhereError。瀏覽器不支援就照跑 */
export async function withRunLock<T>(f: { name: string; size: number; lastModified: number }, run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return run();
  return (await locks.request(`atsub.run.${hashId("f", f.name, String(f.size), String(f.lastModified))}`, { ifAvailable: true }, (lock) => {
    if (!lock) throw new BusyElsewhereError();
    return run();
  })) as T;
}
