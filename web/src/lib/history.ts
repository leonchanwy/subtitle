// 紀錄：每次做好的字幕自動存在這台電腦的瀏覽器（store.ts 的 history 存放區），
// 之後可以在「紀錄」頁重新下載、打開回原本的工具接著改。影片檔不存，只存字幕和設定。
// 同一份工作反覆完成時更新同一筆（用工作的編號，或來源字幕加設定算出來的編號），不會每下載一次就多一筆。
import { useEffect, useState } from "react";
import type { Highlight } from "./pipeline/highlights";
import type { CorrectedCue } from "./corrector";
import type { ReviewedCue } from "./review";
import type { Subtitle, Translation } from "./srt";
import { clear, countOf, estimateUsage, get, kvGet, kvSet, list, put, remove, sizeOf, type StorageUsage } from "./store";
import { cuesToSrt } from "./transcribe";
import { noBlankRows } from "./twoRows";
import type { SavedWork } from "./work";
import { savedSrt, textOf } from "./workSrt";
import type { ScriptState } from "./script";
import type { Episode } from "./pipeline/types";
import { linesToSrt } from "./pipeline/lock";
import type { WatchLog } from "./watchLog";
import { type TeaserClip, loadTeaser } from "./pipeline/teaser";

export type Tool = "transcribe" | "translate" | "correct" | "timesync" | "resize";

export const TOOL_LABELS: Record<Tool, string> = {
  transcribe: "影音轉字幕",
  translate: "雙語字幕翻譯",
  correct: "錯字修正",
  timesync: "時間軸同步",
  resize: "雙語字幕大小",
};

/** 可以直接下載的檔案 */
export type HistoryFile = { label: string; name: string; content: string; mime?: string };

export type TranscribeData = {
  kind: "transcribe";
  cues: ReviewedCue[];
  fileName: string;
  fileSize: number;
  fileModified: number;
  presetId: string;
  language: string;
  mode: string;
  /** 這集的腳本（舊紀錄沒有） */
  script?: ScriptState;
  /** 「挑短片」挑到的片段 */
  highlights?: Highlight[];
  /** 每句一筆資料（中文行、另一種語言）：打開舊的一集，雙語還在。2026-12-22 以前的紀錄沒有 */
  episode?: Episode;
  runMeta?: SavedWork["runMeta"];
  output?: SavedWork["output"];
  /** 看到第幾秒、說過沒問題的、貼齊過鏡頭沒：打開接著做，不用從頭再看一遍（2026-12-23 以前的沒有） */
  seen?: number;
  /** 人自己改過字：接回來之後 AI 不會自己整份再改一次 */
  touched?: boolean;
  okCues?: string[];
  cutAligned?: boolean;
  /** 還沒下載過的 */
  downloaded?: boolean;
  /** 轉錄的原始結果：還沒下載過的才留，補名字可以只重寫字幕，不用重新轉錄 */
  result?: SavedWork["result"];
  second?: SavedWork["second"];
  /** 片頭預告排好的 */
  teaser?: TeaserClip[];
};
/** 各家聽到的不留（句子裡已經有一份），省一半空間 */
const lean = (ep: Episode): Episode => ({ ...ep, lines: ep.lines.map((l) => ({ ...l, candidates: [] })) });
export type TranslateData = {
  kind: "translate";
  subs: Subtitle[];
  trans: Translation[];
  lang1: string;
  lang2: string;
  standard: boolean;
  mixed: boolean;
  /**
   * 新框架：從影音轉字幕帶過來的每句一筆資料（含原文、中文行、馬來文行）。舊紀錄沒有。
   * 有的時候 subs、trans 也照樣存一份（原文和兩行翻譯），舊版的紀錄頁還是能下載。
   */
  episode?: Episode;
  /** 這次做的是全中文版還是雙語版（有 episode 時才有） */
  target?: "zh" | "bilingual";
  /** 雙語的中文行用全中文還是原話（有 episode 時才有） */
  zhRow?: "zh" | "source";
};
export type CorrectData = {
  kind: "correct";
  cues: CorrectedCue[];
  edits: Record<string, string>;
  /** 還沒檢查的句子（那幾批沒做成）；都做完就沒有 */
  left?: string[];
};
export type HistoryData = TranscribeData | TranslateData | CorrectData;

export type HistoryEntry = {
  id: string;
  tool: Tool;
  /** 顯示的名稱，可以改 */
  title: string;
  /** 來源檔名 */
  sourceName: string;
  preset?: string;
  /** 用的服務和模型，例如「ElevenLabs scribe_v2 ＋ Claude 校對」 */
  service?: string;
  /** 句數 */
  lines: number;
  createdAt: number;
  updatedAt: number;
  /** 直接下載的檔案；翻譯的各種格式從 data 產生 */
  files: HistoryFile[];
  /** AI 原本寫的（人還沒改過），從定稿學的時候拿來比；舊紀錄沒有 */
  aiSrt?: string;
  /** 在網站上校對過的（和 aiSrt 同一行）；沒改過就沒有 */
  editedSrt?: string;
  /** 在 Premiere 剪完的定稿，使用者放進來的 */
  finalSrt?: string;
  /** 這筆是自動存檔幾點的那一版（updatedAt 會因為放定稿、挑短片往後跳，不能拿來比新舊）。2026-12-23 以前的沒有 */
  workAt?: number;
  /** 「看一遍」花了多久、停下來有沒有改；舊紀錄、沒看過的沒有 */
  watched?: WatchLog;
  /** 打開繼續改要用的資料 */
  data?: HistoryData;
};

export type NewEntry = Omit<HistoryEntry, "createdAt" | "updatedAt" | "title"> & { title?: string };

export const DEFAULT_LIMIT = 50;
const SETTINGS_KEY = "history.settings";

// ---------- 通知畫面更新 ----------

const listeners = new Set<() => void>();
export function onHistoryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function changed() {
  for (const fn of listeners) fn();
}

// ---------- 編號 ----------

/** 由內容算出固定的編號（同樣的來源和設定得到同一個編號） */
export function hashId(prefix: string, ...parts: string[]): string {
  let h = 0x811c9dc5;
  let n = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) {
      h ^= p.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193);
    n += p.length;
  }
  return `${prefix}-${(h >>> 0).toString(36)}-${n.toString(36)}`;
}

export const stripExt = (name: string) => name.replace(/\.[^./]+$/, "") || name;

// ---------- 新增、更新 ----------

/** 換成新的一份時要留著的：AI 原稿、校對過的、使用者放的定稿 */
const keptTexts = (old?: HistoryEntry): Partial<HistoryEntry> =>
  old ? { ...(old.aiSrt ? { aiSrt: old.aiSrt } : {}), ...(old.editedSrt ? { editedSrt: old.editedSrt } : {}), ...(old.finalSrt ? { finalSrt: old.finalSrt } : {}), ...(old.watched ? { watched: old.watched } : {}) } : {};

/** 存進紀錄：同一個編號已經有了就更新那一筆（保留使用者改過的名稱和建立時間） */
export async function recordHistory(entry: NewEntry): Promise<HistoryEntry> {
  const now = Date.now();
  const old = await get<HistoryEntry>("history", entry.id).catch(() => undefined);
  const full: HistoryEntry = {
    // 重新下載會更新同一筆：放過的定稿、AI 原稿要留著
    ...keptTexts(old),
    ...entry,
    title: old?.title ?? entry.title ?? stripExt(entry.sourceName),
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
  };
  await put("history", full.id, full);
  changed();
  return full;
}

/**
 * 從定稿學要比的兩份：AI 原本寫的（人改過的句子用改之前的字）和在網站上校對過的。
 * 兩份一定拿同一行（有中文行就用中文行）來比；不能拿實際下載的檔案，下載原話版時會學成相反的方向。
 * 沒有改過字就沒有 editedSrt。
 */
export function learnTexts(ep: Episode): { aiSrt: string; editedSrt?: string } {
  const of = (text: (l: Episode["lines"][number]) => string) => cuesToSrt(ep.lines.map((l) => ({ start: l.start, end: l.end, text: text(l).trim() })).filter((c) => c.text));
  const now = (l: Episode["lines"][number]) => l.zh?.text || l.source;
  const aiSrt = of((l) => (l.decision?.by === "human" ? (l.before ?? "") : now(l)));
  const editedSrt = of(now);
  return { aiSrt, ...(editedSrt !== aiSrt ? { editedSrt } : {}) };
}

/** 原樣另外放一筆（兩個分頁改了同一集，兩份都要留） */
export async function copyEntry(e: HistoryEntry, workId: string): Promise<void> {
  const id = `transcribe-${workId}`;
  await put("history", id, { ...e, id });
  changed();
}

/** 挑短片的結果補進已經有的紀錄；還沒有這一筆就不用管，之後記的時候會一起記 */
export async function setEntryHighlights(workId: string, highlights: Highlight[], savedAt = 0): Promise<void> {
  const id = `transcribe-${workId}`;
  const e = await get<HistoryEntry>("history", id);
  if (e?.data?.kind !== "transcribe") return;
  // 時間要跟著動，匯到別台電腦才不會當成舊的；但不能比自動存檔新，不然打開時會蓋掉自動存檔
  await put("history", id, { ...e, updatedAt: Math.max(e.updatedAt, savedAt), data: { ...e.data, highlights } });
  changed();
}

/** 放進（或拿掉）這一集剪完的定稿 */
export async function setFinalSrt(id: string, srt: string | null): Promise<void> {
  const e = await get<HistoryEntry>("history", id);
  if (!e) return;
  const { finalSrt: _, ...rest } = e;
  await put("history", id, srt ? { ...rest, finalSrt: srt, updatedAt: Date.now() } : { ...rest, updatedAt: Date.now() });
  changed();
}

/** 影音轉字幕下載時（work.ts 的 markDownloaded 會呼叫） */
export const historyId = (w: Pick<SavedWork, "id" | "fileName" | "fileSize" | "fileModified">) => `transcribe-${w.id ?? hashId("w", w.fileName, String(w.fileSize), String(w.fileModified))}`;
export async function recordTranscribe(w: SavedWork, info?: { srt?: string; service?: string }): Promise<HistoryEntry> {
  const old = info?.srt === undefined ? await getEntry(historyId(w)).catch(() => undefined) : undefined;
  // 字幕沒變：下載過的那個檔案和用的服務原樣留著
  const kept = old?.data?.kind === "transcribe" && old.files.length && textOf(old.data) === textOf(w) ? old.files[0].content : undefined;
  const srt = info?.srt ?? kept ?? savedSrt(w);
  const teaser = loadTeaser(`${w.fileName}|${w.fileSize}|${w.fileModified}`);
  return recordHistory({
    id: historyId(w),
    workAt: w.savedAt,
    tool: "transcribe",
    sourceName: w.fileName,
    preset: w.presetId,
    service: info?.service ?? old?.service,
    lines: w.cues.length,
    ...(w.episode ? learnTexts(w.episode) : {}),
    ...(w.watched ? { watched: w.watched } : {}),
    files: [{ label: "SRT 字幕", name: `${stripExt(w.fileName)}.srt`, content: srt }],
    data: { kind: "transcribe", cues: w.cues, fileName: w.fileName, fileSize: w.fileSize, fileModified: w.fileModified, presetId: w.presetId, language: w.language, mode: w.mode, ...(w.touched ? { touched: true } : {}), ...(w.highlights?.length ? { highlights: w.highlights } : {}), ...(w.script ? { script: w.script } : {}), ...(w.episode ? { episode: lean(w.episode), ...(w.runMeta ? { runMeta: w.runMeta } : {}) } : {}), ...(w.output ? { output: w.output } : {}), ...(w.seen ? { seen: w.seen } : {}), ...(w.okCues?.length ? { okCues: w.okCues } : {}), ...(w.cutAligned ? { cutAligned: true } : {}), ...(w.downloaded ? (w.second?.by && !w.episode ? { second: w.second } : {}) : { downloaded: false, result: w.result, second: w.second }), ...(teaser?.length ? { teaser } : {}) },
  });
}

/** 翻譯完成時；r.episode 有的話（新框架）同一集反覆翻譯更新同一筆 */
export function recordTranslate(
  r: { subs: Subtitle[]; trans: Translation[]; lang1: string; lang2: string; name: string; standard: boolean; mixed: boolean; episode?: Episode; target?: "zh" | "bilingual"; zhRow?: "zh" | "source" },
  service?: string,
  preset?: string,
) {
  const id = r.episode
    ? hashId("translate-ep", r.name, ...r.episode.lines.map((l) => `${l.id}\n${l.start}`))
    : hashId("translate", r.lang1, r.lang2, String(r.mixed), ...r.subs.map((s) => `${s.timestamp}\n${s.text}`));
  return recordHistory({
    id,
    tool: "translate",
    sourceName: `${r.name}.srt`,
    preset,
    service,
    lines: r.episode ? r.episode.lines.filter((l) => l.source.trim()).length : r.subs.length,
    files: [],
    data: {
      kind: "translate",
      subs: r.subs,
      trans: r.trans,
      lang1: r.lang1,
      lang2: r.lang2,
      standard: r.standard,
      mixed: r.mixed,
      ...(r.episode ? { episode: r.episode, target: r.target ?? "bilingual", zhRow: r.zhRow ?? "zh" } : {}),
    },
  });
}

/** 新框架的三種輸出：原話版、全中文版、雙語（中文行照 zhRow） */
export function episodeFiles(base: string, ep: Episode, zhRow: "zh" | "source" = "zh"): HistoryFile[] {
  return [
    { label: "雙語", name: `${base}_雙語.srt`, content: linesToSrt(ep.lines, "bilingual", { zhRow }) },
    { label: "全中文版", name: `${base}_全中文.srt`, content: linesToSrt(ep.lines, "zh") },
    { label: "原話版（照實際講的話）", name: `${base}_原話.srt`, content: linesToSrt(ep.lines, "source") },
  ];
}

/** 錯字修正完成或下載時（下載時連同手動改的地方一起存） */
export function recordCorrect(sourceName: string, cues: CorrectedCue[], edits: Record<string, string>, service?: string, preset?: string, left: string[] = []) {
  const edited = correctedSrt(cues, edits);
  const files: HistoryFile[] = [{ label: "修正後的 SRT", name: `${stripExt(sourceName)}_corrected.srt`, content: edited }];
  if (Object.keys(edits).length) files.push({ label: "自動修正版（不含手動改的）", name: `${stripExt(sourceName)}_auto.srt`, content: correctedSrt(cues, {}) });
  return recordHistory({
    id: hashId("correct", ...cues.map((c) => `${c.start}\n${c.original}`)),
    tool: "correct",
    sourceName,
    preset,
    service,
    lines: cues.length,
    files,
    data: { kind: "correct", cues, edits, ...(left.length ? { left } : {}) },
  });
}

/** 只有輸出檔的工具（時間軸同步、雙語字幕大小） */
export function recordOutput(tool: "timesync" | "resize", sourceName: string, file: HistoryFile, lines: number, settings = "") {
  return recordHistory({ id: hashId(tool, sourceName, settings, file.content), tool, sourceName, lines, files: [file] });
}

export function correctedSrt(cues: CorrectedCue[], edits: Record<string, string>): string {
  return cues.map((c, i) => `${i + 1}\n${c.start} --> ${c.end}\n${noBlankRows(edits[c.index] ?? c.content)}\n`).join("\n");
}

/** 字幕重建成 SRT（翻譯打開繼續時當作來源檔） */
export function subsToSrt(subs: Subtitle[]): string {
  return subs.map((s) => `${s.id}\n${s.timestamp}\n${s.text}\n`).join("\n");
}

// ---------- 讀取、搜尋、改名、刪除 ----------

function validEntry(e: unknown): e is HistoryEntry {
  const h = e as HistoryEntry | null;
  return !!h && typeof h.id === "string" && typeof h.tool === "string" && h.tool in TOOL_LABELS && Array.isArray(h.files) && typeof h.updatedAt === "number" && typeof h.title === "string" && typeof h.sourceName === "string";
}

/** 依時間列出，最新的在前面 */
export async function listHistory(): Promise<HistoryEntry[]> {
  const all = await list<HistoryEntry>("history");
  return all
    .map(([, v]) => v)
    .filter(validEntry)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getEntry(id: string): Promise<HistoryEntry | undefined> {
  return get<HistoryEntry>("history", id);
}

/** 依名稱、來源檔名、工具搜尋（不分大小寫，空白隔開的每個詞都要有） */
export function searchHistory(entries: HistoryEntry[], q: string): HistoryEntry[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((e) => {
    const hay = `${e.title} ${e.sourceName} ${TOOL_LABELS[e.tool]} ${e.service ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export async function renameEntry(id: string, title: string): Promise<void> {
  const e = await getEntry(id);
  const t = title.trim();
  if (!e || !t) return;
  await put("history", id, { ...e, title: t });
  changed();
}

export async function removeEntry(id: string): Promise<void> {
  await remove("history", id);
  changed();
}

export async function clearHistory(): Promise<void> {
  await clear("history");
  changed();
}

// ---------- 保留上限 ----------
// 到上限時新的照存、不會自動刪舊的，只在選單和紀錄頁明顯提醒去清理：
// 舊紀錄可能還要用，默默刪掉就找不回來；而且字幕很小，50 筆通常不到 20 MB，瀏覽器的空間夠用。

export async function getLimit(): Promise<number> {
  const s = await kvGet<{ limit?: number }>(SETTINGS_KEY).catch(() => undefined);
  const n = s?.limit;
  return typeof n === "number" && n >= 1 ? Math.floor(n) : DEFAULT_LIMIT;
}

export async function setLimit(n: number): Promise<void> {
  await kvSet(SETTINGS_KEY, { limit: Math.max(1, Math.min(10000, Math.floor(n) || DEFAULT_LIMIT)) });
  changed();
}

export type HistoryStatus = {
  count: number;
  limit: number;
  /** 超過上限了 */
  over: boolean;
  /** 快到上限（剩不到一成） */
  near: boolean;
  usage: StorageUsage;
  /** 瀏覽器的空間快滿了（用了八成以上） */
  diskNear: boolean;
};

/** quick：左邊選單每一頁都會問，不要把每一集都讀出來（五十集要卡三秒） */
export async function historyStatus(quick = false): Promise<HistoryStatus> {
  const [count, limit, usage] = await Promise.all([countOf("history"), getLimit(), estimateUsage(quick)]);
  const used = usage.usage ?? usage.bytes;
  return {
    count,
    limit,
    over: count > limit,
    near: count <= limit && count >= Math.ceil(limit * 0.9),
    usage,
    diskNear: !!usage.quota && used / usage.quota > 0.8,
  };
}

/** 給選單用：有變動就重新讀一次 */
export function useHistoryStatus(): HistoryStatus | null {
  const [s, setS] = useState<HistoryStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      historyStatus(true).then(
        (v) => alive && setS(v),
        () => {},
      );
    load();
    const off = onHistoryChange(load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return s;
}

export function entrySize(e: HistoryEntry): number {
  return sizeOf(e);
}

// ---------- 匯出、匯入 ----------

export const EXPORT_FORMAT = "atsub-history";
export const EXPORT_VERSION = 1;

export type HistoryExport = { format: typeof EXPORT_FORMAT; version: number; exportedAt: string; entries: HistoryEntry[] };

export async function exportAll(): Promise<HistoryExport> {
  return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: new Date().toISOString(), entries: await listHistory() };
}

export type ImportResult = { added: number; updated: number; skipped: number; invalid: number };

/**
 * 匯入備份檔：和現有的紀錄合併。
 * 編號一樣的：備份裡那筆比較新才覆蓋，不然留著現在的（跳過）；格式不對的那筆略過。
 */
export async function importAll(json: string): Promise<ImportResult> {
  let data: Partial<HistoryExport>;
  try {
    data = JSON.parse(json) as Partial<HistoryExport>;
  } catch {
    throw new Error("這個檔案不是 Audit 網頁版的紀錄備份（讀不出內容）。");
  }
  if (data?.format !== EXPORT_FORMAT || !Array.isArray(data.entries)) throw new Error("這個檔案不是 Audit 網頁版的紀錄備份。");
  if (typeof data.version !== "number" || data.version > EXPORT_VERSION) throw new Error("這個備份是比較新的版本做的，請重新整理網站拿到最新版再匯入。");
  const r: ImportResult = { added: 0, updated: 0, skipped: 0, invalid: 0 };
  for (const e of data.entries) {
    if (!validEntry(e)) {
      r.invalid++;
      continue;
    }
    const old = await getEntry(e.id);
    if (!old) {
      await put("history", e.id, e);
      r.added++;
    } else if (e.updatedAt > old.updatedAt) {
      await put("history", e.id, { ...keptTexts(old), ...e });
      r.updated++;
    } else r.skipped++;
  }
  changed();
  return r;
}

// ---------- 打開繼續 ----------
// 紀錄頁按「打開繼續」：先把那一筆放在這裡，切到該工具的頁面後由那一頁取走（取一次就清掉）。

let pendingOpen: HistoryEntry | null = null;

export function setPendingOpen(e: HistoryEntry | null) {
  pendingOpen = e;
}

/** 有沒有要在這個工具打開、還沒取走的（只看，不取） */
export const hasPendingOpen = (tool: Tool): boolean => pendingOpen?.tool === tool;

export function takePendingOpen<K extends HistoryData["kind"]>(tool: K): (HistoryEntry & { data: Extract<HistoryData, { kind: K }> }) | null {
  const e = pendingOpen;
  if (!e || e.tool !== tool || e.data?.kind !== tool) return null;
  pendingOpen = null;
  return e as HistoryEntry & { data: Extract<HistoryData, { kind: K }> };
}
