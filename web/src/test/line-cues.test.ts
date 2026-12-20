// 校對頁和每句一筆資料之間的轉接（lib/lineCues.ts），以及新流程的費用估算。句子都是編的。
import { describe, expect, it } from "vitest";
import { linesToCues, syncLinesFromCues } from "../lib/lineCues";
import { lockLines } from "../lib/pipeline/lock";
import type { LineRecord } from "../lib/pipeline/types";
import { estimate, judgeCost, judgeCostFor, listenCost, lockedTranslateCost } from "../lib/cost";

const cand = (source: "main" | "second" | "third", text: string) => ({ source, provider: source, model: "m", text });
const lines: LineRecord[] = [
  { id: "l0001", start: 0, end: 1, candidates: [cand("main", "今天去吉隆波"), cand("second", "今天去吉隆坡")], source: "今天去吉隆坡", lang: "zh", flags: [], status: "auto", decision: { by: "opus", picked: "second", confidence: "high", reason: "地名" }, speaker: "speaker_0" },
  { id: "l0002", start: 1.2, end: 2, candidates: [cand("main", "花了五十塊"), cand("second", "花了十五塊")], source: "花了五十塊", lang: "zh", flags: ["number", "diverge"], flagNotes: { number: "五十塊" }, status: "needs_review", decision: { by: "opus", picked: "main", confidence: "low", reason: "數字聽不清楚" }, speaker: "speaker_1" },
  { id: "l0003", start: 2.2, end: 3, candidates: [cand("main", "jom makan")], source: "jom makan", lang: "ms", flags: ["foreign"], status: "auto", decision: { by: "main", picked: "main", confidence: "high" }, speaker: "speaker_0" },
];

describe("校對頁和每句一筆資料", () => {
  it("Opus 改過的是「AI 改過」，要確認的先套用定案，混講帶語言，高風險旗標帶過去", () => {
    const cues = linesToCues(lines, { mixed: true });
    expect(cues[0].review).toMatchObject({ status: "fixed", original: "今天去吉隆波", suggestion: "今天去吉隆坡" });
    expect(cues[1].review).toMatchObject({ status: "unsure", suggestion: "花了五十塊", reason: "數字聽不清楚" });
    expect(cues[2]).toMatchObject({ lang: "ms", id: "l0003", speaker: "speaker_0" });
    expect(cues[1].flags).toContain("number");
    expect(linesToCues(lines)[2].lang).toBeUndefined();
  });

  it("改字、標記、按沒問題、切開、合併、刪掉都寫回去；鎖定後改字，翻譯標成要更新", () => {
    const locked = lockLines(lines);
    const cues = linesToCues(locked, { mixed: true });
    // 第一句改字、第二句按沒問題並標記、第三句切成兩句
    const next = [
      { ...cues[0], text: "今天去吉隆坡啦" },
      { ...cues[1], review: { ...cues[1].review!, resolved: "accepted" as const }, marked: true },
      { ...cues[2], end: 2.6, text: "jom" },
      { start: 2.6, end: 3, text: "makan", lang: "ms" as const, speaker: "speaker_0" },
    ];
    const out = syncLinesFromCues(locked, next);
    expect(out.map((l) => l.id)).toEqual(["l0001", "l0002", "l0003", "l0004"]);
    expect(out[0]).toMatchObject({ source: "今天去吉隆坡啦", before: "今天去吉隆坡", decision: { by: "human" }, status: "reviewed" });
    expect(out[0].zh?.text).toBe("今天去吉隆坡啦");
    expect(out[1].status).toBe("marked");
    expect(out[2]).toMatchObject({ source: "jom", end: 2.6 });
    expect(out[2].ms?.text).toBe("jom");
    expect(out[3]).toMatchObject({ source: "makan", lang: "ms", decision: { by: "human" } });
    // 拿掉標記：人看過了
    expect(syncLinesFromCues(out, linesToCues(out).map((c, i) => (i === 1 ? { ...c, marked: undefined } : c)))[1].status).toBe("reviewed");
    // 合併第一、二句（校對頁合併後沒有 id）：沿用開始時間一樣的那句，保留各家候選；被併掉的那句不見
    const merged = syncLinesFromCues(lines, [{ start: 0, end: 2, text: "今天去吉隆坡花了五十塊" }, linesToCues(lines)[2]]);
    expect(merged.map((l) => l.id)).toEqual(["l0001", "l0003"]);
    expect(merged[0].candidates).toHaveLength(2);
  });

  it("信心：Opus 判斷的照它說的，主稿定案的照主稿，人改過或看過的不標；舊存檔的說話者名字照樣留著", () => {
    expect(linesToCues(lines).map((c) => c.confidence)).toEqual(["high", "low", "high"]);
    const human = syncLinesFromCues(lines, linesToCues(lines).map((c, i) => (i === 1 ? { ...c, text: "花了十五塊", confidence: undefined } : c)));
    expect(linesToCues(human)[1].confidence).toBeUndefined();
    const named = syncLinesFromCues(lines, linesToCues(lines.map((l, i) => (i === 0 ? { ...l, speakerName: "Amira" } : l))));
    expect(named[0].speakerName).toBe("Amira");
  });

  it("依停頓斷句沒有每句一筆資料時，也能從校對頁的句子產生（記成主稿定案）", () => {
    const out = syncLinesFromCues([], [{ start: 0, end: 1, text: "大家好" }], { newBy: "main" });
    expect(out[0]).toMatchObject({ id: "l0001", source: "大家好", decision: { by: "main" }, status: "auto" });
  });
});

describe("新流程的費用估算", () => {
  it("Opus 只判斷有疑問的句子：有對照的比只有一家多，第三家多一點；估算加上 judge 取代整份校對", () => {
    expect(judgeCostFor(0)).toBe(0);
    expect(judgeCost(60, { second: true })).toBeGreaterThan(judgeCost(60, { second: false }));
    expect(judgeCost(60, { second: true, third: true })).toBeGreaterThan(judgeCost(60, { second: true }));
    expect(judgeCost(60, { second: true, third: true, thirdAll: true, listener: true })).toBeGreaterThan(judgeCost(60, { second: true, third: true }));
    // 一小時大約 US$3（實測六成的句子要判斷）加整集通讀約 US$0.6；四個候選時 5 分鐘的判斷實測 US$0.24–0.26
    expect(judgeCost(60, { second: true })).toBeGreaterThan(2);
    expect(judgeCost(60, { second: true })).toBeLessThan(4);
    expect(judgeCost(5, { second: true, third: true, thirdAll: true, listener: true })).toBeGreaterThan(0.2);
    expect(judgeCost(5, { second: true, third: true, thirdAll: true, listener: true })).toBeLessThan(0.36);
    const e = estimate({ minutes: 10, main: { id: "elevenlabs", model: "scribe_v3", label: "ElevenLabs" }, second: { id: "gemini", model: "gemini-transcribe-1", label: "Gemini" }, opus: false, judge: true });
    expect(e.parts.find((p) => p.label === "Claude Opus")!.usd).toBeCloseTo(judgeCost(10, { second: true }), 6);
  });

  it("重聽和全中文版：照實測的用量估", () => {
    expect(listenCost(5, "gpt-6.3-astra")!).toBeGreaterThan(0.3);
    expect(listenCost(5, "gpt-6.3-astra")!).toBeLessThan(0.4);
    expect(listenCost(5, "沒有這個模型")).toBeNull();
    expect(lockedTranslateCost(5, "zh", "claude-opus-5-5")!).toBeGreaterThan(0.06);
    expect(lockedTranslateCost(5, "zh", "claude-opus-5-5")!).toBeLessThan(0.12);
    expect(lockedTranslateCost(5, "bilingual", "claude-opus-5-5")!).toBeGreaterThan(lockedTranslateCost(5, "zh", "claude-opus-5-5")!);
  });
});
