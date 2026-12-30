// 翻譯階段：從鎖定的原文（原話版）產生中文行和馬來文行。不依賴畫面，Node 命令列也能跑。
//
// 每句照實際講的語言處理：
// - 講華文的句子：中文行就是原話（程式直接填，不送模型），只翻馬來文。
//   做全中文版時，原話裡夾雜的英文、馬來文詞要寫成中文，這種句子的中文行才送模型。
// - 講馬來文的句子：馬來文行就是原話（程式只整理標點和大小寫），只翻中文意思。
// - 講英文的句子：兩行都翻。
// 原話版、全中文版、雙語版是同一份資料的三種輸出（見 lock.ts 的 linesToSrt），不會各自重新跑模型。
// 規則、語體、長度上限、分組、對照表、縮短請求、可疑句都沿用 zhms.ts。
import { llmCost, type LockedPlanStats } from "../cost";
import {
  AuthenticationError,
  ClaudeRefusalError,
  QuotaExceededError,
  type ApiProvider,
  CLAUDE_MAX_TOKENS,
  anthropicClient,
  badKeyMessage,
  geminiText,
  isAuthError,
  isQuotaError,
  isReasoningModel,
  openaiClient,
  quotaMessage,
  supportsSamplingParams,
} from "../llm";
import { Stuck } from "../deadline";
import { extractJson } from "../translator";
import {
  type TranslateFlagKind, type ZhMsCue,
  type ZhMsLine,
  type ZhMsRaw,
  type ZhMsSetup,
  UNCLEAR_MARKER,
  applyFixes,
  batchRanges,
  buildFixUser,
  buildZhMsUser,
  finishLines,
  finishZhMeaning,
  fixItems,
  fixSchema,
  fixSystemPrompt,
  lockedSystemPrompt,
  markGroups,
  pairsFor,
  parseFix,
  parseZhMs,
  zhmsSchema,
} from "../zhms";
import { canTranslate, setTranslation } from "./lock";
import type { Lang, LineRecord, RunResult, TranslatedLine } from "./types";

/** 要做哪一種：zh 只要全中文版（不翻馬來文，比較省）；bilingual 中文行和馬來文行都要 */
export type TranslateTarget = "zh" | "bilingual";
/** 雙語的中文行：zh 全中文（夾雜的外語詞也寫成中文）、source 原話 */
export type ZhRowChoice = "zh" | "source";

type Row = "zh" | "ms";

/** 實際呼叫模型：回傳文字和用量（沒有用量時由這裡從字數估） */
export type AskFn = (req: { system: string; user: string; schema: object; kind: "translate" | "fix" }) => Promise<{ text: string; inputTokens?: number; outputTokens?: number }>;

export type TranslateLinesOptions = {
  apiKey: string;
  provider: ApiProvider;
  model: string;
  target: TranslateTarget;
  /** 雙語的中文行用哪一版（只要全中文版時一律是 zh）；預設 zh */
  zhRow?: ZhRowChoice;
  /** 馬來文規則、語體、對照表、人名、用字表、風格（和 zhms.ts 一樣；每句上限和語言由這裡從 LineRecord 算） */
  setup: Omit<ZhMsSetup, "budgets" | "langs">;
  /** 停留幾秒的句子馬來文最多幾個字元；沒給就一律 42 */
  budgetOf?: (sec: number) => number;
  /** 從中文行翻（Episode.zhMain）：中文行是人校對過的定稿，不送出去重寫；原話只當參考 */
  fromZh?: boolean;
  /** 模型回空白的行也記下來（unsure 有原因、text 空的），由人填；沒開就下次再送一次 */
  keepBlank?: boolean;
  /** 只處理這些 id */
  ids?: string[];
  /** 只處理原文改過、翻譯要更新的句子（retranslateStale 用） */
  onlyStale?: boolean;
  /** 每批幾句，預設 30 */
  batchSize?: number;
  /** 同時送幾批，預設 3 */
  concurrency?: number;
  reasoningEffort?: string | null;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** 換掉實際呼叫模型的方式（測試、命令列） */
  ask?: AskFn;
  sleep?: (ms: number) => Promise<void>;
};

export type LineTranslateFlag = { id: string; row: Row; kind: TranslateFlagKind; msg: string };

export type TranslateLinesResult = {
  lines: LineRecord[];
  /** 這次由程式寫入的行數（講的語言那一行還沒填或要更新的） */
  filled: { zh: number; ms: number };
  /** 直接用原話、不送模型的行數（這次處理的句子裡，講華文的中文行、講馬來文的馬來文行） */
  spoken: { zh: number; ms: number };
  /** 送模型的行數 */
  asked: { zh: number; ms: number };
  /** 要人確認的地方（可能轉錄錯、縮短後還是太長、沒照對照表、外語句沒有中文意思） */
  flags: LineTranslateFlag[];
  /** 失敗的批次：那些句子的翻譯沒有寫入，下次再翻會重送 */
  failures: { ids: string[]; message: string }[];
  /** key 無效、額度用完：後面的批次都停了 */
  fatalError: string | null;
  /** 和 RunResult.usage 一樣的格式；一次呼叫同時回中文和馬來文時，用量照兩行的句數分給 translate-zh 和 translate-ms */
  usage: RunResult["usage"];
  costUsd: number | null;
};

export const TRANSLATE_BATCH = 30;
const CONTEXT_SIZE = 3;
const RETRY_ATTEMPTS = 3;
const FIX_CHUNK = 40;
/** 這幾個詞在中文字幕裡照原文寫（長影片字幕標準） */
const ALWAYS_KEEP = new Set(["ok", "rm", "lrt"]);

const langOf = (l: LineRecord): Lang => l.lang ?? "zh";
const pending = (t: TranslatedLine | null | undefined) => !t?.text?.trim() || !!t.stale;
/** 模型標成可疑、沒寫出來的行（unsure 有原因、text 空的）算處理過了，不會每次重送；要重翻請指定 ids */
const settled = (t: TranslatedLine | null | undefined) => !!t && !t.stale && (!!t.text?.trim() || !!t.unsure);

/** 對照表、人名裡的英文字：華文句裡出現這些詞不算夾雜外語 */
export function keepWords(setup: Pick<ZhMsSetup, "pairs" | "people">): Set<string> {
  const out = new Set<string>();
  const add = (s: string) => {
    for (const w of s.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []) out.add(w.toLowerCase());
  };
  for (const [a, b] of setup.pairs) (add(a), add(b));
  for (const p of setup.people ?? []) add(p);
  return out;
}

/**
 * 華文句裡夾雜、全中文版要寫成中文的英文或馬來文詞。
 * 不算的：對照表和人名裡的詞、OK／RM／LRT、全大寫的縮寫。大寫開頭的詞可能是地名、族群名（Brickfields、Jawa），
 * 也可能是人名、品牌，送給模型決定要不要寫成中文。
 */
export function foreignWords(text: string, keep: Set<string> = new Set()): string[] {
  // 日文假名（例如聽到「いただきます」）也要寫成中文
  return (text.match(/[A-Za-z][A-Za-z'’-]*|[\u3041-\u309f\u30a1-\u30fa\u30fc]+/g) ?? []).filter((w) => {
    const lw = w.toLowerCase();
    if (keep.has(lw) || ALWAYS_KEEP.has(lw)) return false;
    return !(w.length > 1 && /[A-Z]/.test(w) && w === w.toUpperCase());
  });
}

/**
 * 可能講到馬幣金額：八塊、三塊半、十到十五塊，或省略單位的「一千五」「兩千三」。CCY 定稿寫成 RM 加數字，所以中文行要送模型，
 * 是不是價錢由模型看前後文決定。「幾百塊」這種約數不算。
 */
export const hasAmount = (text: string) => {
  const t = text.replace(/幾[十百千]*塊/g, "");
  return /[零一二兩三四五六七八九十百千半\d]\s*(塊|令吉)/.test(t) || /[百千][一二三四五六七八九](?![十百千])/.test(t);
};

/** fill：這次要由程式寫入的行；need：要送模型的行；spoken：直接用原話、不送模型的行（講的語言那一行） */
type LinePlan = { fill: Row[]; need: Row[]; spoken?: Row[] };

/** 從中文行翻的時候翻哪些字：和校對頁顯示的一樣，沒寫成的句子就是原話 */
const zhShown = (l: LineRecord) => l.zh?.text?.trim() || l.source;
/** 從中文行翻的時候，馬來文行寫過了沒有 */
export const msWritten = (l: LineRecord) => settled(l.ms) && ((l.lang ?? "zh") !== "ms" || !!l.ms?.model);

/**
 * 每句要做什麼：fill 是程式直接填的行（講的語言那一行），need 是要送模型的行。
 * 只看鎖定了的句子；已經有翻譯、沒過期的行不重做。
 */
export function lineNeeds(l: LineRecord, o: { target: TranslateTarget; zhRow?: ZhRowChoice; keep?: Set<string>; onlyStale?: boolean; fromZh?: boolean }): LinePlan {
  if (!canTranslate(l)) return { fill: [], need: [] };
  if (o.onlyStale && !(l.zh?.stale || l.ms?.stale)) return { fill: [], need: [] };
  // 中文行就是定稿：不管講哪種語言，只差馬來文行。講馬來文的句子，直接抄轉錄的原話不算寫過
  // 沒寫成的句子（中文行是空的）：剪輯看到的、按沒問題的就是原話，照那份填
  if (o.fromZh) return { fill: l.zh?.text?.trim() ? [] : ["zh"], need: o.target === "bilingual" && !msWritten(l) ? ["ms"] : [] };
  const plan = needsOf(l, o);
  const lang = langOf(l);
  const spoken: Row[] = [];
  if (lang === "zh" && !plan.need.includes("zh") && !l.zh?.model) spoken.push("zh");
  if (lang === "ms" && o.target === "bilingual" && !l.ms?.model) spoken.push("ms");
  return spoken.length ? { ...plan, spoken } : plan;
}

function needsOf(l: LineRecord, o: { target: TranslateTarget; zhRow?: ZhRowChoice; keep?: Set<string>; onlyStale?: boolean }): LinePlan {
  const lang = langOf(l);
  const fullZh = o.target === "zh" || (o.zhRow ?? "zh") === "zh";
  const wantMs = o.target === "bilingual";
  const fill: Row[] = [];
  const need: Row[] = [];
  if (lang === "zh") {
    const mixed = fullZh && (foreignWords(l.source, o.keep).length > 0 || hasAmount(l.source));
    // 全中文版：夾雜外語詞、講到金額的華文句，中文行要模型寫過（有 model）才算好
    if (mixed && !(l.zh?.model && !l.zh.stale && l.zh.text?.trim())) need.push("zh");
    else if (!mixed && (pending(l.zh) || (!l.zh?.model && l.zh?.text !== l.source))) fill.push("zh");
    if (wantMs && !settled(l.ms)) need.push("ms");
  } else if (lang === "ms") {
    if (!settled(l.zh)) need.push("zh");
    // 馬來文行用原話，只整理標點和大小寫（不送模型）：還沒整理過、或原文改過才做
    if (wantMs && !l.ms?.model && (pending(l.ms) || l.ms?.text === l.source)) fill.push("ms");
  } else {
    if (!settled(l.zh)) need.push("zh");
    if (wantMs && !settled(l.ms)) need.push("ms");
  }
  return { fill, need };
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const countText = (s: string) => {
  let cjk = 0;
  let latin = 0;
  for (const ch of s) {
    if (CJK.test(ch)) cjk++;
    else if (/[A-Za-z]/.test(ch)) latin++;
  }
  return { cjk, latin };
};

export type TranslationPlan = LockedPlanStats & {
  /** 這次由程式寫入的行數（講的語言那一行還沒填或要更新的） */
  filled: { zh: number; ms: number };
  /** 直接用原話、不送模型的行數（講華文的中文行、講馬來文的馬來文行） */
  spoken: { zh: number; ms: number };
  /** 要送模型的句子 */
  ids: string[];
};

/** 這次要送模型的內容（算費用用）和直接用原話的行數 */
export function planTranslation(
  lines: LineRecord[],
  o: { target: TranslateTarget; zhRow?: ZhRowChoice; keep?: Set<string>; onlyStale?: boolean; ids?: string[]; fromZh?: boolean },
): TranslationPlan {
  const only = o.ids ? new Set(o.ids) : null;
  const p: TranslationPlan = {
    send: 0,
    cjk: 0,
    latin: 0,
    ms: { n: 0, cjk: 0, latin: 0 },
    zh: { n: 0, cjk: 0, latin: 0 },
    filled: { zh: 0, ms: 0 },
    spoken: { zh: 0, ms: 0 },
    ids: [],
  };
  for (const l of lines) {
    if (only && !only.has(l.id)) continue;
    const { fill, need, spoken } = lineNeeds(l, o);
    for (const r of fill) p.filled[r]++;
    for (const r of spoken ?? []) p.spoken[r]++;
    if (!need.length) continue;
    const c = countText(o.fromZh ? zhShown(l) : l.source);
    p.send++;
    p.ids.push(l.id);
    p.cjk += c.cjk;
    p.latin += c.latin;
    for (const r of need) {
      p[r].n++;
      p[r].cjk += c.cjk;
      p[r].latin += c.latin;
    }
  }
  return p;
}

/** 原文改過、翻譯要更新的句子（只算這次要做的輸出用得到的行） */
export function staleLineIds(lines: LineRecord[], target: TranslateTarget): string[] {
  return lines.filter((l) => canTranslate(l) && (l.zh?.stale || (target === "bilingual" && l.ms?.stale))).map((l) => l.id);
}

// ---------------- 呼叫模型 ----------------

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const INSTRUCTION_SUFFIX = "\n\n請直接輸出符合格式的 JSON，不要包含任何解釋、備註或 markdown 標籤。";

/** 沒有用量時用字數估 token：中文一個字約 1.3、其他每 4 個字元約 1 */
export function estimateTokens(s: string): number {
  const { cjk } = countText(s);
  return Math.round(cjk * 1.3 + (s.length - cjk) / 4);
}

/** 照服務呼叫模型，回傳文字和用量 */
export function defaultAsk(o: Pick<TranslateLinesOptions, "apiKey" | "provider" | "model" | "reasoningEffort" | "signal">): AskFn {
  return async ({ system, user, schema }) => {
    if (o.provider === "Claude") {
      const client = anthropicClient(o.apiKey);
      const body = { model: o.model, max_tokens: CLAUDE_MAX_TOKENS, system, messages: [{ role: "user" as const, content: user }] };
      // Opus 5.5、Sonnet 5.5 開伺服器端備援（和 llm.ts 的 claudeText 一樣）
      const fallback = o.model === "claude-opus-5-5" || o.model === "claude-sonnet-5-5";
      const res = fallback
        ? await client.beta.messages.create({ ...body, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, { signal: o.signal })
        : await client.messages.create(body, { signal: o.signal });
      if (res.stop_reason === "refusal") throw new ClaudeRefusalError("Claude 拒絕處理這段內容，請換一段或改用其他模型。");
      const text = (res.content as { type: string; text?: string }[])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      const u = res.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
      return { text, inputTokens: (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0), outputTokens: u?.output_tokens };
    }
    if (o.provider === "Gemini") {
      const text = await geminiText(o.apiKey, { model: o.model, system, messages: [{ role: "user", content: user }], json: true }, o.signal);
      return { text };
    }
    const client = openaiClient(o.apiKey);
    const reasoning = isReasoningModel(o.model);
    const make = (format: object) => {
      const params: Record<string, unknown> = {
        model: o.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: format,
        max_completion_tokens: 8000,
      };
      if (reasoning && o.reasoningEffort) params.reasoning_effort = o.reasoningEffort;
      if (supportsSamplingParams(o.model, reasoning ? o.reasoningEffort : null)) params.temperature = 0.1;
      return client.chat.completions.create(params as never, { signal: o.signal }) as Promise<{ choices: { message: { content: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } }>;
    };
    let res;
    try {
      res = await make(schema);
    } catch (e) {
      if (/response_format|json_schema|not supported|unsupported parameter/.test(String((e as Error)?.message ?? e).toLowerCase())) res = await make({ type: "json_object" });
      else throw e;
    }
    return { text: res.choices[0]?.message?.content ?? "", inputTokens: res.usage?.prompt_tokens, outputTokens: res.usage?.completion_tokens };
  };
}

/** 送一次請求；暫時的錯誤重試，key 無效、額度用完、被拒絕、取消直接丟出 */
export async function askWithRetry(ask: AskFn, req: Parameters<AskFn>[0], o: Pick<TranslateLinesOptions, "signal" | "sleep"> & { provider?: ApiProvider }) {
  const sleep = o.sleep ?? defaultSleep;
  let last: unknown;
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
    if (o.signal?.aborted) throw new Error("已取消");
    try {
      const r = await ask(req);
      const json = extractJson(r.text);
      JSON.parse(json);
      return {
        text: json,
        inputTokens: r.inputTokens ?? estimateTokens(req.system + req.user),
        outputTokens: r.outputTokens ?? estimateTokens(r.text),
      };
    } catch (e) {
      if (e instanceof AuthenticationError || isAuthError(e)) throw new AuthenticationError(badKeyMessage(o.provider));
      if (e instanceof QuotaExceededError || isQuotaError(e)) throw new QuotaExceededError(quotaMessage(o.provider));
      if (e instanceof ClaudeRefusalError || (e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      last = e instanceof SyntaxError ? new Error("模型沒有回傳有效的 JSON") : e;
      if (attempt < RETRY_ATTEMPTS) await sleep(Math.min(60000, Math.max(4000, 2 ** attempt * 1000)));
    }
  }
  throw last;
}

const providerId = (p: ApiProvider) => (p === "Claude" ? "anthropic" : p === "Gemini" ? "google" : "openai");

// ---------------- 主流程 ----------------

/**
 * 翻譯鎖定的句子。只處理已鎖定、而且中文行或馬來文行缺少或需要更新的句子；講的語言那一行由程式直接填。
 * 一批一次呼叫，同時回傳需要的中文行和馬來文行；太長、沒照對照表的馬來文再送一次縮短。
 * 結果用 setTranslation 寫回（記下 model），回傳新的 lines 和用量；原本的陣列不會被改。
 */
export async function translateLines(input: LineRecord[], opts: TranslateLinesOptions): Promise<TranslateLinesResult> {
  const keep = keepWords(opts.setup);
  const only = opts.ids ? new Set(opts.ids) : null;
  const budgetOf = opts.budgetOf ?? (() => 42);
  // 所有鎖定的句子依時間排好：分組、前情提要、標點整理都看前後句
  const live = input.map((l, idx) => ({ l, idx })).filter(({ l }) => canTranslate(l));
  live.sort((a, b) => a.l.start - b.l.start || a.idx - b.idx);
  const plans: LinePlan[] = live.map(({ l }) => (only && !only.has(l.id) ? { fill: [], need: [] } : lineNeeds(l, { target: opts.target, zhRow: opts.zhRow, keep, onlyStale: opts.onlyStale, fromZh: opts.fromZh })));
  const base = live.map(({ l }): { text: string; start: number; end: number; lang: Lang; heard?: string; verbatim?: boolean; edited?: boolean } => {
    if (!opts.fromZh) return { text: l.source, start: l.start, end: l.end, lang: langOf(l) };
    const text = zhShown(l);
    return { text, start: l.start, end: l.end, lang: "zh" as const, ...(l.source !== text && /[A-Za-z]/.test(l.source) ? { heard: l.source, ...(langOf(l) === "ms" && !CJK.test(l.source) ? { verbatim: true, ...(l.decision?.by === "human" ? { edited: true } : {}) } : {}) } : {}) };
  });
  const groups = markGroups(base);
  const cues: ZhMsCue[] = live.map(({ l }, i) => {
    const sec = Math.round((l.end - l.start) * 10) / 10;
    return { id: l.id, text: base[i].text, sec, max: budgetOf(l.end - l.start), lang: base[i].lang, group: groups[i], ...(base[i].heard ? { heard: base[i].heard } : {}), ...(base[i].verbatim ? { verbatim: true } : {}), ...(base[i].edited ? { edited: true } : {}), ...(plans[i].need.length ? { need: plans[i].need } : {}) };
  });
  const setup: ZhMsSetup = { ...opts.setup, budgets: Object.fromEntries(cues.map((c) => [c.id, c.max])), langs: cues.map((c) => c.lang) };
  const gap = (i: number) => (i > 0 ? live[i].l.start - live[i - 1].l.end : Infinity);

  const sentIdx = plans.map((p, i) => (p.need.length ? i : -1)).filter((i) => i >= 0);
  const sent = sentIdx.map((i) => cues[i]);
  const ranges = batchRanges(sent, opts.batchSize ?? TRANSLATE_BATCH);
  const raw: (ZhMsRaw | null)[] = new Array(cues.length).fill(null);
  const failures: TranslateLinesResult["failures"] = [];
  const failedIdx = new Set<number>();
  const usageAcc = { zh: { in: 0, out: 0 }, ms: { in: 0, out: 0 } };
  const addUsage = (u: { inputTokens: number; outputTokens: number }, zhN: number, msN: number) => {
    const total = zhN + msN || 1;
    usageAcc.zh.in += (u.inputTokens * zhN) / total;
    usageAcc.zh.out += (u.outputTokens * zhN) / total;
    usageAcc.ms.in += (u.inputTokens * msN) / total;
    usageAcc.ms.out += (u.outputTokens * msN) / total;
  };
  const ask = opts.ask ?? defaultAsk(opts);
  const system = lockedSystemPrompt({ ...setup, fromZh: opts.fromZh });
  let fatal: unknown = null; const stuck = new Stuck();
  let done = 0;
  opts.onProgress?.(0, ranges.length);

  let next = 0;
  const worker = async () => {
    while (next < ranges.length) {
      const r = ranges[next++];
      const batchIdx = sentIdx.slice(r.start, r.end);
      const batch = batchIdx.map((i) => cues[i]);
      const ids = batch.map((c) => c.id);
      if (fatal) {
        batchIdx.forEach((i) => failedIdx.add(i));
        failures.push({ ids, message: "已停止" });
        continue;
      }
      try {
        // 模型偶爾只回前幾句就停（實測過整批 30 句只回 1 句）：沒回的再問，最多問三次
        let left = batchIdx;
        for (let round = 0; left.length && round < 3; round++) {
          const batch = left.map((i) => cues[i]);
          const first = left[0];
          const context = first > 0 ? cues.slice(Math.max(0, first - CONTEXT_SIZE), first) : null;
          const text = [...(context ?? []), ...batch].map((c) => c.text).join("\n");
          const user = buildZhMsUser(batch, context, pairsFor(text, setup.pairs), setup.people);
          const res = await askWithRetry(ask, { system, user: user + INSTRUCTION_SUFFIX, schema: zhmsSchema(), kind: "translate" }, opts);
          const map = parseZhMs(res.text);
          for (const i of left) {
            const item = map.get(cues[i].id);
            if (item) raw[i] = item;
          }
          addUsage(res, batch.filter((c) => c.need?.includes("zh")).length, batch.filter((c) => c.need?.includes("ms")).length);
          left = left.filter((i) => !raw[i]), stuck.ok();
        }
        if (left.length) {
          left.forEach((i) => failedIdx.add(i));
          failures.push({ ids: left.map((i) => cues[i].id), message: "模型沒有回傳這幾句" });
        }
      } catch (e) {
        if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
        fatal ??= (e as Error)?.name === "AbortError" || opts.signal?.aborted ? new Error("已取消") : e instanceof ClaudeRefusalError ? null : stuck.failed(e);
        const left = batchIdx.filter((i) => !raw[i]);
        left.forEach((i) => failedIdx.add(i));
        failures.push({ ids: left.map((i) => cues[i].id), message: String((e as Error)?.message ?? e).slice(0, 200) });
      }
      opts.onProgress?.(++done, ranges.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, ranges.length) }, worker));

  // 整理：講華文的中文行用原話、講馬來文的馬來文行整理標點；組內大小寫、對照表、長度
  const wantsMs = (i: number) => !!plans[i].need.includes("ms") && !!raw[i];
  let lines: ZhMsLine[] = finishLines(cues, raw, setup, gap);
  const fixed = new Map<string, string>();
  const todo = fixItems(cues, lines).filter((f) => {
    const i = cues.findIndex((c) => c.id === f.id);
    return i >= 0 && wantsMs(i) && !failedIdx.has(i);
  });
  if (todo.length && !fatal) {
    const fixSystem = fixSystemPrompt(setup);
    const chunks: (typeof todo)[] = [];
    for (let i = 0; i < todo.length; i += FIX_CHUNK) chunks.push(todo.slice(i, i + FIX_CHUNK));
    let n = 0;
    const fixWorker = async () => {
      while (n < chunks.length && !fatal) {
        const chunk = chunks[n++];
        try {
          const res = await askWithRetry(ask, { system: fixSystem, user: buildFixUser(chunk) + INSTRUCTION_SUFFIX, schema: fixSchema(), kind: "fix" }, opts);
          for (const [id, ms] of parseFix(res.text)) fixed.set(id, ms);
          addUsage(res, 0, chunk.length);
        } catch (e) {
          // 縮短失敗不影響已經翻好的結果，太長的句子會標成要確認
          if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, chunks.length) }, fixWorker));
  }
  lines = applyFixes(cues, lines, fixed, setup, gap);

  // 寫回
  const out = [...input];
  const flags: LineTranslateFlag[] = [];
  const filled = { zh: 0, ms: 0 };
  const spokenN = { zh: 0, ms: 0 };
  const asked = { zh: 0, ms: 0 };
  live.forEach(({ l, idx }, i) => {
    const plan = plans[i];
    const fin = lines[i];
    const r = raw[i];
    const c = cues[i];
    let rec = l;
    for (const row of plan.spoken ?? []) spokenN[row]++;
    // 程式直接填：講的語言那一行
    for (const row of plan.fill) {
      const text = row === "zh" ? l.source : fin.ms || l.source;
      rec = setTranslation(rec, row, { text }, { spoken: true });
      filled[row]++;
    }
    if (r && !failedIdx.has(i)) {
      // 從人看過的中文行翻、而且寫出來了：AI 對中文起疑的不用再問一次
      const wrote = !!opts.fromZh && !!fin.ms && fin.ms !== UNCLEAR_MARKER;
      const lineFlags = fin.flags.filter((f) => !(wrote && f.kind === "unclear" && f.msg.startsWith("可能是轉錄錯"))).map((f) => ({ kind: f.kind, msg: f.msg }));
      const msg = (kinds: TranslateFlagKind[]) =>
        lineFlags
          .filter((f) => kinds.includes(f.kind))
          .map((f) => f.msg)
          .join("；") || undefined;
      if (plan.need.includes("zh")) {
        asked.zh++;
        const zh = r.zh.trim() ? finishZhMeaning(r.zh, l.source, setup.variants) : "";
        const unsure = zh ? (plan.need.includes("ms") ? undefined : msg(["unclear"])) : c.lang === "zh" ? "沒有寫出全中文的中文行，先用原話" : "外語句沒有中文意思";
        if (zh) rec = setTranslation(rec, "zh", { text: zh, model: opts.model, ...(unsure ? { unsure } : {}) }, { spoken: c.lang === "zh" });
        else {
          if (opts.keepBlank) rec = setTranslation(rec, "zh", { text: "", model: opts.model, unsure: "AI 沒有寫出中文意思" }, { spoken: c.lang === "zh" });
          flags.push({ id: l.id, row: "zh", kind: "zhMissing", msg: unsure! });
        }
        if (zh && unsure) flags.push({ id: l.id, row: "zh", kind: "unclear", msg: unsure });
      }
      if (plan.need.includes("ms")) {
        asked.ms++;
        const ms = fin.ms && fin.ms !== UNCLEAR_MARKER ? fin.ms : "";
        const unsure = msg(["unclear", "long", "glossary", "name"]) ?? (!ms && opts.keepBlank ? "AI 沒有寫出這句" : undefined);
        if (ms || unsure) rec = setTranslation(rec, "ms", { text: ms, model: opts.model, ...(unsure ? { unsure } : {}) }, { spoken: true });
        else flags.push({ id: l.id, row: "ms", kind: "unclear", msg: "模型沒有寫這句的馬來文，下次翻譯會再送一次" });
        for (const f of lineFlags) if (f.kind !== "zhMissing") flags.push({ id: l.id, row: "ms", kind: f.kind, msg: f.msg });
      }
    }
    out[idx] = rec;
  });

  const usage: RunResult["usage"] = [];
  for (const row of ["zh", "ms"] as const) {
    const u = usageAcc[row];
    if (!u.in && !u.out) continue;
    const inputTokens = Math.round(u.in);
    const outputTokens = Math.round(u.out);
    usage.push({ provider: providerId(opts.provider), model: opts.model, stage: row === "zh" ? "translate-zh" : "translate-ms", inputTokens, outputTokens, costUsd: llmCost(opts.model, inputTokens, outputTokens) });
  }
  const costs = usage.map((u) => u.costUsd);
  const costUsd = costs.some((c) => c == null) ? null : costs.reduce<number>((s, c) => s + (c ?? 0), 0);
  return { lines: out, filled, spoken: spokenN, asked, flags, failures, fatalError: fatal ? String((fatal as Error).message ?? fatal) : null, usage, costUsd };
}

/** 原文改過之後，只重翻需要更新（stale）的句子 */
export function retranslateStale(lines: LineRecord[], opts: Omit<TranslateLinesOptions, "onlyStale">): Promise<TranslateLinesResult> {
  return translateLines(lines, { ...opts, onlyStale: true });
}
