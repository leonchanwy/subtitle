// 輸入 API key 時的有效性檢查（假的 API 回應）
import { describe, expect, it } from "vitest";
import { checkKey } from "../lib/keycheck";
import type { Provider } from "../lib/keys";

type Seen = { url: string; init: RequestInit };
function fake(status: number, body: unknown = {}, seen: Seen[] = []) {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

describe("API key 檢查", () => {
  it.each<[Provider, string, string, string]>([
    ["openai", "https://api.openai.com/v1/models", "Authorization", "Bearer k"],
    ["anthropic", "https://api.anthropic.com/v1/models?limit=1", "x-api-key", "k"],
    ["elevenlabs", "https://api.elevenlabs.io/v1/user", "xi-api-key", "k"],
    ["groq", "https://api.groq.com/openai/v1/models", "Authorization", "Bearer k"],
    ["google", "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", "x-goog-api-key", "k"],
    ["xai", "https://api.grok.com/v1/api-key", "Authorization", "Bearer k"],
  ])("%s 用不收費的呼叫檢查", async (p, url, header, value) => {
    const seen: Seen[] = [];
    const r = await checkKey(p, " k ", { fetchImpl: fake(200, {}, seen) });
    expect(r.state).toBe("valid");
    expect(seen[0].url).toBe(url);
    expect((seen[0].init.headers as Record<string, string>)[header]).toBe(value);
    expect(seen[0].init.method ?? "GET").toBe("GET");
  });

  it("Azure 用資源網址拿臨時 token，沒填網址就不檢查", async () => {
    const seen: Seen[] = [];
    expect((await checkKey("azure", "k", { fetchImpl: fake(200, "", seen) })).state).toBe("unknown");
    expect(seen).toHaveLength(0);
    const r = await checkKey("azure", "k", { endpoint: "https://demo.cognitiveservices.azure.com/speechtotext/", fetchImpl: fake(200, "tok", seen) });
    expect(r.state).toBe("valid");
    expect(seen[0].url).toBe("https://demo.cognitiveservices.azure.com/sts/v1.0/issueToken");
    expect(seen[0].init.method).toBe("POST");
    expect((await checkKey("azure", "k", { endpoint: "https://evil.example.com", fetchImpl: fake(200) })).state).toBe("unknown");
  });

  it("401／403 是無效；權限受限的 ElevenLabs key 算有效", async () => {
    expect((await checkKey("openai", "k", { fetchImpl: fake(401, { error: { message: "Incorrect API key" } }) })).state).toBe("invalid");
    expect((await checkKey("groq", "k", { fetchImpl: fake(403) })).state).toBe("invalid");
    const r = await checkKey("elevenlabs", "k", { fetchImpl: fake(401, { detail: { status: "missing_permissions", message: "The API key you used is missing the permission user_read" } }) });
    expect(r.state).toBe("valid");
  });

  it("Google 的無效 key 回 400", async () => {
    const r = await checkKey("google", "k", { fetchImpl: fake(400, { error: { status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }) });
    expect(r.state).toBe("invalid");
  });

  it("xAI 停用的 key 是無效", async () => {
    expect((await checkKey("xai", "k", { fetchImpl: fake(200, { api_key_disabled: true }) })).state).toBe("invalid");
  });

  it("連不上（CORS）或伺服器錯誤是無法檢查，429 算有效", async () => {
    const down = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    const r = await checkKey("groq", "k", { fetchImpl: down });
    expect(r.state).toBe("unknown");
    expect(r.message).toContain("瀏覽器無法直接檢查");
    expect((await checkKey("openai", "k", { fetchImpl: fake(503) })).state).toBe("unknown");
    expect((await checkKey("openai", "k", { fetchImpl: fake(429) })).state).toBe("valid");
  });

  it("空白不檢查", async () => {
    const seen: Seen[] = [];
    expect((await checkKey("openai", "  ", { fetchImpl: fake(200, {}, seen) })).state).toBe("idle");
    expect(seen).toHaveLength(0);
  });
});
