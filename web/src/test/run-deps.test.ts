// 命令列用的接線（pipeline/deps.ts）：缺 key 時照網站退回、跑之前的估算、每把 key 只送到自己那家，
// 以及接上網站的 runPipeline 後預算上限照樣有效。全部用假的服務，句子是編的。
import { describe, expect, it } from "vitest";
import { MissingKeyError, type RunDeps, createDeps, estimateRun, judgeEstimate } from "../lib/pipeline/deps";
import { type PipelineInput, runPipeline } from "../lib/pipeline/run";
import { validateRunResult } from "../lib/pipeline/runResult";
import { basePreset, optionsFromPreset } from "../lib/presets";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { judgeCost, listenCost, sttCost } from "../lib/cost";
import { fakeFetch, noSleep, type Said } from "./helpers/fakeServices";

const KEYS = { elevenlabs: "el-secret-111111", google: "AIzaSecret222222", openai: "sk-proj-secret333333", anthropic: "sk-ant-secret444444" };
const HOST_OF: Record<keyof typeof KEYS, string> = { elevenlabs: "api.elevenlabs.io", google: "generativelanguage.googleapis.com", openai: "api.openai.com", anthropic: "api.anthropic.com" };

const MAIN: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明", speaker: "speaker_0" },
  { start: 3.5, end: 5, text: "今天我們去夜市", speaker: "speaker_0" },
  { start: 6, end: 7.2, text: "你要吃什麼", speaker: "speaker_1" },
];
const SECOND: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明" },
  { start: 3.5, end: 5, text: "今天我們去夜市" },
  { start: 6, end: 7.2, text: "kau nak makan apa" },
];

function input(over: Partial<PipelineInput> = {}): PipelineInput {
  const preset = basePreset("ccy-long");
  return {
    sourceName: "測試.wav",
    pcm: new Float32Array(20 * TARGET_SAMPLE_RATE),
    segment: (sample) => optionsFromPreset(preset, sample),
    terms: ["阿明"],
    names: ["阿明"],
    mixed: true,
    appVersion: "test",
    ...over,
  };
}

describe("缺 key 時照網站退回", () => {
  it("主稿沒有 key 就不能跑，說明要設哪一把", () => {
    expect(() => createDeps({ google: "x" })).toThrow(MissingKeyError);
    expect(() => createDeps({ google: "x" })).toThrow(/ElevenLabs/);
    expect(createDeps({ google: "AIzaX" }, { main: "gemini" }).main.provider).toBe("gemini");
  });

  it("只有主稿的 key：只用主稿，不請第三家、不判斷，每種退回各一行說明", () => {
    const d = createDeps({ elevenlabs: "el-1" });
    expect(d.second).toBeNull();
    expect(d.third).toBeNull();
    expect(d.judge).toBeNull();
    expect(d.notes).toHaveLength(3);
    expect(d.notes[0]).toContain("只用主稿");
    expect(d.notes[1]).toContain("OpenAI");
    expect(d.notes[2]).toContain("Claude");
  });

  it("沒有 OpenAI key：兩家加 Opus", () => {
    const d = createDeps({ elevenlabs: "el-1", google: "g-1", anthropic: "a-1" });
    expect(d.second?.provider).toBe("gemini");
    expect(d.third).toBeNull();
    expect(d.judge).not.toBeNull();
    expect(d.notes).toEqual([expect.stringContaining("兩家加 Claude Opus")]);
  });

  it("只有一家轉錄但有 OpenAI key：和網站一樣請第三家重聽要看的片段", () => {
    const d = createDeps({ elevenlabs: "el-1", openai: "sk-1", anthropic: "a-1" });
    expect(d.second).toBeNull();
    expect(d.third?.provider).toBe("openai");
    expect(d.notes).toEqual([expect.stringContaining("只用主稿")]);
  });

  it("Gemini 當主稿時，對照換成 ElevenLabs", () => {
    const d = createDeps({ elevenlabs: "el-1", google: "g-1" }, { main: "gemini", noJudge: true });
    expect(d.second?.provider).toBe("elevenlabs");
  });

  it("關掉的服務不組、也不寫退回說明", () => {
    const d = createDeps(KEYS, { noSecond: true, noThird: true, noJudge: true });
    expect([d.second, d.third, d.judge]).toEqual([null, null, null]);
    expect(d.notes).toEqual([]);
  });

  it("有專有名詞時，收名詞清單的 ElevenLabs 會送（估算加價），Gemini 不送", () => {
    const d = createDeps(KEYS, { terms: ["阿明"] });
    expect(d.main.sendsTerms).toBe(true);
    expect(d.second?.sendsTerms).toBe(false);
    expect(createDeps(KEYS).main.sendsTerms).toBe(false);
  });
});

describe("跑之前的估算", () => {
  it("照送出的分鐘數算，和網站畫面用同一組價格", () => {
    const d = createDeps(KEYS, { terms: ["阿明"] });
    const est = estimateRun({ duration: 3600, ranges: [{ start: 60, end: 180 }] }, d);
    expect(est.minutes).toBe(2);
    // 兩個 relisten：第三家整段聽、GPT-6.3 Astra 重聽有疑問的句子
    expect(est.parts.map((p) => p.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "relisten", "judge"]);
    expect(est.parts[0].usd).toBeCloseTo(sttCost("elevenlabs", "scribe_v3", 2, { terms: true })!, 10);
    expect(est.parts[1].usd).toBeCloseTo(sttCost("gemini", "gemini-transcribe-1", 2)!, 10);
    expect(est.parts[2].usd).toBeCloseTo(sttCost("openai", "gpt-transcribe", 2)!, 10);
    expect(est.parts[3].usd).toBeCloseTo(listenCost(2, "gpt-6.3-astra")!, 10);
    expect(est.parts[4].usd).toBeCloseTo(judgeCost(2, { second: true, third: true, thirdAll: true, listener: true }), 10);
    expect(est.total).toBeCloseTo(est.parts.reduce((s, p) => s + (p.usd ?? 0), 0), 10);
    expect(est.unknown).toEqual([]);
  });

  it("沿用結果檔：只有真的有結果的那幾步不算錢", () => {
    const d = createDeps(KEYS);
    const usd = (reuse: Parameters<typeof estimateRun>[0]["reuse"]) => estimateRun({ duration: 300, ranges: null, reuse }, d).parts.map((p) => (p.usd ?? 0) > 0);
    expect(usd({ main: true, second: true, third: true, heard: true })).toEqual([false, false, false, false, true]);
    expect(usd({ main: true, second: true, third: true })).toEqual([false, false, false, true, true]);
  });

  it("重聽：OpenAI 優先，也可以指定 Gemini 或關掉；沒有判斷就不重聽", () => {
    expect(createDeps(KEYS).listener).toMatchObject({ provider: "openai", model: "gpt-6.3-astra" });
    expect(createDeps(KEYS, { listener: "gemini" }).listener?.provider).toBe("gemini");
    expect(createDeps(KEYS, { noListen: true }).listener ?? null).toBeNull();
    expect(createDeps({ elevenlabs: "el-1", google: "g-1", anthropic: "a-1" }).listener?.provider).toBe("gemini");
  });

  it("沒有對照、第三家、判斷時只算主稿", () => {
    const d = createDeps({ elevenlabs: "el-1" });
    const est = estimateRun({ duration: 600, ranges: null }, d);
    expect(est.parts.map((p) => p.stage)).toEqual(["transcribe-main"]);
    expect(est.total).toBeCloseTo(sttCost("elevenlabs", "scribe_v3", 10)!, 10);
  });

  it("判斷的估算：句數越多越貴，沒有句子不花錢", () => {
    expect(judgeEstimate(0)).toBe(0);
    expect(judgeEstimate(40, { second: true })).toBeGreaterThan(judgeEstimate(10, { second: true }));
  });
});

describe("接上網站的 runPipeline", () => {
  it("四家都有 key：結果檔格式正確、有各家候選和判斷，不含任何 key；每把 key 只送到自己那家", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }), listen: () => ({ text: "你要吃什么" }) });
    const deps = createDeps(KEYS, { fetch: ff.fetch, sleep: noSleep, terms: ["阿明"] });
    const run = await runPipeline(input(), deps);
    const result = JSON.parse(JSON.stringify(run.result));
    expect(validateRunResult(result).ok).toBe(true);
    const text = JSON.stringify(result);
    for (const k of Object.values(KEYS)) expect(text).not.toContain(k);
    const lines = run.result.episode.lines;
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => l.candidates.some((c) => c.source === "third"))).toBe(true);
    expect(lines.some((l) => l.decision?.by === "opus")).toBe(true);
    expect(lines.some((l) => l.candidates.some((c) => c.source === "fourth" && c.model === "gpt-6.3-astra"))).toBe(true);
    expect(run.result.usage.map((u) => u.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "relisten", "judge"]);
    // 每把 key 只出現在送往自己那家的請求裡
    for (const [name, key] of Object.entries(KEYS) as [keyof typeof KEYS, string][]) {
      for (const c of ff.calls) {
        const has = JSON.stringify(c.headers).includes(key) || c.url.includes(key);
        if (has) expect(new URL(c.url).host).toBe(HOST_OF[name]);
      }
      expect(ff.calls.some((c) => new URL(c.url).host === HOST_OF[name] && (JSON.stringify(c.headers).includes(key) || c.url.includes(key)))).toBe(true);
    }
  });

  it("沒有 Claude key：用主稿定案，各家不一致的句子標成要確認（網站 run.ts 的 decideWithoutJudge）", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND });
    const deps = createDeps({ elevenlabs: "el-1", google: "g-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps);
    const diff = run.result.episode.lines.find((l) => l.flags.includes("diverge"))!;
    expect(diff.status).toBe("needs_review");
    expect(diff.decision?.by).toBe("main");
    expect(diff.decision?.reason).toContain("沒有交給 Claude 判斷");
    expect(run.result.episode.lines.every((l) => l.decision)).toBe(true);
  });

  it("對照失敗不擋下一步，寫成警告，只用主稿", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, fail: { gemini: { status: 400, body: "壞掉" } } });
    const deps = createDeps({ elevenlabs: "el-1", google: "g-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps);
    expect(run.warnings.some((w) => w.includes("對照"))).toBe(true);
    expect(run.result.episode.lines.every((l) => l.candidates.every((c) => c.source === "main"))).toBe(true);
  });

  it("只跑幾段：時間照整集，結果檔記下範圍", async () => {
    const ff = fakeFetch({ main: [{ start: 12, end: 13.5, text: "我們走吧" }] }, { elevenlabs: 10 });
    const deps = createDeps({ elevenlabs: "el-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps, { ranges: [{ start: 10, end: 15 }] });
    expect(run.result.episode.ranges).toEqual([{ start: 10, end: 15 }]);
    expect(run.result.episode.lines[0].start).toBeCloseTo(12, 1);
    expect(run.result.usage[0].seconds).toBe(5);
  });
});

/** 自己組的服務：第三家實際花多少錢由測試決定，判斷記下有沒有被呼叫 */
function costDeps(thirdCost: number): RunDeps & { judged: () => number } {
  const real = createDeps(KEYS, { fetch: fakeFetch({ main: MAIN, second: SECOND }).fetch, sleep: noSleep });
  let judged = 0;
  return {
    ...real,
    listener: null,
    third: {
      provider: "openai",
      model: "gpt-transcribe",
      run: async (clips) => ({ results: clips.map((c, index) => ({ index, start: c.start, end: c.end, text: "你要吃什麼", languages: [] })), failures: [], seconds: 6, costUsd: thirdCost }),
    },
    judge: {
      model: "claude-opus-5-5",
      run: async (lines) => {
        judged++;
        return { lines, asked: 0, failures: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } };
      },
    },
    judged: () => judged,
  };
}

describe("預算上限（網站 runPipeline 的檢查）", () => {
  it("執行中累計超過：停在下一步之前，判斷不呼叫，已完成的句子照樣輸出", async () => {
    const deps = costDeps(5);
    const est = estimateRun({ duration: 20, ranges: null }, deps);
    const run = await runPipeline(input(), deps, { budgetUsd: est.total + 0.5 });
    expect(run.stopped?.stage).toBe("judge");
    expect(run.stopped?.message).toContain("超過預算");
    expect(deps.judged()).toBe(0);
    expect(run.result.episode.lines.length).toBeGreaterThan(0);
    expect(run.result.episode.lines.every((l) => l.decision)).toBe(true);
    expect((run.result.settings as { costUsd: number }).costUsd).toBeGreaterThan(est.total);
  });

  it("連主稿都放不下：一家都不呼叫，沒有句子", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND });
    const deps = createDeps(KEYS, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps, { budgetUsd: 0 });
    expect(ff.calls).toHaveLength(0);
    expect(run.main).toBeNull();
    expect(run.stopped?.stage).toBe("transcribe-main");
    expect(run.result.episode.lines).toEqual([]);
  });

  it("預算夠時照常跑完、不停", async () => {
    const deps = costDeps(0);
    const run = await runPipeline(input(), deps, { budgetUsd: 10 });
    expect(run.stopped).toBeUndefined();
    expect(deps.judged()).toBe(1);
  });
});
