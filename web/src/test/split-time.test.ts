// 切開一句字幕：切在那個字真正開口的那一刻，對不回去才照字數比例。
import { describe, expect, it } from "vitest";
import { splitPlace, splitSpoken } from "../lib/splitTime";

/** 一個字 0.2 秒，gap 是那個字前面停多久 */
const say = (text: string, at = 0, gaps: Record<number, number> = {}) => {
  let t = at;
  return [...text].map((ch, i) => {
    t += gaps[i] ?? 0;
    const w = { text: ch, start: t, end: t + 0.2 };
    t += 0.2;
    return w;
  });
};
const mid = (r: ReturnType<typeof splitSpoken>) => r![0].end;

describe("切在真正開口的時間", () => {
  // 「我跟你說」講完停一秒半才講「真的很好吃」
  const words = say("我跟你說真的很好吃", 10, { 4: 1.5 });
  const c = { start: 10, end: words[8].end, text: "我跟你說真的很好吃" };

  it("中間停過：切在停完再開口的那一刻，不是照字數", () => {
    const r = splitSpoken(c, 4, words)!;
    expect(r.map((x) => x.text)).toEqual(["我跟你說", "真的很好吃"]);
    expect(mid(r)).toBeCloseTo(12.3, 3);
    expect(r[1].start).toBe(r[0].end);
    expect(mid(splitSpoken(c, 4))).toBeCloseTo(11.467, 2); // 沒有每個字的時間：和以前一樣照比例
  });
  it("字改過一兩個，還是找得到", () => {
    expect(mid(splitSpoken({ ...c, text: "我跟妳講真得很好吃" }, 4, words))).toBeCloseTo(12.3, 1);
  });
  it("剛好改掉分界後面的第一個字：用旁邊的字推", () => {
    const t = mid(splitSpoken({ ...c, text: "我跟你說珍的很好吃" }, 4, words));
    expect(t).toBeGreaterThan(10.8);
    expect(t).toBeLessThan(12.6);
  });
  it("分界後面是數字、改過的字：左邊最後一個字對得上，就切在它後面那一格", () => {
    const w = say("一個月給他三千塊", 10, { 5: 2 });
    const n = { start: 10, end: w[7].end, text: "一個月給他3000塊" };
    expect(mid(splitSpoken(n, 5, w))).toBeCloseTo(13, 3);
  });
  it("整句改寫過、翻譯過：對不回去就照比例，不要亂猜", () => {
    const zh = { ...c, text: "這家店的味道不錯喔" };
    expect(mid(splitSpoken(zh, 4, words))).toBe(mid(splitSpoken(zh, 4)));
  });
  it("前一句最後有一樣的字，不會切到前一句去", () => {
    const all = [...say("好吃", 9.4), ...words];
    expect(mid(splitSpoken({ ...c, text: "我跟你說真的很好吃" }, 7, all))).toBeCloseTo(words[7].start, 3);
  });
  it("附近有切鏡就切在切鏡上；切完有一半太短就不要", () => {
    expect(mid(splitSpoken(c, 4, words, [12.0, 5]))).toBe(12);
    expect(mid(splitSpoken(c, 4, words, [13.2]))).toBeCloseTo(12.3, 3);
    const short = { start: 10, end: 11, text: "我跟你說" };
    expect(mid(splitSpoken(short, 2, words, [10.2]))).toBeCloseTo(10.4, 3);
  });
  it("英文一個詞裡面也切得到", () => {
    const en = [{ text: "hello ", start: 0, end: 0.5 }, { text: "world ", start: 1.5, end: 2 }];
    expect(mid(splitSpoken({ start: 0, end: 2, text: "hello world" }, 6, en))).toBeCloseTo(1.5, 3);
  });
  it("頭尾、空的切不了", () => {
    expect(splitSpoken(c, 0, words)).toBeNull();
    expect(splitSpoken(c, 9, words)).toBeNull();
  });
});

describe("在播放的這一刻切", () => {
  const words = say("我跟你說真的很好吃", 10, { 4: 1.5 });
  const c = { start: 10, end: words[8].end, text: "我跟你說，真的很好吃" };
  it("停著沒講話的時候按：從下一個要講的字分", () => {
    expect(splitPlace(c, 11.5, words)).toBe(5);
    expect(splitPlace(c, words[7].start, words)).toBe(8);
  });
  it("停頓後面那個字改過：不會把一個詞切成兩半", () => {
    const w = say("我們去泥本玩吧", 10, { 3: 1 });
    expect(splitPlace({ start: 10, end: w[6].end, text: "我們去日本玩吧" }, 11, w)).toBe(3);
  });
  it("還沒開口、講完了、沒有每個字的時間：交給原本的比例", () => {
    expect(splitPlace(c, 9.9, words)).toBeNull();
    expect(splitPlace(c, 20, words)).toBeNull();
    expect(splitPlace(c, 11, [])).toBeNull();
  });
});
