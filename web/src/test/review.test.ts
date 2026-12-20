// Claude Opus 一次斷句加校對：切段、解析回覆、對回時間
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { getPreset } from "../lib/presets";
import { REVIEW_MODEL, altTextForCues, chunkTranscript, opusSegment, opusSystemPrompt, parseOpusLines } from "../lib/review";

afterEach(() => setClientOverridesForTests({}));

const words = (text: string, gapAfter: number[] = [], t0 = 0) => {
  let t = t0;
  return Array.from(text).map((c, i) => {
    const w = { text: c, start: t, end: t + 0.25 };
    t += 0.25 + (gapAfter.includes(i) ? 0.8 : 0);
    return w;
  });
};
const tr = (text: string, gapAfter: number[] = []) => ({ words: words(text, gapAfter), segments: [], text });

describe("altTextForCues", () => {
  it("依每個字的中間時間分到各句", () => {
    const cues = [
      { start: 0, end: 2, text: "今天我們去吉隆波" },
      { start: 2, end: 3.5, text: "吃飯然後回家" },
    ];
    expect(altTextForCues(cues, tr("今天我们去吉隆坡吃饭然后回家"))).toEqual(["今天我们去吉隆坡", "吃饭然后回家"]);
  });
});

describe("chunkTranscript", () => {
  it("長逐字稿在停頓處切段，第二家的字跟著時間分", () => {
    const long = "我".repeat(460) + "你".repeat(300);
    const main = tr(long, [459]);
    const alt = tr(long.replace(/我/g, "俄"), [459]);
    const chunks = chunkTranscript(main, alt);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].a).toBe("我".repeat(460));
    expect(chunks[0].b).toBe("俄".repeat(460));
    expect(chunks[1].a).toBe("你".repeat(300));
  });
  it("沒有第二家時 b 是空的", () => {
    expect(chunkTranscript(tr("你好"), null)).toEqual([{ a: "你好", b: "", start: 0, end: 0.5 }]);
  });
});

describe("parseOpusLines", () => {
  it("只留格式正確的行", () => {
    const raw = JSON.stringify({ lines: [{ orig: "a", text: "A", status: "ok", reason: "" }, { orig: 1, text: "b", status: "ok", reason: "" }, { orig: "c", text: "c", status: "maybe", reason: "" }] });
    expect(parseOpusLines(raw)).toHaveLength(1);
    expect(parseOpusLines("not json")).toEqual([]);
  });
  it("提示詞帶入風格和字數，有第二家才提到 b", () => {
    const p = opusSystemPrompt(getPreset("ccy-long"), 10, true, "保留語氣詞");
    expect(p).toContain("最多 10 個字");
    expect(p).toContain("另一家語音辨識");
    expect(p).toContain("保留語氣詞");
    expect(opusSystemPrompt(getPreset("ccy-long"), 13, false)).not.toContain("另一家語音辨識");
  });
});

describe("opusSegment", () => {
  it("斷句加校對：用原文對時間，fixed 直接改、unsure 等你決定，用 Opus 和備援", async () => {
    let body: Record<string, unknown> = {};
    let beta = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        body = JSON.parse(String(init?.body));
        beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
        const lines = [
          { orig: "今天我們去吉隆波", text: "今天我們去吉隆坡", status: "fixed", reason: "地名" },
          { orig: "吃飯然後回家", text: "吃飯然後回去", status: "unsure", reason: "兩家不同" },
          { orig: "好不好", text: "好不好？", status: "ok", reason: "" },
        ];
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: REVIEW_MODEL, content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const main = tr("今天我們去吉隆波吃飯然後回家好不好", [7, 13]);
    const alt = tr("今天我们去吉隆坡吃饭然后回去好不好", [7, 13]);
    const out = await opusSegment(main, alt, { apiKey: "sk-ant-test", preset: getPreset("ccy-long"), maxChars: 13 });
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(beta).toContain("server-side-fallback-2026-07-01");
    expect(JSON.stringify(body.output_config)).toContain("json_schema");
    expect(JSON.parse((body.messages as { content: string }[])[0].content).b).toContain("吉隆坡");
    expect(out.matchRate).toBe(100);
    expect(out.cues.map((c) => c.text)).toEqual(["今天我們去吉隆坡", "吃飯然後回家", "好不好？"]);
    expect(out.cues[0]).toMatchObject({ start: 0, end: 2 });
    expect(out.cues[1].start).toBeCloseTo(2.8);
    expect(out.cues[0].review).toMatchObject({ status: "fixed", original: "今天我們去吉隆波", alt: "今天我们去吉隆坡" });
    expect(out.cues[1].review).toMatchObject({ status: "unsure", suggestion: "吃飯然後回去" });
    expect(out.cues[2].review).toBeUndefined();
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
    await expect(opusSegment(tr("你好"), null, { apiKey: "k", preset: getPreset("ccy-long"), maxChars: 13 })).rejects.toThrow("拒絕");
  });
});
