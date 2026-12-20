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
        const text = String(body.messages[0].content).includes("沙拉月") ? "我們去沙拉越" : "";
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
