// 字幕評分工具：對齊和差異率的計算（字幕句子都是自己編的）
import { describe, expect, it } from "vitest";
import {
  alignByTime,
  cer,
  checkFormat,
  checkNames,
  checkTiming,
  checkTrailer,
  chineseLine,
  editDistance,
  hasName,
  parseCues,
  parseNameList,
  removeFillers,
  scoreSubtitles,
  tokenize,
  type ScoreCue,
} from "../lib/score";

/** 編一句字幕 */
const cue = (index: number, start: number, end: number, text: string): ScoreCue => ({ index, start, end, text, lines: 1 });

describe("斷字", () => {
  it("中文一字一個，英文單字和數字各算一個，空白和標點不算", () => {
    expect(tokenize("搭 LRT 去 KLCC 要多久？")).toEqual(["搭", "lrt", "去", "klcc", "要", "多", "久"]);
    expect(tokenize("票價 RM8 而已")).toEqual(["票", "價", "rm8", "而", "已"]);
  });

  it("去掉語助詞只拿掉單獨的語助詞字", () => {
    expect(removeFillers(tokenize("對啊 我們走吧"))).toEqual(["我", "們", "走", "吧"]);
  });
});

describe("差異率", () => {
  it("編輯距離算替換、漏字和多字", () => {
    expect(editDistance(["我", "們", "去"], ["我", "們", "去"])).toBe(0);
    expect(editDistance(["我", "們", "去"], ["你", "們", "去"])).toBe(1);
    expect(editDistance(["我", "們", "去"], ["我", "去"])).toBe(1);
    expect(editDistance(["我", "去"], ["我", "們", "去", "啦"])).toBe(2);
  });

  it("差異率是編輯距離除以定稿字數", () => {
    expect(cer(tokenize("今天去夜市"), tokenize("今天去夜市"))).toBe(0);
    expect(cer(tokenize("今天去夜市"), tokenize("明天去夜市"))).toBeCloseTo(0.2);
    expect(cer(tokenize("搭 LRT 去"), tokenize("搭輕快鐵去"))).toBeCloseTo(3 / 3);
  });
});

describe("讀 SRT", () => {
  it("雙語字幕只取中文行，去掉字色標籤，上下顛倒也找得到中文", () => {
    const raw = [
      "\uFEFF1",
      "00:00:01,000 --> 00:00:02,500",
      "<font color=#FFFFFF>我們去吃煎蕊</font>",
      "<font color=#FFFFFF>Jom makan cendol</font>",
      "",
      "2",
      "00:00:02,500 --> 00:00:03,000",
      "Abang",
      "兄弟",
      "",
    ].join("\r\n");
    const cues = parseCues(raw);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ index: 1, start: 1, end: 2.5, text: "我們去吃煎蕊", lines: 2 });
    expect(cues[1].text).toBe("兄弟");
    expect(chineseLine(["Ok", ""])).toBe("Ok");
  });
});

describe("依時間對齊", () => {
  const ref = [cue(1, 0, 1, "今天天氣"), cue(2, 1, 2, "很好"), cue(3, 2, 3, "我們去海邊"), cue(4, 5, 6, "記得帶水")];
  const hyp = [cue(1, 0.1, 2, "今天天氣很好"), cue(2, 2, 2.5, "我們"), cue(3, 2.5, 3, "去海邊"), cue(4, 8, 9, "拜拜")];
  const groups = alignByTime(ref, hyp);

  it("定稿兩句對產出一句、定稿一句對產出兩句，都放在同一段", () => {
    expect(groups[0]).toMatchObject({ ref: [0, 1], hyp: [0], distance: 0 });
    expect(groups[1]).toMatchObject({ ref: [2], hyp: [1, 2], distance: 0 });
  });

  it("只有定稿的段落是產出漏掉的，只有產出的段落是多出來的", () => {
    expect(groups[2]).toMatchObject({ ref: [3], hyp: [], distance: 4 });
    expect(groups[3]).toMatchObject({ ref: [], hyp: [3], distance: 2 });
  });

  it("時間偏移只用文字對得上的段落", () => {
    const t = checkTiming(groups, ref, hyp);
    expect(t.matched).toBe(2);
    expect(t.medianShift).toBeCloseTo(0.05);
  });

  it("綜合結果的差異率：整份比對和逐段比對", () => {
    const r = scoreSubtitles(hyp, ref);
    // 定稿 15 字。整份比對時「記得帶水」對「拜拜」是兩個替換加兩個漏字，共 4；
    // 逐段比對時兩段時間不重疊，算成漏 4 字加多 2 字，共 6
    expect(r.text.refTokens).toBe(15);
    expect(r.text.cer).toBeCloseTo(4 / 15);
    expect(r.text.groupedCer).toBeCloseTo(6 / 15);
    expect(r.text.missingRefCues).toBe(1);
    expect(r.text.extraHypCues).toBe(1);
    expect(r.components.names).toBeNull();
  });
});

describe("人名", () => {
  it("英文名要整個單字對上，不分大小寫", () => {
    expect(hasName("我跟 aisyah 去", "Aisyah")).toBe(true);
    expect(hasName("Aisyahna 來了", "Aisyah")).toBe(false);
  });

  it("定稿有人名的句子，檢查產出同一時段有沒有寫對，並列出寫成什麼", () => {
    const ref = [cue(1, 0, 1, "Aisyah 你覺得呢？"), cue(2, 3, 4, "阿明 你來")];
    const hyp = [cue(1, 0, 1, "Aishah 你覺得呢？"), cue(2, 3, 4, "阿明 你來")];
    const r = checkNames(ref, hyp, parseNameList("Aisyah,阿明"));
    expect(r.checked).toBe(2);
    expect(r.correct).toBe(1);
    expect(r.misses[0]).toMatchObject({ name: "Aisyah", wroteAs: "Aishah" });
  });

  it("名單 CSV 取「中文」和「馬來文或英文」兩欄，支援引號裡的逗號", () => {
    const csv = '組別,中文,馬來文或英文,備註\n來賓,阿明,Ah Ming,"常來, 很熟"\n來賓,,Aisyah,\n';
    expect(parseNameList(csv)).toEqual([{ forms: ["阿明", "Ah Ming"] }, { forms: ["Aisyah"] }]);
  });
});

describe("格式", () => {
  it("數出太短、太長、只有語助詞和時間重疊的句子", () => {
    const f = checkFormat([
      cue(1, 0, 0.05, "嗯"),
      cue(2, 0.05, 1, "我覺得那個時候大家都不太敢出門吃東西"),
      cue(3, 0.9, 2, "搭 LRT 去 KLCC"),
    ]);
    expect(f).toMatchObject({ under08: 1, under01: 1, over14: 1, fillerOnly: 1, overlap: 1, latin: 1 });
  });
});

describe("片頭預告", () => {
  it("片頭的句子在後面重播時，比對兩處是否一樣", () => {
    const cues = [cue(1, 1, 2, "我們明天去爬山吧"), cue(2, 2, 3, "海邊的風好大喔"), cue(3, 120, 121, "我們明天去爬山吧"), cue(4, 200, 201, "海邊的風真的好大")];
    const t = checkTrailer(cues);
    expect(t.pairs).toBe(2);
    expect(t.same).toBe(1);
    expect(t.details.find((d) => !d.same)?.bodyIndex).toBe(4);
  });
});
