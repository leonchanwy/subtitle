import * as presetsModule from "../lib/presets";
import { afterEach, describe, expect, it } from "vitest";
import { cleanText, displayLength, finishTimes, getPreset, mergeCues, optionsFromPreset, presetAiPrompt, segmentWords, splitCue, wordsFromSegments } from "../lib/presets";
import { formatSrt, handOff, takeHandoff } from "../lib/srt";
import { downloadFormats } from "../lib/translator";

const ccy = optionsFromPreset(getPreset("ccy-long"));

function words(spec: string, per = 0.2) {
  // 「|」代表停頓 0.4 秒，「‖」代表停頓 1 秒
  const out: { text: string; start: number; end: number }[] = [];
  let t = 0;
  for (const tok of spec.match(/[A-Za-z0-9]+|‖|\||\S/g) ?? []) {
    if (tok === "|") t += 0.4;
    else if (tok === "‖") t += 1;
    else {
      out.push({ text: tok, start: t, end: t + per });
      t += per;
    }
  }
  return out;
}

describe("CCY 標點規則", () => {
  it("逗號換空格、拿掉句號驚嘆號、問號統一全形", () => {
    expect(cleanText("對，而且好貴。", "ccy")).toBe("對 而且好貴");
    expect(cleanText("真的嗎?", "ccy")).toBe("真的嗎？");
    expect(cleanText("好啦！走吧", "ccy")).toBe("好啦 走吧");
    expect(cleanText("看到嗎？真的", "ccy")).toBe("看到嗎？ 真的");
  });
  it("英文詞和中文之間空一格，數字範圍保留", () => {
    expect(cleanText("我們一起搭MRT過去", "ccy")).toBe("我們一起搭 MRT 過去");
    expect(cleanText("Amy你最喜歡哪一家?", "ccy")).toBe("Amy 你最喜歡哪一家？");
    expect(cleanText("RM5到RM8", "ccy")).toBe("RM5 到 RM8");
    expect(cleanText("4-5年級吧", "ccy")).toBe("4-5 年級吧");
    expect(cleanText("RM 5到RM 8", "ccy")).toBe("RM5 到 RM8");
  });
  it("一般長影片保留標點", () => {
    expect(cleanText("對，而且好貴。", "keep")).toBe("對，而且好貴。");
  });
  it("字數：標點和空格不算，中文字幕裡一個英文單字或一組數字算 1 個字", () => {
    expect(displayLength("對 而且好貴？")).toBe(5);
    expect(displayLength("搭 MRT 過去")).toBe(4);
    expect(displayLength("RM5 到 RM8")).toBe(3);
    expect(displayLength("Saya suka makan")).toBe(5);
  });
});

describe("依停頓斷句", () => {
  it("長停頓一定斷，句子在字數內不硬切", () => {
    const cues = segmentWords(words("我們台灣人就不在意‖排隊又怎樣"), ccy);
    expect(cues.map((c) => c.text)).toEqual(["我們台灣人就不在意", "排隊又怎樣"]);
  });
  it("太長的句子在停頓或連接詞前面切，每句不超過上限", () => {
    const cues = segmentWords(words("我覺得因為他們不想等太久|所以都喜歡去便利商店買東西"), ccy);
    expect(cues.map((c) => c.text)).toEqual(["我覺得", "因為他們不想等太久", "所以都喜歡去便利商店買東西"]);
    for (const c of cues) expect(displayLength(c.text)).toBeLessThanOrEqual(ccy.maxChars);
  });
  it("照定稿的習慣斷：連接詞前面斷，數量和前面的動詞不拆，副詞後面不斷", () => {
    const cut = (t: string) => segmentWords(words(t), ccy).map((c) => c.text);
    expect(cut("我是覺得還可以啦但是有點貴")).toEqual(["我是覺得還可以啦", "但是有點貴"]);
    expect(cut("今天我們花了五十塊去吃麵")).toEqual(["今天我們花了五十塊去吃麵"]);
    for (const c of cut("這間教室的同學最喜歡在下課以後很開心地跑去操場那邊玩")) expect(c).not.toMatch(/[很最就也]$/);
  });
  it("不是中文的影片、其他風格不用 CCY 的斷句習慣", () => {
    expect(optionsFromPreset(getPreset("ccy-long"), "這是中文").houseBreaks).toBe(true);
    expect(optionsFromPreset(getPreset("ccy-long"), "this is an English video").houseBreaks).toBeUndefined();
    expect(optionsFromPreset(getPreset("long"), "這是中文").houseBreaks).toBeUndefined();
  });
  it("沒有標點的停頓補成空格", () => {
    const w = words("對|而且好貴");
    expect(segmentWords(w, ccy).map((c) => c.text)).toEqual(["對 而且好貴"]);
  });
  it("不把英文單字切開", () => {
    const cues = segmentWords(words("我們一起搭 MRT 過去然後去吃飯好不好", 0.15), { ...ccy, maxChars: 8, idealChars: 5 });
    expect(cues.some((c) => c.text.includes("MRT"))).toBe(true);
    expect(cues.every((c) => !/L$|^RT/.test(c.text))).toBe(true);
  });
  it("只有整句時間時，把字平均分開再斷句", () => {
    const w = wordsFromSegments([{ text: "今天天氣很好我們去海邊散步然後吃晚餐", start: 0, end: 6 }]);
    expect(w).toHaveLength(18);
    const cues = segmentWords(w, ccy);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.every((c) => c.end - c.start <= 3.5)).toBe(true);
  });
});

describe("時間規則", () => {
  it("空檔不到 0.6 秒就接到下一句，超過就留空檔，而且不超過最長秒數", () => {
    const out = finishTimes(
      [
        { start: 0, end: 1, text: "a" },
        { start: 1.4, end: 2, text: "b" },
        { start: 3, end: 3.5, text: "c" },
      ],
      { ...ccy },
    );
    // CCY 每句最短 0.8 秒
    expect(out.map((c) => [c.start, c.end])).toEqual([
      [0, 1.4],
      [1.4, 2.2],
      [3, 3.8],
    ]);
  });
  it("合併和拆開", () => {
    expect(mergeCues({ start: 0, end: 1, text: "對" }, { start: 1, end: 2, text: "而且好貴" })).toEqual({ start: 0, end: 2, text: "對而且好貴" });
    expect(splitCue({ start: 0, end: 2, text: "我們台灣人就不在意" }, 5)).toEqual([
      { start: 0, end: 1.111, text: "我們台灣人" },
      { start: 1.111, end: 2, text: "就不在意" },
    ]);
  });
});

describe("AI 斷句提示詞", () => {
  it("CCY 用自己的規則和範例，字數跟著設定", () => {
    const p = presetAiPrompt(getPreset("ccy-long"), 11, "保留語氣詞。");
    expect(p).toContain("最多 11 個字");
    expect(p).toContain("問句一律用全形？");
    expect(p).toContain("你最喜歡哪一站？");
    expect(p).toMatch(/\d+\. 請以 JSON 格式輸出，將每行字幕放入 lines 陣列中。/);
    expect(p).toContain("額外指令: 保留語氣詞。");
  });
});

describe("CCY 雙語下載", () => {
  it("有馬來語時多一個 CCY 格式，兩行都包深藍色", () => {
    const f = downloadFormats("馬來語", "英文")[0];
    expect(f.label).toContain("CCY");
    const out = formatSrt([{ id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "對 是" }], [{ original: "對 是", 馬來語: "Ya betul " }], f.type, f.l1, f.l2, f.color);
    expect(out).toBe("1\n00:00:00,000 --> 00:00:01,000\n<font color=#32347CFF>對 是</font>\n<font color=#32347CFF>Ya betul</font>");
    expect(downloadFormats("日文", "英文").some((x) => x.color)).toBe(false);
  });
  it("頁面之間交接字幕和斷句風格，取一次就清掉", () => {
    handOff("a.srt", "1\n00:00:00,000 --> 00:00:01,000\n對\n", "ccy-long");
    const h = takeHandoff();
    expect(h?.file.name).toBe("a.srt");
    expect(h?.preset).toBe("ccy-long");
    expect(takeHandoff()).toBeNull();
  });
});

describe("可以編輯的斷句規則", () => {
  it("改了會存起來、套用到斷句，恢復預設就回到內建值", async () => {
    const { getPreset, basePreset, savePresetEdits, optionsFromPreset } = await import("../lib/presets");
    savePresetEdits("ccy-long", { maxChars: 20, aiRules: ["規則一", "", "規則二"] });
    const p = getPreset("ccy-long");
    expect(p.maxChars).toBe(20);
    expect(p.idealChars).toBeGreaterThan(basePreset("ccy-long").idealChars);
    expect(p.aiRules).toEqual(["規則一", "規則二"]);
    expect(optionsFromPreset(p).maxChars).toBe(20);
    expect(p.rules[0]).toBe("每句最多 20 字");
    savePresetEdits("ccy-long", null);
    expect(getPreset("ccy-long")).toEqual(basePreset("ccy-long"));
  });
});

describe("CCY 長影片的馬來文規則、用字表、語助詞", () => {
  it("可以只改馬來文的一部分，其他沿用預設；恢復預設全部還原", async () => {
    const { getPreset, basePreset, savePresetEdits } = await import("../lib/presets");
    const base = basePreset("ccy-long");
    savePresetEdits("ccy-long", { malay: { maxChars: 36 }, variants: "什麽=什麼\n部份=部分", fillers: ["嗯", "啊"] });
    let p = getPreset("ccy-long");
    expect(p.malay).toEqual({ ...base.malay, maxChars: 36 });
    expect(p.variants).toBe("什麽=什麼\n部份=部分");
    expect(p.fillers).toEqual(["嗯", "啊"]);
    expect(p.rules.at(-1)).toBe("馬來文最多 36 字元、每秒 24（上限 35）");
    // 規則留空就用預設的
    savePresetEdits("ccy-long", { malay: { cpsMax: 22, rules: ["", " "] } });
    p = getPreset("ccy-long");
    expect(p.malay!.rules).toEqual(base.malay!.rules);
    expect(p.malay!.cpsMax).toBe(22);
    savePresetEdits("ccy-long", null);
    expect(getPreset("ccy-long")).toEqual(base);
  });

  it("馬來文人稱語體預設正式、後半句小寫；可以改成口語，存在規則裡", async () => {
    const { getPreset, basePreset, savePresetEdits, registerOf, MALAY_REGISTERS } = await import("../lib/presets");
    expect(basePreset("ccy-long").malay).toMatchObject({ register: "formal", contLower: false });
    expect(MALAY_REGISTERS.map((r) => r.label)).toEqual(["正式：saya／awak／kamu semua", "口語：aku／kau／korang"]);
    savePresetEdits("ccy-long", { malay: { register: "casual", contLower: true } });
    expect(registerOf(getPreset("ccy-long").malay)).toBe("casual");
    expect(getPreset("ccy-long").malay!.contLower).toBe(true);
    expect(registerOf(undefined)).toBe("formal");
    savePresetEdits("ccy-long", null);
  });

  it("以前改過用字表的人：舊預設的「她=他、它=他」拿掉一次，自己加的留著；之後自己再加回來的不動", async () => {
    const { getPreset, savePresetEdits, variantPairs } = await import("../lib/presets");
    const from = () => variantPairs(getPreset("ccy-long").variants).map(([a]) => a);
    savePresetEdits("ccy-long", { variants: "什麽=什麼\n她=他\n它=他\n牠=他\n部落格=博客" });
    expect(from()).toEqual(["什麽", "部落格"]);
    savePresetEdits("ccy-long", { variants: "她=他\n它=他\n牠=他" });
    expect(from()).toEqual(["她", "它", "牠"]);
    savePresetEdits("ccy-long", null);
    localStorage.clear();
  });

  it("用字表一行一組「錯=對」，格式不對的行略過", async () => {
    const { applyVariants, getPreset, variantPairs } = await import("../lib/presets");
    const house = variantPairs(getPreset("ccy-long").variants);
    expect(applyVariants("她說它很好吃喔 那個叁巴咧", house)).toBe("她說它很好吃哦 那個參巴呢"); // 她、它照原樣，不換成他
    const pairs = variantPairs("什麽=什麼\n沒有等號\n=空的\n禮劵 = 禮券");
    expect(pairs).toEqual([
      ["什麽", "什麼"],
      ["禮劵", "禮券"],
    ]);
    expect(applyVariants("你要什麽禮劵", pairs)).toBe("你要什麼禮券");
  });

  it("CCY 標點：RM 和數字之間不空格，中文和數字之間空一格", () => {
    expect(cleanText("一杯RM 5而已", "ccy")).toBe("一杯 RM5 而已");
    expect(cleanText("RM5到RM8", "ccy")).toBe("RM5 到 RM8");
  });
});

describe("第一次打開和以前用過的人", () => {
  const { settlePreset } = presetsModule;
  afterEach(() => localStorage.clear());
  it("第一次用：一般長影片", () => {
    localStorage.clear();
    settlePreset();
    expect(localStorage.getItem("atsub.preset")).toBe("long");
    // 第二次打開不會變成 CCY
    settlePreset();
    expect(localStorage.getItem("atsub.preset")).toBe("long");
    expect(localStorage.getItem("atsub.preset.long")).toBe("long");
  });
  it("localStorage 是空的，但有存檔或紀錄：以前用過，維持 CCY；讀不到就先不決定", () => {
    localStorage.clear();
    settlePreset(null);
    expect(localStorage.length).toBe(0);
    settlePreset(true);
    expect(localStorage.getItem("atsub.preset")).toBe("ccy-long");
  });
  it("錯字修正的詞彙表：長片用 CCY 才帶 CCY 名單，最近做短片也一樣", async () => {
    const { loadTerms } = await import("../lib/corrector");
    localStorage.clear();
    expect(loadTerms()).toEqual([]);
    localStorage.setItem("atsub.preset", "short-show");
    localStorage.setItem("atsub.preset.long", "ccy-long");
    expect(loadTerms()).toContain("CCY");
  });
  it("資料庫太慢、後來才讀到：用打開當下的狀況判斷，新用戶存了 key 也不會變成 CCY", () => {
    localStorage.clear();
    const before = presetsModule.hasSettings();
    settlePreset(null, before);
    localStorage.setItem("atsub.rememberKeys", "1");
    settlePreset(false, before);
    expect(localStorage.getItem("atsub.preset")).toBe("long");
  });
  it("風格說明：內建的斷句規則不送給 AI，使用者自己加的一律送", () => {
    const { getPreset, savePresetEdits, wordingRules, basePreset } = presetsModule;
    localStorage.clear();
    expect(wordingRules(basePreset("long"))).toEqual([]);
    savePresetEdits("long", { aiRules: [...basePreset("long").aiRules, "每句都要保留語氣詞"] });
    expect(wordingRules(getPreset("long"))).toEqual(["每句都要保留語氣詞"]);
    savePresetEdits("ccy-long", { aiRules: [...basePreset("ccy-long").aiRules, "店名不要翻"] });
    expect(wordingRules(getPreset("ccy-long"))).toEqual([...basePreset("ccy-long").judgeRules!, "店名不要翻"]);
  });
  it("數字裡的逗號和冒號不是標點", () => {
    expect(presetsModule.cleanText("總共 12,000 元，2:30 開始。", "ccy")).toBe("總共 12,000 元 2:30 開始");
    expect(presetsModule.cleanText("總共12,000元，2:30開始。", "none")).toBe("總共12,000元 2:30開始");
  });
  it("日文不當中文轉繁體", async () => {
    const { isMostlyChinese } = await import("../lib/transcribe");
    expect(isMostlyChinese("中国の学校に行きました")).toBe(false);
    expect(isMostlyChinese("我们今天来到首尔这个地方老板叫사장님然后一起吃饭")).toBe(true);
    expect(isMostlyChinese("안녕하세요 오늘은 學校에 갑니다")).toBe(false);
    expect(isMostlyChinese("今天去の店買東西，大家一起走路過去看看")).toBe(true);
  });
  it("以前用過、沒選過風格的：維持 CCY；選過的不動", () => {
    localStorage.clear();
    localStorage.setItem("atsub.rememberKeys", "1");
    settlePreset();
    expect(localStorage.getItem("atsub.preset")).toBe("ccy-long");
    localStorage.clear();
    localStorage.setItem("atsub.preset", "short-show");
    settlePreset();
    expect(localStorage.getItem("atsub.preset")).toBe("short-show");
    expect(localStorage.getItem("atsub.preset.long")).toBe("ccy-long");
  });
});
