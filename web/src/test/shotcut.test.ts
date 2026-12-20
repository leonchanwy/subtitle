import { describe, expect, it } from "vitest";
import { breakpoints, pickCuts, searchRanges, snapToCuts } from "../lib/shotcut";

describe("找斷點和搜尋範圍", () => {
  it("相接的兩句共用斷點；前後範圍重疊就合併", () => {
    const cues = [
      { start: 1, end: 2, text: "a" },
      { start: 2, end: 3, text: "b" },
      { start: 20, end: 21, text: "c" },
    ];
    expect(breakpoints(cues)).toEqual([1, 2, 3, 20, 21]);
    expect(searchRanges(breakpoints(cues), 3, 22)).toEqual([
      { start: 0, end: 6 },
      { start: 17, end: 22 },
    ]);
  });
});

describe("pickCuts", () => {
  const frames = (n: number, base = 0.02) => Array.from({ length: n }, (_, i) => ({ t: i / 30, score: base + (i % 3) * 0.005 }));
  it("分數突然很高的那一格是切鏡頭", () => {
    const s = frames(90);
    s[45].score = 0.6;
    expect(pickCuts(s)).toEqual([s[45].t]);
  });
  it("一直在動的畫面（分數都偏高）不算切鏡頭", () => {
    const s = frames(90, 0.2);
    s[45].score = 0.3;
    expect(pickCuts(s)).toEqual([]);
  });
  it("太近的兩個切換只算一個", () => {
    const s = frames(90);
    s[30].score = 0.6;
    s[33].score = 0.5;
    expect(pickCuts(s)).toEqual([s[30].t]);
  });
});

describe("snapToCuts", () => {
  const cues = [
    { start: 0, end: 1.2, text: "a" },
    { start: 1.2, end: 2.4, text: "b" },
    { start: 3, end: 4, text: "c" },
  ];
  it("相接的斷點一起移；有空檔的開始、結束各自移", () => {
    const { cues: out, moved } = snapToCuts(cues, [1.5, 2.9, 4.2], { maxMove: 0.4, minDuration: 0.3 });
    expect(out.map((c) => [c.start, c.end])).toEqual([
      [0, 1.5],
      [1.5, 2.4],
      [2.9, 4.2],
    ]);
    expect(moved).toBe(3);
  });
  it("超過最多移動的距離不移", () => {
    expect(snapToCuts(cues, [1.85], { maxMove: 0.5, minDuration: 0.3 }).moved).toBe(0);
  });
  it("不會讓字幕太短或重疊", () => {
    // 2.2 不能當第一、二句的斷點（第二句會剩 0.2 秒），但可以當第二句的結束和第三句的開始
    const { cues: o, moved } = snapToCuts(cues, [2.2], { maxMove: 1, minDuration: 0.3 });
    expect(moved).toBe(2);
    expect(o[0].end).toBe(1.2);
    const r = snapToCuts([{ start: 0, end: 1, text: "a" }, { start: 1, end: 1.4, text: "b" }], [1.25], { maxMove: 0.5, minDuration: 0.3 });
    expect(r.moved).toBe(0);
    const g = snapToCuts([{ start: 0, end: 1, text: "a" }, { start: 1.1, end: 2, text: "b" }], [0.95], { maxMove: 0.5, minDuration: 0.3 });
    // 不會重疊
    expect(g.cues[1].start).toBeGreaterThanOrEqual(g.cues[0].end);
  });
});
