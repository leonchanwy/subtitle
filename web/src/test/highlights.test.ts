import { describe, expect, it } from "vitest";
import { findHighlights, highlightCount, highlighterFor, highlightsInput, highlightsPrompt, highlightsText, linesIn, parseHighlights, timecode } from "../lib/pipeline/highlights";

/** 每句 3 秒的假字幕 */
const cues = Array.from({ length: 200 }, (_, i) => ({ start: i * 3, end: i * 3 + 3, text: `第${i}句` }));
const reply = (clips: unknown) => JSON.stringify({ clips });

describe("從長片挑短片", () => {
  it("幾段看片長：平均兩分半鐘一段，最少 4 段、最多 24 段", () => {
    expect([60, 600, 1500, 9000].map(highlightCount)).toEqual([4, 4, 10, 24]);
    expect(highlightsPrompt(10, true)).toContain("給 10 段");
    expect(highlightsPrompt(10, true)).toContain("種族");
    expect(highlightsPrompt(10, false)).not.toContain("種族");
  });

  it("送出去的字幕：一行一句，每五句寫一次時間；雙語句子不會斷成兩行", () => {
    const s = highlightsInput([...cues.slice(0, 5), { start: 15, end: 18, text: "中文\nMelayu" }]).split("\n");
    expect(s[0]).toBe("0|0:00|第0句");
    expect(s[1]).toBe("1|第1句");
    expect(s[5]).toBe("5|0:15|中文 Melayu");
    expect(s).toHaveLength(6);
  });

  it("照編號換成時間；編號不存在、頭尾顛倒、太短、太長、沒標題的丟掉", () => {
    const r = parseHighlights(
      reply([
        { from: 10, to: 19, title: " 他爸爸  不准他嫁 ", why: "家庭衝突" },
        { from: 500, to: 510, title: "編號不存在" },
        { from: 40, to: 30, title: "頭尾顛倒" },
        { from: 50, to: 51, title: "只有六秒" },
        { from: 60, to: 150, title: "四分半鐘" },
        { from: 160, to: 170, title: "" },
        null,
        { from: "180", to: "189", title: "編號是文字也可以" },
      ]),
      cues,
    );
    expect(r).toEqual([
      { start: 30, end: 60, title: "他爸爸 不准他嫁", why: "家庭衝突" },
      { start: 540, end: 570, title: "編號是文字也可以", why: "" },
    ]);
  });

  it("和前面的重疊太多就不要（前面的比較有把握）；只碰到一點邊的留著", () => {
    const r = parseHighlights(reply([{ from: 10, to: 19, title: "甲" }, { from: 12, to: 21, title: "乙" }, { from: 19, to: 30, title: "丙" }]), cues);
    expect(r.map((x) => x.title)).toEqual(["甲", "丙"]);
  });

  it("模型亂回：說清楚，不當作沒有片段", async () => {
    for (const text of ["", "不好意思", "{}", reply([]), '{"clips":[{"from":']) {
      expect(parseHighlights(text, cues)).toEqual([]);
      await expect(findHighlights(cues, { ask: async () => ({ text }), sleep: async () => {} })).rejects.toThrow("請再按一次");
    }
    expect(parseHighlights("```json\n" + reply([{ from: 0, to: 9, title: "包在程式碼框裡" }]) + "\n```", cues)).toHaveLength(1);
  });

  it("空白的句子不送，編號照送出去的算", async () => {
    let sent = "";
    const r = await findHighlights([{ start: 0, end: 3, text: "  " }, ...cues.map((c) => ({ ...c, start: c.start + 3, end: c.end + 3 }))], {
      ask: async ({ user }) => {
        sent = user;
        return { text: reply([{ from: 0, to: 9, title: "開頭" }]) };
      },
    });
    expect(sent.split("\n")[0]).toBe("0|0:03|第0句");
    expect(r[0]).toMatchObject({ start: 3, end: 33 });
    expect(await findHighlights([], { ask: async () => ({ text: "" }) })).toEqual([]);
  });

  it("時間碼貼得進 Premiere：開頭往前取整秒、結尾往後取，不切到字；字幕從同一個整秒算起", () => {
    expect([0, 79.34, 3725.99, 59.9999].map(timecode)).toEqual(["00:00:00:00", "00:01:19:00", "01:02:05:00", "00:01:00:00"]);
    expect(highlightsText([{ start: 79.34, end: 114.2, title: "甲", why: "" }])).toBe("00:01:19:00 – 00:01:55:00（35 秒）甲");
    const [first] = linesIn([{ start: 79.34, end: 81 }], { start: 79.34, end: 114.2 });
    expect(first.start).toBeCloseTo(0.34, 3);
    expect(first.end).toBeCloseTo(2, 3);
  });

  it("拿這一段的字幕：時間從 0 開始；大半在外面的不要", () => {
    const lines = [{ start: 28, end: 31.5, t: "大半在前面" }, { start: 31, end: 33, t: "甲" }, { start: 33, end: 40, t: "乙" }, { start: 39, end: 44, t: "大半在後面" }];
    expect(linesIn(lines, { start: 31, end: 40 })).toEqual([{ start: 0, end: 2, t: "甲" }, { start: 2, end: 9, t: "乙" }]);
  });

  it("挑完之後字幕貼齊鏡頭、頭尾差零點幾秒：頭一句和最後一句還在", () => {
    const moved = [{ start: 30.6, end: 33, t: "頭" }, { start: 33, end: 37, t: "中" }, { start: 37, end: 40.4, t: "尾" }];
    expect(linesIn(moved, { start: 31, end: 40 })).toEqual([{ start: 0, end: 2, t: "頭" }, { start: 2, end: 6, t: "中" }, { start: 6, end: 9, t: "尾" }]);
  });

  it("清單照時間排；沒有 key 就不能挑", () => {
    expect(highlightsText([{ start: 90, end: 135, title: "後面的", why: "好笑" }, { start: 5, end: 30, title: "前面的", why: "" }])).toBe("00:00:05:00 – 00:00:30:00（25 秒）前面的\n00:01:30:00 – 00:02:15:00（45 秒）後面的｜好笑");
    expect(highlighterFor({})).toBeNull();
    expect(highlighterFor({ google: "g", openai: "o" })!.model).toMatch(/^gpt/);
    // 25 分鐘一集約兩分美金
    const ep = Array.from({ length: 800 }, (_, i) => ({ start: i * 1.9, end: i * 1.9 + 1.9, text: "字" }));
    expect(highlighterFor({ openai: "o" })!.estimate(ep)).toBeGreaterThan(0.01);
    expect(highlighterFor({ openai: "o" })!.estimate(ep)).toBeLessThan(0.04);
  });
});
