// 字卡資料格式與《短影片字幕標準》自動檢查
import { basePreset, displayLength } from "../lib/presets";
import { describe, expect, it } from "vitest";
import {
  COLORS,
  RULES,
  SPEC,
  type Card,
  charCount,
  checkCards,
  cuesToDialogCards,
  defaultColor,
  defaultPosition,
  maxConcurrentLayers,
  sortCards,
} from "../lib/cards";

const dlg = (id: string, start: number, end: number, text: string, extra: Partial<Card> = {}): Card => ({ id, kind: "dialog", start, end, text, ...extra });
const rules = (cards: Card[]) => checkCards(cards).map((v) => v.rule);

describe("規格常數", () => {
  it("數字照文件", () => {
    expect(SPEC.dialog.fontSize).toBe(54);
    expect(SPEC.dialog.chars.max).toBe(12);
    expect(SPEC.dialog.position.y).toBe(1400);
    expect(SPEC.big.chars.max).toBe(7);
    expect(SPEC.big.color).toBe("#F7F30B");
    expect(SPEC.variety.color).toBe("#FF6B5E");
    expect(SPEC.label.chars).toEqual({ min: 2, max: 3 });
    expect(RULES.titleMaxChars).toBe(11);
    expect(RULES.varietyMaxCount).toBe(3);
    expect(RULES.emphasisBottomMaxY).toBe(1340);
  });

  it("大字預設位置的下緣不會低於 1340", () => {
    expect(SPEC.big.position.y + SPEC.big.fontSize / 2).toBeLessThanOrEqual(RULES.emphasisBottomMaxY);
    expect(SPEC.big.position.y).toBeGreaterThanOrEqual(1190);
    expect(SPEC.big.position.y).toBeLessThanOrEqual(1305);
  });

  it("角色顏色和內心話的預設值", () => {
    expect(defaultColor({ kind: "dialog", role: "second" })).toBe(COLORS.lightBlue);
    expect(defaultColor({ kind: "dialog", role: "third" })).toBe(COLORS.lightPink);
    expect(defaultColor({ kind: "dialog" })).toBe(COLORS.white);
    expect(defaultColor({ kind: "variety", varietyType: "inner" })).toBe("#222222");
    expect(defaultColor({ kind: "big", color: COLORS.teal })).toBe(COLORS.teal);
    expect(defaultPosition({ kind: "variety", varietyType: "inner" })).toEqual({ x: 540, y: 1400 });
  });
});

describe("cuesToDialogCards", () => {
  it("每句字幕變成一張小字卡，多行合成一行", () => {
    const cards = cuesToDialogCards(
      [
        { start: 0, end: 1.2, text: "今天天氣\n很好" },
        { start: 1.2, end: 2.4, text: "I am\nhappy" },
      ],
      (_c, i) => (i === 1 ? "second" : undefined),
    );
    expect(cards).toEqual([
      { id: "d1", kind: "dialog", start: 0, end: 1.2, text: "今天天氣很好" },
      { id: "d2", kind: "dialog", start: 1.2, end: 2.4, text: "I am happy", role: "second" },
    ]);
  });
});

describe("charCount 與 sortCards", () => {
  it("空白不算字", () => {
    expect(charCount("很OK 啊")).toBe(4);
  });
  it("依時間排序並補上重複的 id", () => {
    const out = sortCards([dlg("a", 2, 3, "第二句話"), dlg("a", 0, 1, "第一句話")]);
    expect(out.map((c) => c.text)).toEqual(["第一句話", "第二句話"]);
    expect(new Set(out.map((c) => c.id)).size).toBe(2);
  });
});

describe("checkCards：小字", () => {
  it("合格的小字沒有違規", () => {
    expect(checkCards([dlg("1", 0, 1, "我們今天去吃早餐")])).toEqual([]);
  });

  it("超過 12 字、有標點、停留太短、有簡體字", () => {
    const r = rules([
      dlg("1", 0, 1, "這一句話真的寫得太長太長了啦"),
      dlg("2", 1, 2, "好啊，走吧"),
      dlg("3", 2, 2.3, "等一下"),
      dlg("4", 3, 4, "你们去哪里"),
    ]);
    expect(r).toContain("dialog-too-long");
    expect(r).toContain("dialog-punct");
    expect(r).toContain("fullwidth-punct");
    expect(r).toContain("dialog-too-short-time");
    expect(r).toContain("simplified");
  });

  it("「爲」要寫成「為」，「后」只提醒", () => {
    const v = checkCards([dlg("1", 0, 1, "爲什麼喝了過后")]);
    expect(v.find((x) => x.rule === "simplified")?.severity).toBe("error");
    expect(v.find((x) => x.rule === "maybe-simplified")?.severity).toBe("warn");
  });

  it("中英文之間有空格會提醒", () => {
    expect(rules([dlg("1", 0, 1, "這個 OK 嗎")])).toContain("cjk-latin-space");
  });

  it("小字位置被移開是錯的，兩人同時說話放上行可以", () => {
    expect(rules([dlg("1", 0, 1, "我們今天去吃", { position: { x: 540, y: 1000 } })])).toContain("dialog-moved");
    const ok = rules([
      dlg("1", 0, 2, "我先說一句", { position: { x: 540, y: 1290 }, role: "host" }),
      dlg("2", 1, 3, "我也要說話", { role: "second" }),
      { id: "l1", kind: "label", start: 0, end: 2, text: "主持人", role: "host" },
      { id: "l2", kind: "label", start: 1, end: 3, text: "阿明", role: "second" },
    ]);
    expect(ok).not.toContain("dialog-moved");
    expect(ok).toEqual([]);
  });

  it("同時三句小字是錯的，兩行時不能放大字", () => {
    const r = rules([
      dlg("1", 0, 2, "第一個人說話"),
      dlg("2", 0.5, 2, "第二個人說話"),
      dlg("3", 1, 2, "第三個人說話"),
      { id: "b", kind: "big", start: 0.2, end: 0.8, text: "重點" },
    ]);
    expect(r).toContain("dialog-too-many-lines");
    expect(r).toContain("two-lines-with-big");
  });
});

describe("checkCards：大字", () => {
  it("大字最多 7 字，開場標題最多 11 字", () => {
    expect(rules([{ id: "b", kind: "big", start: 3, end: 4, text: "這個真的超級好喝啦" }])).toContain("big-too-long");
    expect(rules([{ id: "t", kind: "big", bigUse: "title", start: 0, end: 2, text: "為什麼你們不愛喝茶" }])).toEqual([]);
    expect(rules([{ id: "t", kind: "big", bigUse: "title", start: 0, end: 2, text: "為什麼你們大家都不愛喝熱茶" }])).toContain("big-too-long");
  });

  it("大字只用 ! 和 ?，驚嘆號不算字數", () => {
    expect(rules([{ id: "b", kind: "big", start: 0, end: 1, text: "你太誇張了!!" }])).toEqual([]);
    expect(rules([{ id: "b", kind: "big", start: 0, end: 1, text: "好喝." }])).toContain("big-punct");
  });

  it("開場標題太晚出現、和小字一模一樣、位置壓到小字都會提醒", () => {
    const r = rules([
      { id: "t", kind: "big", bigUse: "title", start: 5, end: 6, text: "開場問題" },
      dlg("d", 8, 9, "清爽解渴"),
      { id: "b", kind: "big", start: 8, end: 9, text: "清爽解渴!" },
      dlg("d2", 10, 11, "我們來試試看"),
      { id: "b2", kind: "big", start: 10, end: 11, text: "試試看", position: { x: 540, y: 1330 } },
    ]);
    expect(r).toContain("title-late");
    expect(r).toContain("big-repeats-dialog");
    expect(r).toContain("big-covers-dialog");
  });

  it("同一畫面最多兩種大字顏色", () => {
    const r = rules([
      { id: "a", kind: "big", start: 0, end: 2, text: "一號" },
      { id: "b", kind: "big", start: 0, end: 2, text: "二號", color: COLORS.teal },
      { id: "c", kind: "big", start: 0, end: 2, text: "三號", color: COLORS.white },
    ]);
    expect(r).toContain("big-colors");
  });
});

describe("checkCards：花字與角色", () => {
  it("花字超過 3 次、和大字同時出現、停留時間不對", () => {
    const v = (id: string, s: number, e: number): Card => ({ id, kind: "variety", varietyType: "reaction", start: s, end: e, text: "蛤?!" });
    const r = rules([v("1", 0, 1), v("2", 2, 3), v("3", 4, 5), v("4", 6, 9), { id: "b", kind: "big", start: 0.5, end: 1.5, text: "重點" }]);
    expect(r).toContain("variety-too-many");
    expect(r).toContain("big-with-variety");
    expect(r).toContain("variety-duration");
  });

  it("內心話要加括號，而且小字要收起", () => {
    const r = rules([{ id: "i", kind: "variety", varietyType: "inner", start: 0, end: 1, text: "我才90後" }, dlg("d", 0.5, 1.5, "你幾歲啊")]);
    expect(r).toContain("inner-brackets");
    expect(r).toContain("inner-with-dialog");
    expect(rules([{ id: "i", kind: "variety", varietyType: "inner", start: 0, end: 1, text: "(我才90後)" }])).toEqual([]);
  });

  it("多人對話時每個人第一次說話要有人物標籤", () => {
    const r = checkCards([dlg("1", 0, 1, "大家好我是主持", { role: "host" }), dlg("2", 1, 2, "我是今天來賓", { role: "second" })]);
    expect(r.filter((x) => x.rule === "role-needs-label")).toHaveLength(2);
  });

  it("超過 3 種小字顏色、同一個人換顏色都是錯的", () => {
    const r = rules([
      dlg("1", 0, 1, "第一個人", { role: "host" }),
      dlg("2", 1, 2, "第二個人", { role: "second" }),
      dlg("3", 2, 3, "第三個人", { role: "third" }),
      dlg("4", 3, 4, "第一個人又說", { role: "host", color: "#00FF00" }),
    ]);
    expect(r).toContain("role-colors");
    expect(r).toContain("role-color-changed");
  });

  it("人物標籤建議 2–3 字", () => {
    expect(rules([{ id: "l", kind: "label", start: 0, end: 1, text: "很長的名字標籤" }])).toContain("label-length");
  });
});

describe("maxConcurrentLayers", () => {
  it("算出同時最多幾層", () => {
    expect(maxConcurrentLayers([dlg("1", 0, 2, "小字"), { id: "b", kind: "big", start: 1, end: 3, text: "大字" }, dlg("2", 2, 3, "下一句")])).toBe(2);
  });

  it("節目短片的小字照風格自己的上限和算法（14 字、英文幾個字母算一個字），不要叫人把定稿那樣的句子拆開", () => {
    const card = (text: string): Card => ({ id: text, kind: "dialog", start: 0, end: 2, text });
    const long = (text: string, dialogMax?: { chars: number; count: (t: string) => number }) => checkCards([card(text)], { style: "show", dialogMax }).filter((v) => v.rule === "dialog-too-long").map((v) => v.message);
    const show = { chars: basePreset("short-show").maxChars, count: displayLength };
    expect(long("我們明天早上要一起去海邊走走", show)).toEqual([]);
    expect(long("這個 weekend 去 Cameron 嗎？", show)).toEqual([]);
    expect(long("我們明天早上要一起去海邊走走看風景", show)[0]).toContain("上限 14 字");
    // 沒給就照《短影片字幕標準》的 12 字
    expect(long("我們明天早上要一起去海邊走走")[0]).toContain("上限 12 字");
  });
});
