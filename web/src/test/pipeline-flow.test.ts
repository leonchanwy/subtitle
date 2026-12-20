// 整條流程串起來跑一次（Claude 用假的回覆），確認各模組的輸入輸出接得上。句子和名字都是編的。
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { attachClip, attachTranscript, buildLines } from "../lib/pipeline/align";
import { markDivergence, pickThirdClips } from "../lib/pipeline/diverge";
import { computeFlags } from "../lib/pipeline/flags";
import { applyGlossary } from "../lib/pipeline/glossaryLayer";
import { JUDGE_MODEL, judgeLines, markHintOnly } from "../lib/pipeline/judge";
import { linesToSrt, lockLines } from "../lib/pipeline/lock";
import { buildRunResult, validateRunResult } from "../lib/pipeline/runResult";
import { simpleToTraditional } from "../lib/pipeline/normalize";
import type { SourceTranscript, TimedWord } from "../lib/pipeline/types";
import { getPreset, optionsFromPreset } from "../lib/presets";

afterEach(() => setClientOverridesForTests({}));

function words(text: string, start: number, end: number, speaker?: string): TimedWord[] {
  const toks = text.match(/[A-Za-z0-9']+|\S/g) ?? [];
  const per = (end - start) / toks.length;
  return toks.map((t, i) => ({ text: t, start: start + i * per, end: start + (i + 1) * per, ...(speaker ? { speaker } : {}) }));
}

describe("整條流程", () => {
  it("主稿和對照 → 名詞表 → 分歧和旗標 → 第三家 → Opus 判斷 → 鎖定 → SRT", async () => {
    const preset = getPreset("ccy-long");
    const norm = { toTraditional: simpleToTraditional, replacements: [["阿華", "阿花"]] as [string, string][] };
    const main: SourceTranscript = {
      source: "main",
      provider: "elevenlabs",
      model: "scribe_v3",
      words: [...words("大家好我是阿華", 0, 1.6, "S1"), ...words("今天我們去夜市", 2.5, 4, "S1"), ...words("你要吃什麼？", 5, 6.2, "S2"), ...words("蛤？", 6.3, 6.7, "S1")],
      segments: [],
      text: "",
    };
    const second: SourceTranscript = {
      source: "second",
      provider: "gemini",
      model: "gemini-transcribe-1",
      words: [...words("大家好我是阿华", 0, 1.6), ...words("今天我们去夜市", 2.5, 4), ...words("kau nak makan apa", 5, 6.2), ...words("蛤", 6.3, 6.7)],
      segments: [],
      text: "",
    };
    let lines = buildLines(main, { segment: optionsFromPreset(preset), protect: ["阿花"] });
    lines = attachTranscript(lines, second, norm);
    lines = applyGlossary(lines, norm.replacements, norm);
    lines = markDivergence(lines, { normalize: norm });
    lines = computeFlags(lines, { names: ["阿花", "Ahua"], limits: { maxChars: preset.maxChars, minDuration: preset.minDuration, msMaxChars: preset.malay?.maxChars }, normalize: norm });
    expect(lines.map((l) => l.source)).toEqual(["大家好我是阿花", "今天我們去夜市", "你要吃什麼？", "蛤？"]);
    expect(lines[0].flags).toContain("glossary");
    expect(lines[2].flags).toContain("diverge");
    expect(lines[3].flags).toContain("punchline");

    const clips = pickThirdClips(lines);
    expect(clips.map((c) => c.targetIds)).toEqual([["l0003"]]);
    lines = attachClip(lines, { source: "third", provider: "openai", model: "gpt-transcribe" }, { start: clips[0].start, end: clips[0].end, text: "你要吃什麼 蛤", hints: ["夜市"] }, norm);
    lines = markHintOnly(lines, ["夜市"], norm);

    const asked: string[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        const ids: string[] = body.output_config.format.schema.properties.lines.items.properties.id.enum;
        asked.push(...ids);
        const out = ids.map((id) => ({ id, pick: "A", text: "", lang: "zh", confidence: "high", reason: "A 通順" }));
        return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: JUDGE_MODEL, content: [{ type: "text", text: JSON.stringify({ lines: out }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const judged = await judgeLines(lines, { apiKey: "sk-ant-test", terms: ["阿花"], normalize: norm, punct: preset.punct });
    // 第一句各家都聽成「阿華」，名詞表已定案；第二句各家一致；只送第三句（分歧）和第四句（笑點）
    expect(asked).toEqual(["l0003", "l0004"]);
    expect(judged.lines[0].decision?.by).toBe("glossary");
    expect(judged.lines[1].decision?.by).toBe("main");
    expect(judged.lines[2].decision?.by).toBe("opus");

    const locked = lockLines(judged.lines);
    const srt = linesToSrt(locked, "source");
    expect(srt.split("\n\n")).toHaveLength(4);
    expect(srt).not.toContain("S1");
    const run = buildRunResult({ appVersion: "test", sourceName: "夜市.mp4", episode: { v: 1, ranges: null, lines: locked, terms: ["阿花"] }, settings: { apiKey: "sk-ant-test" } });
    expect(JSON.stringify(run)).not.toContain("sk-ant");
    expect(validateRunResult(JSON.parse(JSON.stringify(run))).ok).toBe(true);
  });
});
