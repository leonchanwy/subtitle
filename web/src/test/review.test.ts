// Claude Opus 一次斷句加校對：切段、解析回覆、對回時間
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { getPreset } from "../lib/presets";
import { REVIEW_MODEL, altTextForCues, applyChanges, chunkCues, opusReview, opusSystemPrompt, parseChanges } from "../lib/review";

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

describe("chunkCues", () => {
  it("每段大約 1,100 字，第二家的字跟著時間分", () => {
    const cues = Array.from({ length: 300 }, (_, i) => ({ start: i, end: i + 1, text: "一二三四五" }));
    const alt = { words: cues.map((c) => ({ text: "乙", start: c.start, end: c.end })), segments: [], text: "" };
    const chunks = chunkCues(cues, alt);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].first).toBe(0);
    expect(chunks[0].lines).toHaveLength(220);
    expect(chunks[1].first).toBe(220);
    expect(chunks[0].b).toBe("乙".repeat(220));
  });
});

describe("applyChanges", () => {
  const base = [
    { start: 0, end: 2, text: "今天我們去吉隆波" },
    { start: 2, end: 3.5, text: "吃飯然後回家好不好" },
    { start: 4, end: 4.3, text: "對" },
    { start: 4.3, end: 5, text: "我也是" },
  ];
  it("改字、切開、合併，沒提到的句子不動", () => {
    const out = applyChanges(
      base,
      [
        { id: 1, op: "edit", text: "今天我們去吉隆坡", status: "fixed", reason: "地名" },
        { id: 2, op: "split", text: "吃飯然後回家", status: "fixed", reason: "太長" },
        { id: 2, op: "edit", text: "吃飯然後回家好不好？", status: "fixed", reason: "問句" },
        { id: 3, op: "join", text: "", status: "fixed", reason: "太短" },
      ],
      "ccy",
    );
    expect(out.map((c) => c.text)).toEqual(["今天我們去吉隆坡", "吃飯然後回家", "好不好？", "對我也是"]);
    expect(out[0].review).toMatchObject({ status: "fixed", original: "今天我們去吉隆波" });
    expect(out[1].review).toBeUndefined(); // 只補問號不算要確認的修改
    expect(out[3]).toMatchObject({ start: 4, end: 5 });
  });
  it("不確定的改字也先套用、標成要確認；對不上的切點不切", () => {
    const out = applyChanges(
      base,
      [
        { id: 2, op: "edit", text: "吃飯然後回去好不好", status: "unsure", reason: "兩家不同" },
        { id: 1, op: "split", text: "明天", status: "fixed", reason: "" },
        { id: 9, op: "edit", text: "不存在", status: "fixed", reason: "" },
      ],
      "ccy",
    );
    expect(out.map((c) => c.text)).toEqual([base[0].text, "吃飯然後回去好不好", ...base.slice(2).map((c) => c.text)]);
    expect(out[1].review).toMatchObject({ status: "unsure", suggestion: "吃飯然後回去好不好", original: base[1].text });
  });
});

describe("parseChanges", () => {
  it("只留格式正確的修改", () => {
    const raw = JSON.stringify({ changes: [{ id: 1, op: "edit", text: "A", status: "fixed", reason: "" }, { id: "x", op: "edit", text: "b", status: "fixed", reason: "" }, { id: 2, op: "rewrite", text: "c", status: "fixed", reason: "" }] });
    expect(parseChanges(raw)).toHaveLength(1);
    expect(parseChanges("not json")).toEqual([]);
  });
  it("提示詞帶入風格、字數和專有名詞，有第二家才提到 b", () => {
    const p = opusSystemPrompt(getPreset("ccy-long"), 10, true, "保留語氣詞", ["Zara", "ZUS"]);
    expect(p).toContain("最多 10 個字");
    expect(p).toContain("另一家語音辨識");
    expect(p).toContain("只回傳要改的行");
    expect(p).toContain("Zara、ZUS");
    expect(opusSystemPrompt(getPreset("ccy-long"), 13, false)).not.toContain("另一家語音辨識");
  });
});

const reply = (changes: unknown[]) =>
  new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: REVIEW_MODEL, content: [{ type: "text", text: JSON.stringify({ changes }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("opusReview", () => {
  it("送編號加字幕、只收修改；用 Opus 和備援", async () => {
    let body: Record<string, unknown> = {};
    let beta = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        body = JSON.parse(String(init?.body));
        beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
        return reply([
          { id: 1, op: "edit", text: "今天我們去吉隆坡", status: "fixed", reason: "地名" },
          { id: 2, op: "edit", text: "吃飯然後回去", status: "unsure", reason: "兩家不同" },
        ]);
      },
    });
    const base = [
      { start: 0, end: 2, text: "今天我們去吉隆波" },
      { start: 2.8, end: 4.3, text: "吃飯然後回家" },
    ];
    const alt = tr("今天我们去吉隆坡吃饭然后回去", [7]);
    const out = await opusReview(base, alt, { apiKey: "sk-ant-test", preset: getPreset("ccy-long"), maxChars: 13, punct: "ccy", terms: ["吉隆坡"] });
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(beta).toContain("server-side-fallback-2026-07-01");
    expect(JSON.stringify(body.output_config)).toContain("json_schema");
    const content = (body.messages as { content: string }[])[0].content;
    // 每行後面附上第二家在同一段時間聽到的內容
    expect(content).toContain("1|今天我們去吉隆波 ‖b：今天我们去吉隆坡\n2|吃飯然後回家 ‖b：吃饭然后回去");
    expect(String(body.system)).toContain("吉隆坡");
    expect(out.edits).toBe(2);
    expect(out.cues.map((c) => c.text)).toEqual(["今天我們去吉隆坡", "吃飯然後回去"]);
    expect(out.cues[0].review).toMatchObject({ status: "fixed", alt: "今天我们去吉隆坡" });
    expect(out.cues[1].review).toMatchObject({ status: "unsure", suggestion: "吃飯然後回去" });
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
    await expect(opusReview([{ start: 0, end: 1, text: "你好" }], null, { apiKey: "k", preset: getPreset("ccy-long"), maxChars: 13, punct: "ccy" })).rejects.toThrow("拒絕");
  });
});
