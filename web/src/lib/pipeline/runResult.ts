// 結果檔（RunResult）：測試模式下載、命令列輸出、評分工具讀的都是這份。
// 組的時候一定拿掉任何 key；讀的時候檢查格式，壞掉的檔案給看得懂的錯誤。
import type { Episode, LineFlag, LineRecord, RunResult, StageName } from "./types";

/** 看起來像 key、token、密碼的欄位名稱 */
// 注意不要誤殺 inputTokens、outputTokens 這類用量欄位
const SECRET_KEY = /(api[-_]?key|secret|password|passwd|authorization|bearer|credential|(access|refresh|auth|id|session)[-_]?token|^token$|^keys?$)/i;
/** camelCase 或底線結尾是 Key 的欄位（anthropicKey、openai_key）也算 */
const SECRET_KEY_SUFFIX = /([a-z0-9]Key|_key)$/;
/** 看起來像 key 的字串值（各家 key 的開頭，或混在錯誤訊息裡） */
const SECRET_VALUE = /^(sk-|sk_|sk-ant-|sk-proj-|AIza|xai-|gsk_|ya29\.|Bearer\s)/;
const EMBEDDED_SECRET = /\b(?:sk-ant-[A-Za-z0-9_-]{6,}|sk-proj-[A-Za-z0-9_-]{6,}|sk-[A-Za-z0-9_-]{12,}|sk_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{10,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|ya29\.[0-9A-Za-z_-]{10,}|Bearer\s+[A-Za-z0-9._-]{8,})/;

/** 深層複製並拿掉像 key 的欄位和值；回傳拿掉了哪些路徑 */
export function stripSecrets<T>(v: T, path = ""): { value: T; removed: string[] } {
  const removed: string[] = [];
  const walk = (x: unknown, p: string): unknown => {
    if (typeof x === "string") {
      if (SECRET_VALUE.test(x.trim()) || EMBEDDED_SECRET.test(x)) {
        removed.push(p);
        return undefined;
      }
      return x;
    }
    if (Array.isArray(x)) return x.map((y, i) => walk(y, `${p}[${i}]`)).filter((y) => y !== undefined);
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(x)) {
        const kp = p ? `${p}.${k}` : k;
        if (SECRET_KEY.test(k) || SECRET_KEY_SUFFIX.test(k)) {
          removed.push(kp);
          continue;
        }
        const w = walk(val, kp);
        if (w !== undefined) out[k] = w;
      }
      return out;
    }
    return x;
  };
  return { value: walk(v, path) as T, removed };
}

export type BuildRunResultInput = {
  appVersion: string;
  sourceName: string;
  duration?: number;
  episode: Episode;
  usage?: RunResult["usage"];
  settings?: Record<string, unknown>;
  /** 測試時固定時間 */
  createdAt?: string;
};

/**
 * 組結果檔。settings 和 usage 會拿掉任何像 key 的欄位和值（欄位名含 apiKey、token、secret、password…，
 * 或值以 sk-、AIza、xai- 等開頭）。episode 不含 key（LineRecord 沒有放 key 的欄位），但也一樣檢查。
 */
export function buildRunResult(p: BuildRunResultInput): RunResult {
  const settings = stripSecrets(p.settings ?? {}).value;
  const usage = stripSecrets(p.usage ?? []).value;
  const episode = stripSecrets(p.episode).value;
  return {
    format: "subtitle-run",
    version: 1,
    appVersion: p.appVersion,
    createdAt: p.createdAt ?? new Date().toISOString(),
    sourceName: p.sourceName,
    ...(p.duration !== undefined ? { duration: p.duration } : {}),
    episode,
    usage,
    settings,
  };
}

const FLAGS: LineFlag[] = ["diverge", "name", "number", "brand", "punchline", "foreign", "novel", "hint-only", "glossary", "short", "long", "speaker-change", "lang-unsure"];
const STATUSES = ["auto", "needs_review", "reviewed", "marked"];
const SOURCES = ["main", "second", "third", "fourth"];
const LANGS = ["zh", "ms", "en"];
const STAGES: StageName[] = ["transcribe-main", "transcribe-second", "align", "glossary", "relisten", "judge", "lock", "translate-zh", "translate-ms", "qc"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 檢查一句的格式，回傳錯誤（空陣列代表沒問題） */
function lineErrors(l: unknown, i: number): string[] {
  const at = `第 ${i + 1} 句`;
  if (!isObj(l)) return [`${at}不是物件`];
  const e: string[] = [];
  if (typeof l.id !== "string" || !l.id) e.push(`${at}沒有 id`);
  if (!isNum(l.start) || !isNum(l.end)) e.push(`${at}的時間不是數字`);
  else if ((l.end as number) < (l.start as number)) e.push(`${at}的結束時間比開始早`);
  if (typeof l.source !== "string") e.push(`${at}沒有原文`);
  if (!Array.isArray(l.candidates)) e.push(`${at}沒有候選清單`);
  else
    (l.candidates as unknown[]).forEach((c, k) => {
      if (!isObj(c) || !SOURCES.includes(c.source as string) || typeof c.text !== "string") e.push(`${at}的第 ${k + 1} 個候選格式不對`);
    });
  if (!Array.isArray(l.flags) || (l.flags as unknown[]).some((f) => !FLAGS.includes(f as LineFlag))) e.push(`${at}的旗標不認得`);
  if (!STATUSES.includes(l.status as string)) e.push(`${at}的狀態不認得`);
  if (l.lang !== undefined && !LANGS.includes(l.lang as string)) e.push(`${at}的語言不認得`);
  return e;
}

/**
 * 檢查讀進來的結果檔。格式、版本、每句的必要欄位、id 不重複、時間依序都檢查；最多回報 20 個錯誤。
 * 也檢查有沒有混進 key（有的話算錯誤，請重新匯出）。
 */
export function validateRunResult(v: unknown): { ok: true; value: RunResult } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(v)) return { ok: false, errors: ["檔案內容不是 JSON 物件"] };
  if (v.format !== "subtitle-run") errors.push("不是 Audit 網頁版的結果檔（format 不是 subtitle-run）");
  if (v.version !== 1) errors.push(`結果檔版本 ${String(v.version)} 不認得，這個版本只讀得懂第 1 版`);
  if (typeof v.sourceName !== "string") errors.push("沒有來源檔名");
  if (typeof v.createdAt !== "string") errors.push("沒有建立時間");
  if (!Array.isArray(v.usage)) errors.push("沒有用量清單");
  if (!isObj(v.settings)) errors.push("沒有設定");
  const ep = v.episode;
  if (!isObj(ep)) errors.push("沒有這集的資料");
  else {
    if (ep.v !== 1) errors.push("這集的資料版本不認得");
    if (!Array.isArray(ep.terms)) errors.push("這集的名詞不是清單");
    if (ep.stages !== undefined && (!isObj(ep.stages) || Object.keys(ep.stages).some((k) => !STAGES.includes(k as StageName)))) errors.push("階段紀錄有不認得的階段");
    if (!Array.isArray(ep.lines)) errors.push("沒有句子清單");
    else {
      const lines = ep.lines as unknown[];
      lines.forEach((l, i) => errors.push(...lineErrors(l, i)));
      const ids = new Set<string>();
      let prevStart = -Infinity;
      lines.forEach((l, i) => {
        if (!isObj(l)) return;
        if (typeof l.id === "string") {
          if (ids.has(l.id)) errors.push(`第 ${i + 1} 句的 id ${l.id} 重複了`);
          ids.add(l.id);
        }
        if (isNum(l.start)) {
          if (l.start < prevStart - 0.001) errors.push(`第 ${i + 1} 句的時間比上一句早`);
          prevStart = l.start;
        }
      });
    }
  }
  if (stripSecrets(v).removed.length) errors.push("結果檔裡有看起來像 API key 的內容，請用新版重新匯出");
  if (errors.length) return { ok: false, errors: errors.slice(0, 20) };
  return { ok: true, value: v as unknown as RunResult };
}

/** 一句精簡的摘要（給紀錄頁、命令列用）：句數、要看的句數、各旗標句數 */
export function runSummary(r: RunResult): { lines: number; needsReview: number; flags: Partial<Record<LineFlag, number>> } {
  const lines: LineRecord[] = r.episode.lines;
  const flags: Partial<Record<LineFlag, number>> = {};
  for (const l of lines) for (const f of l.flags) flags[f] = (flags[f] ?? 0) + 1;
  return { lines: lines.length, needsReview: lines.filter((l) => l.status === "needs_review").length, flags };
}
