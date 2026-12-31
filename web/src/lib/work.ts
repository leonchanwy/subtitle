// 自動存檔：影音轉字幕的進度存在這台電腦的瀏覽器（和「紀錄」共用 store.ts 的資料庫，放在 kv 的 work.transcribe），
// 重新整理、關掉分頁、網站出錯後都可以接著做，或至少把字幕下載回來。
// 影片檔本身太大存不了，接著做時要重新選同一個檔案。
//
// 資料庫是非同步的，但這裡的函式保持同步：網站一打開先把存檔讀進記憶體（hydrateWork），
// 之後讀的是記憶體裡的那份，寫的時候先改記憶體、再在背景寫進資料庫。
import { textOf } from "./workSrt";
import { type HistoryEntry, type TranscribeData, copyEntry, getEntry, historyId, recordTranscribe, setEntryHighlights } from "./history";
import type { Output } from "./output";
import type { Highlight } from "./pipeline/highlights";
import type { Episode, RunResult } from "./pipeline/types";
import type { ProofCue } from "./proofread";
import type { ScriptState } from "./script";
import { kvDelete, kvGet, kvSet } from "./store";
import type { ChunkResult } from "./transcribe";
import { NO_WATCH, type WatchLog, addSeconds } from "./watchLog";

export type SavedWork = {
  v: 1;
  /** 這份工作的編號：同一份工作下載好幾次，紀錄裡也只有一筆 */
  id?: string;
  savedAt: number;
  fileName: string;
  fileSize: number;
  fileModified: number;
  step: number;
  presetId: string;
  language: string;
  mode: string;
  /**
   * 字幕。每句的 marked 是使用者按 M 標記的「之後回來看」（和 AI 的「要確認」分開），
   * 存在句子裡才會跟著切開、合併、復原一起走；舊的存檔沒有這個欄位，讀進來就是沒有標記。
   */
  cues: ProofCue[];
  /** 轉錄的原始結果；太大就不存（只影響重新斷句） */
  result?: ChunkResult | null;
  second?: ChunkResult | null;
  /** 「看一遍」看到第幾秒，下次從這裡接著看 */
  seen?: number;
  /** 「看一遍」說過沒問題的句子（時間加字），下次不再停 */
  okCues?: string[];
  /** 「看一遍」花了多久、停下來有沒有改（自動記） */
  watched?: WatchLog;
  /** 字幕要什麼語言 */
  output?: Output;
  /** 已經自動貼齊過鏡頭：接著做的時候不再做一次 */
  cutAligned?: boolean;
  /** 「挑短片」AI 挑的片段；挑過就不用再付一次錢 */
  highlights?: Highlight[];
  /** 這份字幕下載過了沒有 */
  downloaded: boolean;
  /** 自己改過字：之後整份換掉（請 Claude 改一遍）要先問 */
  touched?: boolean;
  /** 這集的腳本（可不填；舊存檔沒有）。全文超過 script.ts 的 SCRIPT_SAVE_MAX_CHARS 只存摘要和名詞 */
  script?: ScriptState;
  /**
   * 新流程（Claude 模式）的每句一筆資料：各家候選、分歧、旗標、判斷理由、人改過的原文、說話者名字。
   * 下載和交給翻譯都從這份產生；舊存檔和依停頓斷句沒有。
   */
  episode?: Episode;
  /** 新流程這次跑的用量、警告和設定（結果檔除了 episode 以外的部分，不含任何 key） */
  runMeta?: Omit<RunResult, "episode">;
  /** 這集出現的人名、在講什麼：重寫、請 Claude 改的時候要用 */
  names?: string;
  topic?: string;
  /** 「只跑這幾段」填的時間範圍（原文，例如 9:00–11:00） */
  rangesText?: string;
};

/** 舊版存在 localStorage 的位置，搬到資料庫後刪掉 */
export const LEGACY_KEY = "atsub.work.transcribe";
export const WORK_KEY = "work.transcribe";
// 資料庫的空間比 localStorage 大很多，原始結果可以多存一點
const MAX_RAW = 8_000_000;
/** 下載後等多久才記進紀錄（要比自動存檔的半秒久） */
const RECORD_DELAY = 700;

/** 同一個分頁裡切換頁面時留著影片檔，回來就不用重選 */
let keptFile: File | null = null;
export const keepFile = (f: File | null) => (keptFile = f);
export const getKeptFile = () => keptFile;

export function sameFile(f: File, w: Pick<SavedWork, "fileName" | "fileSize" | "fileModified">): boolean {
  return f.name === w.fileName && f.size === w.fileSize && (!w.fileModified || f.lastModified === w.fileModified);
}

/** 「挑短片」挑好的時候人可能在別頁：直接放進自動存檔和紀錄，付過的錢不會不見 */
export function saveHighlights(f: File, highlights: Highlight[]): void {
  const w = loadWork();
  if (!w || !sameFile(f, w)) return;
  saveWork({ ...w, highlights });
  if (w.id) void setEntryHighlights(w.id, highlights, loadWork()?.savedAt).catch(() => {});
}

/** 「看一遍」看到哪裡、又看了幾秒：離開那一頁的時候直接寫進自動存檔 */
export function saveWatched(f: File, seen: number, sec: number): void {
  const w = loadWork();
  if (!w || !sameFile(f, w) || (sec < 1 && seen <= (w.seen ?? 0))) return;
  saveWork({ ...w, seen: Math.max(w.seen ?? 0, seen), watched: addSeconds(w.watched ?? NO_WATCH, sec) });
}

/** 這支影片已經花錢請人聽過（可能是另一個分頁付的）：拿回那一份，不要再付一次 */
export async function paidEar(f: File): Promise<ChunkResult | null> {
  const w = await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
  return valid(w) && sameFile(f, w) && w.second?.by ? w.second : null;
}

/** 這支影片在瀏覽器裡的記號：片頭預告、怪怪的句子都用它記 */
export const videoKey = (w: Pick<SavedWork, "fileName" | "fileSize" | "fileModified">) => `${w.fileName}|${w.fileSize}|${w.fileModified}`;
export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let cache: SavedWork | null = null;
/** 這一頁讀過、存過的那一版：幾點、寫了什麼。資料庫裡的比這個新、字也不一樣，就是別的分頁改過（只是打開看也會存一次，不能只比時間） */
const known = new Map<string | undefined, { at: number; text: string }>();
const remember = (w: SavedWork) => known.set(w.id, { at: w.savedAt, text: textOf(w) });
const changedElsewhere = (db: SavedWork, w: SavedWork) => {
  const k = known.get(w.id);
  return db.id === w.id && db.savedAt > (k?.at ?? 0) && textOf(db) !== k?.text && textOf(db) !== textOf(w);
};

/** 存檔出事要讓畫面知道：failed 存不進去（空間滿了）；newer 同一集在另一個分頁改過，這一頁先不存，不然會蓋掉 */
export type WorkState = { failed: boolean; newer: boolean };
let state: WorkState = { failed: false, newer: false };
const watchers = new Set<() => void>();
export const workState = () => state;
export function onWorkState(fn: () => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}
function setState(x: Partial<WorkState>) {
  if (Object.entries(x).every(([k, v]) => state[k as keyof WorkState] === v)) return;
  state = { ...state, ...x };
  for (const fn of watchers) fn();
}
/** 這個分頁什麼時候打開的：在這之後才存進來、又不是這一頁存的，就是別的分頁做的 */
const openedAt = Date.now();
let chain: Promise<unknown> = Promise.resolve();
/** 資料庫裡的存檔讀過了沒有。還沒讀到、或讀失敗的時候，那一格裡可能有這一頁不知道的上一集 */
let read = false;

/** 背景寫入排隊進行，順序和呼叫的順序一樣 */
function queue(fn: () => Promise<unknown>) {
  chain = chain.then(fn).catch(() => {});
  return chain;
}

/** 等背景寫入做完（測試和匯出前用） */
export function workSaved(): Promise<unknown> {
  return chain;
}

function valid(w: unknown): w is SavedWork {
  const s = w as SavedWork | null;
  return !!s && s.v === 1 && Array.isArray(s.cues) && s.cues.length > 0;
}

/**
 * 網站打開時呼叫一次：把資料庫裡的存檔讀進記憶體。
 * 舊版存在 localStorage 的存檔會搬進資料庫（比較新的那份留下來），搬完把舊的刪掉。
 */
export async function hydrateWork(): Promise<void> {
  let legacy: SavedWork | null = null;
  let hasLegacy = false;
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LEGACY_KEY) : null;
    hasLegacy = raw !== null;
    if (raw) legacy = JSON.parse(raw) as SavedWork;
  } catch {
    // 壞掉的舊存檔就當作沒有
  }
  let stored: SavedWork | null = null;
  try {
    const v = await kvGet<SavedWork>(WORK_KEY);
    if (valid(v)) stored = v;
    read = true;
  } catch {
    // 讀不到就當作沒有
  }
  const candidates = [stored, valid(legacy) ? legacy : null, cache].filter((w): w is SavedWork => !!w);
  let best = candidates.sort((a, b) => b.savedAt - a.savedAt)[0] ?? null;
  if (best && !best.id) best = { ...best, id: newId() };
  if (best && best !== stored) {
    try {
      // 讀得太慢，這一頁已經開始做別集：上一集還沒下載的先放進「紀錄」，不要直接蓋掉
      if (stored && !stored.downloaded && stored.id !== best.id) await archiveWork(stored);
      await kvSet(WORK_KEY, best);
    } catch {
      // 寫不進去：舊的先留著，下次再搬
      cache = best;
      return;
    }
  }
  if (hasLegacy) {
    try {
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      // 不重要
    }
  }
  cache = best;
  if (best) remember(best);
  setState({ newer: false });
}

function strip(w: SavedWork): SavedWork {
  return { ...w, result: null, second: null };
}

export function saveWork(w: Omit<SavedWork, "v" | "savedAt">): boolean {
  if (!w.cues.length) return false;
  // 同一支影片延用原來的編號；換了影片就是新的一份工作
  const same = cache && cache.fileName === w.fileName && cache.fileSize === w.fileSize && cache.fileModified === w.fileModified;
  // 只有一格：上一支影片的字幕還沒下載就先放進「紀錄」，連續做好幾支才不會被蓋掉
  if (cache && !same && cache.id !== w.id) {
    const old = cache;
    queue(async () => {
      if (old.downloaded && !state.newer) return;
      stuck = { w: old, copy: state.newer };
      await letGo();
    });
  }
  const id = w.id ?? (same ? cache?.id : undefined) ?? newId();
  let full: SavedWork = { ...w, id, v: 1, savedAt: Date.now() };
  // 原始結果太大就只存字幕
  if (JSON.stringify({ r: full.result, s: full.second }).length > MAX_RAW) full = strip(full);
  cache = full;
  queue(async () => {
    try {
      // 上一集還沒放進紀錄（空間不夠）：那一格現在是它唯一的一份，不能蓋掉
      await letGo();
      // 別的分頁可能剛存了另一支影片，或改過這一頁做過的那一支：還沒下載的先放進「紀錄」再蓋
      const other = await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
      if (valid(other) && other.id !== full.id && !other.downloaded && ((!read && !known.has(other.id)) || other.savedAt > (known.get(other.id)?.at ?? openedAt))) await archiveWork(other);
      // 同一集在另一個分頁改過（這一頁是舊的）：先不要存，讓人選要哪一份
      if (await rivalOf(full)) return setState({ newer: true });
      // 另一個分頁花錢請人聽好了、這一頁還不知道：不要把付過錢的蓋掉
      if (valid(other) && other.id === full.id && other.second?.by && !full.second?.by && !full.episode && textOf(other) === textOf(full)) full = { ...full, second: other.second };
      await kvSet(WORK_KEY, full).catch(() => kvSet(WORK_KEY, strip(full))); // 空間不夠就少存一點：先拿掉原始結果，字幕一定要在
      remember(full);
      setState({ failed: false, newer: false });
    } catch {
      setState({ failed: true });
    }
  });
  return true;
}

/** 換影片時要放進紀錄的上一集；放不進去（空間滿了）就一直留著，下次存再試 */
let stuck: { w: SavedWork; copy: boolean } | null = null;
async function letGo() {
  if (!stuck) return;
  await archiveWork(stuck.w, { copy: stuck.copy });
  stuck = null;
  setState({ newer: false });
}

/** 同一集有沒有別的分頁改過的：在自動存檔那一格，或在紀錄裡（那一頁做完這集、已經去做別集了） */
async function rivalOf(w: SavedWork): Promise<{ work?: SavedWork; entry?: HistoryEntry } | null> {
  const db = await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
  if (valid(db) && db.id === w.id) return changedElsewhere(db, w) ? { work: db } : null;
  const k = known.get(w.id);
  if (!k) return null;
  const e = await getEntry(historyId(w)).catch(() => undefined);
  if (e?.data?.kind !== "transcribe" || (e.workAt ?? 0) <= k.at) return null;
  const text = textOf(e.data);
  return text === k.text || text === textOf(w) ? null : { entry: e };
}

/** 這一份在另一個分頁改過、這一頁是舊的：要送出去之前先問 */
export async function staleHere(): Promise<boolean> {
  await chain;
  return !!cache && (state.newer || !!(await rivalOf(cache)));
}

/** 兩個分頁改了同一集，選「用這一頁的」：另一頁那份另外放進紀錄，兩份都還在 */
export async function keepMine(): Promise<void> {
  const now = cache;
  if (!now) return;
  await queue(async () => {
    const r = await rivalOf(now);
    if (r?.work) {
      await recordTranscribe({ ...r.work, id: newId() });
      remember(r.work);
    } else if (r?.entry) {
      await copyEntry(r.entry, newId());
      known.set(now.id, { at: r.entry.workAt!, text: textOf(r.entry.data as TranscribeData) });
    }
  });
  saveWork(now);
  await workSaved();
}

/** 和別的分頁那份對不起來的，另外放一筆；同一集重複放就是更新那一筆 */
const copies = new Map<string | undefined, string>();
const asCopy = (w: SavedWork): SavedWork => {
  if (!copies.has(w.id)) copies.set(w.id, newId());
  return { ...w, id: copies.get(w.id) };
};

/**
 * 放進「紀錄」。這一頁手上的可能是舊的：資料庫裡同一份比較新就用那份；紀錄裡那筆已經是這一版（或更新）就不動，不要拿舊的去蓋。
 * 比的是 workAt（那筆是自動存檔幾點的那一版），不能比 updatedAt：放定稿、挑短片回來也會把 updatedAt 往後推，字卻還是舊的。
 * all：下載過的也要（匯出、換去別集之前用），平常下載過的在下載那時候就記好了。copy：和別的分頁那份對不起來，另外放一筆。
 * 存不進去會丟出錯誤。
 */
export async function archiveWork(w: SavedWork, o: { all?: boolean; copy?: boolean } = {}): Promise<void> {
  const db = o.copy ? undefined : await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
  const newest = o.copy ? asCopy(w) : valid(db) && db.id === w.id && db.savedAt > w.savedAt ? db : w;
  const old = await getEntry(historyId(newest));
  if (old && ((old.workAt ?? 0) >= newest.savedAt || (newest.downloaded && !o.all && !o.copy))) return;
  // 空間不夠就不留轉錄的原始結果，字幕一定要在
  await recordTranscribe(newest).catch(() => recordTranscribe(strip(newest)));
}

export function loadWork(): SavedWork | null {
  return cache;
}

/** 這支影片的字幕真的存進瀏覽器了嗎（空間滿了會存不進去） */
export async function workStoredFor(f: File): Promise<boolean> {
  await chain;
  const w = await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
  // newer：另一個分頁改過，這一頁做好的還沒存進去
  return !!w && sameFile(f, w) && !state.newer;
}

export function clearWork() {
  const mine = cache;
  cache = null;
  // 只有一格：另一個分頁可能已經在做別集，不能把那一集也清掉
  queue(async () => {
    const db = await kvGet<SavedWork>(WORK_KEY).catch(() => undefined);
    if (mine && valid(db) && (db.id !== mine.id || changedElsewhere(db, mine))) return;
    await kvDelete(WORK_KEY);
  });
}

/**
 * 下載了字幕：記下來，並存進「紀錄」（同一份工作只有一筆，再下載就更新那一筆）。
 * info.srt 是實際下載的內容（例如外語句子已經換成標記），沒給就用存檔的字幕產生；
 * info.service 是用的服務和模型。
 */
export function markDownloaded(info?: { srt?: string; service?: string; fileName?: string }, delay = RECORD_DELAY): Promise<void> {
  const w = loadWork();
  if (w && (!info?.fileName || info.fileName === w.fileName)) saveWork({ ...w, downloaded: true });
  // 自動存檔停半秒才存，等它存好再記進紀錄，才會是最新的字幕和同一支影片
  return new Promise<void>((resolve) =>
    setTimeout(() => {
      const now = loadWork();
      if (!now || (info?.fileName && info.fileName !== now.fileName)) return resolve();
      void chain
        // 另一個分頁也改過這一集：不要蓋掉那份，另外放一筆
        .then(() => recordTranscribe(state.newer ? asCopy(now) : now, info))
        .then(
          () => resolve(),
          () => resolve(),
        );
    }, delay),
  );
}


export { savedSrt } from "./workSrt";

export function workName(w: SavedWork): string {
  return w.fileName.replace(/\.[^.]+$/, "") || "subtitle";
}

/** 「12 月 20 日 14:05」 */
export function formatTime(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function savedTime(w: SavedWork): string {
  return formatTime(w.savedAt);
}
