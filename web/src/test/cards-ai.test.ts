// Claude Opus 字卡建議：請求內容、建議換成字卡、接受建議（API 都是假的）
import { afterEach, describe, expect, it } from "vitest";
import { type RawSuggestion, acceptSuggestion, anchorTime, cardsSystemPrompt, cardsUserMessage, parseSuggestions, suggestCards, toSuggestions } from "../lib/cardsAi";
import { setClientOverridesForTests } from "../lib/llm";
import type { ShortCue } from "../lib/shortCards";

afterEach(() => setClientOverridesForTests({}));

const cues: ShortCue[] = [
  { start: 0, end: 1.5, text: "為什麼你們不愛喝氣泡水" },
  { start: 1.5, end: 3, text: "它喝起來就有一點" },
  { start: 3, end: 4, text: "海鹽的味道" },
  { start: 4, end: 5, text: "你太老了" },
  { start: 5, end: 6.5, text: "我才不老" },
];

const raw = (r: Partial<RawSuggestion>): RawSuggestion => ({
  type: "big",
  from: 1,
  to: 1,
  text: "",
  bigUse: "none",
  dialog: "none",
  anchor: "",
  role: "none",
  varietyType: "none",
  sure: true,
  reason: "",
  ...r,
});

describe("提示詞", () => {
  it("創作短片：大字的五種用法、小字收起或保留、角色、人物標籤、花字最多 3 次", () => {
    const p = cardsSystemPrompt("creative", { terms: ["Spritzer"], extra: "這是品牌合作片" });
    for (const s of ["開場標題", "情緒句", "補完句子", "濃縮重點", "行動呼籲", "hide", "keep", "anchor", "角色分色", "人物標籤", "全片最多 3 次", "只回傳建議", "Spritzer", "這是品牌合作片", "sure"]) expect(p).toContain(s);
  });

  it("節目短片：只建議開場標題和少量重點字，不產生黃色大字", () => {
    const p = cardsSystemPrompt("show");
    expect(p).toContain("開場標題");
    expect(p).toContain("重點字");
    expect(p).toContain("不加黃色大字");
    expect(p).not.toContain("綜藝花字（type");
    expect(p).not.toContain("角色分色（");
  });

  it("每行送編號、時間和字幕", () => {
    expect(cardsUserMessage(cues.slice(0, 2))).toBe("1|0.0-1.5|為什麼你們不愛喝氣泡水\n2|1.5-3.0|它喝起來就有一點");
  });
});

describe("建議換成字卡", () => {
  it("大字在 anchor 那個詞出現，停到 to 那一行結束；小字收起或保留照建議", () => {
    expect(anchorTime({ start: 3, end: 4, text: "海鹽的味道" }, "味道")).toBe(3.6);
    expect(anchorTime({ start: 3, end: 4, text: "海鹽的味道" }, "找不到")).toBe(3);
    const out = toSuggestions(
      [
        raw({ from: 1, to: 1, text: "為什麼不愛喝氣泡水", bigUse: "title", dialog: "hide" }),
        raw({ from: 3, to: 3, text: "海鹽", bigUse: "complete", dialog: "keep", anchor: "海鹽" }),
        raw({ from: 4, to: 4, text: "你太老了！！", bigUse: "emotion", dialog: "none" }),
      ],
      cues,
      "creative",
    );
    expect(out.map((s) => s.card)).toEqual([
      expect.objectContaining({ kind: "big", bigUse: "title", start: 0, end: 1.5, hideDialog: true }),
      expect.objectContaining({ kind: "big", bigUse: "complete", start: 3, end: 4, hideDialog: false, text: "海鹽" }),
      // 沒說時照用法：情緒句收起；全形驚嘆號換成半形
      expect.objectContaining({ bigUse: "emotion", hideDialog: true, text: "你太老了!!" }),
    ]);
  });

  it("花字最多 3 次，有把握的先留；內心話自動加括號；人物標籤和角色", () => {
    const out = toSuggestions(
      [
        raw({ type: "variety", from: 4, to: 4, text: "蛤", varietyType: "reaction", sure: false }),
        raw({ type: "variety", from: 5, to: 5, text: "我才90後", varietyType: "inner" }),
        raw({ type: "variety", from: 2, to: 2, text: "嗯?", varietyType: "reaction" }),
        raw({ type: "variety", from: 3, to: 3, text: "老闆崩潰中", varietyType: "aside" }),
        raw({ type: "label", from: 4, to: 5, text: "店員", role: "second", sure: false }),
        raw({ type: "role", from: 4, to: 5, role: "second" }),
      ],
      cues,
      "creative",
    );
    const varieties = out.filter((s) => s.card?.kind === "variety");
    expect(varieties).toHaveLength(3);
    expect(varieties.map((v) => v.card!.text)).not.toContain("蛤");
    expect(varieties.find((v) => v.card!.varietyType === "inner")!.card!.text).toBe("(我才90後)");
    expect(varieties.every((v) => Math.abs(v.card!.end - v.card!.start - 1.2) < 1e-9)).toBe(true);
    const label = out.find((s) => s.card?.kind === "label")!;
    expect(label).toMatchObject({ sure: false, card: { role: "second", text: "店員", start: 4 } });
    expect(out.find((s) => s.roles)!.roles).toEqual({ from: 4, to: 5, role: "second" });
  });

  it("節目短片：只留一個開場標題（3 秒）和最多 3 個重點字，其他丟掉；問號換成全形", () => {
    const out = toSuggestions(
      [
        raw({ from: 1, to: 1, text: "夜市一定要吃\\n這個?!", bigUse: "title" }),
        raw({ from: 2, to: 2, text: "第二個標題", bigUse: "title" }),
        raw({ from: 2, to: 2, text: "一" }),
        raw({ from: 3, to: 3, text: "二" }),
        raw({ from: 4, to: 4, text: "三" }),
        raw({ from: 5, to: 5, text: "四" }),
        raw({ type: "variety", from: 4, to: 4, text: "蛤" }),
        raw({ type: "role", from: 4, to: 5, role: "second" }),
        raw({ type: "label", from: 4, to: 4, text: "店員" }),
      ],
      cues,
      "show",
    );
    expect(out.map((s) => s.card!.text)).toEqual(["夜市一定要吃\n這個？！", "一", "二", "三"]);
    expect(out[0].card).toMatchObject({ bigUse: "title", start: 0, end: 3 });
    expect(out[1].card!.bigUse).toBeUndefined();
  });

  it("編號超出範圍、格式不對的建議不收", () => {
    expect(toSuggestions([raw({ from: 9, to: 9, text: "x" })], cues, "creative")).toEqual([]);
    expect(parseSuggestions("不是 JSON")).toEqual([]);
    expect(parseSuggestions(JSON.stringify({ suggestions: [{ type: "big", from: "1" }] }))).toEqual([]);
  });

  it("接受建議：字卡加進清單，角色寫到那幾句字幕", () => {
    const list = toSuggestions([raw({ from: 3, to: 3, text: "海鹽", bigUse: "complete" }), raw({ type: "role", from: 2, to: 3, role: "third" })], cues, "creative");
    // 依出現時間排：角色從第 2 句開始，排在第 3 句的大字前面
    expect(list.map((s) => (s.card ? "card" : "role"))).toEqual(["role", "card"]);
    const [role, big] = list;
    const a = acceptSuggestion(big, [], cues);
    expect(a.extras).toHaveLength(1);
    expect(a.cues).toBe(cues);
    const b = acceptSuggestion(role, a.extras, a.cues);
    expect(b.cues.map((c) => c.role)).toEqual([undefined, "third", "third", undefined, undefined]);
  });
});

describe("suggestCards", () => {
  it("用 Claude Opus 和伺服器端備援、structured output，整支片一次送出", async () => {
    let body: Record<string, unknown> = {};
    let beta = "";
    let calls = 0;
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        calls++;
        body = JSON.parse(String(init?.body));
        beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
        const suggestions = [raw({ from: 3, to: 3, text: "海鹽", bigUse: "complete", dialog: "keep", anchor: "海鹽", reason: "補完句子" })];
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ suggestions }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const out = await suggestCards(cues, { apiKey: "sk-ant-test", style: "creative", terms: ["Spritzer"] });
    expect(calls).toBe(1);
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(beta).toContain("server-side-fallback-2026-07-01");
    expect(JSON.stringify(body.output_config)).toContain("json_schema");
    expect(String(body.system)).toContain("Spritzer");
    expect((body.messages as { content: string }[])[0].content).toContain("3|3.0-4.0|海鹽的味道");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ sure: true, reason: "補完句子", card: { kind: "big", text: "海鹽", start: 3 } });
  });

  it("Claude 拒絕時丟出看得懂的錯誤", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () =>
        new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 0 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await expect(suggestCards(cues, { apiKey: "k", style: "show" })).rejects.toThrow("拒絕");
  });
});
