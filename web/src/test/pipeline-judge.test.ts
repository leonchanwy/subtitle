import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { JUDGE_MODEL, JudgeError, applyJudgement, autoDecide, judgeLines, judgeSchema, judgeSystemPrompt, judgeUserPrompt, markHintOnly, needsJudge, novelTokens, parseJudge } from "../lib/pipeline/judge";
import type { Candidate, LineRecord } from "../lib/pipeline/types";
import { lineId } from "../lib/pipeline/types";
import { simpleToTraditional } from "../lib/pipeline/normalize";

afterEach(() => setClientOverridesForTests({}));

const cand = (source: Candidate["source"], text: string, extra: Partial<Candidate> = {}): Candidate => ({ source, provider: source, model: "m", text, ...extra });
function line(n: number, a: string, b?: string, c?: string, extra: Partial<LineRecord> = {}): LineRecord {
  const candidates = [cand("main", a), ...(b !== undefined ? [cand("second", b)] : []), ...(c !== undefined ? [cand("third", c)] : [])];
  return { id: lineId(n), start: n * 2, end: n * 2 + 1.5, candidates, source: a, lang: "zh", flags: [], status: "auto", ...extra };
}
const norm = { toTraditional: simpleToTraditional };

function reply(lines: unknown[], stop = "end_turn") {
  return new Response(
    JSON.stringify({ id: "m", type: "message", role: "assistant", model: JUDGE_MODEL, content: stop === "refusal" ? [] : [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: stop, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 } }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("挑要判斷的句子", () => {
  it("各家一致又沒旗標的不送，直接用主稿定案", () => {
    const same = line(1, "今天很熱", "今天很热");
    expect(needsJudge(same, { normalize: norm })).toBe(false);
    const [l] = autoDecide([same], { normalize: norm });
    expect(l.decision).toEqual({ by: "main", picked: "main", confidence: "high" });
  });

  it("不一致、或有高風險旗標的要送；人改過的不送", () => {
    expect(needsJudge(line(1, "今天很熱", "今天很冷"))).toBe(true);
    expect(needsJudge(line(1, "我叫阿花", undefined, undefined, { flags: ["name"] }))).toBe(true);
    expect(needsJudge(line(1, "今天很熱", "今天很冷", undefined, { decision: { by: "human", confidence: "high" } }))).toBe(false);
  });
});

describe("提示", () => {
  it("系統提示寫明腳本不是實際講的話、名詞表、背景", () => {
    const s = judgeSystemPrompt({ terms: ["阿花", "Ahua"], scriptSummary: "兩位主持人去夜市試吃。", replacements: [["阿華", "阿花"]] });
    expect(s).toContain("不是實際講的話");
    expect(s).toContain("以各家聽到的為準");
    expect(s).toContain("阿花、Ahua");
    expect(s).toContain("阿華 → 阿花");
    expect(s).toContain("馬來西亞");
    expect(s).not.toMatch(/ElevenLabs|Gemini|OpenAI|Scribe/i);
  });

  it("每句列出 A／B／C 候選，前後各兩句當前後文，不寫服務名", () => {
    const all = [line(1, "第一句"), line(2, "第二句"), line(3, "你叫阿花嗎", "kau nama Ahua", "你叫阿華嗎", { speaker: "S1" }), line(4, "第四句"), line(5, "第五句"), line(6, "第六句")];
    all[2].candidates[2].hintOnly = ["阿華"];
    const p = judgeUserPrompt([all[2]], all);
    expect(p).toContain("[l0003]");
    expect(p).toContain("A：你叫阿花嗎");
    expect(p).toContain("B：kau nama Ahua");
    expect(p).toContain("C：你叫阿華嗎（只重聽了這一小段；「阿華」只出現在提示裡）");
    expect(p).toContain("（前後文）l0001");
    expect(p).toContain("（前後文）l0005");
    expect(p).not.toContain("l0006");
    expect(p).not.toMatch(/elevenlabs|gemini|openai/i);
  });

  it("回覆格式：id 只能是這批的、pick 是 A／B／C／none", () => {
    const s = judgeSchema(["l0001", "l0002"]);
    expect(s.properties.lines.items.properties.id.enum).toEqual(["l0001", "l0002"]);
    expect(s.properties.lines.items.properties.pick.enum).toEqual(["A", "B", "C", "none"]);
    expect(s.properties.lines.items.required).toContain("confidence");
  });
});

describe("讀回覆和套用", () => {
  it("只留這批的 id、格式對的、每個 id 第一筆；none 轉成 null", () => {
    const raw = JSON.stringify({
      lines: [
        { id: "l0001", pick: "B", text: "", lang: "zh", confidence: "high", reason: "B 通順" },
        { id: "l0001", pick: "A", text: "", lang: "zh", confidence: "high", reason: "重複" },
        { id: "l0002", pick: "none", text: "合併的句子", lang: "zh", confidence: "medium", reason: "合併" },
        { id: "l0099", pick: "A", text: "", lang: "zh", confidence: "high", reason: "不在這批" },
        { id: "l0003", pick: "D", text: "", lang: "zh", confidence: "high", reason: "壞的" },
      ],
    });
    const r = parseJudge(raw, ["l0001", "l0002", "l0003"]);
    expect(r.map((x) => [x.id, x.pick])).toEqual([
      ["l0001", "B"],
      ["l0002", null],
    ]);
    expect(parseJudge("不是 JSON", ["l0001"])).toEqual([]);
  });

  it("選 B：用 B 的原文轉繁體、照標點規則清理；時間不變", () => {
    const lines = [line(1, "今天很冷", "今天很热。")];
    const [l] = applyJudgement(lines, [{ id: "l0001", pick: "B", text: "", lang: "zh", confidence: "high", reason: "B 對" }], ["l0001"], { normalize: norm, punct: "ccy" });
    expect(l.source).toBe("今天很熱");
    expect(l.decision).toMatchObject({ by: "opus", picked: "second", confidence: "high" });
    expect([l.start, l.end]).toEqual([2, 3.5]);
    expect(l.status).toBe("auto");
  });

  it("合併寫法裡有候選都沒有的字：加 novel、要人看", () => {
    const lines = [line(1, "我們去吃飯", "我們去喝茶")];
    const [ok] = applyJudgement(lines, [{ id: "l0001", pick: null, text: "我們去吃茶", lang: "zh", confidence: "high", reason: "合併" }], ["l0001"]);
    expect(ok.flags).not.toContain("novel");
    const [bad] = applyJudgement(lines, [{ id: "l0001", pick: null, text: "我們去唱歌", lang: "zh", confidence: "high", reason: "猜的" }], ["l0001"]);
    expect(bad.flags).toContain("novel");
    expect(bad.status).toBe("needs_review");
    expect(bad.flagNotes?.novel).toContain("唱");
    expect(bad.decision?.confidence).toBe("medium");
  });

  it("照名詞表寫的人名不算新字", () => {
    expect(novelTokens("Dayana 來了", ["Diana 來了"], ["Dayana"])).toEqual([]);
    expect(novelTokens("Dayana 來了", ["Diana 來了"])).toEqual(["dayana"]);
  });

  it("用了只出現在提示裡的詞：照樣套用，但信心標低、要人聽", () => {
    let lines = [line(1, "Diana 你好", "Dina 你好", "Dayana 你好")];
    lines = markHintOnly(lines, ["Dayana", "夜市"]);
    expect(lines[0].flags).toContain("hint-only");
    expect(lines[0].candidates[2].hintOnly).toEqual(["dayana"]);
    const [l] = applyJudgement(lines, [{ id: "l0001", pick: "C", text: "", lang: "zh", confidence: "high", reason: "C 對" }], ["l0001"]);
    expect(l.source).toBe("Dayana 你好");
    expect(l.decision).toMatchObject({ by: "opus", picked: "third", confidence: "low" });
    expect(l.decision?.reason).toContain("請聽一下");
    expect(l.status).toBe("needs_review");
  });

  it("沒回的句子要人看；confidence low 也要人看", () => {
    const lines = [line(1, "甲", "乙"), line(2, "丙", "丁")];
    const out = applyJudgement(lines, [{ id: "l0002", pick: "A", text: "", lang: "zh", confidence: "low", reason: "聽不清" }], ["l0001", "l0002"]);
    expect(out[0].status).toBe("needs_review");
    expect(out[0].decision?.reason).toContain("沒有回");
    expect(out[1].status).toBe("needs_review");
    expect(out[1].source).toBe("丙");
  });
});

describe("呼叫 Claude", () => {
  it("用 Opus 5.5、伺服器端備援、structured output、系統提示加快取；只送要判斷的句子", async () => {
    const bodies: Record<string, unknown>[] = [];
    let beta = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
        return reply([{ id: "l0002", pick: "B", text: "", lang: "zh", confidence: "high", reason: "B 通順" }]);
      },
    });
    const lines = [line(1, "大家好", "大家好"), line(2, "今天很冷", "今天很熱"), line(3, "再見", "再见")];
    const out = await judgeLines(lines, { apiKey: "sk-ant-test", terms: ["阿花"], normalize: norm, punct: "ccy" });
    expect(bodies).toHaveLength(1);
    const body = bodies[0];
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(beta).toContain("server-side-fallback-2026-07-01");
    expect(JSON.stringify(body.output_config)).toContain("json_schema");
    expect(JSON.stringify(body.system)).toContain("cache_control");
    const content = (body.messages as { content: string }[])[0].content;
    expect(content).toContain("[l0002]");
    expect(content).not.toContain("[l0001]");
    expect(out.asked).toBe(1);
    expect(out.lines[1].source).toBe("今天很熱");
    expect(out.lines[0].decision?.by).toBe("main");
    expect(out.usage.inputTokens).toBe(100);
    expect(out.usage.cacheReadTokens).toBe(50);
    expect(out.usage.costUsd).toBeGreaterThan(0);
  });

  it("每批最多幾句；全部一致時不呼叫", async () => {
    let calls = 0;
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () => {
        calls++;
        return reply([]);
      },
    });
    const diff = Array.from({ length: 5 }, (_, i) => line(i + 1, `第${i}句甲`, `第${i}句乙`));
    await judgeLines(diff, { apiKey: "k", terms: [], batchSize: 2 });
    expect(calls).toBe(3);
    calls = 0;
    await judgeLines([line(1, "一樣", "一樣")], { apiKey: "k", terms: [] });
    expect(calls).toBe(0);
  });

  it("被拒絕時丟出看得懂的錯誤", async () => {
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => reply([], "refusal") });
    await expect(judgeLines([line(1, "甲", "乙")], { apiKey: "k", terms: [] })).rejects.toBeInstanceOf(JudgeError);
  });

  it("某一批出錯：記在 failures，那批的句子要人看", async () => {
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "壞了" } }), { status: 500 }) });
    const out = await judgeLines([line(1, "甲", "乙")], { apiKey: "k", terms: [] });
    expect(out.failures).toHaveLength(1);
    expect(out.lines[0].status).toBe("needs_review");
  });
});
