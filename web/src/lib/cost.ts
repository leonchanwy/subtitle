// 成本估算：價格是 2026-12-20 從各家官方定價頁查的，只是估算，實際以各家帳單為準。
import type { ProviderId } from "./transcribe";

export const PRICES_CHECKED = "2026-12-20";

/** 每小時音訊的轉錄價格（美元）。null = 官方頁面沒查到 */
const STT_PER_HOUR: Record<string, number | null> = {
  "elevenlabs:scribe_v3": 0.2,
  "elevenlabs:scribe_v2": 0.2,
  "groq:whisper-large-v3": 0.111,
  "groq:whisper-large-v3-turbo": 0.04,
  "xai:grok-voice-transcribe-2.0": 0.1,
  "azure:MAI-Transcribe-2.5": 0.1,
  "azure:MAI-Transcribe-2": 0.1,
  "openai:whisper-1": 0.36,
  // 官方模型頁：每分鐘 US$0.0045
  "openai:gpt-transcribe": 0.27,
  // 官方定價頁照「每秒 25 個音訊 token、每分鐘輸出 175 個 token」估的合計：約每分鐘 US$0.0032（每小時 US$0.19）
  "gemini:gemini-transcribe-1": 0.19,
};

/** ElevenLabs 送專有名詞（keyterms）每小時另外加 US$0.05（官方 API 價格頁） */
const ELEVEN_KEYTERMS_PER_HOUR = 0.05;

export const PRICE_NOTES: Partial<Record<ProviderId, string>> = {
  gemini: "Gemini Transcribe 1 照 Google 官方的估算（每小時約 US$0.19，實際照 token 算）；AI Studio 有免費額度，但免費額度的資料會被 Google 拿去改進產品。",
  openai: "GPT Transcribe 每分鐘 US$0.0045，只算送出去重聽的片段。",
  azure: "Microsoft 的 US$0.10／小時是限時價格。",
  groq: "Groq 每次請求最少算 10 秒。",
};

/** Claude Opus 5.5：每百萬 token 的價格 */
const OPUS_IN = 4;
const OPUS_OUT = 20;

export function sttCost(provider: ProviderId, model: string, minutes: number, o: { terms?: boolean } = {}): number | null {
  const p = STT_PER_HOUR[`${provider}:${model}`];
  if (p == null) return null;
  const extra = o.terms && provider === "elevenlabs" ? ELEVEN_KEYTERMS_PER_HOUR : 0;
  return ((p + extra) * minutes) / 60;
}

/**
 * Claude Opus 校對的估算：
 * 中文說話大約每秒 4 個字，每句平均 6 個字；每 1,100 字一段。
 * 送出：提示詞（字幕風格、混講規則、影片資訊、這集人名、專有名詞表，每段約 2,400 token，混講約 2,800）、
 * 編號加字幕；有第二家就每行多附第二家聽到的內容和「兩家差很多」的標記。
 * 回傳：只有要改的句子，大約兩成（有第二家時，差很多的句子一定要回，抓兩成八），加上 AI 思考的 token。
 */
export function opusCost(minutes: number, withAlt: boolean, mixed = false): number {
  const chars = minutes * 60 * 4;
  const lines = chars / 6;
  const chunks = Math.max(1, Math.ceil(chars / 1100));
  const tokensPerChar = 1.3;
  // 華馬混講：每行多一個語言標記，大約一成五的行要改語言
  const input = chunks * (mixed ? 2800 : 2400) + chars * tokensPerChar * (withAlt ? 2 : 1) + lines * (mixed ? 5 : 3) + (withAlt ? lines * 6 : 0);
  const output = lines * (withAlt ? 0.28 : 0.22) * 45 + chunks * 2000 + (mixed ? lines * 0.15 * 25 : 0);
  return (input * OPUS_IN + output * OPUS_OUT) / 1e6;
}

/** 新流程估算用：每分鐘大約幾句（中文每秒約 4 個字、每句平均 6 個字） */
export const LINES_PER_MINUTE = 40;
/**
 * 新流程估算用：要送 Opus 判斷的句子比例（實際看各家差多少）。
 * 有對照：兩家寫法不一樣（含小差異）加上人名、數字、品牌、笑點。2026-12-21 用 CCY 長影片實測兩組各 5 分鐘，是 57% 和 59%，抓六成；
 * 只有一家：只有高風險和分不出語言的句子，抓一成五（假設，沒有實測）。
 */
export const JUDGE_SHARE = { dual: 0.6, single: 0.15 } as const;

/**
 * Opus 判斷 asked 句的費用（新流程，見 pipeline/judge.ts）：
 * 每 40 句一批；每批送系統提示（規則、節目背景、名詞表、腳本摘要，約 2,000 token；整集一樣會被快取，這裡照原價算，偏高），
 * 每句送「編號、時間、說話者、語言」約 40 token，每家候選約 8 token（平均 6 個字），前後文約 60 token；
 * 回傳每句約 45 token 的 JSON，每批另外抓 800 token 思考。
 * candidates：每句平均幾家候選（第三家只聽分歧片段時算 0.4 家）。
 * 2026-12-21 實測 120 句、四家候選：送出 21,594、回傳 7,539 token，和這個算法差不到 5%。
 */
export function judgeCostFor(asked: number, candidates = 2, model = "claude-opus-5-5"): number {
  if (asked <= 0) return 0;
  const batches = Math.max(1, Math.ceil(asked / 40));
  const input = batches * 2000 + asked * (40 + 8 * candidates + 60);
  const output = asked * 45 + batches * 800;
  return llmCost(model, input, output) ?? 0;
}

/** 整集通讀（pipeline/readthrough.ts）：每句約送 22 token，思考加回覆每句約 8 token，每次呼叫另加固定提示和思考 */
export function readCostFor(lines: number, model = "claude-opus-5-5"): number {
  if (lines < 2) return 0;
  const calls = Math.ceil(lines / 350);
  return llmCost(model, lines * 22 + calls * 1200, lines * 8 + calls * 800) ?? 0;
}

/** 新流程整集的 Opus 判斷估算：句數 × 要判斷的比例（JUDGE_SHARE），加上整集通讀 */
export function judgeCost(minutes: number, o: { second: boolean; third?: boolean; /** 第三家整段都聽 */ thirdAll?: boolean; listener?: boolean }): number {
  const asked = minutes * LINES_PER_MINUTE * (o.second ? JUDGE_SHARE.dual : JUDGE_SHARE.single);
  return judgeCostFor(asked, 1 + (o.second ? 1 : 0) + (o.third ? (o.thirdAll ? 1 : 0.4) : 0) + (o.listener ? 1 : 0)) + readCostFor(minutes * LINES_PER_MINUTE);
}

/**
 * 重聽（pipeline/listen.ts）的估算：每分鐘影片大約送出 5,400、回傳 700 token。
 * 2026-12-21 用 CCY 長影片實測兩組各 5 分鐘：GPT-6.3 Astra 花 US$0.352 和 US$0.359（聲音的 token 已經算進去）。
 */
export function listenCost(minutes: number, model: string): number | null {
  return llmCost(model, minutes * 5400, minutes * 700);
}

/**
 * 全中文版、雙語翻譯（pipeline/translate.ts）跑之前的估算。2026-12-21 用 CCY 長影片實測：全中文版只有夾雜外語或講價錢的句子送模型，
 * 5 分鐘送約 45 句、輸入約 6,400、輸出約 3,200 token，花 US$0.08–0.09。雙語每一句都要寫馬來文，句數大約四倍，是照句數推算的，沒有實測。
 */
export function lockedTranslateCost(minutes: number, target: "zh" | "bilingual", model: string): number | null {
  const times = target === "zh" ? 1 : 4;
  return llmCost(model, minutes * 1300 * times, minutes * 640 * times);
}

/** 改成只回傳修改之前（整份重寫）的估算，報告比較用 */
export function opusCostFullRewrite(minutes: number, withAlt: boolean): number {
  const chars = minutes * 60 * 4;
  const chunks = Math.max(1, Math.ceil(chars / 450));
  const perChunkChars = chars / chunks;
  const input = chunks * (1100 + perChunkChars * 1.3 * (withAlt ? 2 : 1));
  const output = chunks * (perChunkChars * 1.3 * 2.2 + 2500);
  return (input * OPUS_IN + output * OPUS_OUT) / 1e6;
}

/** 「約 US$0.12」；不到一分錢時就寫「不到 US$0.01」，不加「約」。 */
export function aboutUsd(n: number): string {
  return n < 0.01 ? formatUsd(n) : `約 ${formatUsd(n)}`;
}

export function formatUsd(n: number): string {
  if (n < 0.01) return "不到 US$0.01";
  return `US$${n.toFixed(2)}`;
}

// ---------- 這集的腳本 ----------

/** 送給模型整理的腳本最多這麼多字，超過只送前面（摘要只需要題目和流程） */
export const SCRIPT_MODEL_MAX_CHARS = 60_000;

/**
 * 整理一份腳本（便宜模型，一次做完名詞分類和摘要）：
 * 送出：提示詞約 900 token＋腳本（最多 6 萬字，每字約 1.3 token）＋程式抽到的候選詞約 400 token。
 * 回傳：名詞清單約 60 個加 400 字摘要，加上思考，抓 3,500 token。
 * 只做一次，之後每段 Opus 校對只帶摘要，不帶整份腳本。
 */
export function scriptCost(model: string, chars: number): number | null {
  const sent = Math.min(chars, SCRIPT_MODEL_MAX_CHARS);
  return llmCost(model, 900 + sent * 1.3 + 400, 3500);
}

export type CostLine = { total: number; parts: { label: string; usd: number | null }[]; unknown: string[] };

/** 第三家只聽分歧片段時，預估要重聽的時間比例：假設一成五（含每段前後的上下文），實際看兩家差多少 */
export const THIRD_SHARE = 0.15;

type CostService = { id: ProviderId; model: string; label: string };

/**
 * 這次的總費用：主稿和對照都是整段（或選的時間範圍）的分鐘數；
 * 第三家只算 share 比例的時間（預設 THIRD_SHARE）；terms 表示有送專有名詞（ElevenLabs 會加價）。
 */
export function estimate(o: {
  minutes: number;
  main: CostService;
  second?: CostService | null;
  third?: (CostService & { share?: number }) | null;
  /** 重聽：聽著聲音比對各家寫法的模型 */
  listener?: { model: string; label: string } | null;
  opus: boolean;
  /** 新流程：Opus 只判斷要看的句子（取代 opus 的整份校對估算） */
  judge?: boolean;
  /** 一次寫定稿（取代重聽和判斷） */
  composer?: { model: string; label: string; flex?: boolean; window?: "2h" | "8h"; /** 文字稿幾個字 */ notesChars?: number } | null;
  mixed?: boolean;
  terms?: boolean;
  script?: { model: string; label: string; chars: number } | null;
}): CostLine {
  const parts: CostLine["parts"] = [];
  const unknown: string[] = [];
  const add = (label: string, usd: number | null) => {
    parts.push({ label, usd });
    if (usd == null) unknown.push(label);
  };
  add(o.main.label, sttCost(o.main.id, o.main.model, o.minutes, { terms: o.terms }));
  if (o.second) add(o.second.label, sttCost(o.second.id, o.second.model, o.minutes, { terms: o.terms }));
  if (o.third) add(o.third.label, sttCost(o.third.id, o.third.model, o.minutes * (o.third.share ?? THIRD_SHARE)));
  if (o.listener) add(o.listener.label, listenCost(o.minutes, o.listener.model));
  if (o.composer) add(o.composer.label, composeCostFor(Math.round(o.minutes * LINES_PER_MINUTE), o.minutes, o.composer.model, { flex: o.composer.flex, window: o.composer.window, notesChars: o.composer.notesChars }));
  if (o.judge) add("Claude Opus", judgeCost(o.minutes, { second: !!o.second, third: !!o.third, thirdAll: (o.third?.share ?? THIRD_SHARE) >= 1, listener: !!o.listener }));
  else if (o.opus) add("Claude Opus", opusCost(o.minutes, !!o.second, !!o.mixed));
  if (o.script) add(o.script.label, scriptCost(o.script.model, o.script.chars));
  return { total: parts.reduce((s, p) => s + (p.usd ?? 0), 0), parts, unknown };
}

// ---------- 文字模型（翻譯、錯字修正）----------

/** 每百萬 token 的價格（美元），2026-12-20 從各家官方定價頁查的。查不到的不放，畫面上會寫「價格未公布」。 */
export const LLM_PRICES: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "gpt-6.3-astra": { in: 8, out: 40 },
  "gpt-6.2-astra": { in: 8, out: 40 },
  "gpt-6.2-sol": { in: 2, out: 10 },
  "gpt-6.1-terra": { in: 1, out: 5 },
  "gpt-6-luna": { in: 0.1, out: 0.5 },
  "gpt-5.4": { in: 2.5, out: 15 },
  "gpt-5.4-mini": { in: 0.75, out: 4.5 },
  // Google 公布的優惠價到 2026-12-31，之後是 $1.50／$7.50
  "gemini-3.8-flash": { in: 0.75, out: 3.75 },
  "gemini-3.6-flash": { in: 1.5, out: 7.5 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
  "gemini-helium": { in: 1.5, out: 7.5 },
};

export function llmCost(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = LLM_PRICES[model];
  return p ? (inputTokens * p.in + outputTokens * p.out) / 1e6 : null;
}

/** 讀快取的 token 是輸入價的幾倍（各家官方定價頁，2026-12-21） */
const CACHED_RATE: Record<string, number> = { "gpt-6.3-astra": 0.05, "gemini-helium": 0.05 };

/** 寫進快取的 token 多收的部分：GPT-5.6 之後是輸入價的 1.25 倍（官方 prompt caching 文件，2026-12-22）；Gemini 不另外收 */
const CACHE_WRITE_EXTRA = 0.25;

/** 一次寫定稿（pipeline/compose.ts）的實際費用：inputTokens 包含讀快取和寫快取的部分 */
export function composeModelCost(model: string, u: { inputTokens: number; outputTokens: number; cachedTokens: number; cacheWriteTokens?: number }): number | null {
  return llmCost(model, u.inputTokens - u.cachedTokens * (1 - (CACHED_RATE[model] ?? 0.1)) + (u.cacheWriteTokens ?? 0) * CACHE_WRITE_EXTRA, u.outputTokens);
}

/**
 * 一次寫定稿跑之前的估算。2026-12-21 用兩集 CCY 長影片實測：
 * 固定提示每批約 2,300 token；聲音每分鐘 GPT-6.3 Astra 約 1,200、Gemini 約 1,920 token；
 * 每句送出約 20、寫回約 10 token（Gemini 加上思考約 18）。
 * 固定提示的快取折扣沒有算進去，實際會再低一點。flex 是 Gemini 的半價慢速通道。
 * GPT-6.3 Astra 2026-12-22 改成只寫要改的行（compose.ts 的 lean），兩集整集實測：固定提示每批約 1,300、每句送出約 25、寫回約 5 token。
 */
export function composeCostFor(lines: number, minutes: number, model: string, o: { flex?: boolean; window?: "2h" | "8h"; notesChars?: number } = {}): number | null {
  if (lines <= 0) return 0;
  const gemini = model.startsWith("gemini");
  const batches = Math.max(1, Math.ceil(Math.max(lines / 200, minutes / 4)));
  // 文字稿每批都帶一次，一個字當一個 token；快取折扣一樣沒算，寧可高估
  const notes = batches * (o.notesChars ?? 0);
  const usd = gemini ? llmCost(model, minutes * 1920 + batches * 2300 + lines * 20 + notes, lines * 18) : llmCost(model, minutes * 1200 + batches * 1300 + lines * 25 + notes, lines * 5);
  if (usd == null) return null;
  // 背景折扣見 compose.ts 的 WINDOW_RATE
  return gemini ? (o.flex ? usd / 2 : usd) : o.window ? usd * (o.window === "2h" ? 0.7 : 0.6) : usd;
}

/** 從 SRT 文字算字幕條數和字數（不含編號和時間）。 */
export function srtStats(srt: string): { lines: number; chars: number } {
  let lines = 0;
  let chars = 0;
  for (const block of srt.replace(/\r/g, "").split(/\n\s*\n/)) {
    const rows = block.split("\n").filter((r) => r.trim());
    const t = rows.findIndex((r) => r.includes("-->"));
    if (t < 0) continue;
    lines++;
    chars += rows
      .slice(t + 1)
      .join("")
      .replace(/\s/g, "").length;
  }
  return { lines, chars };
}

const TOKENS_PER_CHAR = 1.3; // 中文大約 1.3 token 一個字；馬來文、英文每個字元少很多，這裡偏保守
const THINKING_PER_CALL = 600; // 模型思考用的 token，粗估

/**
 * 雙語翻譯：每 30 條一批，送出提示詞＋這批字幕（連續上下文會多帶前兩批的問答），
 * 回傳兩種語言的譯文。
 * extra：套用 CCY 長影片標準時，每批多送的規則和對照表（systemChars 個字），每條多一個字數上限。
 * extra.zhms：CCY 長影片標準的中文 → 馬來文（見 translateZhMsCost）。
 */
export function translateCost(model: string, s: { lines: number; chars: number }, continuous = true, extra?: { systemChars: number; perLine: boolean; zhms?: boolean }): number | null {
  if (extra?.zhms) return translateZhMsCost(model, s, continuous, extra.systemChars);
  const batches = Math.max(1, Math.ceil(s.lines / 30));
  const batchIn = s.chars * TOKENS_PER_CHAR + s.lines * (12 + (extra?.perLine ? 6 : 0));
  const out = 2 * (s.chars * 1.2 + s.lines * 15) + batches * THINKING_PER_CALL;
  const history = continuous ? Math.min(2, batches - 1) / batches : 0;
  const system = 900 + (extra ? extra.systemChars * TOKENS_PER_CHAR : 0);
  const input = batches * system + batchIn * (1 + history) + (continuous ? out * history : s.lines * 0.1 * 20);
  return llmCost(model, input, out);
}

/** 估算用：CCY 長影片的中文 → 馬來文，大約多少句要送修正（太長、沒照對照表） */
export const ZHMS_FIX_RATE = 0.4;
/** 估算用：大約多少句是講馬來文或英文、要另外回傳中文意思 */
export const ZHMS_FOREIGN_RATE = 0.08;

/**
 * CCY 長影片標準的中文 → 馬來文：
 * 送出：提示詞（規則、語體、回傳格式，systemChars 個字）＋這批用到的對照表和人名（約 150 token）＋每句「編號、原文、語言、秒數、上限、組號」（每句約 25 token 加原文）。
 * 回傳：只有馬來文（中文行不回傳），每句約 12 token 的格式加上馬來文本身；外語句多回傳中文意思（OpenAI 的嚴格格式每句都要寫齊欄位，會多一點）。
 * 修正：大約四成的句子（太長、沒照對照表；照 27 分鐘範例片，舊的翻法有將近一半超過停留時間的上限）再送一次，每 40 句一次，每句送中文、馬來文和要改的地方（約 70 token），回傳約 25 token。
 */
export function translateZhMsCost(model: string, s: { lines: number; chars: number }, continuous = true, systemChars = 2000): number | null {
  const batches = Math.max(1, Math.ceil(s.lines / 30));
  const system = systemChars * TOKENS_PER_CHAR;
  const batchIn = s.chars * TOKENS_PER_CHAR + s.lines * 25 + batches * 150;
  // 馬來文大約是中文字數的 3.7 倍字元、每 4 個字元一個 token
  const msTokens = s.chars * 3.7 * 0.25;
  const out = msTokens + s.lines * 12 + s.lines * ZHMS_FOREIGN_RATE * 15 + batches * THINKING_PER_CALL;
  const history = continuous ? Math.min(2, batches - 1) / batches : 0;
  const input = batches * system + batchIn * (1 + history) + (continuous ? out * history : s.lines * 0.1 * 25);
  const fixLines = s.lines * ZHMS_FIX_RATE;
  const fixCalls = fixLines > 0 ? Math.max(1, Math.ceil(fixLines / 40)) : 0;
  const fixIn = fixCalls * (900 * TOKENS_PER_CHAR) + fixLines * 70;
  const fixOut = fixLines * 25 + fixCalls * THINKING_PER_CALL;
  return llmCost(model, input + fixIn, out + fixOut);
}

/** 錯字修正：每 40 條送一次（每次都帶規則和術語表），模型只回傳要改的行，抓兩成。 */
export function correctCost(model: string, s: { lines: number; chars: number }, systemChars: number): number | null {
  const batches = Math.max(1, Math.ceil(s.lines / 40));
  const input = batches * (systemChars + 60) + s.chars * TOKENS_PER_CHAR + s.lines * 4;
  const out = 0.2 * (s.chars * TOKENS_PER_CHAR + s.lines * 4) + batches * THINKING_PER_CALL;
  return llmCost(model, input, out);
}

/** 沒有檔案時顯示的單價：每 1,000 字字幕大約多少錢。 */
export function per1000Chars(fn: (s: { lines: number; chars: number }) => number | null): number | null {
  return fn({ lines: 1000 / 6, chars: 1000 });
}

/** 一個選項下面的那行小字。 */
export function priceText(usd: number | null, unit?: string): string {
  if (usd == null) return "價格未公布";
  return unit ? `每${unit}${aboutUsd(usd)}` : aboutUsd(usd);
}

/** 轉錄服務的單價或這次的估算。 */
export function sttPriceText(provider: ProviderId, model: string, minutes: number | null): string {
  if (minutes == null) {
    const per = sttCost(provider, model, 60);
    return per == null ? "價格未公布" : `每小時 ${formatUsd(per)}`;
  }
  return priceText(sttCost(provider, model, minutes));
}

/**
 * 短影片的 Claude Opus 字卡建議：校對之後另外呼叫一次，整支短影片一次送出。
 * 送出：提示詞（約 1,800 token）＋每句「編號|時間|字幕」（每句約 20 token）。
 * 回傳：十幾條建議（每條約 70 token）加上 AI 思考的 token（抓 2,500）。
 * 短影片一支一兩分鐘，所以通常只要幾美分。
 */
export function cardsAiCost(seconds: number, lines?: number): number {
  const n = lines ?? Math.max(1, Math.round((seconds * 4) / 5));
  const input = 1800 + n * 20;
  const output = 2500 + Math.min(40, Math.max(6, n * 0.35)) * 70;
  return (input * OPUS_IN + output * OPUS_OUT) / 1e6;
}

/** 新框架的翻譯（原文鎖定後才翻）：哪些內容要送模型，由 pipeline/translate.ts 的 planTranslation 算 */
export type LockedPlanStats = {
  /** 要送模型的句數（講的語言那一行由程式直接用原話，不算在內） */
  send: number;
  /** 這些句子原話的中文字數、拉丁字母字元數 */
  cjk: number;
  latin: number;
  /** 要模型寫馬來文行的句數（華文句、英文句），和這些句子原話的字數 */
  ms: { n: number; cjk: number; latin: number };
  /** 要模型寫中文行的句數（馬來文句、英文句的中文意思，和全中文版裡夾雜外語詞的華文句），和這些句子原話的字數 */
  zh: { n: number; cjk: number; latin: number };
};

/** 英文、馬來文每個字元大約多少 token */
const TOKENS_PER_LATIN_CHAR = 0.28;

/**
 * 新框架的翻譯：
 * 送出：每批（30 句）提示詞（systemChars 個字）＋前情提要和用到的對照表（約 200 token）＋每句「編號、原話、語言、要寫哪幾行、秒數、上限、組號」（約 28 token 加原話）。
 * 回傳：只有要寫的那幾行。華文句只回馬來文（中文行程式直接用原話），馬來文句只回中文意思（馬來文行用原話），英文句兩行都回；
 * 每句約 12 token 的格式。馬來文大約是中文字數的 3.7 倍字元、英文字元數的 1.1 倍；中文意思大約每 3.5 個英文、馬來文字元一個中文字。
 * 修正：大約四成的馬來文行（太長、沒照對照表）再送一次，和 translateZhMsCost 一樣。
 * thinking：每次呼叫思考用的 token；模型設成不思考就給 0。
 */
export function translateLinesCost(model: string, p: LockedPlanStats, systemChars = 2300, thinking = THINKING_PER_CALL): number | null {
  if (!p.send) return llmCost(model, 0, 0);
  const batches = Math.max(1, Math.ceil(p.send / 30));
  const input = batches * (systemChars * TOKENS_PER_CHAR + 200) + p.send * 28 + p.cjk * TOKENS_PER_CHAR + p.latin * TOKENS_PER_LATIN_CHAR;
  const msOut = p.ms.cjk * 3.7 * 0.25 + p.ms.latin * 1.1 * TOKENS_PER_LATIN_CHAR;
  const zhOut = p.zh.cjk * TOKENS_PER_CHAR + (p.zh.latin / 3.5) * TOKENS_PER_CHAR;
  const out = msOut + zhOut + p.send * 12 + batches * thinking;
  const fixLines = p.ms.n * ZHMS_FIX_RATE;
  const fixCalls = fixLines > 0 ? Math.max(1, Math.ceil(fixLines / 40)) : 0;
  const fixIn = fixCalls * (900 * TOKENS_PER_CHAR) + fixLines * 70;
  const fixOut = fixLines * 25 + fixCalls * thinking;
  return llmCost(model, input + fixIn, out + fixOut);
}
