// 雙語字幕翻譯，邏輯對應 SubtitleX 的 SubtitleTranslator（批次、連續上下文、並行、重試、JSON 解析）
import type { Subtitle, Translation } from "./srt";
import { FAIL_MARKER_EN, FAIL_MARKER_ZH, MISSING_MARKER_EN, MISSING_MARKER_ZH } from "./srt";
import {
  type ApiProvider,
  AuthenticationError,
  QuotaExceededError,
  claudeText,
  geminiText,
  isAuthError,
  isQuotaError,
  isReasoningModel,
  openaiClient,
  supportsSamplingParams,
} from "./llm";

export const MAX_TOKENS = 4000;
export const TEMPERATURE = 0.1;
export const BATCH_SIZE = 30;
export const LANGUAGE_OPTIONS = ["繁體中文", "英文", "日文", "馬來語", "廣東話口語", "德文"];
export const REASONING_EFFORT_OPTIONS = ["none", "minimal", "low", "medium", "high", "xhigh"];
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

export function parseTranslationResponse(content: string, batch: Subtitle[], lang1: string, lang2: string): Translation[] {
  let parsed: { translations?: Record<string, unknown>[] };
  try {
    parsed = JSON.parse(extractJson(content));
  } catch {
    throw new Error("模型沒有回傳有效的 JSON");
  }
  const map = new Map<string, Record<string, unknown>>();
  for (const item of parsed.translations ?? []) map.set(String(item.id), item);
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

async function callOpenAI(opts: TranslateOptions, messages: { role: "system" | "user" | "assistant"; content: string }[]): Promise<string> {
  const client = openaiClient(opts.apiKey);
  const reasoning = isReasoningModel(opts.model);
  const make = (format: object) => {
    const params: Record<string, unknown> = {
      model: opts.model,
      messages,
      response_format: format,
      max_completion_tokens: MAX_TOKENS,
    };
    if (reasoning && opts.reasoningEffort) params.reasoning_effort = opts.reasoningEffort;
    if (supportsSamplingParams(opts.model, reasoning ? opts.reasoningEffort : null)) params.temperature = opts.temperature ?? TEMPERATURE;
    return client.chat.completions.create(params as never, { signal: opts.signal }) as Promise<{ choices: { message: { content: string | null } }[] }>;
  };
  let res;
  try {
    res = await make(translationSchema(opts.lang1, opts.lang2));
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
  constructor(private opts: TranslateOptions) {}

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
        if (isAuthError(e)) throw new AuthenticationError("API key 無效，請檢查 key 是否正確。");
        if (isQuotaError(e)) throw new QuotaExceededError("API 額度已用完！");
        lastError = e;
        if (attempt < RETRY_ATTEMPTS) await sleep(Math.min(60000, Math.max(4000, 2 ** attempt * 1000)));
      }
    }
    throw lastError;
  }

  async translateAll(subtitles: Subtitle[]): Promise<{ results: Translation[]; statuses: BatchStatus[]; fatalError: string | null }> {
    const o = this.opts;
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
    let fatal: unknown = null;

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
        update(i, "success");
      } catch (e) {
        if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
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
          const i = next++;
          await runOne(i, false);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL_WORKERS, batches.length) }, worker));
    } else {
      for (let i = 0; i < batches.length; i++) {
        await runOne(i, true);
        if (i < batches.length - 1) await sleep(500);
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
export const CCY_MALAY_STYLE = "馬來西亞口語馬來文，自然好懂；每句開頭大寫，問句保留問號，不加句號；人名和 LRT、OK 這類英文照原文";

export function downloadFormats(lang1: string, lang2: string, mixed = false): DownloadFormat[] {
  if (mixed && [lang1, lang2].includes("馬來語") && [lang1, lang2].includes("繁體中文")) {
    return [
      { label: "CCY 雙語（華馬混講）：上中文、下馬來文（深藍字）", type: "dual_lang", l1: "繁體中文", l2: "馬來語", color: CCY_COLOR },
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

export function downloadFileName(f: DownloadFormat): string {
  if (f.color) return f.l2 ? "subtitle_CCY_中馬.srt" : `subtitle_CCY_${f.l1}.srt`;
  return `subtitle_${f.l1}_${f.l2 ?? ""}.srt`.replace("__", "_");
}
