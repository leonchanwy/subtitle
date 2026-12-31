// 一句字幕中間有空行（手動改的時候多按一次 Enter、AI 回來的字夾空行）：每一種下載的 SRT 都不能有，不然讀到空行就斷，後面的字不見。句子都是編的。
import { describe, expect, it } from "vitest";
import { buildSrt } from "../lib/corrector";
import { correctedSrt } from "../lib/history";
import { linesToSrt } from "../lib/pipeline/lock";
import type { LineRecord } from "../lib/pipeline/types";
import { formatSrt, formatSrtRows } from "../lib/srt";
import { cuesToSrt } from "../lib/transcribe";
import { srtToTtml } from "../lib/ttml";

const text = "第一行\n\n第二行";
const time = { start: "00:00:00,000", end: "00:00:01,000" };
const subs = [{ id: "1", timestamp: `${time.start} --> ${time.end}`, text: "x" }];
const trans = [{ original: "x", 馬來語: text }];
const line = (ms: string) => ({ id: "l1", start: 0, end: 1, source: text, lang: "zh", candidates: [], flags: [], status: "reviewed", locked: true, zh: { text }, ms: { text: ms } }) as unknown as LineRecord;

describe("字幕中間的空行不寫進 SRT", () => {
  it.each([
    ["錯字修正下載", buildSrt([{ ...time, content: text }])],
    ["錯字修正存進紀錄", correctedSrt([{ index: "1", ...time, original: "x", content: "x" }], { "1": text })],
    ["影音轉字幕", cuesToSrt([{ start: 0, end: 1, text }])],
    ["翻譯，自己排每一行", formatSrtRows(subs, trans, ["馬來語"])],
    ["翻譯，深藍字", formatSrtRows(subs, trans, ["馬來語"], "#32347CFF")],
    ["翻譯，單語", formatSrt(subs, trans, "single", "馬來語")],
    ["原話版", linesToSrt([line("b")], "source")],
  ])("%s", (_, srt) => {
    // 只有一句：扣掉最後面的，中間不能有空行，兩行字都還在
    expect(srt.trim()).not.toMatch(/\n\s*\n/);
    expect(srt).toContain("第一行");
    expect(srt).toContain("第二行");
    // 照空行分句的讀法（字幕大小那一頁）也拿得到第二行
    expect(srtToTtml(srt, 40, 30)).toContain("第二行");
  });
  it("沒有空行的一個字都不動", () => {
    expect(buildSrt([{ ...time, content: "上面 \n 下面" }])).toBe("1\n00:00:00,000 --> 00:00:01,000\n上面 \n 下面\n");
    expect(linesToSrt([line("bawah")], "bilingual").split("\n").slice(2, 5)).toEqual(["第一行", "第二行", "bawah"]);
  });
});
