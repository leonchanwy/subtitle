// AI 建議在哪裡換行（pipeline/breaks.ts）：只拿斷點，字一個都不用模型的。句子都是編的。
import { describe, expect, it } from "vitest";
import { alignBreaks, breaksPrompt, markedText, suggestBreaks } from "../lib/pipeline/breaks";
import { type PipelineTranscriber, expandTranscript, runPipeline } from "../lib/pipeline/run";
import type { AskFn } from "../lib/pipeline/translate";
import type { TimedWord } from "../lib/pipeline/types";
import { basePreset, optionsFromPreset, segmentWords } from "../lib/presets";
import type { ChunkResult } from "../lib/transcribe";

/** 一個字 0.2 秒；「|」停 0.3 秒、「‖」停 0.6 秒、「～」停 1.2 秒 */
function say(text: string, from = 0, speaker?: string): TimedWord[] {
  const out: TimedWord[] = [];
  let t = from;
  for (const k of text.match(/[A-Za-z0-9']+|\S/g) ?? []) {
    if (k === "|") t += 0.3;
    else if (k === "‖") t += 0.6;
    else if (k === "～") t += 1.2;
    else {
      out.push({ text: k, start: Math.round(t * 1000) / 1000, end: Math.round((t + 0.2) * 1000) / 1000, ...(speaker ? { speaker } : {}) });
      t += 0.2;
    }
  }
  return out;
}
const opt = optionsFromPreset(basePreset("short-creative"), "中文中文");
const cut = (ws: TimedWord[], at: number[]) => segmentWords(ws, { ...opt, aiBreaks: new Set(at) }).map((c) => c.text);
const starts = (ws: TimedWord[], ids: number[]) => ids.map((i) => ws[i].start);
const lines = (...l: string[]) => ({ text: JSON.stringify({ lines: l }), inputTokens: 100, outputTokens: 50 });

describe("對回逐字稿", () => {
  it("送出去的逐字稿標出停頓和換人", () => {
    expect(markedText([...say("你好|我是阿花‖今天去Pasar Malam", 0, "a"), ...say("好啊", 9, "b")])).toBe("你好|我是阿花‖今天去Pasar Malam⇄好啊");
  });

  it("每一行對到最後一個字；標點不管，抄錯一兩個字也對得上，亂寫的不算", () => {
    const ws = say("我們明天去夜市買東西吃好不好");
    expect(alignBreaks(ws, ["我們明天，", "去夜市買東西吃", "好不好？"])).toEqual([4, 11]);
    expect(alignBreaks(ws, ["我們明天", "去夜市場買東西吃", "好不好"])).toEqual([4, 11]);
    expect(alignBreaks(ws, ["完全不一樣的話", "別的句子"])).toEqual([]);
    // 漏抄、多抄一整行：只有那一行沒有建議，後面的照樣對得上
    const long = say("今天我們來到這間咖啡館老闆說他們開了十年招牌是椰漿飯配炸雞我先試一口真的好香");
    expect(alignBreaks(long, ["今天我們來到這間咖啡館", "招牌是椰漿飯配炸雞", "我先試一口", "真的好香"])).toEqual([11, 29, 34]);
    expect(alignBreaks(long, ["今天我們來到這間咖啡館", "今天我們來到這間咖啡館", "老闆說他們開了十年", "招牌是椰漿飯配炸雞", "我先試一口", "真的好香"])).toEqual(expect.arrayContaining([20, 29, 34]));
    // 斷在英文單字中間的不算
    expect(alignBreaks(say("我很喜歡Malaysia"), ["我很喜歡Mal", "aysia"])).toEqual([]);
  });
});

describe("問模型", () => {
  it("太長的行由程式算要切成幾行，再問一次；停在「的」後面的建議不收", async () => {
    const ws = say("我覺得這個地方真的是非常適合帶小朋友來玩大家可以看到很多不同的動物");
    const asked: string[] = [];
    const ask: AskFn = async ({ user }) => {
      asked.push(user);
      return asked.length === 1 ? lines("我覺得這個地方真的是非常適合帶小朋友來玩", "大家可以看到很多不同的", "動物") : lines("我覺得這個地方", "真的是非常適合", "帶小朋友來玩", "大家可以看到", "很多不同的動物");
    };
    const r = await suggestBreaks(ws, { maxChars: 12, ask });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe("(2) 我覺得這個地方真的是非常適合帶小朋友來玩\n(2) 大家可以看到很多不同的動物");
    expect(r).toMatchObject({ inputTokens: 200, outputTokens: 100 });
    expect(cut(ws, r.at)).toEqual(["我覺得這個地方", "真的是非常適合", "帶小朋友來玩", "大家可以看到", "很多不同的動物"]);
  });

  it("都放得下就只問一次；第二次問失敗，第一次的照用", async () => {
    let n = 0;
    await suggestBreaks(say("今天天氣很好我們出去玩"), { maxChars: 12, ask: async () => (n++, lines("今天天氣很好", "我們出去玩")) });
    expect(n).toBe(1);
    const ws = say("今天天氣很好我覺得這個地方真的是非常適合帶小朋友來玩");
    const r = await suggestBreaks(ws, {
      maxChars: 12,
      sleep: async () => {},
      ask: async ({ user }) => {
        if (user.startsWith("(")) throw new Error("斷線");
        return lines("今天天氣很好", "我覺得這個地方真的是非常適合帶小朋友來玩");
      },
    });
    expect(r.at).toEqual(starts(ws, [6]));
  });

  it("模型回空的、亂寫：當作沒問成，不能當成都不用斷", async () => {
    const ws = say("今天天氣很好我覺得這個地方真的是非常適合帶小朋友來玩");
    for (const l of [[], ["完全不相干的一段文字"]]) await expect(suggestBreaks(ws, { maxChars: 12, ask: async () => lines(...l) })).rejects.toThrow("斷句");
    // 本來就只有一行的不用斷
    expect((await suggestBreaks(say("好啊"), { maxChars: 12, ask: async () => lines("好啊") })).at).toEqual([]);
  });

  it("長片切成幾段問，斷點接得回去；提示裡的長度照風格", async () => {
    const ws = Array.from({ length: 90 }, (_, i) => say("今天我們去夜市買了很多東西吃～", i * 8)).flat();
    let n = 0;
    const r = await suggestBreaks(ws, { maxChars: 16, idealChars: 11, ask: async ({ user }) => (n++, lines(...user.split("‖").flatMap((l) => ["今天我們去夜市", l.slice(7)]))) });
    expect(n).toBeGreaterThan(1);
    expect(r.at).toHaveLength(90 * 2 - 1);
    expect(breaksPrompt(12)).toContain("大多 4 到 10 個字，最多 12 個字");
    expect(breaksPrompt(16, 11)).toContain("大多 8 到 14 個字，最多 16 個字");
  });
});

describe("照建議斷句", () => {
  it("字一個都不會變；沒有建議就照原本的習慣", () => {
    const ws = say("就是我們會找五個同學跟五個老師一起來參加這個活動你們覺得怎麼樣");
    const got = cut(ws, starts(ws, [10, 18, 24]));
    expect(got.join("")).toBe(ws.map((w) => w.text).join(""));
    expect(got).toEqual(["就是我們會找五個同學", "跟五個老師一起來", "參加這個活動", "你們覺得怎麼樣"]);
    for (const t of cut(ws, [])) expect([...t].length).toBeLessThanOrEqual(12);
  });

  it("連講三次不會拆成三句閃過去；想一下的停頓不切開一句話，停很久還是切", () => {
    const no = say("沒有沒有沒有～我們下次再來");
    expect(cut(no, starts(no, [2, 4, 6]))).toEqual(["沒有沒有沒有", "我們下次再來"]);
    expect(cut(say("他覺得我的頭髮很‖帥"), [])).toEqual(["他覺得我的頭髮很帥"]);
    expect(cut(say("他覺得我的頭髮很帥～真的嗎"), [])).toEqual(["他覺得我的頭髮很帥", "真的嗎"]);
  });
});

describe("接在整條流程裡", () => {
  const ws = say("就是我們會找五個同學跟五個老師一起來參加這個活動你們覺得怎麼樣");
  const main = (r: ChunkResult = { words: ws, segments: [], text: ws.map((w) => w.text).join("") }): PipelineTranscriber => ({ provider: "elevenlabs", model: "scribe_v3", run: async () => r });
  const input = (id: "short-creative" | "long" = "short-creative") => ({
    sourceName: "a.mp3",
    pcm: new Float32Array(16000 * 8).fill(0.1),
    segment: (t: string) => optionsFromPreset(basePreset(id), t),
    terms: [],
    writing: "general" as const,
    mixed: false,
    toTraditional: false,
    appVersion: "t",
  });
  const breaker = (at: number[], calls: number[] = []) => ({ provider: "openai", model: "gpt-6-luna", estimate: () => 0.0003, run: async (_: TimedWord[], o: { maxChars: number }) => (calls.push(o.maxChars), { at, inputTokens: 1000, outputTokens: 400 }) });

  it("問到的斷點存進結果檔，重寫時不用再問、句子一模一樣；換一種每行字數才重問", async () => {
    const calls: number[] = [];
    const saved: ChunkResult[] = [];
    const deps = { main: main(), breaker: breaker(starts(ws, [10, 18, 24]), calls) };
    const a = await runPipeline(input(), deps, { onCheckpoint: (c) => void (c.main && saved.push(c.main)) });
    expect(a.result.episode.lines.map((l) => l.source)).toEqual(["就是我們會找五個同學", "跟五個老師一起來", "參加這個活動", "你們覺得怎麼樣"]);
    expect(a.result.usage.find((u) => u.stage === "breaks")).toMatchObject({ model: "gpt-6-luna", costUsd: 0.0003 });
    expect(saved[saved.length - 1].breaks).toEqual({ max: 12, at: starts(ws, [10, 18, 24]) });
    const kept = expandTranscript(JSON.parse(JSON.stringify(a.result)).settings.transcripts.main)!;
    const b = await runPipeline(input(), deps, { reuse: { main: kept } });
    expect(calls).toEqual([12]);
    expect(b.result.episode.lines.map((l) => [l.id, l.start, l.source])).toEqual(a.result.episode.lines.map((l) => [l.id, l.start, l.source]));
    await runPipeline(input("long"), deps, { reuse: { main: kept } });
    expect(calls).toEqual([12, 16]);
  });

  it("第一次沒問成：接回來也照停頓斷，不再問，已經送出去的工作才對得上", async () => {
    const saved: ChunkResult[] = [];
    const bad = { ...breaker([]), run: async () => Promise.reject(new Error("對方出錯")) };
    const a = await runPipeline(input(), { main: main(), breaker: bad }, { onCheckpoint: (c) => void (c.main && saved.push(c.main)) });
    const kept = saved[saved.length - 1];
    expect(kept.breaks).toEqual({ max: 12, at: [], off: true });
    const calls: number[] = [];
    const again = expandTranscript(JSON.parse(JSON.stringify(a.result)).settings.transcripts.main)!;
    for (const m of [kept, again]) {
      const b = await runPipeline(input(), { main: main(), breaker: breaker(starts(ws, [10, 18, 24]), calls) }, { reuse: { main: m } });
      expect(b.result.episode.lines.map((l) => [l.id, l.start, l.source])).toEqual(a.result.episode.lines.map((l) => [l.id, l.start, l.source]));
    }
    expect(calls).toEqual([]);
    // 和完全沒有這個服務時切得一樣
    const plain = await runPipeline(input(), { main: main() });
    expect(a.result.episode.lines.map((l) => l.source)).toEqual(plain.result.episode.lines.map((l) => l.source));
  });

  it("問不到就照停頓和字數斷句，說一聲；不是中文的影片不問", async () => {
    const bad = await runPipeline(input(), { main: main(), breaker: { ...breaker([]), run: async () => Promise.reject(new Error("額度用完")) } });
    expect(bad.warnings.join()).toContain("AI 斷句沒有完成");
    expect(bad.result.episode.lines.map((l) => l.source).join("")).toBe(ws.map((w) => w.text).join(""));
    const calls: number[] = [];
    const en = say("we are going to the night market today do you want to come");
    await runPipeline(input(), { main: main({ words: en, segments: [], text: en.map((w) => w.text).join(" ") }), breaker: breaker([], calls) });
    expect(calls).toEqual([]);
  });
});
