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

describe("讀字幕檔", () => {
  it("檔案最後沒有空行，最後一句也要讀到", async () => {
    const { parseCues } = await import("../lib/corrector");
    const a = "1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n2\n00:00:01,000 --> 00:00:02,000\n最後一句";
    for (const t of [a, a + "\n", a + "\n\n"]) expect(parseCues(t).map((c) => c.content)).toEqual(["第一句", "最後一句"]);
  });
});
