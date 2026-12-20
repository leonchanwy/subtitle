// 從瀏覽器直接呼叫 OpenAI 與 Claude（使用者自己的 key，不經過任何伺服器）
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

export type ApiProvider = "OpenAI" | "Claude";

// 測試時可以換成假的 fetch / 網址
type ClientOverrides = { baseURL?: string; fetch?: typeof fetch };
let overrides: ClientOverrides = {};
export function setClientOverridesForTests(o: ClientOverrides) {
  overrides = o;
}

export function openaiClient(apiKey: string) {
  return new OpenAI({
    apiKey,
    dangerouslyAllowBrowser: true,
    maxRetries: 0, // 重試由翻譯流程自己控制，和 SubtitleX 一樣
    ...(overrides.baseURL ? { baseURL: overrides.baseURL + "/v1" } : {}),
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
}

export function anthropicClient(apiKey: string) {
  return new Anthropic({
    apiKey,
    dangerouslyAllowBrowser: true,
    maxRetries: 0,
    ...(overrides.baseURL ? { baseURL: overrides.baseURL } : {}),
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
}

// claude-sonnet-4-5 已於 2026-11-30 停用，改用目前的模型
export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
/** 雙語字幕翻譯預設用 Claude Opus 5.5 */
export const DEFAULT_TRANSLATE_MODEL = "claude-opus-5-5";
/** 錯字修正預設用 Claude Sonnet 5.5 */
export const DEFAULT_CORRECT_MODEL = "claude-sonnet-5-5";
/** 有伺服器端備援（拒絕時改用其他模型重答）的模型 */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

export class ClaudeRefusalError extends Error {}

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
export const DEFAULT_OPENAI_MODEL = "gpt-5.2";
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
  return /^(gpt-5|o1|o3)/.test(model.toLowerCase());
}

// 規則對應 SubtitleX 的 _supports_sampling_params
export function supportsSamplingParams(model: string, reasoningEffort?: string | null): boolean {
  const m = model.toLowerCase();
  if (/^(o1-preview|o1-mini|o3-mini)/.test(m)) return false;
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
    s.includes("401") ||
    (e as { status?: number })?.status === 401
  );
}

export function isCorsOrNetworkError(e: unknown): boolean {
  const s = errorText(e);
  return s.includes("failed to fetch") || s.includes("connection error") || s.includes("networkerror");
}

export function friendlyError(e: unknown): string {
  if (e instanceof AuthenticationError || isAuthError(e)) return "API key 無效，請檢查左側的 key 是否正確。";
  if (e instanceof QuotaExceededError || isQuotaError(e)) return "API 額度已用完，請到該服務的後台確認帳單與額度。";
  if (isCorsOrNetworkError(e)) return "連不到 API 服務，請確認網路連線，或稍後再試。";
  return String((e as { message?: string })?.message ?? e).slice(0, 200);
}
