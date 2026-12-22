// 新流程的編排（lib/pipeline/run.ts）：各家服務用假的，確認順序、跳過、預算、結果檔。句子和名字都是編的。
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { type PipelineDeps, type PipelineInput, type PipelineJudge, type PipelineThird, type PipelineTranscriber, claudeJudge, gptThird, runPipeline } from "../lib/pipeline/run";
import { validateRunResult } from "../lib/pipeline/runResult";
import { simpleToTraditional } from "../lib/pipeline/normalize";
import type { ChunkResult } from "../lib/transcribe";
import type { TimeRange } from "../lib/ranges";
import type { Clip, ClipContext } from "../lib/thirdListen";
import { getPreset, optionsFromPreset } from "../lib/presets";

afterEach(() => setClientOverridesForTests({}));

const preset = getPreset("ccy-long");
const RATE = 16000;
const pcm = new Float32Array(RATE * 12);

/** 每個字（或英文字）平均分在 start–end 之間 */
function words(text: string, start: number, end: number, speaker?: string) {
  const toks = text.match(/[A-Za-z0-9']+|\S/g) ?? [];
  const per = (end - start) / toks.length;
  return toks.map((t, i) => ({ text: t, start: start + i * per, end: start + (i + 1) * per, ...(speaker ? { speaker } : {}) }));
}
const chunk = (...parts: ReturnType<typeof words>[]): ChunkResult => ({ words: parts.flat(), segments: [], text: parts.flat().map((w) => w.text).join("") });

// 主稿：第二句聽成馬來文；對照：第二句聽成諧音中文（分歧）
const MAIN = chunk(words("大家好我是阿花", 0, 1.6, "speaker_0"), words("kau nak makan apa", 2.6, 4, "speaker_1"), words("今天我們去夜市", 5, 6.5, "speaker_0"));
const SECOND = chunk(words("大家好我是阿花", 0, 1.6), words("高那嗎看阿爸", 2.6, 4), words("今天我们去夜市", 5, 6.5));

function fakeStt(provider: string, model: string, out: ChunkResult | (() => Promise<ChunkResult>), calls: { ranges: TimeRange[] | null }[] = []): PipelineTranscriber {
  return {
    provider,
    model,
    label: provider,
    run: async (_pcm, ranges, hooks) => {
      calls.push({ ranges });
      hooks.onProgress?.(1);
      return typeof out === "function" ? out() : out;
    },
  };
}

function fakeThird(calls: { clips: Clip[]; ctx: ClipContext }[], text = "kau nak makan apa"): PipelineThird {
  return {
    provider: "openai",
    model: "gpt-transcribe",
    run: async (clips, ctx) => {
      calls.push({ clips, ctx });
      return { results: clips.map((c, index) => ({ index, start: c.start, end: c.end, text, languages: ["ms"] })), failures: [], seconds: clips.reduce((s, c) => s + (c.end - c.start), 0), costUsd: 0.001 };
    },
  };
}

type Reply = { id: string; pick: "A" | "B" | "C" | null; text: string; confidence: "high" | "medium" | "low"; reason: string; lang?: "zh" | "ms" | "en" };
function fakeJudge(asked: string[][], reply: (ids: string[]) => Reply[] = (ids) => ids.map((id) => ({ id, pick: "A", text: "", confidence: "high", reason: "A 通順" }))): PipelineJudge {
  // 用真的 judgeLines，只把 Claude 換成假的回覆
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      // 整集通讀：沒有要改的
      if (body.output_config.format.schema.properties.fixes) return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ fixes: [] }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
      const ids: string[] = body.output_config.format.schema.properties.lines.items.properties.id.enum;
      asked.push(ids);
      const lines = reply(ids).map((r) => ({ ...r, pick: r.pick ?? "none", lang: r.lang ?? "zh" }));
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  return claudeJudge("sk-ant-secret-judge");
}

const input = (o: Partial<PipelineInput> = {}): PipelineInput => ({
  sourceName: "夜市.mp4",
  pcm,
  segment: (sample) => optionsFromPreset(preset, sample),
  terms: ["阿花", "夜市"],
  names: ["阿花"],
  replacements: [],
  scriptSummary: "這集去夜市吃東西。",
  show: "示範節目",
  topic: "逛夜市",
  limits: { msMaxChars: 42 },
  mixed: true,
  toTraditional: true,
  appVersion: "test-1",
  settings: { apiKey: "sk-should-not-appear", preset: "ccy-long" },
  ...o,
});

describe("新流程的編排", () => {
  it("主稿和對照 → 對齊、分歧 → 第三家只聽分歧片段 → Opus 判斷 → 結果檔（記下階段、用量，不含 key）", async () => {
    const thirdCalls: { clips: Clip[]; ctx: ClipContext }[] = [];
    const asked: string[][] = [];
    const deps: PipelineDeps = {
      main: fakeStt("elevenlabs", "scribe_v3", MAIN),
      second: fakeStt("gemini", "gemini-transcribe-1", SECOND),
      third: fakeThird(thirdCalls),
      judge: fakeJudge(asked, (ids) => ids.map((id) => ({ id, pick: "A", text: "", confidence: "high", reason: "A 和 C 一樣", lang: id === "l0002" ? "ms" : "zh" }))),
      toTraditional: simpleToTraditional,
    };
    const stages: string[] = [];
    const out = await runPipeline(input(), deps, { onProgress: (p) => stages.push(p.stage) });
    const lines = out.result.episode.lines;
    expect(lines.map((l) => l.source)).toEqual(["大家好我是阿花", "kau nak makan apa", "今天我們去夜市"]);
    // 對照已經轉成繁體
    expect(lines[2].candidates.find((c) => c.source === "second")!.text).toBe("今天我們去夜市");
    // 第三家只聽第二句的片段，帶這集的人名、名詞和腳本摘要
    expect(thirdCalls).toHaveLength(1);
    expect(thirdCalls[0].clips[0].start).toBeLessThanOrEqual(2.6);
    expect(thirdCalls[0].clips[0].end).toBeGreaterThanOrEqual(4);
    expect(thirdCalls[0].ctx.names).toEqual(["阿花"]);
    expect(thirdCalls[0].ctx.summary).toBe("這集去夜市吃東西。");
    expect(lines[1].candidates.map((c) => c.source)).toEqual(["main", "second", "third"]);
    expect(lines[1].flags).toContain("diverge");
    // Opus 只判斷分歧的句子
    expect(asked.flat()).toContain("l0002");
    expect(asked.flat()).not.toContain("l0003");
    expect(lines[1].decision?.by).toBe("opus");
    expect(lines[2].decision?.by).toBe("main");
    // 階段和用量
    expect(Object.keys(out.result.episode.stages ?? {})).toEqual(["transcribe-main", "transcribe-second", "align", "glossary", "relisten", "judge"]);
    expect(out.result.usage.map((u) => u.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "judge"]);
    expect(out.result.usage[0].costUsd).toBeCloseTo((0.2 * 12) / 3600, 6);
    expect(stages).toContain("relisten");
    // 結果檔
    const s = out.result.settings as Record<string, unknown>;
    expect((s.thirdClips as { targetIds: string[] }[])[0].targetIds).toEqual(["l0002"]);
    expect((s.transcripts as { main: { text: string } }).main.text).toContain("大家好");
    expect(s.background).toContain("節目：示範節目");
    expect(out.result.appVersion).toBe("test-1");
    expect(out.result.episode.scriptSummary).toBe("這集去夜市吃東西。");
    const json = JSON.stringify(out.result);
    expect(json).not.toContain("sk-");
    expect(validateRunResult(JSON.parse(json)).ok).toBe(true);
    expect(out.warnings).toEqual([]);
  });

  it("整份大半是英文，夾的簡體句子照樣轉繁體；日文不轉。聽錯的人名不當成提示給第三家", async () => {
    const run = async (main: ChunkResult) => (await runPipeline(input({ mixed: false, settings: {} }), { main: fakeStt("elevenlabs", "scribe_v3", main), toTraditional: simpleToTraditional })).result.episode.lines.map((l) => l.source).join("|");
    expect(await run(chunk(words("Hello everyone welcome to the show tonight we have many guests", 0, 4), words("我们几点开始", 5, 6), words("Let us start now with the first question for you", 7, 11)))).toContain("我們");
    expect(await run(chunk(words("これは国のことです", 0, 3)))).toContain("国");
    const heard: { clips: Clip[]; ctx: ClipContext }[] = [];
    await runPipeline(input({ settings: {}, names: ["阿花", "阿華"], replacements: [["阿華", "阿花"]] }), { main: fakeStt("elevenlabs", "scribe_v3", MAIN), second: fakeStt("gemini", "g", SECOND), third: fakeThird(heard), toTraditional: simpleToTraditional });
    expect(heard[0].ctx.names).toEqual(["阿花"]);
  });

  it("沒有第三家就跳過重聽；對照失敗時只用主稿繼續並說明一行；只有一家時 Opus 只看人名、數字這些句子", async () => {
    const asked: string[][] = [];
    const out = await runPipeline(
      input({ settings: {} }),
      {
        main: fakeStt("elevenlabs", "scribe_v3", chunk(words("大家好我是阿花", 0, 1.6), words("今天我們去夜市", 5, 6.5))),
        second: fakeStt("gemini", "gemini-transcribe-1", async () => {
          throw new Error("Google 拒絕了這個 API key（401）");
        }),
        third: null,
        judge: fakeJudge(asked),
        toTraditional: simpleToTraditional,
      },
      {},
    );
    expect(out.warnings[0]).toContain("對照（gemini）沒有完成，這次只用主稿");
    expect(out.result.episode.stages?.relisten).toBeUndefined();
    expect(out.result.episode.stages?.["transcribe-second"]).toBeUndefined();
    expect((out.result.settings.services as { second: unknown }).second).toBeNull();
    // 只有第一句有人名
    expect(asked.flat()).toEqual(["l0001"]);
    expect(out.result.episode.lines.every((l) => l.candidates.length === 1)).toBe(true);
  });

  it("只有一家時第三家重聽人名、數字這些句子，讓 Opus 有第二個版本", async () => {
    const thirdCalls: { clips: Clip[]; ctx: ClipContext }[] = [];
    const asked: string[][] = [];
    const out = await runPipeline(
      input(),
      { main: fakeStt("elevenlabs", "scribe_v3", chunk(words("今天我們去夜市", 0, 1.5), words("我花了五十塊", 6, 7.5))), third: fakeThird(thirdCalls, "我花了五十塊"), judge: fakeJudge(asked), toTraditional: simpleToTraditional },
      {},
    );
    expect(thirdCalls).toHaveLength(1);
    const l2 = out.result.episode.lines[1];
    expect(l2.flags).toContain("number");
    expect(l2.candidates.map((c) => c.source)).toEqual(["main", "third"]);
    expect(asked.flat()).toEqual(["l0002"]);
  });

  it("只跑幾段：範圍交給各家，結果檔記下範圍；reuse 有的就不再轉錄", async () => {
    const mainCalls: { ranges: TimeRange[] | null }[] = [];
    const secondCalls: { ranges: TimeRange[] | null }[] = [];
    const ranges = [{ start: 2, end: 7 }];
    const out = await runPipeline(input(), { main: fakeStt("elevenlabs", "scribe_v3", MAIN, mainCalls), second: fakeStt("gemini", "gemini-transcribe-1", SECOND, secondCalls), toTraditional: simpleToTraditional }, { ranges });
    expect(mainCalls[0].ranges).toEqual(ranges);
    expect(secondCalls[0].ranges).toEqual(ranges);
    expect(out.result.episode.ranges).toEqual(ranges);
    expect(out.result.usage[0].seconds).toBe(5);
    // 沒有 judge：要判斷的句子用主稿、標成要確認
    expect(out.result.episode.lines[1].status).toBe("needs_review");
    expect(out.result.episode.lines[1].decision?.reason).toBe("沒有交給 Claude 判斷");

    const again: { ranges: TimeRange[] | null }[] = [];
    const re = await runPipeline(input(), { main: fakeStt("elevenlabs", "scribe_v3", MAIN, again), second: fakeStt("gemini", "gemini-transcribe-1", SECOND, again), toTraditional: simpleToTraditional }, { reuse: { main: out.main, second: out.second } });
    expect(again).toHaveLength(0);
    expect(re.result.usage).toEqual([]);
    expect(re.result.episode.lines.map((l) => l.source)).toEqual(out.result.episode.lines.map((l) => l.source));
  });

  it("預算上限：下一步估計會超過就停，保留已經做完的部分", async () => {
    const asked: string[][] = [];
    const thirdCalls: { clips: Clip[]; ctx: ClipContext }[] = [];
    const big = new Float32Array(RATE * 600); // 十分鐘：兩家轉錄約 US$0.065
    const out = await runPipeline(
      input({ pcm: big }),
      { main: fakeStt("elevenlabs", "scribe_v3", MAIN), second: fakeStt("gemini", "gemini-transcribe-1", SECOND), third: fakeThird(thirdCalls), judge: fakeJudge(asked), toTraditional: simpleToTraditional },
      { budgetUsd: 0.0651 },
    );
    expect(out.stopped?.stage).toBe("relisten");
    expect(out.stopped?.message).toContain("會超過預算 US$0.07");
    expect(thirdCalls).toHaveLength(0);
    expect(asked).toHaveLength(0);
    expect(out.result.episode.lines).toHaveLength(3);
    expect(out.result.episode.lines[1].status).toBe("needs_review");
    expect((out.result.settings.stopped as { stage: string }).stage).toBe("relisten");

    // 連主稿都超過：什麼都不送
    const calls: { ranges: TimeRange[] | null }[] = [];
    const none = await runPipeline(input({ pcm: big }), { main: fakeStt("elevenlabs", "scribe_v3", MAIN, calls) }, { budgetUsd: 0.001 });
    expect(calls).toHaveLength(0);
    expect(none.main).toBeNull();
    expect(none.stopped?.stage).toBe("transcribe-main");
  });

  it("Claude 判斷失敗不擋：全部用主稿，要判斷的句子標成要確認；第三家和判斷的 key 不會進結果檔", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () => new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "伺服器忙" } }), { status: 500, headers: { "content-type": "application/json" } }),
    });
    const seen: string[] = [];
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push(String(url));
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-proj-third-secret");
      return new Response(JSON.stringify({ text: "kau nak makan apa", usage: { type: "duration", seconds: 6 } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const out = await runPipeline(input(), {
      main: fakeStt("elevenlabs", "scribe_v3", MAIN),
      second: fakeStt("gemini", "gemini-transcribe-1", SECOND),
      third: gptThird("sk-proj-third-secret", { fetchImpl }),
      judge: claudeJudge("sk-ant-secret"),
      toTraditional: simpleToTraditional,
    });
    expect(seen[0]).toContain("api.openai.com");
    expect(out.warnings.join("")).toContain("先用主稿的寫法");
    expect(out.result.episode.lines[1].status).toBe("needs_review");
    const json = JSON.stringify(out.result);
    expect(json).not.toContain("sk-proj-third-secret");
    expect(json).not.toContain("sk-ant-secret");
  });
});
