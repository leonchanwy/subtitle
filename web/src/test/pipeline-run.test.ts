// 一次跑完的流程（runPipeline）：缺 key 退回、預算上限、結果檔不含 key。全部用假的服務，句子是編的。
import { describe, expect, it } from "vitest";
import { createDeps, estimateRun, judgeEstimate, MissingKeyError, runPipeline, type RunDeps, type RunInput } from "../lib/pipeline/run";
import { validateRunResult } from "../lib/pipeline/runResult";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { fakeFetch, noSleep, type Said } from "./helpers/fakeServices";

const KEYS = { elevenlabs: "el-secret-111111", google: "AIzaSecret222222", openai: "sk-proj-secret333333", anthropic: "sk-ant-secret444444" };

const MAIN: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明", speaker: "speaker_0" },
  { start: 3.5, end: 5, text: "今天我們去夜市", speaker: "speaker_0" },
  { start: 6, end: 7.2, text: "你要吃什麼", speaker: "speaker_1" },
];
const SECOND: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明" },
  { start: 3.5, end: 5, text: "今天我们去夜市" },
  { start: 6, end: 7.2, text: "kau nak makan apa" },
];

function input(over: Partial<RunInput> = {}): RunInput {
  return { sourceName: "測試.wav", duration: 20, samples: new Float32Array(20 * TARGET_SAMPLE_RATE), ranges: null, names: ["阿明"], terms: ["阿明"], ...over };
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
    expect(d.notes).toHaveLength(2);
    expect(d.notes[0]).toContain("只用主稿");
    expect(d.notes[1]).toContain("Claude");
  });

  it("沒有 OpenAI key：兩家加 Opus", () => {
    const d = createDeps({ elevenlabs: "el-1", google: "g-1", anthropic: "a-1" });
    expect(d.second?.provider).toBe("gemini");
    expect(d.third).toBeNull();
    expect(d.judge).not.toBeNull();
    expect(d.notes).toEqual([expect.stringContaining("OpenAI")]);
  });

  it("Gemini 當主稿時，對照換成 ElevenLabs", () => {
    const d = createDeps({ elevenlabs: "el-1", google: "g-1" }, { main: "gemini", noJudge: true });
    expect(d.second?.provider).toBe("elevenlabs");
  });
});

describe("整條跑一次", () => {
  it("四家都有 key：結果檔格式正確、有各家候選和判斷，而且不含任何 key", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }) });
    const deps = createDeps(KEYS, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps, { appVersion: "test", createdAt: "2026-12-20T00:00:00Z" });
    expect(validateRunResult(JSON.parse(JSON.stringify(run))).ok).toBe(true);
    const text = JSON.stringify(run);
    for (const k of Object.values(KEYS)) expect(text).not.toContain(k);
    expect(run.episode.lines.length).toBeGreaterThanOrEqual(3);
    const third = run.episode.lines.find((l) => l.candidates.some((c) => c.source === "third"));
    expect(third).toBeTruthy();
    expect(run.episode.lines.some((l) => l.decision?.by === "opus")).toBe(true);
    expect(run.usage.map((u) => u.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "judge"]);
    // key 只送到自己的服務
    const el = ff.calls.filter((c) => c.url.includes("elevenlabs"));
    expect(el.every((c) => c.headers["xi-api-key"] === KEYS.elevenlabs)).toBe(true);
    for (const c of ff.calls.filter((c) => !c.url.includes("elevenlabs"))) expect(JSON.stringify(c.headers)).not.toContain(KEYS.elevenlabs);
  });

  it("只跑幾段：時間照整集，結果檔記下範圍", async () => {
    const said: Said = [{ start: 12, end: 13.5, text: "我們走吧" }];
    const ff = fakeFetch({ main: said }, { elevenlabs: 10 });
    const deps = createDeps({ elevenlabs: "el-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input({ ranges: [{ start: 10, end: 15 }] }), deps, { appVersion: "test" });
    expect(run.episode.ranges).toEqual([{ start: 10, end: 15 }]);
    expect(run.episode.lines[0].start).toBeCloseTo(12, 1);
    expect(run.usage[0].seconds).toBe(5);
  });

  it("對照失敗不擋下一步，寫進說明", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, fail: { gemini: { status: 400, body: "壞掉" } } });
    const deps = createDeps({ elevenlabs: "el-1", google: "g-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps, { appVersion: "test" });
    expect((run.settings.notes as string[]).some((n) => n.includes("對照"))).toBe(true);
    expect(run.episode.lines.every((l) => l.candidates.every((c) => c.source === "main"))).toBe(true);
  });

  it("沒有 Claude key：用主稿定案，各家不一致的句子標成需要人看", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND });
    const deps = createDeps({ elevenlabs: "el-1", google: "g-1" }, { fetch: ff.fetch, sleep: noSleep });
    const run = await runPipeline(input(), deps, { appVersion: "test" });
    const diff = run.episode.lines.find((l) => l.flags.includes("diverge"))!;
    expect(diff.status).toBe("needs_review");
    expect(diff.decision?.by).toBe("main");
    expect(diff.decision?.reason).toContain("沒有 Claude key");
  });
});

/** 自己組的假服務：可以控制每一步實際花多少錢 */
function costDeps(o: { thirdCost: number }): RunDeps {
  const real = createDeps({ elevenlabs: "el-1", google: "g-1", openai: "sk-1", anthropic: "sk-ant-1" }, { fetch: fakeFetch({ main: MAIN, second: SECOND }).fetch, sleep: noSleep });
  let judged = 0;
  return {
    ...real,
    third: { provider: "openai", model: "gpt-transcribe", listen: async (clips) => ({ results: clips.map((c, index) => ({ index, start: c.start, end: c.end, text: "你要吃什麼", languages: [] })), failures: [], seconds: 6, costUsd: o.thirdCost }) },
    judge: {
      model: "claude-opus-5-5",
      run: async (lines) => {
        judged++;
        return { lines, asked: 0, failures: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } };
      },
    },
    get judgedCount() {
      return judged;
    },
  } as RunDeps & { judgedCount: number };
}

describe("預算上限", () => {
  it("預估就超過：一家都不呼叫，結果檔寫明停在預估", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND });
    const deps = createDeps(KEYS, { fetch: ff.fetch, sleep: noSleep });
    const est = estimateRun(input(), deps);
    expect(est.total).toBeGreaterThan(0);
    const run = await runPipeline(input(), deps, { appVersion: "test", budgetUsd: est.total / 2 });
    expect(ff.calls).toHaveLength(0);
    expect((run.settings.stopped as { stage: string }).stage).toBe("estimate");
    expect(run.episode.lines).toEqual([]);
  });

  it("執行中累計超過：停在超過的那一步之後，後面的步驟不跑，已完成的句子照樣輸出", async () => {
    const deps = costDeps({ thirdCost: 5 }) as RunDeps & { judgedCount: number };
    const est = estimateRun(input(), deps);
    const run = await runPipeline(input(), deps, { appVersion: "test", budgetUsd: est.total + 0.5 });
    const stopped = run.settings.stopped as { stage: string; reason: string };
    expect(stopped.stage).toBe("relisten");
    expect(stopped.reason).toContain("超過上限");
    expect(deps.judgedCount).toBe(0);
    expect(run.episode.lines.length).toBeGreaterThan(0);
    expect(run.episode.lines.every((l) => l.decision)).toBe(true);
    expect(run.settings.spentUsd).toBeGreaterThan(est.total);
  });

  it("下一步的預估會超過：停在那一步之前，那一步不呼叫", async () => {
    const probe = costDeps({ thirdCost: 0 });
    const est = estimateRun(input(), probe);
    const budget = est.total + 0.01;
    const transcribed = est.parts.filter((p) => p.stage === "transcribe-main" || p.stage === "transcribe-second").reduce((s, p) => s + (p.usd ?? 0), 0);
    // 第三家實際花到只差上限 0.001，判斷的預估一定放不下
    const deps = costDeps({ thirdCost: budget - transcribed - 0.001 }) as RunDeps & { judgedCount: number };
    expect(judgeEstimate(1)!).toBeGreaterThan(0.001);
    const run = await runPipeline(input(), deps, { appVersion: "test", budgetUsd: budget });
    expect((run.settings.stopped as { stage: string }).stage).toBe("judge");
    expect(deps.judgedCount).toBe(0);
    expect(run.settings.spentUsd as number).toBeLessThanOrEqual(budget);
  });
});
