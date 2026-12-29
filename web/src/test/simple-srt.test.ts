// 對時間工具讀 SRT：空的字幕、字幕中間有空行，都不能讓句子不見
import { describe, expect, it } from "vitest";
import { parseSimpleSrt } from "../lib/timesync";

const t = (a: number, b: number) => `00:00:0${a},000 --> 00:00:0${b},000`;

describe("parseSimpleSrt", () => {
  it("沒有字的一句不會吃掉下一句", () => {
    expect(parseSimpleSrt(`1\n${t(1, 2)}\n\n2\n${t(3, 4)}\n第二句\n`).map((e) => [e.start, e.text])).toEqual([[1000, ""], [3000, "第二句"]]);
    expect(parseSimpleSrt(`1\n${t(1, 2)}\n\n\n2\n${t(3, 4)}\n第二句`).map((e) => e.text)).toEqual(["", "第二句"]);
  });
  it("字幕中間的空行後面的字還在", () => {
    expect(parseSimpleSrt(`1\n${t(1, 2)}\n上\n\n下\n\n2\n${t(3, 4)}\n第二句\n\n`).map((e) => e.text)).toEqual(["上\n下", "第二句"]);
  });
  it("最後一句沒有字、沒有編號的檔、只有 \\r 換行也讀得到", () => {
    expect(parseSimpleSrt(`1\n${t(1, 2)}\n一\n\n2\n${t(3, 4)}`).map((e) => e.text)).toEqual(["一", ""]);
    expect(parseSimpleSrt(`1\r${t(1, 2)}\r一\r\r2\r${t(3, 4)}\r二\r`).map((e) => e.text)).toEqual(["一", "二"]);
  });
  it("字幕本身只有數字照樣留著", () => {
    expect(parseSimpleSrt(`1\n${t(1, 2)}\n2027\n\n2\n${t(3, 4)}\n二`).map((e) => e.text)).toEqual(["2027", "二"]);
  });
  it("沒有編號的檔一句還是一句", () => {
    expect(parseSimpleSrt(`${t(1, 2)}\n一\n\n${t(3, 4)}\n二`).map((e) => e.text)).toEqual(["一", "二"]);
  });
});
