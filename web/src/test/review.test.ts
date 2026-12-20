// 雙服務比對：第二家的字放到每一句底下，Claude 的回覆套用到字幕
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { REVIEW_MODEL, altTextForCues, parseReviewItems, reviewCues } from "../lib/review";

afterEach(() => setClientOverridesForTests({}));

const cues = [
  { start: 0, end: 2, text: "今天我們去吉隆波" },
  { start: 2, end: 3.5, text: "吃飯然後回家" },
  { start: 4, end: 5, text: "好" },
];

describe("altTextForCues", () => {
  it("依每個字的中間時間分到各句", () => {
    const words = Array.from("今天我们去吉隆坡吃饭然后回家好").map((c, i) => ({ text: c, start: i < 14 ? i * 0.25 : 4.2, end: i < 14 ? i * 0.25 + 0.25 : 4.5 }));
    expect(altTextForCues(cues, { words, segments: [] })).toEqual(["今天我们去吉隆坡", "吃饭然后回家", "好"]);
  });
  it("第二家沒有逐字時間時用句子時間", () => {
    const segments = [{ text: "今天我们去吉隆坡", start: 0, end: 2 }];
    expect(altTextForCues(cues, { words: [], segments })[0]).toContain("吉隆坡");
  });
});

describe("parseReviewItems", () => {
  it("只留格式正確的項目", () => {
    const raw = JSON.stringify({ items: [{ id: 1, text: "a", status: "fixed", reason: "r" }, { id: "x", text: "b", status: "fixed", reason: "" }, { id: 2, text: "c", status: "maybe", reason: "" }] });
    expect(parseReviewItems(raw).map((i) => i.id)).toEqual([1]);
    expect(parseReviewItems("not json")).toEqual([]);
  });
});

describe("reviewCues", () => {
  it("fixed 直接改、unsure 保留原文等你決定，用 Opus 和備援", async () => {
    let body: Record<string, unknown> = {};
    let beta = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        body = JSON.parse(String(init?.body));
        beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
        const items = [
          { id: 1, text: "今天我們去吉隆坡", status: "fixed", reason: "地名" },
          { id: 2, text: "吃飯然後回去", status: "unsure", reason: "兩家不同" },
          { id: 3, text: "好", status: "fixed", reason: "沒改" },
        ];
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: REVIEW_MODEL, content: [{ type: "text", text: JSON.stringify({ items }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const out = await reviewCues(cues, ["今天我们去吉隆坡", "吃饭然后回去", "好"], { apiKey: "sk-ant-test", styleRules: ["不加句號"] });
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(beta).toContain("server-side-fallback-2026-07-01");
    expect(JSON.stringify(body.output_config)).toContain("json_schema");
    expect(String(body.system)).toContain("不加句號");
    expect(out.map((c) => c.text)).toEqual(["今天我們去吉隆坡", "吃飯然後回家", "好"]);
    expect(out[0].review).toMatchObject({ status: "fixed", original: "今天我們去吉隆波", alt: "今天我们去吉隆坡" });
    expect(out[1].review).toMatchObject({ status: "unsure", suggestion: "吃飯然後回去" });
    expect(out[2].review).toBeUndefined();
  });

  it("Claude 拒絕時丟出看得懂的錯誤", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () =>
        new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: REVIEW_MODEL, content: [], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 0 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await expect(reviewCues(cues, ["", "", ""], { apiKey: "k", styleRules: [] })).rejects.toThrow("拒絕");
  });
});
