import { describe, expect, it } from "vitest";
import { settle } from "../lib/pipeline/settle";

const say = (text: string, at: number, gap = 0.2) => [...text].map((c, i) => ({ text: c, start: at + i * gap, end: at + i * gap + gap }));
const cut = (words: { text: string; start: number }[], at: number) => [words.filter((w) => w.start < at), words.filter((w) => w.start >= at)].map((x) => x.map((w) => w.text).join("").trim());

describe("一整段的字對到每一句", () => {
  it("中間停了八秒：字不會跑到隔壁句；聽不一樣的夾在一樣的中間", () => {
    const main = [...say("今天我們去爺市吃飯", 0), ...say("什麼都很好吃", 10)];
    const w = settle([{ start: 0, end: 12, text: "今天我们去夜市吃饭什么都很好吃" }], main, (s) => s.replace(/们/g, "們").replace(/饭/g, "飯").replace(/么/g, "麼").replace(/什/g, "什"));
    expect(cut(w, 9)).toEqual(["今天我们去夜市吃饭", "什么都很好吃"]);
    expect(w.map((x) => x.start)).toEqual([...w.map((x) => x.start)].sort((a, b) => a - b));
  });
  it("一段四十幾秒、話都擠在前面：字照主稿真的講的時間，不會整串往後推", () => {
    const first = "然後多少錢啊如果我認識的話我看他送我什麼";
    const main = [...say(first, 0, 0.2), ...say("我就送回一樣的東西", 40, 0.2)];
    const w = settle([{ start: 0, end: 44, text: first + "我就送回一樣的東西" }], main);
    expect(w.filter((x) => x.start < 5).map((x) => x.text).join("")).toBe(first);
    expect(w.filter((x) => x.start >= 39.9).map((x) => x.text).join("")).toBe("我就送回一樣的東西");
  });
  it("字的順序不會倒：句尾對到的時間比這一段還晚、兩段互相伸進對方，也照講的順序", () => {
    const main = say("今天我們去吃好吃的東西啦", 0, 0.18);
    const one = settle([{ start: 0, end: 1.9, text: "今天我們去吃好吃的東西那個" }], main);
    expect([...one].sort((a, b) => a.start - b.start).map((x) => x.text).join("")).toBe("今天我們去吃好吃的東西那個");
    const two = settle([{ start: 0, end: 1, text: "今天我們去吃好吃" }, { start: 1, end: 2.2, text: "吃的東西啦" }], main);
    expect(two.every((w, i) => !i || w.start >= two[i - 1].start)).toBe(true);
  });
  it("一千、一萬的逗號不拆", () => {
    expect(settle([{ start: 0, end: 3, text: "花了RM10,000買1,2" }], []).map((x) => x.text)).toEqual(["花", "了", " RM10,000", "買", " 1,", " 2"]);
  });
  it("英文一個詞算一個；主稿那段沒有字就平均分；空的不出錯", () => {
    const w = settle([{ start: 100, end: 104, text: "OK, chill bar 還是" }], []);
    expect(w.map((x) => x.text)).toEqual([" OK,", " chill", " bar", "還", "是"]);
    expect(w[0].start).toBeGreaterThanOrEqual(100);
    expect(w[4].start).toBeLessThan(104);
    expect(settle([{ start: 0, end: 1, text: " " }], [])).toEqual([]);
  });
});
