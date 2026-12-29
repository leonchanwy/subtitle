// 整集通讀：各家都聽成同一個同音字時，讀前後文改回來。句子都是編的。
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { applyFixes, parseFixes, readSystemPrompt, readThrough } from "../lib/pipeline/readthrough";
import type { LineRecord } from "../lib/pipeline/types";

const line = (id: string, source: string, x: Partial<LineRecord> = {}): LineRecord => ({
  id,
  start: Number(id.slice(1)),
  end: Number(id.slice(1)) + 1,
  source,
  lang: "zh",
  candidates: [{ source: "main", provider: "elevenlabs", model: "scribe_v3", text: source, timing: "word" }],
  flags: [],
  status: "auto",
  decision: { by: "main", picked: "main", confidence: "high" },
  ...x,
});
const fix = (id: string, from: string, to: string) => ({ id, from, to, reason: "同音" });

afterEach(() => setClientOverridesForTests({}));

describe("套用通讀的修改", () => {
  it("同音字改回來，信心變中等，理由寫明改了什麼", () => {
    const r = applyFixes([line("l1", "對方的攻勢很強"), line("l2", "我們公事也不弱")], [fix("l2", "公事", "攻勢")]);
    expect(r.lines.map((l) => l.source)).toEqual(["對方的攻勢很強", "我們攻勢也不弱"]);
    expect(r.lines[1].decision).toMatchObject({ by: "opus", confidence: "medium" });
    expect(r.lines[1].decision?.reason).toContain("「公事」改成「攻勢」");
    expect(r.applied).toHaveLength(1);
  });
  it("原本就是低信心的句子改完還是低信心", () => {
    const l = line("l1", "我們公事也不弱", { decision: { by: "opus", picked: "main", confidence: "low" }, status: "needs_review" });
    const r = applyFixes([l], [fix("l1", "公事", "攻勢")]).lines[0];
    expect(r.decision?.confidence).toBe("low");
    expect(r.status).toBe("needs_review");
  });
  it("人改過的、原文裡沒有的字、音節數差太多的改寫、只差標點或他她它，都不套", () => {
    const lines = [line("l1", "我們公事也不弱", { decision: { by: "human", picked: null } as LineRecord["decision"] }), line("l2", "我們去夜市"), line("l3", "它很好吃")];
    const r = applyFixes(lines, [fix("l1", "公事", "攻勢"), fix("l2", "宵夜", "消夜"), fix("l2", "夜市", "晚上的市場那邊"), fix("l2", "我們去", "我們 去"), fix("l3", "它", "他"), fix("l9", "a", "b")]);
    expect(r.lines).toEqual(lines);
    expect(r.applied).toEqual([]);
  });
  it("人名可以從中文諧音改成拉丁字母", () => {
    expect(applyFixes([line("l1", "那阿米的你寫什麼")], [fix("l1", "阿米的", "Ahmad")]).lines[0].source).toBe("那Ahmad你寫什麼");
  });
});

describe("呼叫 Claude", () => {
  const reply = (fixes: unknown, status = 200) =>
    new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ fixes }) }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100 } }), { status, headers: { "content-type": "application/json" } });

  it("整集都送、帶名詞表，用量算進費用", async () => {
    const sent: string[] = [];
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async (_u, init) => (sent.push(String(init?.body)), reply([fix("l2", "公事", "攻勢")])) });
    const r = await readThrough([line("l1", "對方的攻勢很強"), line("l2", "我們公事也不弱")], { apiKey: "sk-ant-x", terms: ["阿花隊"] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("[l1] 對方的攻勢很強");
    expect(sent[0]).toContain("阿花隊");
    expect(r.lines[1].source).toBe("我們攻勢也不弱");
    expect(r.usage.costUsd).toBeCloseTo(0.006, 4);
    expect(r.failure).toBeUndefined();
  });
  it("失敗不擋：句子原樣，寫明原因", async () => {
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "壞掉了" } }), { status: 400, headers: { "content-type": "application/json" } }) });
    const lines = [line("l1", "一"), line("l2", "二")];
    const r = await readThrough(lines, { apiKey: "sk-ant-x", terms: [] });
    expect(r.lines).toEqual(lines);
    expect(r.failure).toContain("壞掉了");
  });
  it("回答太長被截斷：不能當成沒有要改的，要寫明這一段沒讀完，前面讀好的照用", async () => {
    let n = 0;
    const cut = () => new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: '{"fixes":[{"id":"l400","from":"公' }], stop_reason: "max_tokens", usage: { input_tokens: 1000, output_tokens: 16000 } }), { headers: { "content-type": "application/json" } });
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => (++n === 1 ? reply([fix("l2", "公事", "攻勢")]) : cut()) });
    const lines = Array.from({ length: 400 }, (_, i) => line(`l${i + 1}`, "我們公事也不弱"));
    const r = await readThrough(lines, { apiKey: "sk-ant-x", terms: [] });
    expect(r.lines[1].source).toBe("我們攻勢也不弱");
    expect(r.failure).toContain("截斷");
    expect(r.usage.outputTokens).toBe(16100);
  });
  it("回覆格式不對就當作沒有要改的", () => {
    expect(parseFixes("不是 JSON")).toEqual([]);
    expect(parseFixes('{"fixes":[{"id":1}]}')).toEqual([]);
    expect(readSystemPrompt({ terms: [] })).not.toContain("名詞表（正確寫法）");
  });
});
