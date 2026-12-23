import { beforeEach, describe, expect, it } from "vitest";
import {
  type Glossary,
  countTerms,
  defaultGlossary,
  describeSkipped,
  episodeNames,
  episodePairs,
  exportCsv,
  exportJson,
  formatEntryLine,
  glossaryEntries,
  glossaryPairs,
  glossaryRules,
  loadGlossary,
  mergeEntries,
  parseCsv,
  parseEntryLine,
  parseGlossaryFile,
  saveGlossary,
} from "../lib/glossary";

// 以下的人名、品牌都是編的
const sample: Glossary = {
  people: ["阿明 | Ah Ming", "小磅／小胖子=小芳 | Siew Fang", "Zaza | Zaza"].join("\n"),
  brands: ["好味道 | Ho Mei Dou", "快快App"].join("\n"),
  malaysia: "",
  other: ["# 這行是說明", "星光=心光"].join("\n"),
};

beforeEach(() => localStorage.clear());

describe("一行的寫法", () => {
  it("讀完整寫法：多個聽錯、正確寫法、馬來文", () => {
    expect(parseEntryLine("小磅／小胖子=小芳 | Siew Fang")).toEqual({ zh: "小芳", ms: "Siew Fang", misheard: ["小磅", "小胖子"] });
  });

  it("舊的寫法照樣能讀：只有詞、聽錯=正確、中文 | 馬來文、全形｜、tab", () => {
    expect(parseEntryLine("快快App")).toEqual({ zh: "快快App", ms: "", misheard: [] });
    expect(parseEntryLine("星光=心光")).toEqual({ zh: "心光", ms: "", misheard: ["星光"] });
    expect(parseEntryLine("星光 => 心光")).toEqual({ zh: "心光", ms: "", misheard: ["星光"] });
    expect(parseEntryLine("阿明｜Ah Ming")).toEqual({ zh: "阿明", ms: "Ah Ming", misheard: [] });
    expect(parseEntryLine("阿明\tAh Ming")).toEqual({ zh: "阿明", ms: "Ah Ming", misheard: [] });
  });

  it("空行、說明行和缺正確寫法的行不算詞", () => {
    expect(parseEntryLine("")).toBeNull();
    expect(parseEntryLine("  # 說明")).toBeNull();
    expect(parseEntryLine("聽錯=")).toBeNull();
  });

  it("寫回一行再讀回來不變", () => {
    for (const line of ["小磅／小胖子=小芳 | Siew Fang", "阿明 | Ah Ming", "快快App", "星光=心光"]) {
      const e = parseEntryLine(line)!;
      expect(formatEntryLine(e)).toBe(line);
    }
  });
});

describe("預設名單", () => {
  it("CCY 保留節目名和主持人的中馬對照，馬來西亞專有名詞是空的", () => {
    const g = defaultGlossary("ccy-long");
    expect(g.malaysia).toBe("");
    expect(glossaryPairs(g)).toEqual([
      ["小胖", "Lim Li"],
      ["西西歪", "CCY"],
      ["種族奇事", "Kisah Pelik Kaum"],
    ]);
    expect(glossaryRules(g).terms).toContain("種族奇事");
  });

  it("其他風格的預設是空表", () => {
    expect(countTerms(defaultGlossary("long"))).toBe(0);
  });
});

describe("glossaryRules 和 glossaryPairs", () => {
  it("聽錯的寫法每個都變成取代規則，正確寫法和這集的人名都算要保留的詞", () => {
    const r = glossaryRules(sample, ["客人甲"]);
    expect(r.replacements).toEqual([
      ["小磅", "小芳"],
      ["小胖子", "小芳"],
      ["星光", "心光"],
    ]);
    expect(r.keepTerms).toEqual(["阿明", "Zaza", "好味道", "快快App", "客人甲"]);
    expect(r.terms).toEqual(["阿明", "Zaza", "好味道", "快快App", "客人甲", "小芳", "心光"]);
  });

  it("只有寫了馬來文的詞才進中馬對照，再加上這集的人名", () => {
    expect(glossaryPairs(sample, "阿強|Ah Keong、Ruben")).toEqual([
      ["阿明", "Ah Ming"],
      ["小芳", "Siew Fang"],
      ["Zaza", "Zaza"],
      ["好味道", "Ho Mei Dou"],
      ["阿強", "Ah Keong"],
      ["Ruben", "Ruben"],
    ]);
  });

  it("這集的人名照舊可以用逗號、頓號分開", () => {
    expect(episodeNames("阿強, 阿珍、Ruben")).toEqual(["阿強", "阿珍", "Ruben"]);
    expect(episodeNames("阿強、Ruben、阿強")).toEqual(["阿強", "Ruben"]); // 填兩次只算一個
    expect(episodePairs("阿強|Ah Keong")).toEqual([["阿強", "Ah Keong"]]);
  });

  it("countTerms 算的是不重複的正確寫法", () => {
    expect(countTerms(sample)).toBe(6);
  });
});

describe("名單檔：匯出再匯入", () => {
  it("JSON 來回一致", () => {
    const text = exportJson(sample);
    const data = JSON.parse(text);
    expect(data.format).toBe("subtitle-glossary");
    expect(data.version).toBe(1);
    expect(data.entries[1]).toEqual({ group: "people", zh: "小芳", ms: "Siew Fang", misheard: ["小磅", "小胖子"] });
    const parsed = parseGlossaryFile(text);
    expect(parsed.format).toBe("json");
    expect(parsed.skipped).toEqual([]);
    expect(parsed.entries).toEqual(glossaryEntries(sample));
  });

  it("CSV 來回一致，有 BOM 和 CRLF", () => {
    const text = exportCsv(sample);
    expect(text.startsWith("\uFEFFgroup,zh,ms,misheard\r\n")).toBe(true);
    expect(text).toContain("people,小芳,Siew Fang,小磅;小胖子\r\n");
    const parsed = parseGlossaryFile(text);
    expect(parsed.format).toBe("csv");
    expect(parsed.skipped).toEqual([]);
    expect(parsed.entries).toEqual(glossaryEntries(sample));
  });

  it("匯出再用取代匯入空表，得到一樣的詞", () => {
    const empty = defaultGlossary("long");
    for (const text of [exportJson(sample), exportCsv(sample)]) {
      const r = mergeEntries(empty, parseGlossaryFile(text).entries, "replace");
      expect(glossaryEntries(r.glossary)).toEqual(glossaryEntries(sample));
    }
  });
});

describe("讀 CSV", () => {
  it("處理引號、欄位裡的逗號和引號、欄位裡的換行，行號算對", () => {
    const text = 'group,zh,ms,misheard\r\nbrands,"好味道, 分店",Ho Mei Dou,\r\nother,"說""對""了",,"說隊了"\r\npeople,"阿\n明",,\r\n,沒組別,,\r\n';
    const rows = parseCsv(text);
    expect(rows.map((r) => r.line)).toEqual([1, 2, 3, 4, 6]);
    expect(rows[1].cells).toEqual(["brands", "好味道, 分店", "Ho Mei Dou", ""]);
    expect(rows[2].cells).toEqual(["other", '說"對"了', "", "說隊了"]);
    const parsed = parseGlossaryFile(text);
    expect(parsed.entries.map((e) => e.zh)).toEqual(["好味道, 分店", '說"對"了', "沒組別"]);
    expect(parsed.entries[2].group).toBe("other");
    // 中文寫法裡有換行的那行不能用
    expect(parsed.skipped).toEqual([{ line: 4, reason: "中文寫法裡不能有 | 或 =" }]);
  });

  it("組別接受中文組名，欄位名稱也可以用中文，欄位順序不限", () => {
    const text = "\uFEFF中文,組別,常被聽錯的寫法,馬來文\n阿明,主持人和固定來賓,阿名；阿冥,Ah Ming\n好味道,公司和品牌,,\n";
    const parsed = parseGlossaryFile(text);
    expect(parsed.entries).toEqual([
      { group: "people", zh: "阿明", ms: "Ah Ming", misheard: ["阿名", "阿冥"] },
      { group: "brands", zh: "好味道", ms: "", misheard: [] },
    ]);
  });

  it("Excel 存成分號分隔也讀得懂", () => {
    const parsed = parseGlossaryFile("group;zh;ms;misheard\r\npeople;阿明;Ah Ming;\r\n");
    expect(parsed.entries).toEqual([{ group: "people", zh: "阿明", ms: "Ah Ming", misheard: [] }]);
  });

  it("壞掉的行跳過並說明是哪幾行，空行不算錯", () => {
    const text = "group,zh,ms,misheard\npeople,阿明,,\nfriends,阿珍,,\n\npeople,,Ah Keong,\nbrands,好味道,,\nother,,,x\n";
    const parsed = parseGlossaryFile(text);
    expect(parsed.entries.map((e) => e.zh)).toEqual(["阿明", "好味道"]);
    expect(parsed.skipped).toEqual([
      { line: 3, reason: "不認得的組別「friends」" },
      { line: 5, reason: "沒有中文寫法" },
      { line: 7, reason: "沒有中文寫法" },
    ]);
    expect(describeSkipped(parsed)).toEqual(["第 3 行：不認得的組別「friends」", "第 5、7 行：沒有中文寫法"]);
  });

  it("第一行不是欄位名稱就整個檔案讀不了", () => {
    const parsed = parseGlossaryFile("阿明,Ah Ming\n");
    expect(parsed.error).toContain("group,zh,ms,misheard");
    expect(parsed.entries).toEqual([]);
  });
});

describe("讀 JSON", () => {
  it("壞掉的筆數跳過並說明是第幾筆", () => {
    const text = JSON.stringify({
      format: "subtitle-glossary",
      version: 1,
      entries: [{ group: "people", zh: "阿明", ms: "Ah Ming", misheard: "阿名;阿冥" }, "亂寫", { group: "people", zh: "" }, { group: "外星", zh: "阿珍" }, { zh: "好味道" }],
    });
    const parsed = parseGlossaryFile(text);
    expect(parsed.entries).toEqual([
      { group: "people", zh: "阿明", ms: "Ah Ming", misheard: ["阿名", "阿冥"] },
      { group: "other", zh: "好味道", ms: "", misheard: [] },
    ]);
    expect(describeSkipped(parsed)).toEqual(["第 2 筆：格式不對", "第 3 筆：沒有中文寫法", "第 4 筆：不認得的組別「外星」"]);
  });

  it("壞掉的 JSON 或別的格式整個讀不了", () => {
    expect(parseGlossaryFile("{ 壞掉").error).toBeTruthy();
    expect(parseGlossaryFile('{"format":"other-tool","entries":[]}').error).toContain("subtitle-glossary");
    expect(parseGlossaryFile('{"format":"subtitle-glossary"}').error).toContain("entries");
  });

  it("也接受直接一個陣列", () => {
    expect(parseGlossaryFile('[{"group":"brands","zh":"好味道"}]').entries).toEqual([{ group: "brands", zh: "好味道", ms: "", misheard: [] }]);
  });
});

describe("合併和取代", () => {
  const incoming = parseGlossaryFile(
    JSON.stringify({
      format: "subtitle-glossary",
      version: 1,
      entries: [
        { group: "people", zh: "阿明", ms: "Ah Meng", misheard: ["阿名"] },
        { group: "people", zh: "阿強", ms: "Ah Keong", misheard: [] },
        { group: "people", zh: "阿強", ms: "", misheard: ["阿槍"] },
        { group: "brands", zh: "快快app", ms: "", misheard: [] },
        { group: "people", zh: "好味道", ms: "", misheard: [] },
      ],
    }),
  ).entries;

  it("合併：已經有的詞就地更新，新的加在該組最後，同一個詞不重複加", () => {
    const r = mergeEntries(sample, incoming, "merge");
    expect(r.added).toBe(1);
    expect(r.updated).toBe(1);
    expect(r.removed).toBe(0);
    expect(r.glossary.people).toBe(["阿名=阿明 | Ah Meng", "小磅／小胖子=小芳 | Siew Fang", "Zaza | Zaza", "阿槍=阿強 | Ah Keong"].join("\n"));
    // 大小寫不同、組別不同的同一個詞不會再加一次
    expect(r.glossary.brands).toBe(sample.brands);
    expect(r.glossary.other).toBe(sample.other);
  });

  it("再合併一次同一份名單不會有變化", () => {
    const once = mergeEntries(sample, incoming, "merge");
    const twice = mergeEntries(once.glossary, incoming, "merge");
    expect(twice).toEqual({ glossary: once.glossary, added: 0, updated: 0, removed: 0 });
  });

  it("取代：名單裡有的組別整組換掉，沒有的組別不動", () => {
    const r = mergeEntries(sample, incoming, "replace");
    // 品牌組也在名單裡，整組換掉；「好味道」在名單上寫的是人名組，所以放進人名組
    expect(r.glossary.people).toBe(["阿名=阿明 | Ah Meng", "阿槍=阿強 | Ah Keong", "好味道"].join("\n"));
    expect(r.glossary.brands).toBe("快快app");
    expect(r.glossary.other).toBe(sample.other);
    // 拿掉的是小芳和 Zaza；「快快App」換成小寫的「快快app」算同一個詞
    expect(r.removed).toBe(2);
    expect(r.added).toBe(1);
  });
});

describe("存在瀏覽器和舊存檔轉換", () => {
  it("存了再讀回來不變", () => {
    saveGlossary("ccy-long", sample);
    expect(loadGlossary("ccy-long")).toEqual(sample);
  });

  it("沒存過就用預設名單", () => {
    expect(loadGlossary("ccy-long")).toEqual(defaultGlossary("ccy-long"));
  });

  it("有中馬對照表的舊存檔：對照搬進其他組，使用者改過的內容都在", () => {
    const old = {
      pairs: ["西西歪 | CCY", "小胖 | Lim Li", "種族奇事 | Kisah Pelik Kaum", "Zaza", "好味道 | Ho Mei Dou"].join("\n"),
      people: "阿明",
      brands: ["CCY", "西西歪", "種族奇事", "好味道 | Sedap", "ZUS"].join("\n"),
      malaysia: ["吉隆坡", "檳城"].join("\n"),
      other: "星光=心光",
    };
    localStorage.setItem("atsub.glossary.ccy-long", JSON.stringify(old));
    const g = loadGlossary("ccy-long");
    expect(g.people).toBe(["阿明", "小胖 | Lim Li", "Zaza | Zaza"].join("\n"));
    // 使用者原本就寫了不同馬來文的「好味道」，保留使用者寫的
    expect(g.brands).toBe(["CCY", "西西歪 | CCY", "種族奇事 | Kisah Pelik Kaum", "好味道 | Sedap", "ZUS"].join("\n"));
    // 改過的馬來西亞專有名詞保留
    expect(g.malaysia).toBe(old.malaysia);
    expect(g.other).toBe(old.other);
    // 轉換後存成新格式，之後讀到的一樣
    expect(JSON.parse(localStorage.getItem("atsub.glossary.ccy-long")!).pairs).toBeUndefined();
    expect(loadGlossary("ccy-long")).toEqual(g);
  });

  it("最早沒有對照表的存檔：補上預設對照，沒改過的馬來西亞專有名詞清空", () => {
    const oldMalaysia = [
      "RM", "LRT", "MRT", "馬來西亞", "吉隆坡", "馬來人", "華人", "印度人", "嘛嘛", "椰漿飯", "雙威",
      "東馬", "沙巴", "沙拉越", "Sabah", "Sarawak", "Kuching", "Sibu", "Bintulu", "Niah", "Miri", "Limbang",
      "Long San", "Long Sukang", "Sarikei", "Telok Melano", "Kota Kinabalu", "Kudat", "Sandakan", "Tawau",
      "Semporna", "Kundasang", "Gunung Kinabalu", "Uma Belor", "Bidayuh", "Iban", "Melanau", "Kayan", "Kenyah",
      "Lun Bawang", "Dusun", "Rungus", "Orang Sungai", "Bajau",
    ].join("\n");
    const old = { people: "", brands: ["CCY", "西西歪", "種族奇事", "ZUS", "Grab", "WhatsApp", "LINE", "好味道"].join("\n"), malaysia: oldMalaysia, other: "" };
    localStorage.setItem("atsub.glossary.ccy-long", JSON.stringify(old));
    const g = loadGlossary("ccy-long");
    expect(g.malaysia).toBe("");
    expect(g.people).toBe("小胖 | Lim Li");
    expect(g.brands).toBe(["CCY", "西西歪 | CCY", "種族奇事 | Kisah Pelik Kaum", "ZUS", "Grab", "WhatsApp", "LINE", "好味道"].join("\n"));
    expect(glossaryPairs(g)).toEqual(glossaryPairs(defaultGlossary("ccy-long")));
  });

  it("一般風格的舊存檔不會被加上 CCY 的對照", () => {
    localStorage.setItem("atsub.glossary.long", JSON.stringify({ people: "阿明", brands: "", malaysia: "吉隆坡", other: "" }));
    expect(loadGlossary("long")).toEqual({ people: "阿明", brands: "", malaysia: "吉隆坡", other: "" });
  });

  it("存檔壞掉就用預設名單", () => {
    localStorage.setItem("atsub.glossary.ccy-long", "{壞掉");
    expect(loadGlossary("ccy-long")).toEqual(defaultGlossary("ccy-long"));
  });
});
