// 雙語字幕一句兩行：切開、合併、搬字時兩行都不能掉字。句子是編的。
import { describe, expect, it } from "vitest";
import { mergeCues, splitCue } from "../lib/presets";
import { splitSpoken } from "../lib/splitTime";
import { cuesToSrt } from "../lib/transcribe";
import { hasRows, isBlank, joinSub, pullSub, pushSub, rowsText, splitFromSub, splitSub, toRows } from "../lib/twoRows";
import { savedSrt, textOf } from "../lib/workSrt";
import { splitCueAt } from "../pages/SubtitlePreview";

const A = { start: 0, end: 2, text: "我們去夜市吃飯因為很便宜", sub: "Kami makan di pasar malam sebab murah" };
const B = { start: 2, end: 3, text: "真的很好吃", sub: "Memang sedap" };
const letters = (...rows: (string | undefined)[]) => rows.join("").toLowerCase().replace(/\s+/g, "");

describe("上下兩格", () => {
  it("有一句兩行，整份就當兩行的；都是一行的原封不動", () => {
    const one = [{ start: 0, end: 1, text: "只有一行" }];
    expect(toRows(one)).toBe(one);
    expect(hasRows(one)).toBe(false);
    const two = toRows([{ start: 0, end: 1, text: "你好\nHelo" }, { start: 1, end: 2, text: "OK" }]);
    expect(two.map((c) => [c.text, (c as { sub?: string }).sub])).toEqual([["你好", "Helo"], ["OK", ""]]);
    expect(hasRows(two)).toBe(true);
  });
  it("SRT：兩行都寫，空的那行不寫（空行會把後面切掉）；一行的跟以前一模一樣", () => {
    expect(cuesToSrt([A, { ...B, sub: "" }, { ...B, text: " ", sub: "Sedap" }])).toBe(
      "1\n00:00:00,000 --> 00:00:02,000\n我們去夜市吃飯因為很便宜\nKami makan di pasar malam sebab murah\n\n2\n00:00:02,000 --> 00:00:03,000\n真的很好吃\n\n3\n00:00:02,000 --> 00:00:03,000\nSedap\n",
    );
    expect(cuesToSrt([{ start: 0, end: 1, text: " 前後有空格 " }])).toContain("\n 前後有空格 \n");
    expect([isBlank({ text: " ", sub: "" }), isBlank({ text: "", sub: "Sedap" }), isBlank({ text: "" })]).toEqual([true, false, true]);
  });
  it("自動存檔：只改第二行也算改過；拿回來的 SRT 兩行都在", () => {
    const w = { cues: [A, B], episode: null, presetId: "long" } as unknown as Parameters<typeof savedSrt>[0];
    expect(textOf({ ...w, cues: [A, { ...B, sub: "Sedap" }] })).not.toBe(textOf(w));
    expect(savedSrt(w)).toBe(cuesToSrt([A, B]));
    expect(savedSrt({ ...w, cues: [{ ...A, text: "" }, { ...B, text: "", sub: "" }] })).toBe(cuesToSrt([{ ...A, text: "" }]));
  });
});

describe("切開、合併", () => {
  it("第二行照長度跟著切，附近有連接詞、標點就切在那裡；原本大寫開頭，後半也大寫", () => {
    expect(splitSub(A.sub, 0.6)).toEqual(["Kami makan di pasar malam", "Sebab murah"]);
    expect(splitSub("Sedap gila, saya nak lagi", 0.4)).toEqual(["Sedap gila,", "Saya nak lagi"]);
    expect(splitSub("kami makan malam", 0.6)).toEqual(["kami makan", "malam"]);
    expect(splitSub("Sedap", 0.5)).toEqual(["Sedap", ""]);
    expect(splitSub("", 0.5)).toEqual(["", ""]);
    expect(splitSub("很好吃 我還要", 0.5)).toEqual(["很好吃", "我還要"]); // 中文在下面：附近有空格就切在空格
  });
  it("每一種切法、任何位置，兩行加起來都沒有掉字", () => {
    for (let at = 1; at < [...A.text].length; at++)
      for (const r of [splitCue(A, at), splitSpoken(A, at, [], [1]), splitCueAt(A, (2 * at) / 12)]) {
        expect(letters(r![0].text, r![1].text)).toBe(A.text);
        expect(letters(r![0].sub, r![1].sub)).toBe(letters(A.sub));
        expect(r![0].end).toBe(r![1].start);
      }
    expect("sub" in splitCue({ start: 0, end: 1, text: "只有一行" }, 2)![0]).toBe(false);
  });
  it("合併：兩行都接起來；行首的大寫照整集的寫法改回小寫，人名不動", () => {
    const all = [A, B, { start: 3, end: 4, text: "", sub: "Kami memang suka" }, { start: 4, end: 5, text: "", sub: "Jumpa Aina" }];
    expect(mergeCues(A, B, all)).toEqual({ start: 0, end: 3, text: "我們去夜市吃飯因為很便宜真的很好吃", sub: "Kami makan di pasar malam sebab murah memang sedap" });
    expect(joinSub("Saya jumpa", "Aina di sana", all)).toBe("Saya jumpa Aina di sana");
    expect(joinSub("Saya suka", "Rojak", all)).toBe("Saya suka rojak"); // 只在行首出現過：當普通字
    expect(joinSub("Saya tengok", "KFC", all)).toBe("Saya tengok KFC"); // 全大寫的縮寫不動
    expect(joinSub("Sedap.", "Memang sedap", all)).toBe("Sedap. Memang sedap"); // 前面講完了
    expect(joinSub("", "Memang", all)).toBe("Memang");
    expect(joinSub("很好吃", "我還要")).toBe("很好吃我還要");
    expect("sub" in mergeCues({ start: 0, end: 1, text: "對" }, { start: 1, end: 2, text: "啊" })).toBe(false);
  });
});

describe("人名、店名", () => {
  it("切開、推下去再收回來：本來在中間就大寫的，不會變小寫", () => {
    const c = { start: 0, end: 4, text: "昨天我在檳城遇到阿末他很開心", sub: "Semalam di Penang saya jumpa Ahmad dia gembira" };
    for (let at = 1; at < [...c.text].length; at++) {
      const [a, b] = splitCue(c, at)!;
      expect(mergeCues(a, b, [a, b]).sub).toBe(c.sub);
    }
    const kl = [{ text: "我們去吉隆坡吃", sub: "Kami pergi ke Kuala Lumpur untuk makan" }, { text: "", sub: "" }];
    for (let at = 1; at < kl[0].sub.length; at++) {
      if (kl[0].sub[at - 1] !== " ") continue;
      expect(pullSub(pushSub(kl, 0, at)!, 1)!.cues[0].sub).toBe(kl[0].sub);
    }
    // 名牌、引號、省略號後面的字：切開再接回來要一模一樣
    for (const s of ["Saya tengok dekat TikTok", "Macam WhatsApp juga", "Kita ada satu ‘dark cuisine’ di sini", 'Cakap "tolong ikuti kami" sahaja', "Hubungan China-Malaysia baik", "Hmm... ya betul", "Ini tahun ke-9 kami", "Naik kereta KFC itu"])
      for (let p = 1; p < 100; p++) expect(joinSub(...splitSub(s, p / 100))).toBe(s);
    expect(joinSub("Dia belanja saya kopi", "Genting pun seronok")).toBe("Dia belanja saya kopi Genting pun seronok");
  });
  it("馬來文行裡夾著中文店名：照單字切，不會把字切成兩半", () => {
    const s = "Restoran 老友記 terletak bersebelahan dengan stesen minyak";
    for (let p = 1; p < 100; p++) expect(joinSub(...splitSub(s, p / 100))).toBe(s);
    for (let p = 1; p < 100; p++) expect(splitSub("我們去 Chill Bar 喝酒", p / 100).join("").replace(/\s/g, "")).toBe("我們去ChillBar喝酒");
    expect(splitSub("我們去 Chill Bar 喝酒", 0.45)[0]).toMatch(/^我們去( Chill)?$/);
  });
  it("游標在第二行按拆開：第二行照游標切，上面跟著", () => {
    expect(splitFromSub(A, "Kami makan di pasar malam".length)).toEqual({ at: 8, sub: ["Kami makan di pasar malam", "Sebab murah"] });
    expect(splitFromSub(A, 0)).toBeNull();
    expect(splitFromSub({ text: "", sub: "Kami makan" }, 4)).toBeNull();
  });
});

describe("第二行的字在上下兩句之間搬", () => {
  it("推下去、收回來：時間和第一行都不動", () => {
    const cues = [{ ...A, sub: "Kami makan di pasar" }, { ...B, sub: "Malam memang sedap" }, { start: 3, end: 4, text: "走吧", sub: "Jom pergi malam ini" }];
    const down = pushSub(cues, 0, 13)!;
    expect(down.map((c) => c.sub)).toEqual(["Kami makan di", "Pasar malam memang sedap", "Jom pergi malam ini"]);
    expect(down.map((c) => [c.start, c.end, c.text])).toEqual(cues.map((c) => [c.start, c.end, c.text]));
    const up = pullSub(cues, 1)!;
    expect(up.cues.map((c) => c.sub)).toEqual(["Kami makan di pasar malam memang sedap", "", "Jom pergi malam ini"]);
    expect(up.at).toBe("Kami makan di pasar ".length);
    expect(pushSub(cues, 0, 0)!.map((c) => c.sub)[0]).toBe(""); // 整行都是下一句的
  });
  it("沒有東西可以搬、沒有上下句：什麼都不做", () => {
    expect(pushSub([A, B], 0, A.sub.length)).toBeNull();
    expect(pushSub([A, B], 1, 3)).toBeNull();
    expect(pullSub([A, B], 0)).toBeNull();
    expect(pullSub([A, { ...B, sub: "" }], 1)).toBeNull();
    expect(rowsText({ text: "一行" })).toBe("一行");
  });
});
