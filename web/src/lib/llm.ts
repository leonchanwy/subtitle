// 從瀏覽器直接呼叫 OpenAI 與 Claude（使用者自己的 key，不經過任何伺服器）
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { TEXT_WAIT_MS, withDeadline } from "./deadline";

export type ApiProvider = "OpenAI" | "Claude" | "Gemini";
/** 想用的那家沒有 key，就用已經填了 key 的那一家，不要叫人為了這一頁再去弄一把 */
export function aiWithKey(keys: { anthropic: string; openai: string; google: string }, prefer: ApiProvider): ApiProvider {
  const has: Record<ApiProvider, string> = { Claude: keys.anthropic, OpenAI: keys.openai, Gemini: keys.google };
  return has[prefer] ? prefer : (["Claude", "OpenAI", "Gemini"] as const).find((p) => has[p]) ?? prefer;
}

// 測試時可以換成假的 fetch / 網址
type ClientOverrides = { baseURL?: string; fetch?: typeof fetch };
let overrides: ClientOverrides = {};
export function setClientOverridesForTests(o: ClientOverrides) {
  overrides = o;
}
/** 自己組請求的模組（例如針對性重聽）也用同一組測試設定 */
export function getClientOverrides(): Readonly<ClientOverrides> {
  return overrides;
}

export function openaiClient(apiKey: string) {
  return new OpenAI({
    apiKey,
    dangerouslyAllowBrowser: true,
    timeout: TEXT_WAIT_MS,
    maxRetries: 0, // 重試由翻譯流程自己控制，和 SubtitleX 一樣
    ...(overrides.baseURL ? { baseURL: overrides.baseURL + "/v1" } : {}),
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
}

export function anthropicClient(apiKey: string) {
  return new Anthropic({
    apiKey,
    dangerouslyAllowBrowser: true,
    timeout: TEXT_WAIT_MS,
    maxRetries: 0,
    ...(overrides.baseURL ? { baseURL: overrides.baseURL } : {}),
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
}

// claude-sonnet-4-5 已於 2026-11-30 停用，改用目前的模型
export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
/** 雙語字幕翻譯預設用 Claude Opus 5.5 */
export const DEFAULT_TRANSLATE_MODEL = "claude-opus-5-5";
/** 從校對好的中文寫馬來文：盲評沒有比較差，便宜約四十倍 */
export const MALAY_MODEL = "gpt-6-luna";
/** 錯字修正預設用 Claude Sonnet 5.5 */
export const DEFAULT_CORRECT_MODEL = "claude-sonnet-5-5";
/** 有伺服器端備援（拒絕時改用其他模型重答）的模型 */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

export class ClaudeRefusalError extends Error {}

/** 呼叫 Gemini（generateContent），回傳文字；json 為 true 時要求只回 JSON */
export async function geminiText(
  apiKey: string,
  p: { model: string; system: string; messages: { role: "user" | "assistant"; content: string }[]; json?: boolean },
  signal?: AbortSignal,
): Promise<string> {
  const base = overrides.baseURL ?? "https://generativelanguage.googleapis.com";
  const f = overrides.fetch ?? fetch;
  const late = () => new Error(`Gemini 超過 ${TEXT_WAIT_MS / 1000} 秒沒有回應`);
  const { res, data } = await withDeadline(TEXT_WAIT_MS, signal, late, async (signal) => {
    const res = await f(`${base}/v1beta/models/${encodeURIComponent(p.model)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: p.system }] },
        contents: p.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        ...(p.json ? { generationConfig: { responseMimeType: "application/json" } } : {}),
      }),
      signal,
    });
    const data = (await res.json().catch((e) => {
      if (signal.aborted || res.ok) throw e; // 回到一半斷了，不是「沒有內容」
      return {};
    })) as {
      error?: { message?: string; status?: string; details?: unknown };
      candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
    };
    return { res, data };
  });
  if (!res.ok) {
    const msg = data.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 400 && /api key/i.test(msg)) throw new AuthenticationError(msg);
    if (res.status === 401 || res.status === 403) throw new AuthenticationError(msg);
    // 每分鐘的上限和每天的額度都回 429、說法也一樣，要看 details：前者等一下就好，不是要加值
    const limits = JSON.stringify(data.error?.details ?? "");
    if (res.status === 429 && (!limits.includes("PerMinute") || limits.includes("PerDay"))) throw new QuotaExceededError(msg);
    throw Object.assign(new Error(res.status === 429 ? "Gemini：429 Too many requests per minute" : `Gemini：${msg}`), { status: res.status });
  }
  if (data.promptFeedback?.blockReason) throw new Error(`Gemini 拒絕處理這段內容（${data.promptFeedback.blockReason}）。`);
  const c = data.candidates?.[0];
  const text = (c?.content?.parts ?? []).map((x) => x.text ?? "").join("");
  if (!text && c?.finishReason && c.finishReason !== "STOP") throw new Error(`Gemini 沒有回傳內容（${c.finishReason}）。`);
  return text;
}

type ClaudeMessage = { role: "user" | "assistant"; content: string };

/** 呼叫 Claude，回傳文字。Opus 5.5 和 Sonnet 5.5 會開伺服器端備援；被拒絕時丟出看得懂的錯誤 */
export async function claudeText(
  apiKey: string,
  p: { model: string; system: string; messages: ClaudeMessage[]; maxTokens?: number; effort?: "low" | "medium" | "high" },
  signal?: AbortSignal,
): Promise<string> {
  const client = anthropicClient(apiKey);
  const body = {
    model: p.model,
    max_tokens: p.maxTokens ?? CLAUDE_MAX_TOKENS,
    system: p.system,
    messages: p.messages,
    ...(p.effort ? { output_config: { effort: p.effort } } : {}),
  };
  const res = FALLBACK_MODELS.has(p.model)
    ? await client.beta.messages.create({ ...body, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, { signal })
    : await client.messages.create(body, { signal });
  if (res.stop_reason === "refusal") throw new ClaudeRefusalError("Claude 拒絕處理這段內容，請換一段或改用其他模型。");
  return (res.content as { type: string; text?: string }[])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
}
// OpenAI 目前的模型（2026-12-20 查 OpenAI 官方文件）：6.x 都是推理模型，不接受自訂 temperature
export const DEFAULT_OPENAI_MODEL = "gpt-6.2-sol";
export const OPENAI_SUGGESTED_MODELS = ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna", "gpt-5.4-mini"];
// Gemini 的文字模型（2026-12-20 查 Google AI Studio 的「選擇模型」頁）；也可以自己輸入其他模型名稱
// gemini-3.8-flash 和 3.5-flash-lite 有官方價格；helium、4-argon 在 Google 文件出現過但沒查到價格
export const GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-helium", "gemini-4-argon"];
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
// Claude 目前的模型會先思考，思考也算在 max_tokens 裡
export const CLAUDE_MAX_TOKENS = 16000;

export async function listOpenAIChatModels(apiKey: string): Promise<string[]> {
  const client = openaiClient(apiKey);
  const ids: string[] = [];
  for await (const m of client.models.list()) {
    if (/^(gpt-|o1|chatgpt-)/.test(m.id)) ids.push(m.id);
  }
  return ids.sort().reverse();
}

export function isReasoningModel(model: string): boolean {
  return /^(gpt-5|gpt-6|o1|o3)/.test(model.toLowerCase());
}

/** 這個模型可以選的推理強度；gpt-6.x 的旗艦和中階不接受 none */
export function reasoningOptionsFor(model: string): string[] {
  const m = model.toLowerCase();
  if (/^gpt-6/.test(m)) return /luna|terra/.test(m) ? ["none", "low", "medium", "high"] : ["low", "medium", "high"];
  return ["none", "minimal", "low", "medium", "high", "xhigh"];
}

// 規則對應 SubtitleX 的 _supports_sampling_params
export function supportsSamplingParams(model: string, reasoningEffort?: string | null): boolean {
  const m = model.toLowerCase();
  if (/^(o1-preview|o1-mini|o3-mini)/.test(m)) return false;
  if (m.startsWith("gpt-6")) return false; // 6.x 不送 temperature
  if (reasoningEffort) return reasoningEffort === "none";
  if (m.startsWith("gpt-5-pro")) return false;
  if (/^(o1|o3)/.test(m)) return false;
  return true;
}

export class QuotaExceededError extends Error {}
export class AuthenticationError extends Error {}

function errorText(e: unknown): string {
  return String((e as { message?: string })?.message ?? e).toLowerCase();
}

export function isQuotaError(e: unknown): boolean {
  const s = errorText(e);
  return s.includes("insufficient_quota") || s.includes("exceeded your current quota") || (e as { code?: string })?.code === "insufficient_quota";
}

export function isAuthError(e: unknown): boolean {
  const s = errorText(e);
  return (
    s.includes("authentication_error") ||
    s.includes("invalid x-api-key") ||
    s.includes("invalid api key") ||
    s.includes("incorrect api key") ||
    /\b401\b/.test(s) || // 「14010 tokens」不是 key 的問題
    (e as { status?: number })?.status === 401
  );
}

export function isCorsOrNetworkError(e: unknown): boolean {
  const s = errorText(e);
  // 各家瀏覽器和 SDK 的說法；最後兩個是回到一半就斷了
  return /failed to fetch|load failed|connection error|connection to \S+ failed|network ?error|request timed out|unterminated string in json|unexpected end of json/.test(s);
}

/** 手上可能有兩三把 key：說清楚是哪一家的、是 key 錯還是錢用完，才知道去哪裡處理 */
export const badKeyMessage = (who = "") => (who ? `${who} 說這把 key 不能用（API key 無效）。按「API Key」換一把再試。` : "API key 無效。按「API Key」檢查一下再試。");
export const quotaMessage = (who = "") => (who ? `${who} 的額度用完了，key 沒有問題。加值後再按一次。` : "這家服務的額度用完了，key 沒有問題。加值後再按一次。");

const SECRET_IN_MSG = /\b(?:sk-ant-[A-Za-z0-9_-]{6,}|sk-proj-[A-Za-z0-9_-]{6,}|sk-[A-Za-z0-9_-]{12,}|sk_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{10,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|ya29\.[0-9A-Za-z_-]{10,}|Bearer\s+[A-Za-z0-9._-]{8,})/g;

const fullMessage = (e: unknown) => String((e as { message?: string })?.message ?? e).trim();
/** 給人看的原文：像金鑰的字串一律先遮掉 */
const rawMessage = (e: unknown) => fullMessage(e).replace(SECRET_IN_MSG, "〔已隱藏〕");

/** 對方太忙、送太快、一時出錯：等一下再送就好，key 和內容都沒有問題 */
export function isBusyError(e: unknown): boolean {
  const s = fullMessage(e);
  if (/[\u4e00-\u9fff]/.test(s)) return false; // 已經是我們寫好的說明，照原樣
  const status = (e as { status?: number })?.status ?? 0;
  if (status === 408 || status === 429 || status >= 500) return true;
  return /^(408|429|5\d\d) |overloaded|rate[ _-]?limit|too many requests|(service|temporarily) unavailable|internal server error|bad gateway/i.test(s);
}
export const busyMessage = (who = "") => `${who ? `${who} 現在` : "對方"}太忙，等一分鐘再按一次。`;

/** who：現在用的是哪一家（Claude、OpenAI、Gemini） */
export function friendlyError(e: unknown, who = ""): string {
  if (e instanceof AuthenticationError || isAuthError(e)) return badKeyMessage(who);
  if (e instanceof QuotaExceededError || isQuotaError(e)) return quotaMessage(who);
  if (isCorsOrNetworkError(e)) return "連不到 API 服務，請確認網路連線，或稍後再試。";
  if (isBusyError(e)) return busyMessage(who);
  return rawMessage(e).slice(0, 200);
}

/** 換成人話之後，對方原本的訊息（給要查的人看）；沒有換過就是空的。key 錯的不給，裡面可能有 key 的一部分 */
export function errorDetail(e: unknown, who = ""): string {
  if (e instanceof AuthenticationError || isAuthError(e)) return "";
  const raw = rawMessage(e).slice(0, 600);
  return raw.startsWith(friendlyError(e, who)) ? "" : raw;
}
