// 一次寫定稿：把聲音和各家的轉錄一段一段交給能聽聲音的模型，照 CCY 定稿的寫法，直接寫出整集的全中文版。
// 取代「重聽 → 判斷 → 通讀 → 翻全中文版」四步：模型一邊聽一邊看前後文，同時決定講了什麼、改同音字、把外語寫成中文、刪掉重複的話。
// 時間碼照主稿的斷句，模型只能一行對一行地寫，不能改時間；程式負責切聲音、編號、檢查漏行、標點和用字表。
import { getClientOverrides } from "../llm";
import { composeCostFor, composeModelCost } from "../cost";
import { finishZhMeaning, ZH_WORDS } from "../zhms";
import { cjkNumber, compareTokens, normalizeForCompare } from "./normalize";
import { DEFAULT_BACKGROUND, GENERAL_BACKGROUND, LABEL, type Label, clock } from "./judge";
import { cutSegment } from "../relisten";
import { editDistance } from "../score";
import { foreignWords } from "./translate";
import type { CandidateSource, LineRecord } from "./types";
import { cleanForLang } from "../lang";
import { type PunctMode, applyVariants, cleanText } from "../presets";

export type ComposeProvider = "openai" | "google";
export type ComposeEffort = "low" | "medium" | "high";

export type ComposeContext = {
  terms: string[];
  scriptSummary?: string;
  background?: string;
  /** 照哪一套寫法（Preset.writing）；沒給就是 CCY 定稿 */
  writing?: Writing;
  /** 一般寫法：標點怎麼寫、這個風格的規則 */
  punct?: PunctMode;
  style?: string[];
};

/** ccy：全部寫成中文，寫進 zh；general：照講的語言寫，直接寫進原文，不套任何節目的規則 */
export type Writing = "ccy" | "general";

/** 一批最多這麼多句、這麼多秒的聲音；前面帶已經寫好的、後面帶還沒寫的幾句當前後文 */
export const COMPOSE_BATCH = 200;
export const COMPOSE_SECONDS = 240;
const BEFORE = 20;
const AFTER = 8;

const providerOf = (model: string): ComposeProvider => (model.startsWith("gemini") ? "google" : "openai");

const PUNCT_RULE: Record<PunctMode, string> = {
  keep: "照一般寫作加標點；一行只是半句話時，行尾不要硬加句號。",
  basic: "句中可以用逗號和問號，行尾不要加逗號和句號。",
  ccy: "問句用問號；不要逗號和句號，停頓用一個空格。",
  none: "不加任何標點，停頓用一個空格。",
};

/** 一般寫法的系統提示：任何語言、任何節目都能用 */
function generalPrompt(ctx: ComposeContext): string {
  const out = [
    "你是字幕定稿員。每一行字幕有一到三家語音辨識聽到的內容（代號 A、B、C，都可能聽錯）。你要寫出這一行實際講的話。",
    `影片背景：${ctx.background?.trim() || GENERAL_BACKGROUND}`,
    "",
    "先決定實際講了什麼：",
    "1. 這次附上這段聲音。每一行先聽聲音，以聲音為準；各家寫的只是參考，不一樣或講不通的地方要仔細聽。每一行前面的時間是在這段聲音裡的位置。",
    "2. A 平均最準。幾家都一樣也可能是同一個同音字，放回前後文講不通時，改成發音相近、講得通的詞。",
    "3. 人名、店名、品牌照名詞表寫；同一個人、同一樣東西整集寫法一致。",
    "",
    "再寫成字幕：",
    "4. 講什麼語言就寫什麼語言，不要翻譯；一句話裡夾雜的外語也照原文寫。中文寫繁體還是簡體，照各家給的。",
    "5. 照講的話寫，保留口語，不要改寫成書面語、不要潤飾、不要補沒講的話、不要摘要。",
    "6. 口吃、講到一半重講的，只寫最後完整的那一次；有語氣的語助詞保留。",
    `7. 標點：${PUNCT_RULE[ctx.punct ?? "basic"]}`,
    "8. 數字和金額照各家的寫法，整集一致；不要換算，也不要自己加貨幣符號。",
    ...(ctx.style?.length ? ["", "這個風格另外的規則：", ...ctx.style.map((s) => `- ${s}`)] : []),
    "",
    ...LINE_RULES,
  ];
  return withTerms(out, ctx);
}

export function composeSystemPrompt(ctx: ComposeContext): string {
  if (ctx.writing === "general") return generalPrompt(ctx);
  const out = [
    "你是馬來西亞華語節目的字幕定稿員。每一行字幕有一到三家語音辨識聽到的內容（代號 A、B、C，都可能聽錯）。你要寫出觀眾看到的那一行中文字幕。",
    `節目背景：${ctx.background?.trim() || DEFAULT_BACKGROUND}`,
    "",
    "先決定實際講了什麼：",
    "1. A 平均最準，B、C 各有漏聽和聽錯。幾家不一樣時，看前後文和整集的主題，選講得通的，也可以合併幾家的字；都講得通時照 A。幾家都一樣也可能是同一個同音字，放回前後文講不通時，改成發音相近、講得通的詞。",
    "   這次附上這段聲音。每一行先聽聲音，以聲音為準；各家寫的只是參考，尤其是各家不一樣、或講不通的地方要仔細聽。每一行前面的時間是在這段聲音裡的位置。",
    "2. 人名、店名、品牌照名詞表寫；同一個人、同一樣東西整集寫法一致。",
    "3. 照講的話寫，保留口語，不要改寫成書面語、不要潤飾、不要補沒講的話、不要摘要。",
    "",
    "再照字幕的寫法寫：",
    `4. 全部寫成中文。夾雜的英文、馬來文、福建話、廣東話寫成中文意思，例如 weekend 寫週末、pasar 寫巴剎；食物和地名用馬來西亞華語慣用的寫法：${ZH_WORDS.map(([a, b]) => `${a} 寫${b}`).join("、")}。人名、品牌、節目名和全大寫的縮寫（LRT、OK）照原文。`,
    "5. 整句講馬來文或英文的，寫這句的中文意思，口氣和原話一樣。",
    "6. 馬幣價錢寫 RM 加數字，例如「八塊」寫 RM8、「三塊半」寫 RM3.50；一千以上寫中文數字（四千、一千五、五萬），不寫 5k、100k；約數（幾百塊）照寫。",
    "   其他數字：時間、年齡、百分比、長度重量用阿拉伯數字（早上 6 點、56 歲、15%、180cm）；一般數量用中文數字（四個人、五次、七天）。",
    "7. 口吃、講到一半重講的，只寫最後完整的那一次；同一個詞連講幾次只寫一次。語助詞（啊、啦、咯、咩、哦）有語氣的保留。",
    "   用詞統一：丈夫寫老公、妻子寫老婆；form 1 到 form 5 寫中一到中五（獨中生講高一、高二就照寫）；眼鏡、頭巾、帽子、手錶用「戴」，隨身拿著用「帶」。",
    "8. 不管是人、動物還是東西都寫「他」。問句用全形？；不要逗號和句號，停頓用一個空格。中文和英文、數字之間空一格。",
    "",
    ...LINE_RULES,
  ];
  return withTerms(out, ctx);
}

/** 兩套寫法共用：一行對一行、輸入和輸出的格式 */
const LINE_RULES = [
  "一行對一行：",
  "9. 每個編號寫一行，順序和編號照輸入，不能合併、不能跳過。上一行結尾或下一行開頭的字放錯行時，可以移到對的那一行。",
  "10. 只有雜音、沒有意思的單獨語助詞（嗯、呃），那一行寫「-」。",
  "11. 沒把握的行（幾家都講不通、人名對不上、意思是猜的），編號後面加「?」。只標真的需要人聽一次的。",
  "",
  "輸入格式：編號、說話者，接著是各家聽到的。幾家一樣時代號寫在一起，例如「12 S1 AB我們去買菜 ┃ C我們去賣菜」。",
  "輸出格式：一行一句「編號|字幕」，沒把握的寫「編號?|字幕」。只輸出這些行，不要解釋。",
];

function withTerms(out: string[], ctx: ComposeContext): string {
  if (ctx.terms.length) out.push("", `名詞表（正確寫法）：${[...new Set(ctx.terms)].join("、")}`);
  if (ctx.scriptSummary?.trim()) out.push("", "腳本摘要（拍攝前的腳本濃縮，不是實際講的話，只用來確認名詞和主題）：", ctx.scriptSummary.trim());
  return out.join("\n");
}

const key = (s: string) => compareTokens(s).join("");

/** 一句的題目：寫法一樣的幾家合在一起 */
export function composeRow(n: number, l: LineRecord, sources: CandidateSource[], speaker: string | null): string {
  const groups: { labels: Label[]; text: string; key: string }[] = [];
  for (const s of sources) {
    const text = l.candidates.find((c) => c.source === s)?.text.trim() ?? "";
    if (!text) continue;
    const k = key(text);
    const same = groups.find((g) => g.key === k);
    if (same) same.labels.push(LABEL[s]);
    else groups.push({ labels: [LABEL[s]], text: text.replace(/\s+/g, " "), key: k });
  }
  const body = groups.length ? groups.map((g) => `${g.labels.join("")}${/^[A-Za-z]/.test(g.text) ? " " : ""}${g.text}`).join(" ┃ ") : "（沒聽到）";
  return `${n}${speaker ? ` ${speaker}` : ""} ${body}`;
}

export type ComposedRow = { n: number; text: string; unsure: boolean };

/** 讀「編號|字幕」；同一個編號只收第一次 */
export function parseComposed(raw: string): Map<number, ComposedRow> {
  const out = new Map<number, ComposedRow>();
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s*([?？])?\s*[|｜]\s*(.*?)\s*$/);
    if (!m) continue;
    const n = Number(m[1]);
    if (out.has(n)) continue;
    const t = m[3].trim();
    out.set(n, { n, text: /^[-—–]$/.test(t) ? "" : t, unsure: !!m[2] });
  }
  return out;
}

export type ComposeUsage = { inputTokens: number; outputTokens: number; cachedTokens: number; /** 寫進快取的 token（OpenAI 收 1.25 倍），包含在 inputTokens 裡 */ cacheWriteTokens: number; costUsd: number | null };

/**
 * 問一次：系統提示、這批的字、這段聲音（base64 的 WAV；補問外文時不附）。
 * cache：後面還有好幾批要用同一份系統提示，請對方存起來。flex：走 Gemini 的半價慢速通道。
 * 回傳的 flex 是對方實際用的通道（沒說就當原價，費用寧可多算）。
 */
export type ComposeAsk = (req: { system: string; user: string; wav?: string; cache?: boolean; flex?: boolean }) => Promise<{ text: string; cacheWriteTokens?: number; flex?: boolean } & Omit<ComposeUsage, "costUsd" | "cacheWriteTokens">>;

export class ComposeError extends Error {
  /** 重試也不會好（key 不對、格式不收、額度用完）：整集都停，不再一批一批試 */
  readonly fatal: boolean;
  /** 對方太忙（429、5xx）：等一下再試可能就好 */
  readonly busy: boolean;
  constructor(message: string, fatal: boolean, busy = false) {
    super(message);
    this.fatal = fatal;
    this.busy = busy;
  }
}

const NAME: Record<ComposeProvider, string> = { openai: "OpenAI", google: "Gemini" };
/** 一批最多等多久；實測一批 20–60 秒 */
const TIMEOUT_MS = 300_000;
/** 半價慢速通道：官方寫 1–15 分鐘，等 10 分鐘還沒好就改走原價 */
const FLEX_TIMEOUT_MS = 600_000;

function httpError(provider: ComposeProvider, status: number, message: string): ComposeError {
  const why = message.replace(/\s+/g, " ").slice(0, 200);
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) return new ComposeError(`${NAME[provider]} 的 key 不能用：${why}`, true);
  if (/insufficient_quota|exceeded your current quota/i.test(message)) return new ComposeError(`${NAME[provider]} 的額度用完了：${why}`, true);
  // 429（太快）和 5xx 等一下再試；其他 4xx 是請求本身不收
  return new ComposeError(`${NAME[provider]} 回傳錯誤（${status}）：${why}`, status >= 400 && status < 500 && status !== 429 && status !== 408, status === 429 || status >= 500);
}

/** 呼叫能聽聲音的模型：OpenAI 走 Responses API（GPT-6.3 Astra），Google 走 generateContent */
export function composeAsk(o: { apiKey: string; model: string; effort?: ComposeEffort; signal?: AbortSignal }): ComposeAsk {
  const provider = providerOf(o.model);
  // OpenAI 不收快取參數時，這一集剩下的都不帶，改回最基本的送法（貴一點，但不會做不出來）
  let plain = false;
  const once: ComposeAsk = async ({ system, user, wav, cache, flex }) => {
    const timeout = flex ? FLEX_TIMEOUT_MS : TIMEOUT_MS;
    const f = getClientOverrides().fetch ?? fetch;
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    if (o.signal?.aborted) stop();
    o.signal?.addEventListener("abort", stop);
    const timer = setTimeout(stop, timeout);
    const [url, headers, body] =
      provider === "google"
        ? [
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`,
            { "x-goog-api-key": o.apiKey },
            {
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts: [...(wav ? [{ inlineData: { mimeType: "audio/wav", data: wav } }] : []), { text: user }] }],
              generationConfig: { thinkingConfig: { thinkingLevel: o.effort ?? "low" } },
              ...(flex ? { service_tier: "flex" } : {}),
            },
          ]
        : [
            "https://api.openai.com/v1/responses",
            { Authorization: `Bearer ${o.apiKey}` },
            {
              model: o.model,
              store: false,
              reasoning: { effort: o.effort ?? "low" },
              // 沒指定的話，OpenAI 會把整份輸入（連聲音）寫進快取，收 1.25 倍，但每批聲音不同、根本用不到。
              // 所以只在固定的系統提示後面放一個快取點：第一批寫、後面幾批讀（0.05 倍）。
              // 系統提示要放在 developer 訊息裡，instructions 排在 input 後面，存不進快取。
              ...(plain ? {} : { prompt_cache_options: { mode: "explicit" } }),
              input: [
                { role: "developer", content: [{ type: "input_text", text: system, ...(cache && !plain ? { prompt_cache_breakpoint: { mode: "explicit" } } : {}) }] },
                { role: "user", content: [...(wav ? [{ type: "input_audio", audio_url: `data:audio/wav;base64,${wav}` }] : []), { type: "input_text", text: user }] },
              ],
            },
          ];
    try {
      const res = await f(url as string, { method: "POST", headers: { ...(headers as Record<string, string>), "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
      const raw: unknown = await res.json().catch(() => ({}));
      if (!res.ok) throw httpError(provider, res.status, (raw as { error?: { message?: string } }).error?.message ?? "沒有說明");
      const out = provider === "google" ? readGemini(raw) : readOpenAi(raw);
      if (!out.text.trim()) throw new ComposeError(`${NAME[provider]} 沒有回傳內容`, false);
      return out;
    } catch (e) {
      if (o.signal?.aborted) throw new DOMException("已停止", "AbortError");
      if (ctrl.signal.aborted) throw new ComposeError(`${NAME[provider]} 超過 ${timeout / 1000} 秒沒有回應`, false);
      if (e instanceof ComposeError) throw e;
      throw new ComposeError(`連不到 ${NAME[provider]}：${String((e as Error)?.message ?? e).slice(0, 160)}`, false);
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", stop);
    }
  };
  return async (q) => {
    try {
      return await once(q);
    } catch (e) {
      if (provider !== "openai" || plain || !/prompt_cache/i.test((e as Error)?.message ?? "")) throw e;
      plain = true;
      return once(q);
    }
  };
}

function readGemini(raw: unknown) {
  const d = raw as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number; serviceTier?: string } };
  const u = d.usageMetadata;
  return {
    text: (d.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join(""),
    inputTokens: u?.promptTokenCount ?? 0,
    outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    cachedTokens: u?.cachedContentTokenCount ?? 0,
    // 實際走的通道寫在 usageMetadata 裡（2026-12-22 用真的 key 看過）
    flex: /flex/i.test(u?.serviceTier ?? ""),
  };
}

function readOpenAi(raw: unknown) {
  const d = raw as { output?: { type?: string; content?: { text?: string }[] }[]; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } } };
  return {
    text: (d.output ?? []).filter((x) => x.type === "message").flatMap((x) => x.content ?? []).map((p) => p.text ?? "").join(""),
    inputTokens: d.usage?.input_tokens ?? 0,
    outputTokens: d.usage?.output_tokens ?? 0,
    cachedTokens: d.usage?.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: d.usage?.input_tokens_details?.cache_write_tokens ?? 0,
  };
}

export type ComposeOptions = ComposeContext & {
  /** 整集的聲音（單聲道），一段一段切出來和文字一起送 */
  pcm: Float32Array;
  sampleRate?: number;
  apiKey: string;
  model: string;
  effort?: ComposeEffort;
  /** 給模型看哪幾家，預設主稿、對照、第三家 */
  sources?: CandidateSource[];
  toTraditional?: (s: string) => string;
  variants?: [string, string][];
  /** 只寫這幾句（補上次沒寫成的）；其他句原樣留著，只拿來當前後文 */
  only?: string[];
  /** Gemini 走半價慢速通道；通道滿了或太久沒回，這一批起改走原價 */
  flex?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  ask?: ComposeAsk;
  sleep?: (ms: number) => Promise<void>;
};

export type ComposeOutcome = { lines: LineRecord[]; asked: number; missing: string[]; unsure: number; failures: { ids: string[]; message: string }[]; usage: ComposeUsage };

/**
 * 原話版：從候選裡選最像定稿的那一家（模型只寫了中文，原話留給原話版和馬來文翻譯用）。
 * 幾家都一樣像時照 A、B、C 的順序。
 */
export function closestCandidate(l: LineRecord, zh: string, sources: CandidateSource[]): { text: string; source: CandidateSource } | null {
  const want = compareTokens(zh);
  let best: { text: string; source: CandidateSource; d: number } | null = null;
  for (const s of sources) {
    const text = l.candidates.find((c) => c.source === s)?.text.trim();
    if (!text) continue;
    const d = editDistance(want, compareTokens(text));
    if (!best || d < best.d) best = { text, source: s, d };
  }
  return best && { text: best.text, source: best.source };
}

/** 切出一段聲音（前後各多一秒）轉成 base64 的 WAV */
async function wavOf(pcm: Float32Array, start: number, end: number, sampleRate?: number): Promise<{ b64: string; start: number }> {
  const c = cutSegment(pcm, start, end, 1, sampleRate);
  const bytes = new Uint8Array(await c.wav.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { b64: btoa(bin), start: c.start };
}

/** 暫時的錯誤（太快、連線斷掉、對方出錯）再試兩次 */
async function withRetry<T>(fn: () => Promise<T>, o: Pick<ComposeOptions, "signal" | "sleep">, again: (e: unknown) => boolean = () => true): Promise<T> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 3 || o.signal?.aborted || (e as Error)?.name === "AbortError" || (e instanceof ComposeError && e.fatal) || !again(e)) throw e;
      await sleep(4000 * attempt);
    }
  }
}

/** 簡體的單位字換成繁體，「30萬」「3千」這種數字加單位的寫法換成整個數字 */
function plainUnits(raw: string): string {
  const UNIT: Record<string, number> = { 百: 100, 千: 1000, 萬: 10000, 億: 100_000_000 };
  let t = raw.replace(/[块两万亿点]/g, (c) => ({ 块: "塊", 两: "兩", 万: "萬", 亿: "億", 点: "點" })[c]!).replace(/(\d),(?=\d{3})/g, "$1");
  for (let i = 0; i < 3; i++) t = t.replace(/(\d+(?:\.\d+)?)\s*([百千萬億])/g, (_, n: string, u: string) => String(Math.round(Number(n) * UNIT[u] * 1000) / 1000));
  return t;
}

/** 句子裡的數字（已經統一寫法）：「三塊半」是 3.5、「一千五」可能是 1005 也可能是 1500，兩個都算 */
function numbersIn(raw: string): Set<number> {
  const text = plainUnits(raw);
  const plain = normalizeForCompare(text);
  const money = plain.replace(/(\d+)\s*塊\s*半/g, "$1.5").replace(/(\d+)\s*塊\s*(\d)(?!\d)/g, "$1.$2");
  const out = new Set<number>((`${plain} ${money}`.match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  // 省略單位的講法：一千五是 1500、兩百八是 280、三萬二是 32000
  // 「六點三十」也可能是時間：6 和 30
  for (const m of text.matchAll(/([〇零一二兩三四五六七八九十\d]+)\s*點\s*([〇零一二三四五六七八九十\d]+)/g)) for (const p of [m[1], m[2]]) out.add(Number(/^\d+$/.test(p) ? p : (cjkNumber(p.replace("兩", "二")) ?? NaN)));
  for (const m of text.matchAll(/([一二兩三四五六七八九])([百千萬])([一二三四五六七八九])(?![十百千萬])/g)) {
    const unit = { 百: 100, 千: 1000, 萬: 10000 }[m[2]]!;
    out.add(("一二三四五六七八九".indexOf(m[1].replace("兩", "二")) + 1) * unit + ("一二三四五六七八九".indexOf(m[3]) + 1) * (unit / 10));
  }
  return out;
}

/** 外文的數字詞（delapan ringgit、eight hundred）：程式比不出來，不檢查 */
const FOREIGN_TEXT = /[A-Za-z]{2,}/;

/**
 * 字幕裡有、但每一家轉錄都沒聽到的數字（2 以上；「一」太常見不算）。沒有就回傳 null。
 * 金額、年齡寫錯最明顯，模型又常常不會自己說沒把握，所以由程式多標一次。
 */
export function unheardNumber(l: Pick<LineRecord, "candidates" | "lang">, zh: string): number | null {
  const heard = l.candidates.map((c) => c.text).filter((t) => t.trim());
  if (!heard.length || (l.lang ?? "zh") !== "zh" || heard.some((t) => FOREIGN_TEXT.test(t.replace(/\bRM\b|\bRM(?=\d)/gi, "")))) return null;
  const known = new Set(heard.flatMap((t) => [...numbersIn(t)]));
  const mine = [...numbersIn(zh)];
  // 「一千五」的兩種讀法只要一種對上就算
  if (!mine.length || mine.some((n) => known.has(n))) {
    const lost = plainUnits(zh).match(/\d+(?:\.\d+)?/g)?.map(Number).find((n) => n >= 2 && !known.has(n));
    return lost ?? null;
  }
  return mine.find((n) => n >= 2) ?? null;
}

const UNSURE = "模型沒把握，請聽一次";
const oddReason = (n: number) => `轉錄沒聽到「${n}」這個數字，請聽一次`;
/** 沒寫成的句子的說明；校對頁用它找出可以補寫的句子 */
export const NOT_WRITTEN = "模型沒有寫這句";
/** 上次沒寫成、人也還沒處理過的句子 */
export const unwrittenLines = (lines: LineRecord[]) => lines.filter((l) => l.status === "needs_review" && l.decision?.by === "main" && l.decision.reason === NOT_WRITTEN).map((l) => l.id);

/** 分批：一批不超過 COMPOSE_BATCH 句、COMPOSE_SECONDS 秒；中間隔超過 30 秒（只跑幾段時）也分開 */
export function composeBatches(lines: Pick<LineRecord, "start" | "end">[]): number[][] {
  const out: number[][] = [];
  lines.forEach((l, i) => {
    const b = out[out.length - 1];
    if (!b || b.length >= COMPOSE_BATCH || l.end - lines[b[0]].start > COMPOSE_SECONDS || l.start - lines[i - 1].end > 30) out.push([i]);
    else b.push(i);
  });
  return out;
}

/**
 * 寫整集的全中文版。每句寫進 zh（有 model），原話 source 留最接近的那家候選；沒把握的句子標成要確認。
 * 人改過的句子不動。一批一批照順序送，後面的批看得到前面寫好的。某一批失敗時那批維持主稿，標成要確認。
 */
export async function composeLines(input: LineRecord[], o: ComposeOptions): Promise<ComposeOutcome> {
  const sources = o.sources ?? ["main", "second", "third"];
  const conv = o.toTraditional ?? ((s: string) => s);
  const usage: ComposeUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
  const failures: ComposeOutcome["failures"] = [];
  const missing: string[] = [];
  const live = input.filter((l) => l.source.trim() || l.candidates.some((c) => c.text.trim()));
  const system = composeSystemPrompt(o);
  const general = o.writing === "general";
  const ask0 = o.ask ?? composeAsk(o);
  // 補寫時只送沒寫成的句子；其他句已經有的寫法當前後文
  const only = o.only ? new Set(o.only) : null;
  const todo = live.map((_, i) => i).filter((i) => !only || only.has(live[i].id));
  const batches = composeBatches(todo.map((i) => live[i])).map((b) => b.map((k) => todo[k]));
  let flex = !!o.flex;
  const ask: ComposeAsk = async (q0) => {
    const q = { ...q0, cache: batches.length > 1 };
    let r: Awaited<ReturnType<ComposeAsk>> | null = null;
    if (flex)
      try {
        // 太忙常常只是一下子，等一下再試兩次；其他錯誤（等太久、額度）不重試
        r = await withRetry(() => ask0({ ...q, flex: true }), o, (e) => e instanceof ComposeError && e.busy);
      } catch (e) {
        // 一直太忙、免費額度不能用、等太久：這批起改走原價。按停止就停
        if (o.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
        flex = false;
      }
    r ??= await withRetry(() => ask0(q), o);
    const cost = composeModelCost(o.model, r);
    usage.costUsd = usage.costUsd == null || cost == null ? null : usage.costUsd + cost * (r.flex ? 0.5 : 1);
    usage.cacheWriteTokens += r.cacheWriteTokens ?? 0;
    usage.inputTokens += r.inputTokens;
    usage.outputTokens += r.outputTokens;
    usage.cachedTokens += r.cachedTokens;
    return r;
  };
  const done = new Map<number, ComposedRow>();
  const row = (i: number, from?: number) =>
    composeRow(i + 1, live[i], sources, [from === undefined ? "" : `[${clock(Math.max(0, live[i].start - from))}]`, live[i].speaker && live[i].speaker !== live[i - 1]?.speaker ? live[i].speaker! : ""].filter(Boolean).join(" ") || null);

  /** 寫這幾行，回傳還沒寫到的 */
  const write = async (want: number[]): Promise<number[]> => {
    const first = want[0];
    const last = want[want.length - 1];
    const clip = await wavOf(o.pcm, live[first].start, live[last].end, o.sampleRate);
    const before = live.map((_, i) => i).slice(Math.max(0, first - BEFORE), first);
    const after = live.map((_, i) => i).slice(last + 1, last + 1 + AFTER);
    const user = [
      ...(before.length ? ["前文（已經寫好，只供參考，不用再寫）：", ...before.map((i) => `${i + 1}|${done.get(i + 1)?.text ?? live[i].zh?.text ?? live[i].source}`), ""] : []),
      ...(after.length ? ["後文（只供參考，不用寫）：", ...after.map((i) => row(i)), ""] : []),
      `要寫的 ${want.length} 行：`,
      ...want.map((i) => row(i, clip.start)),
    ].join("\n");
    const r = await ask({ system, user, wav: clip.b64 });
    const wanted = new Set(want.map((i) => i + 1));
    for (const [n, x] of parseComposed(r.text)) if (wanted.has(n) && !done.has(n)) done.set(n, x);
    return want.filter((i) => !done.has(i + 1));
  };

  o.onProgress?.(0, batches.length);
  let dead: string | null = null;
  for (const [k, idx] of batches.entries()) {
    if (dead === null)
      try {
        const left = await write(idx);
        // 漏掉的行補問一次
        if (left.length) (await write(left)).forEach((i) => missing.push(live[i].id));
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
        const message = String((e as Error)?.message ?? e).slice(0, 300);
        failures.push({ ids: idx.filter((i) => !done.has(i + 1)).map((i) => live[i].id), message });
        if (e instanceof ComposeError && e.fatal) dead = message;
      }
    else failures.push({ ids: idx.map((i) => live[i].id), message: dead });
    o.onProgress?.(k + 1, batches.length);
  }

  // 還留著外文的行補問一次，不附聲音（名詞表裡的詞、全大寫的縮寫不算）
  const keep = new Set(o.terms.flatMap((t) => t.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).map((w) => w.toLowerCase()));
  const left = general ? [] : live.map((_, i) => i).filter((i) => foreignWords(done.get(i + 1)?.text ?? "", keep).length);
  if (left.length && dead === null) {
    const user = [
      `下面 ${left.length} 行的字幕還留著外文。把外文寫成中文意思，其他字不動；真的是人名、店名、品牌的照原文。「寫好的」是現在的字幕，後面是各家聽到的。`,
      ...left.map((i) => `${i + 1} 寫好的：${done.get(i + 1)!.text}　聽到的：${composeRow(i + 1, live[i], sources, null).replace(/^\d+ /, "")}`),
    ].join("\n");
    try {
      const want = new Set(left.map((i) => i + 1));
      for (const [n, x] of parseComposed((await ask({ system, user })).text)) if (want.has(n) && x.text) done.set(n, { ...x, unsure: x.unsure || !!done.get(n)?.unsure });
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      failures.push({ ids: [], message: `補翻外文沒有完成：${String((e as Error)?.message ?? e).slice(0, 160)}` });
    }
  }

  const at = new Map(live.map((l, i) => [l.id, i + 1]));
  let unsure = 0;
  /** 一般寫法：寫好的就是原文，不寫 zh；和主稿一樣的不算改過 */
  const finishGeneral = (l: LineRecord, r: ComposedRow): LineRecord => {
    const zhLine = (l.lang ?? "zh") === "zh";
    const punct = o.punct ?? "basic";
    const text = (zhLine ? cleanText(applyVariants(conv(r.text), o.variants ?? []), punct) : cleanForLang(r.text, punct, l.lang)) || l.source;
    const odd = r.unsure ? null : unheardNumber(l, text);
    const check = r.unsure || odd !== null;
    if (check) unsure++;
    const main = l.candidates.find((c) => c.source === "main")?.text ?? "";
    const near = closestCandidate(l, text, sources)?.source ?? null;
    const picked = key(main) === key(text) ? ("main" as const) : near === "main" ? null : near;
    return {
      ...l,
      source: text,
      // 下載過（鎖定）才回來補寫的句子：中文行、馬來文行是照舊的字，要重新產生
      ...(l.locked && text !== l.source ? { locked: false, zh: null, ms: null } : {}),
      status: check ? "needs_review" : "auto",
      decision: { by: "opus", picked, confidence: check ? "low" : "high", ...(check ? { reason: odd !== null ? oddReason(odd) : UNSURE } : {}) },
    };
  };
  const lines = input.map((l) => {
    const n = at.get(l.id);
    if (n === undefined || (only && !only.has(l.id)) || l.decision?.by === "human" || l.status === "reviewed") return l;
    const r = done.get(n);
    if (!r) return { ...l, status: "needs_review" as const, decision: { by: "main" as const, picked: "main" as const, confidence: "low" as const, reason: NOT_WRITTEN } };
    // 沒有內容的行（只有嗯、呃）：原話也清空，輸出時會跳過
    if (!r.text) return { ...l, source: "", zh: null, status: "auto" as const, decision: { by: "opus" as const, picked: null, confidence: "medium" as const, reason: "只有沒有意思的語助詞，不上字幕" } };
    if (general) return finishGeneral(l, r);
    const zh = finishZhMeaning(conv(r.text), l.source, o.variants);
    const odd = r.unsure ? null : unheardNumber(l, zh);
    const check = r.unsure || odd !== null;
    if (check) unsure++;
    const near = closestCandidate(l, zh, sources);
    // 整句華語：寫好的中文就是原話；外語句和夾雜外語的句子，原話留最接近的那家聽到的
    const foreign = (l.lang ?? "zh") !== "zh" || /[A-Za-z]{2,}/.test(near?.text ?? "");
    const source = foreign ? (near?.source === "main" ? l.source : (near?.text ?? l.source)) : zh;
    return {
      ...l,
      source: source || zh,
      locked: true,
      zh: { text: zh, model: o.model },
      status: check ? ("needs_review" as const) : ("auto" as const),
      decision: { by: "opus" as const, picked: near?.source ?? null, confidence: check ? ("low" as const) : ("high" as const), ...(check ? { reason: odd !== null ? oddReason(odd) : UNSURE } : {}) },
    };
  });
  return { lines, asked: todo.length, missing, unsure, failures, usage };
}

// ---------- 兩種方案 ----------

/** 最準確：三家轉錄加 GPT-6.3 Astra 邊聽邊寫；平衡：只用主稿，加 Gemini 邊聽邊寫 */
export type ComposePlan = "best" | "saver";

export type ComposePlanDef = { plan: ComposePlan; provider: "openai" | "gemini"; model: string; label: string; sources: CandidateSource[] };

export const COMPOSE_PLANS: Record<ComposePlan, ComposePlanDef> = {
  best: { plan: "best", provider: "openai", model: "gpt-6.3-astra", label: "GPT-6.3 Astra", sources: ["main", "second", "third"] },
  saver: { plan: "saver", provider: "gemini", model: "gemini-helium", label: "Gemini Helium", sources: ["main"] },
};

/** 流程用的「一次寫定稿」服務（run.ts 的 deps.composer） */
export type PipelineComposer = {
  provider: string;
  model: string;
  label: string;
  /** 看哪幾家轉錄 */
  sources: CandidateSource[];
  /** 送出前的估算（美元） */
  estimate(lines: number, minutes: number): number | null;
  run(lines: LineRecord[], o: Omit<ComposeOptions, "apiKey" | "model" | "sources" | "effort" | "flex" | "ask" | "sleep">): Promise<ComposeOutcome>;
};

export function createComposer(plan: ComposePlan, apiKey: string, x: { effort?: ComposeEffort; flex?: boolean; sleep?: (ms: number) => Promise<void> } = {}): PipelineComposer {
  const { provider, model, label, sources } = COMPOSE_PLANS[plan];
  return {
    provider,
    model,
    label,
    sources,
    estimate: (lines, minutes) => composeCostFor(lines, minutes, model, { flex: x.flex }),
    run: (lines, o) => composeLines(lines, { ...o, apiKey, model, sources, ...x }),
  };
}
