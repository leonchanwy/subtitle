// 雙語字幕翻譯，邏輯對應 SubtitleX 的 SubtitleTranslator（批次、連續上下文、並行、重試、JSON 解析）
import type { Subtitle, Translation } from "./srt";
import { Stuck } from "./deadline";
import { FAIL_MARKER_EN, FAIL_MARKER_ZH, MISSING_MARKER_EN, MISSING_MARKER_ZH, ORIGINAL_ROW } from "./srt";
import {
  type ApiProvider,
  AuthenticationError,
  ClaudeRefusalError,
  QuotaExceededError,
  badKeyMessage,
  claudeText,
  geminiText,
  isAuthError,
  isQuotaError,
  isReasoningModel,
  openaiClient,
  quotaMessage,
  supportsSamplingParams,
} from "./llm";
import { parseSrtTime } from "./presets";
import {
  type TranslateFlag,
  type ZhMsLine,
  type ZhMsRaw,
  type ZhMsSetup,
  applyFixes,
  batchRanges,
  buildFixUser,
  buildZhMsUser,
  finishLines,
  fixItems,
  fixSchema,
  fixSystemPrompt,
  pairsFor,
  parseFix,
  parseZhMs,
  prepareCues,
  zhmsSchema,
  zhmsSystemPrompt,
} from "./zhms";

// 推理模型的思考也算在裡面，4000 會用在思考上、翻譯寫到一半就斷。這是上限，沒用到的不收錢
export const MAX_TOKENS = 16000;
export const TEMPERATURE = 0.1;
export const BATCH_SIZE = 30;
export const LANGUAGE_OPTIONS = ["繁體中文", "英文", "日文", "馬來語", "廣東話口語", "德文"];
export { reasoningOptionsFor } from "./llm";
const PARALLEL_WORKERS = 5;
const CONTEXT_SIZE = 3;
const RETRY_ATTEMPTS = 3;

export type BatchStatus = {
  batchNum: number;
  start: number;
  end: number;
  status: "pending" | "running" | "success" | "failed";
  error: string | null;
};

type Message = { role: "user" | "assistant"; content: string };

export type TranslateOptions = {
  apiKey: string;
  provider: ApiProvider;
  model: string;
  lang1: string;
  lang2: string;
  prompt1: string;
  prompt2: string;
  continuous: boolean;
  reasoningEffort?: string | null;
  temperature?: number;
  onProgress?: (fraction: number) => void;
  onStatus?: (statuses: BatchStatus[]) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  /** 給這個語言的額外規則（例如 CCY 長影片的馬來文規則） */
  langRules?: { lang: string; rules: string[] };
  /** 中文 → 這個語言的對照表 */
  glossary?: { lang: string; pairs: [string, string][] };
  /** 每句這個語言最多幾個字元（照停留時間算），id → 字元數 */
  budgets?: { lang: string; max: Record<string, number> };
  /**
   * 套用 CCY 長影片標準的中文 → 馬來文翻譯：中文行由程式保留，模型只回傳馬來文（外語句另外回傳中文意思）。
   * 有給的時候 lang1、lang2 不用，結果固定放在「繁體中文」和「馬來語」。
   */
  zhms?: ZhMsSetup;
};

export const ZH = "繁體中文";
export const MS = "馬來語";
/** 修正請求每次最多送幾句 */
const FIX_CHUNK = 40;

export type TranslateResult = {
  results: Translation[];
  statuses: BatchStatus[];
  fatalError: string | null;
  /** 要人確認的句子（只有 zhms 會有） */
  flags?: TranslateFlag[];
  /** 每句的馬來文是不是接著上一句（只有 zhms 會有） */
  cont?: boolean[];
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 額外規則、對照表、字數上限的說明，加在系統提示詞後面 */
export function extraRules(o: Pick<TranslateOptions, "langRules" | "glossary" | "budgets">): string {
  const out: string[] = [];
  if (o.langRules?.rules.length) out.push(`\n${o.langRules.lang}的規則：\n${o.langRules.rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`);
  if (o.glossary?.pairs.length) out.push(`\n對照表（原文裡出現左邊的詞，${o.glossary.lang}一律寫右邊）：\n${o.glossary.pairs.map(([a, b]) => `${a} → ${b}`).join("\n")}`);
  if (o.budgets) out.push(`\n輸入裡有 max 的句子，${o.budgets.lang}不能超過 max 個字元（含空格），這是照字幕停留時間算的閱讀速度上限；寫不下就照上面的規則縮短，寫意思就好。`);
  return out.join("\n");
}

export function systemPrompt(lang1: string, lang2: string, prompt1: string, prompt2: string): string {
  return `你是專業字幕翻譯者。將提供的字幕翻譯成${lang1}和${lang2}。

請輸出嚴格的 JSON 格式。
JSON 結構必須為：
{
  "translations": [
    {
      "id": "字幕ID",
      "original": "原文內容",
      "${lang1}": "翻譯1",
      "${lang2}": "翻譯2"
    }
  ]
}

翻譯規則：
1. 保持原有語氣和口語化風格。
2. 保留專有名詞原文。
3. ${lang1}風格：${prompt1}
4. ${lang2}風格：${prompt2}
5. 確保輸出的 "id" 與輸入的字幕編號完全對應。
`;
}

export function buildUserContent(batch: Subtitle[], context: Subtitle[] | null, budgets?: Record<string, number>): string {
  const inputData = batch.map((s) => (budgets?.[s.id] ? { id: s.id, text: s.text, max: budgets[s.id] } : { id: s.id, text: s.text }));
  const parts: string[] = [];
  if (context && context.length) {
    parts.push(`【前情提要 - 僅供參考，不需翻譯】\n${context.map((s) => `[${s.id}] ${s.text}`).join("\n")}\n`);
  }
  parts.push(`翻譯以下字幕 (JSON):\n${JSON.stringify(inputData, null, 2)}`);
  return parts.join("\n");
}

const INSTRUCTION_SUFFIX = "\n\n請直接輸出符合格式的 JSON，不要包含任何解釋、備註或 markdown 標籤。";

export function translationSchema(lang1: string, lang2: string) {
  return {
    type: "json_schema" as const,
    json_schema: {
      name: "translation_response",
      strict: true,
      schema: {
        type: "object",
        properties: {
          translations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                original: { type: "string" },
                [lang1]: { type: "string" },
                [lang2]: { type: "string" },
              },
              required: ["id", "original", lang1, lang2],
              additionalProperties: false,
            },
          },
        },
        required: ["translations"],
        additionalProperties: false,
      },
    },
  };
}

export function extractJson(text: string): string {
  const t = text.trim();
  const idx = t.indexOf("{");
  if (idx === -1) return t;
  let balance = 0;
  let inString = false;
  let escape = false;
  for (let i = idx; i < t.length; i++) {
    const c = t[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (c === "\\" && inString) {
      escape = true;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (c === "{") balance++;
      else if (c === "}") {
        balance--;
        if (balance === 0) return t.slice(idx, i + 1);
      }
    }
  }
  return t;
}

function isAbort(e: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (e as { name?: string })?.name === "AbortError";
}

export function parseTranslationResponse(content: string, batch: Subtitle[], lang1: string, lang2: string): Translation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(content));
  } catch {
    throw new Error("模型沒有回傳有效的 JSON");
  }
  const list = parsed && typeof parsed === "object" ? (parsed as { translations?: unknown }).translations : undefined;
  if (!Array.isArray(list)) throw new Error("模型沒有回傳有效的 JSON");
  const map = new Map<string, Record<string, unknown>>();
  for (const item of list) {
    if (item && typeof item === "object") map.set(String((item as Record<string, unknown>).id), item as Record<string, unknown>);
  }
  return batch.map((s) => {
    const item = map.get(String(s.id));
    if (!item) return { original: s.text, [lang1]: FAIL_MARKER_ZH, [lang2]: FAIL_MARKER_EN } as Translation;
    return {
      original: String(item.original ?? s.text),
      [lang1]: String(item[lang1] ?? MISSING_MARKER_ZH),
      [lang2]: String(item[lang2] ?? MISSING_MARKER_EN),
    } as Translation;
  });
}

async function callOpenAI(opts: TranslateOptions, messages: { role: "system" | "user" | "assistant"; content: string }[], schema: object = translationSchema(opts.lang1, opts.lang2)): Promise<string> {
  const client = openaiClient(opts.apiKey);
  const reasoning = isReasoningModel(opts.model);
  const make = (format: object) => {
    const params: Record<string, unknown> = {
      model: opts.model,
      messages,
      response_format: format,
      max_completion_tokens: reasoning ? MAX_TOKENS : 4000, // 舊的模型上限只有 4096
    };
    if (reasoning && opts.reasoningEffort) params.reasoning_effort = opts.reasoningEffort;
    if (supportsSamplingParams(opts.model, reasoning ? opts.reasoningEffort : null)) params.temperature = opts.temperature ?? TEMPERATURE;
    return client.chat.completions.create(params as never, { signal: opts.signal }) as Promise<{ choices: { message: { content: string | null } }[] }>;
  };
  let res;
  try {
    res = await make(schema);
  } catch (e) {
    const s = String((e as Error)?.message ?? e).toLowerCase();
    if (/response_format|json_schema|not supported|unsupported parameter/.test(s)) {
      res = await make({ type: "json_object" });
    } else throw e;
  }
  return res.choices[0]?.message?.content ?? "";
}

async function callClaude(opts: TranslateOptions, system: string, messages: Message[]): Promise<string> {
  // 目前的 Claude 模型只接受預設取樣，所以不送 temperature
  return claudeText(opts.apiKey, { model: opts.model, system, messages: messages as { role: "user" | "assistant"; content: string }[] }, opts.signal);
}

export class SubtitleTranslator {
  private history: Message[] = [];
  // 不用建構子參數屬性：命令列版用 Node 只拿掉型別的模式直接讀 src（tsconfig 的 erasableSyntaxOnly 會擋）
  private opts: TranslateOptions;
  constructor(opts: TranslateOptions) {
    this.opts = opts;
  }

  private trimHistory() {
    if (this.history.length > 2) this.history = this.history.slice(-2);
  }

  async translateBatch(batch: Subtitle[], useHistory: boolean, context: Subtitle[] | null): Promise<Translation[]> {
    const o = this.opts;
    const sleep = o.sleep ?? defaultSleep;
    const system = systemPrompt(o.lang1, o.lang2, o.prompt1, o.prompt2) + extraRules(o);
    const raw = buildUserContent(batch, context, o.budgets?.max);
    const withInstruction = raw + INSTRUCTION_SUFFIX;
    let lastError: unknown;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
      if (o.signal?.aborted) throw new Error("已取消");
      try {
        let content: string;
        if (useHistory) this.trimHistory();
        const history = useHistory ? this.history : [];
        if (o.provider === "Claude") {
          content = await callClaude(o, system, [...history, { role: "user", content: withInstruction }]);
        } else if (o.provider === "Gemini") {
          content = await geminiText(o.apiKey, { model: o.model, system, messages: [...history, { role: "user", content: withInstruction }] as Message[], json: true }, o.signal);
        } else {
          content = await callOpenAI(o, [{ role: "system", content: system }, ...history, { role: "user", content: withInstruction }]);
        }
        if (useHistory) {
          this.history.push({ role: "user", content: raw }, { role: "assistant", content });
        }
        return parseTranslationResponse(content, batch, o.lang1, o.lang2);
      } catch (e) {
        if (isAbort(e, o.signal)) throw new Error("已取消");
        if (e instanceof ClaudeRefusalError) throw e;
        if (isAuthError(e)) throw new AuthenticationError(badKeyMessage(o.provider));
        if (isQuotaError(e)) throw new QuotaExceededError(quotaMessage(o.provider));
        lastError = e;
        if (attempt < RETRY_ATTEMPTS) await sleep(Math.min(60000, Math.max(4000, 2 ** attempt * 1000)));
      }
    }
    throw lastError;
  }

  /** 送一次請求，暫時錯誤會重試；key 無效、額度用完、取消、拒絕直接丟出 */
  private async ask(system: string, messages: Message[], schema: object): Promise<string> {
    const o = this.opts;
    const sleep = o.sleep ?? defaultSleep;
    let lastError: unknown;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
      if (o.signal?.aborted) throw new Error("已取消");
      try {
        let content: string;
        if (o.provider === "Claude") content = await callClaude(o, system, messages);
        else if (o.provider === "Gemini") content = await geminiText(o.apiKey, { model: o.model, system, messages, json: true }, o.signal);
        else content = await callOpenAI(o, [{ role: "system", content: system }, ...messages], schema);
        // 先試著讀一次，讀不了就當這次失敗、重試
        const extracted = extractJson(content);
        const parsed = JSON.parse(extracted);
        if (!parsed || typeof parsed !== "object") throw new SyntaxError("invalid json object");
        return extracted;
      } catch (e) {
        if (isAbort(e, o.signal)) throw new Error("已取消");
        if (e instanceof ClaudeRefusalError) throw e;
        if (isAuthError(e)) throw new AuthenticationError(badKeyMessage(o.provider));
        if (isQuotaError(e)) throw new QuotaExceededError(quotaMessage(o.provider));
        lastError = e instanceof SyntaxError ? new Error("模型沒有回傳有效的 JSON") : e;
        if (attempt < RETRY_ATTEMPTS) await sleep(Math.min(60000, Math.max(4000, 2 ** attempt * 1000)));
      }
    }
    throw lastError;
  }

  /** CCY 長影片標準的中文 → 馬來文：只翻馬來文，中文行原樣保留 */
  private async translateZhMs(subtitles: Subtitle[]): Promise<TranslateResult> {
    const o = this.opts;
    const setup = o.zhms!;
    const sleep = o.sleep ?? defaultSleep;
    const times = subtitles.map((s) => {
      const [a, b] = s.timestamp.split("-->");
      return { start: parseSrtTime(a ?? ""), end: parseSrtTime(b ?? "") };
    });
    const cues = prepareCues(subtitles, setup, (_, i) => times[i]);
    const gap = (i: number) => (i > 0 ? times[i].start - times[i - 1].end : Infinity);
    const ranges = batchRanges(cues, BATCH_SIZE);
    const raw: (ZhMsRaw | null)[] = new Array(cues.length).fill(null);
    const failedIdx = new Set<number>();
    const statuses: BatchStatus[] = ranges.map((r, i) => ({ batchNum: i + 1, start: r.start + 1, end: r.end, status: "pending", error: null }));
    const update = (i: number, status: BatchStatus["status"], error: string | null = null) => {
      statuses[i] = { ...statuses[i], status, error };
      o.onStatus?.([...statuses]);
    };
    // 修正那一步算進度的一成
    const total = cues.length;
    let done = 0;
    const progress = () => o.onProgress?.(Math.min(0.9 * (done / total), 0.9));
    const system = zhmsSystemPrompt(setup);
    let history: Message[] = [];
    let fatal: unknown = null; const stuck = new Stuck();

    const runOne = async (i: number, useHistory: boolean) => {
      const r = ranges[i];
      const batch = cues.slice(r.start, r.end);
      const markFailed = () => batch.forEach((_, j) => failedIdx.add(r.start + j));
      if (fatal) {
        update(i, "failed", "已停止");
        markFailed();
        return;
      }
      update(i, "running");
      const context = !useHistory && r.start > 0 ? cues.slice(Math.max(0, r.start - CONTEXT_SIZE), r.start) : null;
      const text = [...(context ?? []), ...batch].map((c) => c.text).join("\n");
      const user = buildZhMsUser(batch, context, pairsFor(text, setup.pairs), setup.people);
      try {
        if (useHistory && history.length > 2) history = history.slice(-2);
        const content = await this.ask(system, [...(useHistory ? history : []), { role: "user", content: user + INSTRUCTION_SUFFIX }], zhmsSchema());
        if (useHistory) history.push({ role: "user", content: user }, { role: "assistant", content });
        const map = parseZhMs(content);
        batch.forEach((c, j) => {
          const item = map.get(String(c.id));
          if (item) raw[r.start + j] = item;
          else failedIdx.add(r.start + j);
        });
        update(i, "success"), stuck.ok();
      } catch (e) {
        if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
        fatal ??= isAbort(e, o.signal) ? new Error("已取消") : e instanceof ClaudeRefusalError ? null : stuck.failed(e);
        update(i, "failed", String((e as Error)?.message ?? e).slice(0, 100));
        markFailed();
      }
      done += batch.length;
      progress();
    };

    if (!o.continuous) {
      let next = 0;
      const worker = async () => {
        while (next < ranges.length) await runOne(next++, false);
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL_WORKERS, ranges.length) }, worker));
    } else {
      for (let i = 0; i < ranges.length; i++) {
        await runOne(i, true);
        if (i < ranges.length - 1 && !fatal && !o.signal?.aborted) await sleep(500);
      }
    }

    let lines: ZhMsLine[] = finishLines(cues, raw, setup, gap);
    // 太長、沒照對照表的句子整批送一次修正（只送有問題的句子）
    const fixed = new Map<string, string>();
    const indexOf = new Map(cues.map((c, i) => [c.id, i]));
    const todo = fixItems(cues, lines).filter((f) => !failedIdx.has(indexOf.get(f.id) ?? -1));
    if (todo.length && !fatal) {
      const chunks: (typeof todo)[] = [];
      for (let i = 0; i < todo.length; i += FIX_CHUNK) chunks.push(todo.slice(i, i + FIX_CHUNK));
      const fixSystem = fixSystemPrompt(setup);
      let next = 0;
      const worker = async () => {
        while (next < chunks.length && !fatal) {
          const chunk = chunks[next++];
          try {
            const content = await this.ask(fixSystem, [{ role: "user", content: buildFixUser(chunk) + INSTRUCTION_SUFFIX }], fixSchema());
            for (const [id, ms] of parseFix(content)) fixed.set(id, ms);
          } catch (e) {
            // 修正失敗不影響已經翻好的結果，句子會標成要確認
            if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
            if (isAbort(e, o.signal)) fatal = fatal ?? new Error("已取消");
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL_WORKERS, chunks.length) }, worker));
    }
    lines = applyFixes(cues, lines, fixed, setup, gap);
    o.onProgress?.(1);

    const results: Translation[] = cues.map((c, i) => {
      const l = lines[i];
      if (failedIdx.has(i)) return { original: c.text, [ZH]: c.text, [MS]: c.lang === "ms" ? c.text : FAIL_MARKER_ZH } as Translation;
      return { original: c.text, [ZH]: l.zh, [MS]: l.ms } as Translation;
    });
    const flags = lines.flatMap((l, i) => (failedIdx.has(i) ? [] : l.flags));
    return { results, statuses, fatalError: fatal ? String((fatal as Error).message) : null, flags, cont: lines.map((l) => l.cont) };
  }

  async translateAll(subtitles: Subtitle[]): Promise<TranslateResult> {
    const o = this.opts;
    if (o.zhms) return this.translateZhMs(subtitles);
    const sleep = o.sleep ?? defaultSleep;
    this.history = [];
    const total = subtitles.length;
    const results: (Translation | null)[] = new Array(total).fill(null);
    const batches: { start: number; batch: Subtitle[] }[] = [];
    for (let i = 0; i < total; i += BATCH_SIZE) batches.push({ start: i, batch: subtitles.slice(i, i + BATCH_SIZE) });
    const statuses: BatchStatus[] = batches.map((b, i) => ({
      batchNum: i + 1,
      start: b.start + 1,
      end: Math.min(b.start + b.batch.length, total),
      status: "pending",
      error: null,
    }));
    let done = 0;
    const update = (i: number, status: BatchStatus["status"], error: string | null = null) => {
      statuses[i] = { ...statuses[i], status, error };
      o.onStatus?.([...statuses]);
    };
    const fail = (b: { start: number; batch: Subtitle[] }) =>
      b.batch.forEach((s, j) => {
        results[b.start + j] = { original: s.text, [o.lang1]: FAIL_MARKER_ZH, [o.lang2]: FAIL_MARKER_EN } as Translation;
      });
    // 額度用完或 key 無效時立刻停止，不再送其他批次
    let fatal: unknown = null; const stuck = new Stuck();

    const runOne = async (i: number, useHistory: boolean) => {
      const b = batches[i];
      if (fatal) {
        update(i, "failed", "已停止");
        fail(b);
        return;
      }
      update(i, "running");
      const context = !useHistory && b.start > 0 ? subtitles.slice(Math.max(0, b.start - CONTEXT_SIZE), b.start) : null;
      try {
        const r = await this.translateBatch(b.batch, useHistory, context);
        r.forEach((t, j) => (results[b.start + j] = t));
        update(i, "success"), stuck.ok();
      } catch (e) {
        if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
        fatal ??= isAbort(e, o.signal) ? new Error("已取消") : e instanceof ClaudeRefusalError ? null : stuck.failed(e);
        update(i, "failed", String((e as Error)?.message ?? e).slice(0, 100));
        fail(b);
      }
      done += b.batch.length;
      o.onProgress?.(Math.min(done / total, 1));
    };

    if (!o.continuous) {
      let next = 0;
      const worker = async () => {
        while (next < batches.length) {
          await runOne(next++, false);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL_WORKERS, batches.length) }, worker));
    } else {
      for (let i = 0; i < batches.length; i++) {
        await runOne(i, true);
        if (i < batches.length - 1 && !fatal && !o.signal?.aborted) await sleep(500);
      }
    }

    return {
      fatalError: fatal ? String((fatal as Error).message) : null,
      results: results.map(
        (t, i) => t ?? ({ original: subtitles[i]?.text ?? "", [o.lang1]: "[System Error]", [o.lang2]: "[System Error]" } as Translation),
      ),
      statuses,
    };
  }
}

export type DownloadFormat = { label: string; type: "bilingual" | "dual_lang" | "single"; l1: string; l2?: string; color?: string };

/** CCY 定稿字幕：上面中文、下面馬來文，兩行都是深藍色字 */
export const CCY_COLOR = "#32347CFF";
export const CCY_MALAY_STYLE = "自然好懂的馬來西亞馬來文，寫意思不逐字翻；人名和 LRT、OK 這類英文照原文";

/** zhMs：套用 CCY 長影片標準翻的中文 → 馬來文，中文行放在「繁體中文」 */
export function downloadFormats(lang1: string, lang2: string, mixed = false, zhMs = false): DownloadFormat[] {
  if ((mixed || zhMs) && [lang1, lang2].includes("馬來語") && [lang1, lang2].includes("繁體中文")) {
    return [
      { label: `CCY 雙語${mixed ? "（華馬混講）" : ""}：上中文、下馬來文（深藍字）`, type: "dual_lang", l1: "繁體中文", l2: "馬來語", color: CCY_COLOR },
      { label: "上中文、下馬來文", type: "dual_lang", l1: "繁體中文", l2: "馬來語" },
      { label: "只有中文", type: "single", l1: "繁體中文" },
      { label: "只有馬來文", type: "single", l1: "馬來語" },
    ];
  }
  const ccy: DownloadFormat[] = [lang1, lang2].includes("馬來語") ? [{ label: "CCY 雙語：原文 + 馬來語（深藍字）", type: "bilingual", l1: "馬來語", color: CCY_COLOR }] : [];
  return [
    ...ccy,
    { label: `原文 + ${lang1}`, type: "bilingual", l1: lang1 },
    { label: `原文 + ${lang2}`, type: "bilingual", l1: lang2 },
    { label: `${lang1} + ${lang2}`, type: "dual_lang", l1: lang1, l2: lang2 },
    { label: `只有 ${lang1}`, type: "single", l1: lang1 },
    { label: `只有 ${lang2}`, type: "single", l1: lang2 },
  ];
}

/** 翻譯頁下載時預設每行放什麼：華馬混講或套用 CCY 標準是上中文、下馬來文；有馬來語是原文加馬來語；其他是原文加第一種語言 */
export function defaultRows(lang1: string, lang2: string, mixed = false, zhMs = false): { rows: string[]; ccy: boolean } {
  const both = [lang1, lang2];
  if ((mixed || zhMs) && both.includes("馬來語") && both.includes("繁體中文")) return { rows: ["繁體中文", "馬來語"], ccy: true };
  if (both.includes("馬來語")) return { rows: [ORIGINAL_ROW, "馬來語"], ccy: false };
  return { rows: [ORIGINAL_ROW, lang1], ccy: false };
}

/** 每行可以放的東西：套用 CCY 標準時中文行就是原文，不另外列原文 */
export function rowChoices(lang1: string, lang2: string, zhMs = false): string[] {
  return [...new Set([...(zhMs ? [] : [ORIGINAL_ROW]), lang1, lang2])];
}

export function rowsFileName(rows: string[], color?: string): string {
  if (color && rows.join() === "繁體中文,馬來語") return "subtitle_CCY_中馬.srt";
  return `subtitle_${color ? "CCY_" : ""}${rows.join("_")}.srt`;
}

export function downloadFileName(f: DownloadFormat): string {
  if (f.color) return f.l2 ? "subtitle_CCY_中馬.srt" : `subtitle_CCY_${f.l1}.srt`;
  return `subtitle_${f.l1}_${f.l2 ?? ""}.srt`.replace("__", "_");
}
