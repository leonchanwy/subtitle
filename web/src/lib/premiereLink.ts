// 從 Premiere 來改字幕：面板在自己的電腦上開一個小門（127.0.0.1），這裡去拿聲音和字幕，改好再送回去。
// 聲音和字幕只在這台電腦裡走，不經過網路。網址裡的 k 是這一次專用的密碼，用完就沒了。
// 面板那半在 sweetice-premiere 的 uxp-plugin/src/core/web-edit.ts，兩邊的格式要一起改。
import { DEFAULT_PRESET, PRESET_KEY, type VideoKind, applyVariants, getPreset, kindKey, normalizePresetId, variantPairs } from "./presets";
import { applyReplacementsToLines } from "./exactsub";
import { CUT_TABLE_VERSION, type CutTable, fileKey } from "./cutscan";
import { glossaryRules, loadGlossary } from "./glossary";
import { type SavedWork, sameFile, videoKey } from "./work";
import type { Cue, Word } from "./transcribe";

export type PremiereLink = { port: number; token: string };
/** 這個分頁正在改哪一份；存在分頁裡（sessionStorage），重新整理還在，別的分頁看不到 */
export type PremiereSession = PremiereLink & { name: string; video: string; cuts: number[] };

/** 面板給的那一份。時間都是秒，從送來的聲音的開頭算 */
export type PremiereJob = {
  v: 1;
  /** 時間軸的名字 */
  name: string;
  /** 什麼時候做的（毫秒）：重新整理之後認得是同一份 */
  made: number;
  seconds: number;
  /** 字是哪來的：這台 Mac 的免費模型、Audit、時間軸上本來就有的 */
  from: "local" | "audit" | "timeline";
  language: string;
  vertical?: boolean;
  cues: { start: number; end: number; text: string }[];
  /** 每個字的時間；Audit 和時間軸上的沒有 */
  words: Word[];
  /** 畫面換了的時間 */
  cuts: number[];
};

const KEY = "atsub.premiere";

export function linkFromHash(hash: string): PremiereLink | null {
  const q = new URLSearchParams(hash.split("?")[1] ?? "");
  const port = Number(q.get("p"));
  const token = q.get("k") ?? "";
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[0-9a-f]{32,64}$/.test(token) ? { port, token } : null;
}

export function loadSession(): PremiereSession | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as PremiereSession | null;
    return v && Number.isInteger(v.port) && typeof v.token === "string" && typeof v.video === "string" && Array.isArray(v.cuts) ? v : null;
  } catch {
    return null;
  }
}
export function saveSession(s: PremiereSession | null) {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // 存不了：重新整理之後要從面板再打開一次
  }
}
/** 現在開著的這個檔是不是從 Premiere 來的那一份 */
export function sessionFor(f: File | null): PremiereSession | null {
  const s = f && loadSession();
  return s && s.video === videoKey({ fileName: f.name, fileSize: f.size, fileModified: f.lastModified }) ? s : null;
}

/** blocked：瀏覽器沒有准這個網站連這台電腦；gone：面板關了、或這一份已經收掉了；bad：給的東西看不懂 */
export class LinkError extends Error {
  why: "blocked" | "gone" | "bad";
  /** says：比種類更清楚的一句話；沒有就由畫面照種類說 */
  constructor(why: LinkError["why"], says = "") {
    super(says);
    this.why = why;
  }
}

/** Chrome 有沒有准。新版叫 loopback-network，舊版叫 local-network-access；問不到的瀏覽器不用准 */
export async function permission(): Promise<PermissionState | "none"> {
  for (const name of ["loopback-network", "local-network-access"]) {
    try {
      return (await navigator.permissions.query({ name } as unknown as PermissionDescriptor)).state;
    } catch {
      // 這個瀏覽器沒有這一種
    }
  }
  return "none";
}

/** 這個分頁連成功過的那一份：之後連不到就是面板關了，不是瀏覽器沒准 */
let worked = "";

async function knock(l: PremiereLink, path: string, init: RequestInit = {}): Promise<Response> {
  let r: Response;
  try {
    // 不要標 targetAddressSpace：舊版 Chrome 不認得會直接壞掉，不標就會自己問人（2026-12-23 用 Chrome 159 試過）
    r = await fetch(`http://127.0.0.1:${l.port}/${l.token}/${path}`, { cache: "no-store", credentials: "omit", ...init });
  } catch {
    const p = await permission();
    const before = worked === l.token || loadSession()?.token === l.token;
    throw new LinkError(p === "denied" || (p === "prompt" && !before) ? "blocked" : "gone");
  }
  // 別的程式剛好用了同一個號碼，或這一份已經收掉
  if (r.status === 404 || r.status === 403) throw new LinkError("gone");
  worked = l.token;
  return r;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
type Timed = { start: number; end: number; text: string };
const timed = (list: unknown): Timed[] =>
  (Array.isArray(list) ? (list as Partial<Timed>[]) : [])
    .filter((x): x is Timed => !!x && num(x.start) && num(x.end) && x.end >= x.start && typeof x.text === "string" && !!x.text.trim())
    .map(({ start, end, text }) => ({ start, end, text }))
    .sort((a, b) => a.start - b.start);

export function readJob(v: unknown): PremiereJob {
  const j = v as Partial<PremiereJob> | null;
  if (!j || j.v !== 1 || typeof j.name !== "string" || !num(j.made) || !num(j.seconds)) throw new LinkError("bad");
  const cues = timed(j.cues).filter((c) => c.end > c.start);
  if (!cues.length) throw new LinkError("bad", "裡面沒有字幕");
  return {
    v: 1,
    name: j.name.trim().slice(0, 200) || "時間軸",
    made: j.made,
    seconds: j.seconds,
    from: j.from === "local" || j.from === "audit" ? j.from : "timeline",
    language: typeof j.language === "string" ? j.language : "zh",
    ...(typeof j.vertical === "boolean" ? { vertical: j.vertical } : {}),
    cues,
    words: timed(j.words),
    cuts: (Array.isArray(j.cuts) ? j.cuts : []).filter(num).sort((a, b) => a - b),
  };
}

export async function fetchJob(l: PremiereLink): Promise<PremiereJob> {
  const r = await knock(l, "job");
  if (!r.ok) throw new LinkError("gone");
  return readJob(await r.json().catch(() => null));
}

export async function fetchAudio(l: PremiereLink, job: PremiereJob): Promise<File> {
  const r = await knock(l, "audio");
  if (!r.ok) throw new LinkError("gone");
  const blob = await r.blob().catch(() => {
    throw new LinkError("gone");
  });
  // 檔名就是時間軸的名字：下載的 SRT、紀錄裡都看得懂。斜線會被當成資料夾
  return new File([blob], `${job.name.replace(/[\\/:*?"<>|]+/g, "_")}.mp3`, { type: "audio/mpeg", lastModified: job.made });
}

/** 放回去之後面板說的：放上時間軸了，或放不上去、為什麼 */
export type SentBack = { ok: boolean; text: string };
export async function sendBack(l: PremiereLink, srt: string): Promise<SentBack> {
  const r = await knock(l, "done", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ srt }) });
  const v = (await r.json().catch(() => null)) as Partial<SentBack> | null;
  if (!v || typeof v.text !== "string") throw new LinkError("bad", "Premiere 那邊沒有說放好了沒有，請回去看一下時間軸");
  return { ok: v.ok === true, text: v.text };
}

const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
/** 三分鐘以內、或直式的當短片；風格用上次選的那一個 */
function presetFor(job: PremiereJob) {
  const kind: VideoKind = (job.vertical ?? job.seconds <= 180) ? "short" : "long";
  const last = [get(kindKey(kind)), get(PRESET_KEY)].map(normalizePresetId).find((id) => id && getPreset(id).kind === kind);
  return getPreset(last ?? (kind === "short" ? "short-show" : DEFAULT_PRESET));
}

/** 電腦聽的先套名詞表和用字表；時間軸上本來就有的是人校對過的，一個字都不動 */
function tidy(cues: Cue[], presetId: PremiereWork["presetId"], from: PremiereJob["from"]): Cue[] {
  if (from === "timeline") return cues;
  const { replacements } = glossaryRules(loadGlossary(presetId));
  const texts = replacements.length ? applyReplacementsToLines(cues.map((c) => c.text), replacements) : cues.map((c) => c.text);
  const pairs = variantPairs(getPreset(presetId).variants);
  return cues.map((c, i) => ({ ...c, text: applyVariants(texts[i] ?? c.text, pairs) }));
}

type PremiereWork = Omit<SavedWork, "v" | "savedAt" | "presetId"> & { presetId: ReturnType<typeof getPreset>["id"] };
const LANGS: Record<string, string> = { zh: "zh", cn: "zh", hk: "yue", en: "en", ms: "ms", ja: "ja", ko: "ko" };

/** 面板給的 → 校對頁認得的一份工作（當成已經轉錄好、斷好句） */
export function workFromJob(job: PremiereJob, f: File): PremiereWork {
  const preset = presetFor(job);
  return {
    fileName: f.name,
    fileSize: f.size,
    fileModified: f.lastModified,
    step: 2,
    presetId: preset.id,
    language: LANGS[job.language] ?? "",
    mode: "rule",
    cues: tidy(job.cues, preset.id, job.from),
    result: { words: job.words, segments: job.cues, text: job.cues.map((c) => c.text).join("\n") },
    // 面板送來之前已經把換句貼到切鏡了；網頁這邊沒有畫面，不要再移
    cutAligned: true,
    downloaded: false,
  };
}

/** 面板讀到的切鏡 → 「對齊鏡頭」用的切點表：沒有影片檔也能貼齊 */
export const cutTableOf = (s: PremiereSession, f: File, seconds: number): CutTable => ({ fileKey: fileKey(f), duration: seconds, cuts: s.cuts, scannedUntil: seconds, scanned: [[0, seconds]] as CutTable["scanned"], version: CUT_TABLE_VERSION });

/** 重新整理過：之前改的還在這個瀏覽器裡，就接著改，不要用面板那份蓋掉 */
export const keepsWork = (w: SavedWork | null, f: File): boolean => !!w && sameFile(f, w);
