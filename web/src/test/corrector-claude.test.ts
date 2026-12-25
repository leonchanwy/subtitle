import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CORRECT_MODEL, correctAll } from "../lib/corrector";
import { setClientOverridesForTests } from "../lib/llm";

afterEach(() => setClientOverridesForTests({}));

describe("錯字修正用 Claude", () => {
  it("預設 Sonnet 5.5，低思考強度，有備援；空白回覆保留原文", async () => {
    const bodies: Record<string, unknown>[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_i, init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        const text = String(body.messages[0].content).includes("1|我們去沙拉月") ? "1|我們去沙拉越\n9|不存在的行" : "無";
        return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const srt = "1\n00:00:00,000 --> 00:00:01,000\n我們去沙拉月\n\n2\n00:00:01,000 --> 00:00:02,000\n好\n\n";
    const r = await correctAll("Claude", "k", DEFAULT_CORRECT_MODEL, srt, ["沙拉越"]);
    expect(DEFAULT_CORRECT_MODEL).toBe("claude-sonnet-5-5");
    expect(bodies[0].model).toBe("claude-sonnet-5-5");
    expect(bodies[0].fallbacks).toBe("default");
    expect(JSON.stringify(bodies[0].output_config)).toContain("low");
    expect(r.cues.map((c) => c.content)).toEqual(["我們去沙拉越", "好"]);
    expect(r.changes).toHaveLength(1);
  });
});

describe("錯字修正一批一批送", () => {
  it("100 條只呼叫 3 次，簡體先在本機轉繁體，換行保留", async () => {
    const users: string[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_i, init) => {
        const body = JSON.parse(String(init?.body));
        const u = String(body.messages[0].content);
        users.push(u);
        const text = u.includes("50|") ? "50|第二行 ↵ 沙拉越" : "無";
        return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const blocks = Array.from({ length: 100 }, (_, i) => `${i + 1}\n00:00:${String(i % 60).padStart(2, "0")},000 --> 00:00:${String(i % 60).padStart(2, "0")},500\n${i === 49 ? "第二行\n沙拉月" : i === 0 ? "这个很好" : "好"}\n`);
    const r = await correctAll("Claude", "k", "claude-sonnet-5-5", blocks.join("\n") + "\n", ["沙拉越"]);
    expect(users).toHaveLength(3);
    expect(users[0]).toContain("1|這個很好");
    const c50 = r.cues.find((c) => c.index === "50")!;
    expect(c50.content).toBe("第二行\n沙拉越");
    expect(r.changes.map((c) => c.index).sort()).toEqual(["1", "50"]);
  });
});

describe("錯字修正用 Gemini", () => {
  it("送 systemInstruction 和 x-goog-api-key，讀 candidates 的文字", async () => {
    const seen: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (input, init) => {
        seen.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "1|我們去沙拉越" }] }, finishReason: "STOP" }] }), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    const srt = "1\n00:00:00,000 --> 00:00:01,000\n我們去沙拉月\n\n";
    const r = await correctAll("Gemini", "g-key", "gemini-helium", srt, ["沙拉越"]);
    expect(seen[0].url).toBe("https://fake.test/v1beta/models/gemini-helium:generateContent");
    expect(seen[0].headers.get("x-goog-api-key")).toBe("g-key");
    expect(JSON.stringify(seen[0].body.systemInstruction)).toContain("沙拉越");
    expect(r.cues[0].content).toBe("我們去沙拉越");
  });
  it("key 錯誤時說清楚", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () => new Response(JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }), { status: 400 }),
    });
    const { friendlyError } = await import("../lib/llm");
    const srt = "1\n00:00:00,000 --> 00:00:01,000\n你好\n\n";
    const e = await correctAll("Gemini", "bad", "gemini-helium", srt, []).catch((x) => x);
    expect(friendlyError(e)).toContain("API key 無效");
    // 手上有兩三把 key 的人要知道是哪一家
    expect(friendlyError(e, "Gemini")).toMatch(/^Gemini 說這把 key 不能用/);
    expect(friendlyError(new Error("insufficient_quota"), "OpenAI")).toMatch(/^OpenAI 的額度用完了，key 沒有問題/);
  });
});

describe("對方太忙", () => {
  const from = async (provider: "Claude" | "OpenAI" | "Gemini", status: number, body: unknown) => {
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }) });
    return correctAll(provider, "k", "m", "1\n00:00:00,000 --> 00:00:01,000\n你好\n\n", [], undefined, undefined, async () => {}).catch((x) => x);
  };
  it("429、5xx、overloaded 說等一分鐘，原本的訊息另外留著", async () => {
    const { errorDetail, friendlyError } = await import("../lib/llm");
    const cases = [
      ["Claude", 529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, "Overloaded"],
      ["Claude", 429, { type: "error", error: { type: "rate_limit_error", message: "This request would exceed your rate limit" } }, "rate limit"],
      ["OpenAI", 500, { error: { message: "The server had an error" } }, "The server had an error"],
      ["Gemini", 503, { error: { message: "The model is overloaded." } }, "The model is overloaded."],
      // 每分鐘的上限：等一下就好，不是要加值
      ["Gemini", 429, { error: { message: "You exceeded your current quota", details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] }] } }, "per minute"],
    ] as const;
    for (const [who, status, body, raw] of cases) {
      const e = await from(who, status, body);
      expect(friendlyError(e, who)).toBe(`${who} 現在太忙，等一分鐘再按一次。`);
      expect(errorDetail(e, who)).toContain(raw);
    }
    expect(friendlyError(new Error("529 Overloaded"))).toBe("對方太忙，等一分鐘再按一次。");
  });
  it("額度用完、key 錯、內容的問題、我們自己寫好的說明，都不說成太忙", async () => {
    const { errorDetail, friendlyError } = await import("../lib/llm");
    const day = await from("Gemini", 429, { error: { message: "You exceeded your current quota", details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } });
    expect(friendlyError(day, "Gemini")).toMatch(/^Gemini 的額度用完了/);
    expect(friendlyError(await from("OpenAI", 429, { error: { message: "insufficient_quota" } }), "OpenAI")).toMatch(/^OpenAI 的額度用完了/);
    const bad = await from("OpenAI", 401, { error: { message: "Incorrect API key provided: sk-abc" } });
    expect(friendlyError(bad, "OpenAI")).toMatch(/^OpenAI 說這把 key 不能用/);
    expect(errorDetail(bad, "OpenAI")).toBe(""); // 裡面可能有 key 的一部分
    const long = await from("Gemini", 400, { error: { message: "Input is too long: 5000 tokens" } });
    expect(friendlyError(long, "Gemini")).toBe("Gemini：Input is too long: 5000 tokens");
    expect(errorDetail(long, "Gemini")).toBe("");
    const ours = Object.assign(new Error("Groq 伺服器錯誤（503）。換一家再試。"), { status: 503 });
    expect(friendlyError(ours)).toBe("Groq 伺服器錯誤（503）。換一家再試。");
  });
});

describe("讀字幕檔", () => {
  it("檔案最後沒有空行，最後一句也要讀到", async () => {
    const { parseCues } = await import("../lib/corrector");
    const a = "1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n2\n00:00:01,000 --> 00:00:02,000\n最後一句";
    for (const t of [a, a + "\n", a + "\n\n"]) expect(parseCues(t).map((c) => c.content)).toEqual(["第一句", "最後一句"]);
  });
});
