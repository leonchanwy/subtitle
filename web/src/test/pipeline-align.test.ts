import { describe, expect, it } from "vitest";
import { attachClip, attachTranscript, buildLines, candidateOf, distributeClipText, linesInClip } from "../lib/pipeline/align";
import type { SourceTranscript, TimedWord } from "../lib/pipeline/types";
import { getPreset, optionsFromPreset } from "../lib/presets";
import { simpleToTraditional } from "../lib/pipeline/normalize";

const seg = optionsFromPreset(getPreset("ccy-long"));

/** 把一串字平均排在 start 到 end 之間 */
function words(text: string, start: number, end: number, speaker?: string): TimedWord[] {
  const toks = text.match(/[A-Za-z0-9']+|\S/g) ?? [];
  const per = (end - start) / toks.length;
  return toks.map((t, i) => ({ text: t, start: start + i * per, end: start + (i + 1) * per, ...(speaker ? { speaker } : {}) }));
}

const main = (w: TimedWord[]): SourceTranscript => ({ source: "main", provider: "elevenlabs", model: "scribe_v3", words: w, segments: [], text: "" });

describe("用主稿斷句產生每句一筆", () => {
  it("照停頓斷句，主稿放進候選，原文等於主稿", () => {
    const lines = buildLines(main([...words("今天天氣很好", 0, 1.5), ...words("我們去公園散步", 2.5, 4)]), { segment: seg });
    expect(lines.map((l) => l.source)).toEqual(["今天天氣很好", "我們去公園散步"]);
    expect(lines.map((l) => l.id)).toEqual(["l0001", "l0002"]);
    expect(lines[0].candidates).toEqual([{ source: "main", provider: "elevenlabs", model: "scribe_v3", text: "今天天氣很好", timing: "word" }]);
    expect(lines[0].lang).toBe("zh");
    expect(lines[0].status).toBe("auto");
  });

  it("句子中間換人說話：兩邊都夠長就切開", () => {
    const w = [...words("你明天要去哪裡", 0, 1.4, "S1"), ...words("我要回老家", 1.45, 2.4, "S2")];
    const lines = buildLines(main(w), { segment: seg });
    expect(lines.map((l) => [l.source, l.speaker])).toEqual([
      ["你明天要去哪裡", "S1"],
      ["我要回老家", "S2"],
    ]);
    expect(lines.every((l) => !l.flags.includes("speaker-change"))).toBe(true);
  });

  it("自我介紹的英文名字後面換人講馬來文：在換人的地方切開，不把兩個人黏成一句", () => {
    const w = [...words("大家好我是", 0, 1.0, "S1"), { text: "Amira", start: 1.0, end: 1.4, speaker: "S1" }, { text: "kau", start: 2.1, end: 2.3, speaker: "S2" }, { text: "nak", start: 2.3, end: 2.5, speaker: "S2" }, { text: "makan", start: 2.5, end: 2.8, speaker: "S2" }, { text: "apa", start: 2.8, end: 3.1, speaker: "S2" }];
    const lines = buildLines(main(w), { segment: seg });
    expect(lines.map((l) => l.speaker)).toEqual(["S1", "S2"]);
    expect(lines[0].source).toContain("Amira");
    expect(lines[1].source.startsWith("kau")).toBe(true);
  });
  it("換人的地方只有一個字又很短：不硬切，加 speaker-change 旗標", () => {
    const w = [...words("我覺得這樣不錯", 0, 1.2, "S1"), { text: "對", start: 1.22, end: 1.4, speaker: "S2" }];
    const lines = buildLines(main(w), { segment: seg });
    expect(lines).toHaveLength(1);
    expect(lines[0].flags).toContain("speaker-change");
    expect(lines[0].speaker).toBe("S1");
  });

  it("沒有逐字時間時用片段時間", () => {
    const t: SourceTranscript = { source: "main", provider: "x", model: "y", words: [], segments: [{ text: "大家好", start: 0, end: 1 }], text: "大家好" };
    const lines = buildLines(t, { segment: seg });
    expect(lines[0].candidates[0].timing).toBe("segment");
  });
});

describe("把第二家按時間放進每句", () => {
  const lines = buildLines(main([...words("今天天氣很好", 0, 1.5), ...words("我們去公園散步", 2.5, 4)]), { segment: seg });

  it("有逐字時間：按字的時間分，不按文字", () => {
    const second: SourceTranscript = { source: "second", provider: "gemini", model: "gemini-transcribe-1", words: [...words("今天天气很好", 0.05, 1.5), ...words("kita pergi taman", 2.6, 4)], segments: [], text: "" };
    const out = attachTranscript(lines, second);
    expect(candidateOf(out[0], "second")?.text).toBe("今天天气很好");
    expect(candidateOf(out[1], "second")?.text).toBe("kita pergi taman");
    expect(candidateOf(out[1], "second")?.timing).toBe("word");
  });

  it("某句這家沒聽到：候選是空字串", () => {
    const second: SourceTranscript = { source: "second", provider: "g", model: "m", words: words("今天天氣很好", 0, 1.5), segments: [], text: "" };
    const out = attachTranscript(lines, second);
    expect(candidateOf(out[1], "second")?.text).toBe("");
  });

  it("只有整段文字：用文字比對分到句子", () => {
    const second: SourceTranscript = { source: "second", provider: "g", model: "m", words: [], segments: [], text: "今天天气真好我们去公园散步" };
    const out = attachTranscript(lines, second, { toTraditional: simpleToTraditional });
    expect(candidateOf(out[0], "second")?.text).toBe("今天天气真好");
    expect(candidateOf(out[1], "second")?.text).toBe("我们去公园散步");
    expect(candidateOf(out[0], "second")?.timing).toBe("text-match");
  });
});

describe("第三家只聽一小段", () => {
  const lines = buildLines(main([...words("你叫什麼名字", 10, 11.2), ...words("我叫阿花", 12, 13), ...words("很高興認識你", 14, 15.2)]), { segment: seg });

  it("片段涵蓋的句子", () => {
    expect(linesInClip(lines, { start: 11.5, end: 13.5 })).toEqual([1]);
    expect(linesInClip(lines, { start: 9, end: 16 })).toEqual([0, 1, 2]);
  });

  it("只有文字：文字比對分回片段裡的句子，片段外的不動", () => {
    const out = attachClip(lines, { source: "third", provider: "openai", model: "gpt-transcribe" }, { start: 11.5, end: 15.5, text: "我叫阿華，很高興認識你" });
    expect(candidateOf(out[0], "third")).toBeUndefined();
    expect(candidateOf(out[1], "third")?.text).toBe("我叫阿華，");
    expect(candidateOf(out[2], "third")?.text).toBe("很高興認識你");
  });

  it("文字對不起來（一家寫馬來文）：照時間比例分", () => {
    const r = distributeClipText(["我叫阿花", "很高興認識你"], [{ start: 0, end: 1 }, { start: 1, end: 3 }], "nama saya Ahua gembira jumpa kamu");
    expect(r.timing).toBe("proportional");
    expect(r.texts).toEqual(["nama saya", "Ahua gembira jumpa kamu"]);
  });

  it("片段有逐字時間：照時間分", () => {
    const out = attachClip(lines, { source: "third", provider: "o", model: "m" }, { start: 11.5, end: 13.5, text: "", words: words("我叫阿華", 12, 13) });
    expect(candidateOf(out[1], "third")).toMatchObject({ text: "我叫阿華", timing: "word" });
  });
});
