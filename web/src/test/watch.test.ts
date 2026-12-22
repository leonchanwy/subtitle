// 「看一遍」的判斷：哪幾句要停、播到哪裡停、現在在哪一句。句子都是編的。
import { describe, expect, it } from "vitest";
import type { Issue } from "../lib/checks";
import type { ProofCue } from "../lib/proofread";
import { lineAt, moveOk, nextSpeed, stopCrossed, stopKey, stopsFor } from "../lib/watch";

const c = (start: number, end: number, text: string, o: Partial<ProofCue> = {}): ProofCue => ({ start, end, text, ...o });
const unsure = (reason = "兩家聽到的不同"): ProofCue["review"] => ({ status: "unsure", suggestion: "", original: "吃飯回家", alt: "", reason });
const cues = [c(1, 2, "今天去海邊"), c(2, 3, "吃飯回去", { review: unsure() }), c(3, 4, "對"), c(5, 6, "風很大", { langUnsure: true, lang: "ms" })];

describe("哪幾句要停", () => {
  it("沒把握的要停，說出原因", () => {
    expect([...stopsFor(cues, [])]).toEqual([
      [1, "兩家聽到的不同"],
      [3, "分不出這句講的是哪種語言"],
    ]);
    // 字幕就是照原話寫：是哪種語言沒差，不用停下來問；真的沒把握的照樣停
    expect([...stopsFor(cues, [], new Set(), false).keys()]).toEqual([1]);
  });
  it("檢查找到的：片頭和正片不一樣、太長要停；停留太短、只有語助詞不停", () => {
    const issues: Issue[] = [
      { i: 0, kind: "intro", msg: "正片寫成「今天去海灘」" },
      { i: 0, kind: "zhLong", msg: "15 字，最多 14 字" },
      { i: 2, kind: "filler", msg: "只有語助詞" },
      { i: 2, kind: "short", msg: "只停 0.3 秒" },
    ];
    expect(stopsFor(cues, issues).get(0)).toBe("正片寫成「今天去海灘」；15 字，最多 14 字");
    expect(stopsFor(cues, issues).has(2)).toBe(false);
  });
  it("說過沒問題的不再停；改了字就重新算。AI 沒把握的要真的確認過才不停", () => {
    const issues: Issue[] = [{ i: 0, kind: "zhLong", msg: "太長" }];
    const done = new Set([stopKey(cues[0]), stopKey(cues[1])]);
    expect([...stopsFor(cues, issues, done).keys()]).toEqual([1, 3]);
    const edited = [{ ...cues[0], text: "今天我們一起去海邊" }, ...cues.slice(1)];
    expect(stopsFor(edited, issues, done).has(0)).toBe(true);
  });
});

describe("說過沒問題的記號", () => {
  it("貼齊鏡頭只移時間：記號跟著搬，復原也認得；改了字的要重新看", () => {
    const after = [{ ...cues[0], start: 1.2 }, { ...cues[1], start: 2.3, text: "改過的" }, ...cues.slice(2)];
    const ok = moveOk(new Set([stopKey(cues[0]), stopKey(cues[1])]), cues, after);
    expect(ok.has(stopKey(after[0]))).toBe(true);
    expect(ok.has(stopKey(cues[0]))).toBe(true);
    expect(ok.has(stopKey(after[1]))).toBe(false);
    const same = new Set([stopKey(cues[0])]);
    expect(moveOk(same, cues, cues)).toBe(same);
    expect(moveOk(same, cues, cues.slice(1))).toBe(same);
  });
});

describe("播到哪裡停", () => {
  const stops = new Set([1, 3]);
  it("經過那句的結尾才停，不多停也不漏", () => {
    expect(stopCrossed(cues, stops, 2.5, 2.99)).toBe(-1);
    expect(stopCrossed(cues, stops, 2.99, 3.01)).toBe(1);
    expect(stopCrossed(cues, stops, 3, 3.2)).toBe(-1); // 剛停過的那句，接著播不會又停
    expect(stopCrossed(cues, stops, 3.5, 4.5)).toBe(-1);
  });
  it("分頁在背景時一次跳好幾秒：停在最先經過的那一句；往回跳不停", () => {
    expect(stopCrossed(cues, stops, 0, 20)).toBe(1);
    expect(stopCrossed(cues, stops, 6.5, 1)).toBe(-1);
    expect(stopCrossed([], stops, 0, 9)).toBe(-1);
  });
  it("現在在哪一句：停頓時算剛講完的那句", () => {
    expect([0, 1, 2.5, 4.5, 5, 99].map((t) => lineAt(cues, t))).toEqual([0, 0, 1, 2, 3, 3]);
  });
  it("速度按一下換一個，最快的回到 1 倍", () => {
    expect([1, 1.25, 1.5, 2, 9].map(nextSpeed)).toEqual([1.25, 1.5, 2, 1, 1]);
  });
});
