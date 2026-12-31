// 從 Premiere 來改字幕：面板在自己的電腦上開一個小門（127.0.0.1），這裡去拿聲音和字幕，改好再送回去。
// 聲音和字幕只在這台電腦裡走，不經過網路（按「請 Claude」的時候，字幕的文字由面板經過公司的伺服器送給 Claude）。網址裡的 k 是這一份專用的密碼：瀏覽紀錄裡會有，但只有這台電腦、這個網站用得到，面板收掉就失效。
// 面板那半在 Premiere 面板 的 uxp-plugin/src/core/web-edit.ts，兩邊的格式要一起改；講好的樣本在 test/fixtures/premiere-link.json，兩邊各放一份、都用它跑測試。
import { PREMIERE_TAB, tellPremiereTab } from "./premiereTab";
import { DEFAULT_PRESET, PRESET_KEY, type VideoKind, applyVariants, getPreset, kindKey, normalizePresetId, pickedKey, variantPairs } from "./presets";
import { applyReplacementsToLines } from "./exactsub";
import { CUT_TABLE_VERSION, type CutTable, fileKey } from "./cutscan";
import { glossaryRules, loadGlossary } from "./glossary";
import { madeBefore, openEntry } from "./reopen";
import { type SavedWork, loadWork, sameFile, saveWork, videoKey } from "./work";
import { type EpisodeNotes, readNotes } from "./notes";
import { hashString } from "./pipeline/stages";
import type { HeardPart } from "./pipeline/settle";
import type { Cue, Word } from "./transcribe";
import { toRows } from "./twoRows";

export type PremiereLink = { port: number; token: string };
/** 這個分頁正在改哪一份；存在分頁裡（sessionStorage），重新整理還在，別的分頁看不到 */
/** paid＝全部交給付費 AI；eleven＝只請 ElevenLabs 聽，字還是 Claude 改 */
export type PaidWay = "paid" | "eleven";
export type PremiereSession = PremiereLink & { name: string; video: string; cuts: number[]; from?: PremiereJob["from"]; color?: string; second?: string; notes?: EpisodeNotes; /** 人說不要等 Claude、要自己改：重新整理也不要又自己開始 */ self?: boolean; /** 面板選了付費的、還沒開始；開始了就拿掉，重新整理不會又花一次 */ way?: PaidWay; /** 什麼時候記的：舊分頁被 Chrome 收掉再點回來，它記的是舊的 */ at?: number; /** 付費的開始過：停掉或沒做成之後從面板再打開一頁，要停下來讓人選，不能自己又開始、也不能悄悄改走免費的。true 是以前存的，都是 paid */ tried?: PaidWay | boolean; /** 上次放回去的那一份（hashString）：重新整理之後沒改過，就不要再放一條一樣的 */ sent?: string };

/** 看得懂的格式是第幾版。多加一個可以沒有的欄位不用變；拿掉、改名、改意思才加一，而且網站要先上線 */
export const LINK_VERSION = 1;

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
  /** 雙語字幕的 text 裡有換行：上面一行、下面一行 */
  cues: { start: number; end: number; text: string }[];
  /** 每個字的時間；Audit 和時間軸上的沒有 */
  words: Word[];
  /** 畫面換了的時間 */
  cuts: number[];
  /** 在面板填的人名、地名；這集在講什麼（影片名稱）。舊的面板沒有 */
  names?: string;
  topic?: string;
  /** 這一集的剪輯腳本或現場文字稿：面板從 Drive 帶來的。舊的面板、沒綁影片的沒有 */
  notes?: EpisodeNotes;
  /** 在面板選了付費的：打開就直接做，不用再按一次（面板上寫了價錢） */
  way?: PaidWay;
  /** 面板請誰再聽一遍當對照（名字，寫在畫面上）；沒有＝這台 Mac 加裝的那個 */
  second?: string;
  /** 已經改好放回去過的那一份：不是草稿了，不要又自己請 AI 從頭改 */
  edited?: boolean;
  /** 時間軸上那條字幕本來上的顏色（#RRGGBB）：自己下載 SRT 時要帶著；放回去的由面板加 */
  color?: string;
};

const KEY = PREMIERE_TAB;
/** 一打開就先記住要連哪裡：改完權限重新整理，還知道要連誰 */
const LINK_KEY = "atsub.premiere.link";

function isValidLink(port: unknown, token: unknown): boolean {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535 && typeof token === "string" && /^[0-9a-f]{32,64}$/.test(token);
}

export function linkFromHash(hash: string): PremiereLink | null {
  const q = new URLSearchParams(hash.split("?")[1] ?? "");
  const port = Number(q.get("p"));
  const token = q.get("k") ?? "";
  return isValidLink(port, token) ? { port, token } : null;
}

export function loadSession(): PremiereSession | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as PremiereSession | null;
    return v && isValidLink(v.port, v.token) && typeof v.video === "string" && Array.isArray(v.cuts) ? v : null;
  } catch {
    return null;
  }
}
export function saveSession(v: PremiereSession | null) {
  const s = v && { ...v, at: Date.now() };
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // 存不了：重新整理之後要從面板再打開一次
  }
  if (s) keepDid(s);
  tellPremiereTab();
}

/** 人在這一份做過的決定：說過要自己改、放回去的是哪一版、付費的開始過沒有。
 *  面板每次都開新的分頁，只記在分頁裡的話，新的那一頁會從頭請 AI 再改一次、付費的再付一次 */
type Did = Pick<PremiereSession, "video" | "self" | "sent" | "way" | "tried" | "at">;
const DID = "atsub.premiere.did";
const didList = (): [string, Did][] => {
  try {
    const v = JSON.parse(localStorage.getItem(DID) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export function keepDid(s: PremiereSession) {
  const id = hashString(s.token);
  const did: Did = { video: s.video, self: s.self, sent: s.sent, way: s.way, tried: s.tried, at: s.at };
  try {
    localStorage.setItem(DID, JSON.stringify([[id, did], ...didList().filter(([x]) => x !== id)].slice(0, 30)));
  } catch {
    // 記不下來：新的分頁會再問一次
  }
}
/** 這一份以前做過的決定；第一次打開是 null */
export const didBefore = (token: string, video: string): Did | null => {
  const shared = didList().find(([x]) => x === hashString(token))?.[1];
  const b = shared?.video === video ? shared : null;
  // 這個分頁自己記的也看，用比較新的：共用的那一格可能存不進去；這一頁也可能是被 Chrome 收掉、剛點回來的舊的
  const mine = loadSession();
  const a = mine?.token === token && mine.video === video ? mine : null;
  return a && b ? ((b.at ?? 0) >= (a.at ?? 0) ? b : a) : (a ?? b);
};
export function loadLink(): PremiereLink | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(LINK_KEY) ?? "null") as PremiereLink | null;
    return v && isValidLink(v.port, v.token) ? { port: v.port, token: v.token } : null;
  } catch {
    return null;
  }
}
export function saveLink(l: PremiereLink) {
  try {
    sessionStorage.setItem(LINK_KEY, JSON.stringify({ port: l.port, token: l.token }));
  } catch {
    // 存不了：重新整理之後要從面板再打開一次
  }
}
export function forgetLink() {
  try {
    sessionStorage.removeItem(LINK_KEY);
  } catch {
    // 沒有就算了
  }
}
/** 現在開著的這個檔是不是從 Premiere 來的那一份 */
export function sessionFor(f: File | null): PremiereSession | null {
  const s = f && loadSession();
  return s && s.video === videoKey({ fileName: f.name, fileSize: f.size, fileModified: f.lastModified }) ? s : null;
}

/** asked：問了還沒按「允許」；blocked：按過不准；gone：面板關了、或這一份已經收掉了；stale：面板比這個網頁新；bad：給的東西看不懂 */
export class LinkError extends Error {
  why: "asked" | "blocked" | "gone" | "stale" | "bad";
  /** 那邊有回應，只是沒有這一份了（收起來了）；沒有回應是面板關著 */
  answered = false;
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

export async function knock(l: PremiereLink, path: string, init: RequestInit = {}): Promise<Response> {
  let r: Response;
  try {
    // 不要標 targetAddressSpace：舊版 Chrome 不認得會直接壞掉，不標就會自己問人（2026-12-23 用 Chrome 159 試過）
    r = await fetch(`http://127.0.0.1:${l.port}/${l.token}/${path}`, { cache: "no-store", credentials: "omit", ...init });
  } catch {
    const p = await permission();
    const before = worked === l.token || loadSession()?.token === l.token;
    throw new LinkError(p === "denied" ? "blocked" : p === "prompt" && !before ? "asked" : "gone");
  }
  // 別的程式剛好用了同一個號碼，或這一份已經收掉
  if (r.status === 404 || r.status === 403) throw Object.assign(new LinkError("gone"), { answered: true });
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
  // 網頁開著好幾天、面板先更新了：要更新的是網頁，不能叫人去更新面板
  if (typeof j?.v === "number" && j.v > LINK_VERSION) throw new LinkError("stale");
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
    ...(typeof j.names === "string" && j.names.trim() ? { names: j.names.trim().slice(0, 500) } : {}),
    ...(typeof j.topic === "string" && j.topic.trim() ? { topic: j.topic.trim().slice(0, 200) } : {}),
    ...(readNotes(j.notes) ? { notes: readNotes(j.notes) } : {}),
    ...(j.way === "paid" || j.way === "eleven" ? { way: j.way } : {}),
    ...(typeof j.second === "string" && j.second.trim() ? { second: j.second.trim().slice(0, 20) } : {}),
    ...(j.edited === true ? { edited: true } : {}),
    ...(typeof j.color === "string" && /^#[0-9a-f]{6}$/i.test(j.color) ? { color: j.color } : {}),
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

/** 面板現在開著嗎：有回應就算。那一份收掉了（404）也要算，它才說得出「已經收起來了」；不能叫人一直等 */
export const panelHere = (l: PremiereLink): Promise<boolean> =>
  knock(l, "job").then(
    (r) => (void r.body?.cancel(), true),
    (e) => (e as LinkError).answered === true,
  );

/** 放回去之後面板說的：放上時間軸了，或放不上去、為什麼。todo：收到了，但還要人自己做一步 */
export type SentBack = { ok: boolean; text: string; todo: boolean };
export async function sendBack(l: PremiereLink, srt: string): Promise<SentBack> {
  const r = await knock(l, "done", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ srt }) });
  const v = (await r.json().catch(() => null)) as Partial<SentBack> | null;
  if (!v || typeof v.text !== "string") throw new LinkError("bad", "Premiere 那邊沒有說放好了沒有，請回去看一下時間軸");
  return { ok: v.ok === true, text: v.text, todo: v.todo === true };
}

/** 面板能不能直接請 Claude（用公司的額度，不用複製貼上）。舊的面板、沒登入、公司以外的帳號都是不能 */
export async function panelClaude(l: PremiereLink): Promise<boolean> {
  const v = (await knock(l, "claude").then((r) => r.json()).catch(() => null)) as { ready?: unknown } | null;
  return v?.ready === true;
}
/** 請面板去問 Claude，等它寫完（好幾分鐘）。做不成就丟出給人看的一句話 */
export async function askPanel(l: PremiereLink, prompt: string, signal?: AbortSignal): Promise<string> {
  const says = "跟 Premiere 斷線了。面板還開著的話再按一次，已經寫好的會直接拿到。";
  const r = await knock(l, "ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }), signal }).catch(() => {
    throw new Error(says);
  });
  const v = (await r.json().catch(() => null)) as { ok?: unknown; text?: unknown; usd?: unknown } | null;
  if (typeof v?.text !== "string") throw new Error(says);
  if (v.ok !== true) throw new Error(v.text);
  if (num(v.usd) && v.usd > 0) addSpent(l.token, v.usd);
  return v.text;
}

/** 這一份一共用了多少公司額度（美元，伺服器估的）：改字幕、寫馬來文、找怪句子加起來。舊的面板、算不出來的沒有 */
const SPENT = "atsub.premiere.spent";
const spentList = (): [string, number][] => {
  try {
    const v = JSON.parse(localStorage.getItem(SPENT) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export const spentOn = (token: string): number => spentList().find(([x]) => x === hashString(token))?.[1] ?? 0;
function addSpent(token: string, usd: number) {
  const id = hashString(token);
  const all = spentOn(token) + usd;
  try {
    localStorage.setItem(SPENT, JSON.stringify([[id, all], ...spentList().filter(([x]) => x !== id)].slice(0, 30)));
  } catch {
    // 記不下來：不說就好
  }
}
/** 和面板上寫的一樣（Premiere 面板 的 core/check-list.ts） */
export const spentText = (usd: number): string => (usd <= 0 ? "" : usd < 0.01 ? "用了不到 US$0.01 的公司額度。" : `大約用了 US$${usd.toFixed(2)} 的公司額度。`);

/** 面板在這台 Mac 用 Whisper 再聽一遍的狀況（面板那半：cep-plugin/src/web-edit.ts 的 more）。舊的面板、沒裝的都是 missing */
export type MacEar = { state: "missing" | "ready" | "running" | "done" | "failed"; value: number; parts: HeardPart[]; /** 沒聽成的原因 */ text?: string };
/** start：還沒開始就開始聽；不加只是看看。問的時候面板才會一直聽，沒人問它自己會停 */
export async function macEar(l: PremiereLink, start = false): Promise<MacEar> {
  const v = (await knock(l, start ? "more?start=1" : "more")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as Partial<MacEar> | null;
  const state = (["ready", "running", "done", "failed"] as const).find((x) => x === v?.state) ?? "missing";
  return { state, value: num(v?.value) ? Math.min(1, v.value) : 0, parts: timed(v?.parts), ...(typeof v?.text === "string" && v.text ? { text: v.text.slice(0, 200) } : {}) };
}
/** 請這台 Mac 再聽一遍，聽完才回來。沒裝是 null；聽不成回原因（字串）：少一個耳朵照樣做，但是要說出來 */
export async function hearOnMac(l: PremiereLink, { signal, onProgress, every = 1500 }: { signal: AbortSignal; onProgress: (value: number) => void; /** 多久問一次（毫秒） */ every?: number }): Promise<HeardPart[] | string | null> {
  let began = false;
  for (let quiet = 0; !signal.aborted; ) {
    const e = await macEar(l, true);
    if (e.state === "done") return e.parts.length ? e.parts : "沒有聽到有人講話";
    // 一次沒問到可能只是電腦忙；連續三次才算面板不在了
    if (e.state === "failed") return e.text ?? "原因不明";
    if (e.state === "missing" && ++quiet >= 3) return began ? "面板關掉了，或 Premiere 沒有回應" : null;
    if (e.state === "running") {
      began = true;
      quiet = 0;
      onProgress(e.value);
    }
    await new Promise<void>((r) => {
      const t = setTimeout(r, every);
      signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
    });
  }
  return null;
}

const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
/**
 * 三分鐘以內、或直式的當短片；風格用上次選的那一個。
 * 中文長片：沒有自己選過長片風格的人用 CCY 的寫法。面板是公司自己用的，第一次打開的同事不該變成「一般長影片」
 * （會留標點、外語不翻中文），而且從 Premiere 來沒有「準備」那一頁可以改。
 */
function presetFor(job: PremiereJob) {
  const kind: VideoKind = (job.vertical ?? job.seconds <= 180) ? "short" : "long";
  if (kind === "long" && ["zh", "cn", "hk"].includes(job.language) && get(pickedKey("long")) === null) return getPreset("ccy-long");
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
    cues: tidy(toRows(job.cues), preset.id, job.from),
    result: { words: job.words, segments: job.cues, text: job.cues.map((c) => c.text).join("\n") },
    // 面板送來之前已經把換句貼到切鏡了；網頁這邊沒有畫面，不要再移
    cutAligned: true,
    downloaded: false,
    ...(job.names ? { names: job.names } : {}),
    ...(job.topic ? { topic: job.topic } : {}),
  };
}

/** 面板讀到的切鏡 → 「對齊鏡頭」用的切點表：沒有影片檔也能貼齊 */
export const cutTableOf = (s: PremiereSession, f: File, seconds: number): CutTable => ({ fileKey: fileKey(f), duration: seconds, cuts: s.cuts, scannedUntil: seconds, scanned: [[0, seconds]] as CutTable["scanned"], version: CUT_TABLE_VERSION });

/** SRT 每一行字加上顏色，寫法和 CCY 定稿一樣；沒有顏色就原樣 */
export const paintSrt = (srt: string, color?: string): string =>
  color ? srt.replace(/^(.*-->.*)\n([^\n]+(?:\n[^\n]+)*)/gm, (_, time: string, rows: string) => `${time}\n${rows.split("\n").map((r) => `<font color=${color}FF>${r}</font>`).join("\n")}`) : srt;

/** 字是誰聽的：存進紀錄時寫清楚，不要寫成網站自己的服務 */
export const HEARD_BY: Record<PremiereJob["from"], string> = { local: "這台 Mac 免費轉", audit: "Audit", timeline: "時間軸上的字幕" };

/**
 * 這一份之前改過沒有：自動存檔那一格、或搬進「紀錄」的（中間做過別支影片），有就接著改，不要用面板那份蓋掉。
 * 紀錄不留每個字的時間，從面板給的補回來。回傳接回來的是哪裡的；沒有就 null。
 */
export async function resumeWork(job: PremiereJob, f: File): Promise<"here" | "history" | null> {
  const w = loadWork();
  if (w && sameFile(f, w)) return "here";
  const e = await madeBefore(f);
  if (!e) return null;
  await openEntry(e);
  const back = loadWork();
  if (!back || !sameFile(f, back)) return null;
  // 紀錄裡沒有的從面板給的補回來。人名、影片名稱也要：付費的寫到一半，少了它就當成另一種設定，寫好的會整份重付
  const plain = workFromJob(job, f);
  saveWork({ ...back, ...(back.result?.words.length ? {} : { result: plain.result }), names: back.names ?? plain.names, topic: back.topic ?? plain.topic });
  return "history";
}
