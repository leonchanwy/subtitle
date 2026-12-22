import { describe, expect, it } from "vitest";
import { type Word, getProvider, markLineStarts } from "../lib/transcribe";
import { PRESETS, optionsFromPreset, segmentWords } from "../lib/presets";
import { collapseWords, tidyWords } from "../lib/pipeline/words";
import { buildLines } from "../lib/pipeline/align";
import { expandTranscript } from "../lib/pipeline/run";

/** 照 Whisper 的樣子：一個字接一個字，中間沒有停頓；每行是它自己分的一句 */
function whisper(lines: string[], per = 0.2) {
  const words: { word: string; start: number; end: number }[] = [];
  const segments: { text: string; start: number; end: number }[] = [];
  let t = 0;
  for (const l of lines) {
    const from = t;
    for (const c of l.match(/[A-Za-z0-9]+|[^\sA-Za-z0-9]/g) ?? []) {
      words.push({ word: c, start: t, end: t + per });
      t = Math.round((t + per) * 1000) / 1000;
    }
    segments.push({ text: l, start: from, end: t });
  }
  return { text: lines.join(" "), words, segments };
}
const parse = (lines: string[]) => getProvider("openai").parse(whisper(lines));
const LINES = ["你們中午都吃什麼", "我都帶便當", "真的嗎", "對啊", "外面一餐要二十塊", "太貴了"];
const opt = (id: string) => optionsFromPreset(PRESETS.find((p) => p.id === id)!, LINES.join(""));
const texts = (words: Word[], id: string) => segmentWords(words, opt(id)).map((c) => c.text);

describe("Whisper 自己分的句子（只有 OpenAI 的 key 時，斷句靠它）", () => {
  it("逐字結果標出每句從哪個字開始", () => {
    const r = parse(LINES);
    expect(r.words.filter((w) => w.lineStart).map((w) => w.text)).toEqual(["我", "真", "對", "外", "太"]);
  });

  it("句尾的字是 0 秒、和下一句第一個字同時：標在下一句的第一個字，不標在句尾", () => {
    const words = [
      { text: "準", start: 0, end: 0.4 },
      { text: "備", start: 0.4, end: 0.4 },
      { text: "三", start: 0.4, end: 0.8 },
      { text: "二", start: 0.8, end: 1 },
    ];
    const m = markLineStarts(words, [{ text: "準備", start: 0, end: 0.4 }, { text: "三二", start: 0.4, end: 1 }]);
    expect(m.map((w) => !!w.lineStart)).toEqual([false, false, true, false]);
  });

  it("一個字被少算、多算時，下一句還是對得回來", () => {
    const r = whisper(["我們先來看這個", "好的", "開始"]);
    r.segments[0].text = "我們先來看這個啊啊"; // 句子比逐字多兩個字
    const m = getProvider("openai").parse(r);
    expect(m.words.filter((w) => w.lineStart).map((w) => w.text)).toEqual(["好", "開"]);
  });

  it("CCY：照它分的句子切，不再黏成一長句；沒有標的話會黏在一起", () => {
    const r = parse(LINES);
    expect(texts(r.words, "short-show")).toEqual(LINES);
    const bare = r.words.map(({ lineStart: _, ...w }) => w);
    expect(texts(bare, "short-show")).not.toEqual(LINES);
  });

  it("它分的一句超過每行上限：照樣再切開", () => {
    const long = "我們今天要去一個很遠很遠的地方然後在那邊吃一頓很貴的晚餐";
    const out = texts(parse([long, "好啊", "走吧", "出發"]).words, "short-show");
    expect(out.length).toBeGreaterThan(4);
    expect(out.every((t) => t.length <= opt("short-show").maxChars)).toBe(true);
    expect(out.join("").replace(/\s/g, "")).toBe(`${long}好啊走吧出發`);
  });

  it("一般長影片一行比較長：只當參考，短句可以併成一行，也不會從一句話的中間斷", () => {
    const out = texts(parse(LINES).words, "long");
    expect(out.length).toBeLessThan(LINES.length);
    // 每個斷點都落在它分的句子之間
    const ends = new Set(LINES.map((_, i) => LINES.slice(0, i + 1).join("").length));
    let n = 0;
    for (const t of out) expect(ends.has((n += t.replace(/\s/g, "").length))).toBe(true);
  });

  it("名字剛好被分在兩句：不從名字中間切", () => {
    const r = parse(["今天來賓是陳小", "明他來了"]);
    const out = segmentWords(r.words, opt("short-show"), ["陳小明"]).map((c) => c.text);
    expect(out.some((t) => t.includes("陳小明"))).toBe(true);
  });

  it("拆字、收重複的字之後，標記還在對的字上", () => {
    const words: Word[] = [
      { text: "好的", start: 0, end: 0.4 },
      { text: "對對", start: 0.4, end: 0.8, lineStart: true },
      { text: "走", start: 0.8, end: 1 },
    ];
    expect(tidyWords(words).map((w) => [w.text, !!w.lineStart])).toEqual([["好", false], ["的", false], ["對", true], ["對", false], ["走", false]]);
    const once = collapseWords(tidyWords(words));
    expect(once.map((w) => [w.text, !!w.lineStart, w.start])).toEqual([["好", false, 0], ["的", false, 0.2], ["對", true, 0.4], ["走", false, 0.8]]);
  });

  it("流程的句子（buildLines）也照它切", () => {
    const r = parse(LINES);
    const lines = buildLines({ source: "main", provider: "openai", model: "whisper-1", words: r.words, segments: r.segments, text: r.text }, { segment: opt("short-show") });
    expect(lines.map((l) => l.source)).toEqual(LINES);
  });

  it("結果檔讀回來，標記還在；舊的結果檔沒有標記就照舊", () => {
    const words = [["好", 0, 0.2], ["走", 0.2, 0.4]];
    expect(expandTranscript({ text: "好走", words, lineStarts: [1] })!.words.map((w) => !!w.lineStart)).toEqual([false, true]);
    expect(expandTranscript({ text: "好走", words })!.words.some((w) => w.lineStart)).toBe(false);
  });
});
