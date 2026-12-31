// 字幕錯字修正：依詞彙表找錯字（對應 SubtitleX 的 subtitle_corrector）。
// 每 40 條送一次，模型只回傳要改的行，比逐條送便宜很多。
import { convertLinesToTraditional } from "./exactsub";
import { kindKey } from "./presets";
import { uniqueIds } from "./srt";
import { noBlankRows } from "./twoRows";
import { type ApiProvider, AuthenticationError, ClaudeRefusalError, claudeText, geminiText, isAuthError, isQuotaError, openaiClient } from "./llm";

// gpt-4o 2027/1/14 停用，改用 OpenAI 目前的便宜模型
export const DEFAULT_CORRECTOR_MODEL = "gpt-6-luna";
export { DEFAULT_CORRECT_MODEL } from "./llm";
/** CCY 的詞彙表：長片上次用的風格是 CCY 才帶，其他人預設是空的 */
export const CCY_TERMS = [
  "Bidayuh", "Iban", "Melanau", "Kayan", "Kenyah", "Lun Bawang", "Long Sukang",
  "Dusun", "Rungus", "Orang Sungai", "Bajau", "Sarawak", "Kuching", "Sibu",
  "Bintulu", "Niah", "Miri", "Limbang", "Long San", "Sarikei", "Telok Melano",
  "Sabah", "Kota Kinabalu", "Kudat", "Sandakan", "Tawau", "Semporna", "Kundasang",
  "Uma Belor", "CCY", "種族奇事", "Gunung Kinabalu", "東馬", "沙巴", "沙拉越",
];
const TERMS_KEY = "atsub.correctionTerms";
const MAX_WORKERS = 5;
const ATTEMPTS = 3;

export function defaultTerms(): string[] {
  try {
    return localStorage.getItem(kindKey("long")) === "ccy-long" ? CCY_TERMS : [];
  } catch {
    return [];
  }
}

export function loadTerms(): string[] {
  try {
    const v = localStorage.getItem(TERMS_KEY);
    if (v) {
      const t = JSON.parse(v);
      if (Array.isArray(t) && t.length) return t;
    }
  } catch {
    // 用預設值
  }
  return defaultTerms();
}

export function saveTerms(terms: string[]) {
  localStorage.setItem(TERMS_KEY, JSON.stringify(terms));
}

export type Cue = { index: string; start: string; end: string; content: string };

export function parseCues(srt: string): Cue[] {
  // 時間後面直接空行的是沒有字的一句：不能把下一句的編號、時間當成它的字
  const re = /(\d+)\s*\n([0-9:,.]+)\s*-->\s*([0-9:,.]+)[^\S\n]*\n(?:([\s\S]*?)\n)??[^\S\n]*(?:\n|$)/g;
  // 檔案最後常常沒有空行，補上去才不會漏掉最後一句
  const text = srt.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimEnd() + "\n\n";
  return uniqueIds(Array.from(text.matchAll(re), (m) => ({ index: m[1], start: m[2], end: m[3], content: m[4] ?? "" })), "index");
}

export function validateSrt(srt: string): { ok: boolean; message: string } {
  const cues = parseCues(srt);
  if (!cues.length) return { ok: false, message: "檔案裡找不到字幕。（最後一條字幕後面需要一個空行）" };
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (!/^\d+$/.test(c.index.trim())) return { ok: false, message: `第 ${i + 1} 條的編號不正確：「${c.index.trim()}」` };
    const ts = /\d{1,2}:\d{2}:\d{2}[,.]\d{3}/;
    if (!ts.test(c.start) || !ts.test(c.end)) return { ok: false, message: `第 ${i + 1} 條的時間格式不正確：「${c.start} --> ${c.end}」` };
    if (!c.content.trim()) return { ok: false, message: `第 ${i + 1} 條沒有內容` };
  }
  return { ok: true, message: `共 ${cues.length} 條字幕` };
}

function parseTime(t: string): number {
  const parts = t.replace(",", ".").split(":");
  const [h, m, s] = parts.length === 3 ? parts : ["0", ...parts];
  const [sec, ms] = s.split(".");
  return +h * 3600 + +m * 60 + +sec + +(ms ?? 0) / 1000;
}

export function systemPrompt(terms: string[]): string {
  return `你是精確的字幕校對系統。只更正下面三種錯誤：
1. 地名、人名、民族名的錯誤寫法。
2. 修正術語列表裡的詞：列表的詞多半是英文，原文出現對應的中文或拼錯時，一律改成列表裡的寫法（例如列表有 "New York"，原文寫「紐約」也要改成 "New York"）。
3. 明顯的錯別字。

規則：
- 字幕已經是繁體中文，不要改簡繁、不要改標點、不要改語氣和句子結構，不要增刪內容。
- 每行的格式是「編號|字幕」，字幕裡的 ↵ 代表換行，要原樣保留。
- 只回傳需要改的行，格式一樣是「編號|改好的字幕」，一行一句，不要解釋。
- 全部都不用改就只回傳「無」。

修正術語列表：${terms.join(", ")}`;
}

export type CorrectedCue = Cue & { original: string };

/** 一次送幾條字幕。每次都要送規則和術語表，所以一批送多一點比較省錢。 */
export const CORRECT_BATCH = 40;

/** 讀模型回傳的「編號|字幕」，只收原本就有的編號。 */
export function parseCorrections(text: string, ids: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split("\n")) {
    const m = raw.trim().match(/^\[?(\d+)\]?\s*[|｜]\s*(.*)$/);
    if (!m || !ids.has(m[1])) continue;
    const t = m[2].trim();
    if (t) out.set(m[1], t.replace(/\s*↵\s*/g, "\n"));
  }
  return out;
}

async function askModel(provider: ApiProvider, apiKey: string, model: string, system: string, user: string, signal?: AbortSignal): Promise<string> {
  if (provider === "OpenAI") {
    const client = openaiClient(apiKey);
    const params: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };
    // 推理模型（gpt-5、gpt-6、o 系列）不接受自訂 temperature；gpt-6 用低推理強度就夠
    if (!/^(gpt-5|gpt-6|o1|o3)/.test(model.toLowerCase())) params.temperature = 0.1;
    if (/^gpt-6/.test(model.toLowerCase())) params.reasoning_effort = "low";
    const res = (await client.chat.completions.create(params as never, { signal })) as { choices: { message: { content: string | null } }[] };
    return res.choices[0]?.message?.content ?? "";
  }
  if (provider === "Gemini") return geminiText(apiKey, { model, system, messages: [{ role: "user", content: user }] }, signal);
  // 找錯字不需要深度思考，用低思考強度就夠，也比較快
  return claudeText(apiKey, { model, system, messages: [{ role: "user", content: user }], maxTokens: 8000, effort: "low" }, signal);
}

/** 再送一次可能會好的：斷線、太忙、限速。其他 4xx（內容太長、模型不存在）再送也一樣 */
function canRetry(e: unknown): boolean {
  if (e instanceof ClaudeRefusalError || e instanceof AuthenticationError || isAuthError(e) || isQuotaError(e)) return false;
  const status = (e as { status?: number })?.status;
  return !status || status >= 500 || status === 408 || status === 429;
}

export type Corrected = {
  cues: CorrectedCue[];
  changes: { index: string; original: string; corrected: string }[];
  /** 還沒檢查的句子（index）：那一批沒做成，字先照原本的 */
  left: string[];
  /** 為什麼沒做完；都做完就沒有 */
  error?: unknown;
};

type Ai = { provider: ApiProvider; apiKey: string; model: string };
type Hooks = { onProgress?: (f: number) => void; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> };

/** 檢查 cues 裡 only 列的句子（index），其他原樣留著。一批沒做成不影響別批 */
async function correct(ai: Ai, cues: CorrectedCue[], only: Set<string>, terms: string[], { onProgress, signal, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: Hooks): Promise<Corrected> {
  const system = systemPrompt(terms);
  const fixed = cues.map((c) => c.content);
  const todo = cues.flatMap((c, i) => (only.has(c.index) ? [i] : []));
  const batches: number[][] = [];
  for (let i = 0; i < todo.length; i += CORRECT_BATCH) batches.push(todo.slice(i, i + CORRECT_BATCH));
  const left = new Set(todo);
  let next = 0;
  let done = 0;
  let error: unknown;
  // key 不對、額度用完、按停止：再送也一樣，剩下的不要再送、再花錢
  let stop = false;
  let gaveUp = 0;
  const stopped = new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }));
  /** 一時太忙、斷線再試兩次；key 不對、額度用完、拒絕、按停止不試 */
  const ask = async (user: string): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await askModel(ai.provider, ai.apiKey, ai.model, system, user, signal);
      } catch (e) {
        if (attempt >= ATTEMPTS || stop || signal?.aborted || !canRetry(e)) throw e;
        await Promise.race([sleep(4000 * attempt), stopped]);
        if (stop || signal?.aborted) throw e;
      }
    }
  };
  const worker = async () => {
    while (next < batches.length && !stop && !signal?.aborted) {
      const batch = batches[next++];
      const ids = new Set(batch.map((i) => String(i + 1)));
      const user = `以下是要校對的字幕：\n\n${batch.map((i) => `${i + 1}|${cues[i].content.replace(/\n/g, " ↵ ")}`).join("\n")}`;
      try {
        for (const [id, t] of parseCorrections(await ask(user), ids)) fixed[+id - 1] = t;
        batch.forEach((i) => left.delete(i));
      } catch (e) {
        // 忙線、拒絕這一段：別批還是可以做；其他的每一批都會一樣
        const fatal = !canRetry(e) && !(e instanceof ClaudeRefusalError);
        // 要人處理的（key、額度）先說
        if (error === undefined || (fatal && !stop)) error = e;
        // 同時送的每一批都試了三次還是不行：對方現在就是不行，不要整份試完才說
        if (fatal || ++gaveUp >= MAX_WORKERS) stop = true;
      }
      done += batch.length;
      onProgress?.(done / todo.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_WORKERS, batches.length) }, worker));
  if (left.size && error === undefined) error = new Error("已停止");
  const undone = new Set([...left].map((i) => cues[i].index));
  const out = cues.map((c, i) => ({ ...c, content: fixed[i] || c.original })).sort((a, b) => parseTime(a.start) - parseTime(b.start));
  const changes = out.filter((c) => c.original !== c.content).map((c) => ({ index: c.index, original: c.original, corrected: c.content }));
  return { cues: out, changes, left: out.filter((c) => undone.has(c.index)).map((c) => c.index), ...(undone.size ? { error } : {}) };
}

/** 整份檢查一次。有幾批沒做成就先給做好的（left 是還沒檢查的）；一批都沒做成才丟出錯誤 */
export async function correctAll(
  provider: ApiProvider,
  apiKey: string,
  model: string,
  srt: string,
  terms: string[],
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
  sleep?: (ms: number) => Promise<void>,
): Promise<Corrected> {
  const cues = parseCues(srt);
  const originals = cues.map((c) => c.content.trim());
  // 簡體轉繁體在你的電腦上用 OpenCC 做，不花 AI 費用，模型只需要找錯字
  const traditional = await convertLinesToTraditional(originals);
  const all: CorrectedCue[] = cues.map((c, i) => ({ ...c, original: originals[i], content: traditional[i] }));
  const r = await correct({ provider, apiKey, model }, all, new Set(all.map((c) => c.index)), terms, { onProgress, signal, sleep });
  if (all.length && r.left.length === all.length) throw r.error;
  return r;
}

/** 只重送上次沒做成的那幾句，做好的不再送、不再花錢 */
export function correctLeft(ai: Ai, prev: Pick<Corrected, "cues" | "left">, terms: string[], hooks: Hooks = {}): Promise<Corrected> {
  return correct(ai, prev.cues, new Set(prev.left), terms, hooks);
}

/** 第幾條到第幾條，例如「第 41–80、121 條」 */
export function whichCues(cues: Pick<Cue, "index">[], ids: string[]): string {
  const on = new Set(ids);
  const runs: [string, string][] = [];
  let open = false;
  for (const c of cues) {
    if (!on.has(c.index)) open = false;
    else if (open) runs[runs.length - 1][1] = c.index;
    else {
      runs.push([c.index, c.index]);
      open = true;
    }
  }
  return runs.length ? `第 ${runs.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join("、")} 條` : "";
}

export function buildSrt(cues: { start: string; end: string; content: string }[]): string {
  return cues.map((c, i) => `${i + 1}\n${c.start} --> ${c.end}\n${noBlankRows(c.content)}\n`).join("\n");
}
