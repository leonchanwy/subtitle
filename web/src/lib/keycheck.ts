// 輸入 API key 時檢查是否有效。每家都用不收費的呼叫（列出模型、查帳號資訊、拿臨時 token）。
import type { Provider } from "./keys";

export type CheckState = "idle" | "checking" | "valid" | "invalid" | "unknown";
export type CheckResult = { state: CheckState; message: string };

type Fetch = typeof fetch;

/** 哪些 key 可以檢查，用的是哪個不收費的呼叫 */
export const CHECKABLE: Partial<Record<Provider, string>> = {
  openai: "列出模型",
  anthropic: "列出模型",
  elevenlabs: "查帳號資訊",
  groq: "列出模型",
  google: "列出模型",
  xai: "查 key 資訊",
  azure: "拿臨時 token",
};

async function bodyText(r: Response): Promise<string> {
  try {
    return (await r.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

function byStatus(status: number, body: string, label: string): CheckResult {
  if (status === 401 || status === 403) {
    if (/missing_permissions|missing the permission/i.test(body)) return { state: "valid", message: "有效（這把 key 的權限有限制，但可以用）" };
    return { state: "invalid", message: `${label} 說這把 key 無效` };
  }
  if (status === 400 && /API_KEY_INVALID|API key not valid|invalid api key/i.test(body)) return { state: "invalid", message: `${label} 說這把 key 無效` };
  if (status === 429) return { state: "valid", message: "有效（目前請求太多，稍後再用）" };
  if (status >= 500) return { state: "unknown", message: `${label} 暫時有問題（${status}），稍後再試` };
  return { state: "unknown", message: `${label} 回覆 ${status}，無法確定` };
}

export async function checkKey(provider: Provider, key: string, opts: { endpoint?: string; fetchImpl?: Fetch; signal?: AbortSignal } = {}): Promise<CheckResult> {
  const f = opts.fetchImpl ?? fetch;
  const k = key.trim();
  if (!k) return { state: "idle", message: "" };
  let req: { url: string; init: RequestInit; label: string; ok?: (j: unknown) => CheckResult | null };
  switch (provider) {
    case "openai":
      req = { url: "https://api.openai.com/v1/models", init: { headers: { Authorization: `Bearer ${k}` } }, label: "OpenAI" };
      break;
    case "anthropic":
      req = {
        url: "https://api.anthropic.com/v1/models?limit=1",
        init: { headers: { "x-api-key": k, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" } },
        label: "Anthropic",
      };
      break;
    case "elevenlabs":
      req = { url: "https://api.elevenlabs.io/v1/user", init: { headers: { "xi-api-key": k } }, label: "ElevenLabs" };
      break;
    case "groq":
      req = { url: "https://api.groq.com/openai/v1/models", init: { headers: { Authorization: `Bearer ${k}` } }, label: "Groq" };
      break;
    case "google":
      req = { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", init: { headers: { "x-goog-api-key": k } }, label: "Google" };
      break;
    case "xai":
      req = {
        url: "https://api.grok.com/v1/api-key",
        init: { headers: { Authorization: `Bearer ${k}` } },
        label: "xAI",
        ok: (j) => {
          const o = (j ?? {}) as Record<string, unknown>;
          if (o.api_key_blocked || o.api_key_disabled) return { state: "invalid", message: "xAI 說這把 key 已停用" };
          if (o.team_blocked) return { state: "invalid", message: "xAI 說這個帳號已被停用" };
          return null;
        },
      };
      break;
    case "azure": {
      const ep = (opts.endpoint ?? "").trim().replace(/\/+$/, "");
      if (!ep) return { state: "unknown", message: "填好 Azure 資源網址後才能檢查" };
      let parsed: URL;
      try {
        parsed = new URL(ep);
      } catch {
        return { state: "unknown", message: "Azure 資源網址格式不對" };
      }
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.port ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(cognitiveservices\.azure\.com|api\.cognitive\.microsoft\.com)$/i.test(parsed.hostname)
      ) {
        return { state: "unknown", message: "Azure 資源網址格式不對" };
      }
      req = { url: `${parsed.origin}/sts/v1.0/issueToken`, init: { method: "POST", headers: { "Ocp-Apim-Subscription-Key": k } }, label: "Azure" };
      break;
    }
    default:
      return { state: "idle", message: "" };
  }
  let r: Response;
  try {
    r = await f(req.url, { ...req.init, signal: opts.signal });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    return { state: "unknown", message: `瀏覽器無法直接檢查 ${req.label}（可能不允許網頁直接連線），key 有沒有效要實際用了才知道` };
  }
  if (r.ok) {
    if (req.ok) {
      let j: unknown = null;
      try {
        j = await r.json();
      } catch {
        /* ignore */
      }
      const bad = req.ok(j);
      if (bad) return bad;
    }
    return { state: "valid", message: "有效" };
  }
  return byStatus(r.status, await bodyText(r), req.label);
}

// 同一把 key 不重複檢查（只存在記憶體，用雜湊當索引，不存原文）
const cache = new Map<string, CheckResult>();
function cacheKey(provider: Provider, key: string, endpoint?: string) {
  let h = 0;
  const s = `${provider}|${key}|${endpoint ?? ""}`;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return `${provider}:${s.length}:${h}`;
}
export function cachedCheck(provider: Provider, key: string, endpoint?: string): CheckResult | undefined {
  return cache.get(cacheKey(provider, key, endpoint));
}
export function rememberCheck(provider: Provider, key: string, endpoint: string | undefined, r: CheckResult) {
  if (r.state === "valid" || r.state === "invalid") cache.set(cacheKey(provider, key, endpoint), r);
}
export function clearCheckCache() {
  cache.clear();
}
