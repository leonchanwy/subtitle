import { describe, expect, it } from "vitest";
import { cjkNumber, compareTokens, normalizeForCompare, normalizeTokens, simpleToTraditional, tokenDiff } from "../lib/pipeline/normalize";

const o = { toTraditional: simpleToTraditional };

describe("比對用的統一", () => {
  it("繁簡、全形半形、大小寫、標點和空白統一後一樣", () => {
    expect(normalizeForCompare("我们去吃饭吧，ＯＫ？", o)).toBe(normalizeForCompare("我們去吃饭吧 ok", o));
    expect(normalizeForCompare("Hello,  World!")).toBe("hello world");
  });

  it("中文數字轉成阿拉伯數字", () => {
    expect(cjkNumber("十五")).toBe("15");
    expect(cjkNumber("二十")).toBe("20");
    expect(cjkNumber("一百零五")).toBe("105");
    expect(cjkNumber("兩千")).toBe("2000");
    expect(cjkNumber("三萬五千")).toBe("35000");
    expect(cjkNumber("三點五")).toBe("3.5");
    expect(cjkNumber("二零二六")).toBe("2026");
    expect(normalizeForCompare("我等了二十分鐘")).toBe(normalizeForCompare("我等了20分鐘"));
  });

  it("金額寫法統一成 rm 加數字", () => {
    const want = normalizeForCompare("一杯 RM8");
    expect(normalizeForCompare("一杯 RM 8")).toBe(want);
    expect(normalizeForCompare("一杯八令吉")).toBe(want);
    expect(normalizeForCompare("一杯 8 ringgit")).toBe(want);
    expect(normalizeForCompare("一杯八塊錢")).toBe(want);
  });

  it("百分比統一", () => {
    expect(normalizeForCompare("百分之五十")).toBe(normalizeForCompare("50%"));
    expect(normalizeForCompare("50 peratus")).toBe(normalizeForCompare("50 percent"));
  });

  it("拿掉語氣字，但保留「對」", () => {
    expect(normalizeTokens("嗯 對啊 好")).toEqual(["對", "好"]);
    expect(normalizeTokens("嗯好", { dropFillers: false })).toEqual(["嗯", "好"]);
  });

  it("用字表和名詞表先換成同一種寫法", () => {
    const r = { replacements: [["什麽", "什麼"], ["Diana", "Dayana"]] as [string, string][] };
    expect(normalizeForCompare("你說什麽", r)).toBe(normalizeForCompare("你說什麼", r));
    expect(normalizeForCompare("Diana 來了", r)).toBe(normalizeForCompare("Dayana 來了", r));
  });

  it("他、她、它讀音一樣，聽寫寫哪個都不算分歧", () => {
    expect(normalizeForCompare("她說它很好吃")).toBe(normalizeForCompare("他說他很好吃"));
    expect(normalizeForCompare("妳好")).toBe(normalizeForCompare("你好"));
    expect(normalizeForCompare("他們")).not.toBe(normalizeForCompare("我們"));
  });

  it("比對單位：中文一字一個，英文單字和數字各一個", () => {
    expect(compareTokens("搭lrt去3.5公里")).toEqual(["搭", "lrt", "去", "3.5", "公", "里"]);
    expect(compareTokens("jom makan, kawan")).toEqual(["jom", "makan", "kawan"]);
  });

  it("差異比例", () => {
    expect(tokenDiff(["a", "b"], ["a", "b"])).toBe(0);
    expect(tokenDiff(["a", "b"], ["a", "c"])).toBe(0.5);
    expect(tokenDiff([], [])).toBe(0);
  });
});
