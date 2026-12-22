// 短影片的兩個風格：創作短片和節目短片（斷句規則、畫面樣式、字卡合成、檢查、匯出）
import { defaultGlossary } from "../lib/glossary";
import { defaultOutput } from "../lib/output";
import { beforeEach, describe, expect, it } from "vitest";
import { type Card, checkCards } from "../lib/cards";
import { cardsAiCost } from "../lib/cost";
import { loadGlossary } from "../lib/glossary";
import { buildPremiereFiles, exportPanelJson, styleOf } from "../lib/premiere";
import { basePreset, cleanText, getPreset, loadPresetEdits, normalizePresetId, presetsFor, savePresetEdits, shortStyleOf, isCcy } from "../lib/presets";
import { changeKind, hidesDialogByDefault, kindValue, loadExtras, makeCard, resolveCards, saveExtras } from "../lib/shortCards";
import { CREATIVE_LOOK, SHOW_LOOK, cardLook, cardsAt, lookCss } from "../lib/shortStyle";

beforeEach(() => localStorage.clear());

describe("短影片的兩個 preset", () => {
  it("短影片有創作短片和節目短片兩種，各有自己的數字", () => {
    expect(presetsFor("short").map((p) => p.id)).toEqual(["short-creative", "short-show"]);
    const c = basePreset("short-creative");
    expect(c.label).toBe("創作短片");
    expect(c.maxChars).toBe(12);
    expect(c.punct).toBe("none");
    expect(c.look).toEqual(CREATIVE_LOOK);
    expect(shortStyleOf(c)).toBe("creative");
    const s = basePreset("short-show");
    expect(s.label).toBe("節目短片");
    // 節目短片是從 CCY 長片剪出來的：寫法、斷句、用字、馬來文規則都和長片同一份，只有畫面不同
    const long = basePreset("ccy-long");
    for (const k of ["writing", "maxChars", "idealChars", "minDuration", "punct", "houseBreaks", "collapseRepeats", "variants", "malay", "judgeRules"] as const) expect(s[k]).toEqual(long[k]);
    // AI 斷句：沒有節目定稿習慣可以照的兩種才開
    expect((["ccy-long", "long", "short-creative", "short-show"] as const).map((id) => !!basePreset(id).aiBreaks)).toEqual([false, true, true, false]);
    expect(isCcy("short-show") && isCcy("ccy-long")).toBe(true);
    expect(isCcy("short-creative") || isCcy("long") || isCcy(undefined)).toBe(false);
    // 沒帶節目名，「種族奇事」常常聽錯
    for (const id of ["short-show", "short-creative"] as const) expect(defaultGlossary(id).brands).toContain("種族奇事");
    expect(defaultOutput("short-show")).toEqual({ kind: "to", lang: "ms", withZh: true });
    expect(defaultOutput("short-creative")).toEqual({ kind: "source" });
    expect(s.look).toEqual(SHOW_LOOK);
    expect(s.source).toContain("量");
    expect(shortStyleOf(basePreset("ccy-long"))).toBeNull();
  });

  it("創作短片拿掉所有標點、中英文之間不空格；節目短片只留全形問號、中英文之間空一格", () => {
    expect(cleanText("其實，我覺得很 OK！你們覺得呢？", "none")).toBe("其實 我覺得很OK 你們覺得呢");
    expect(cleanText("喝了 Spritzer 之後。", "none")).toBe("喝了Spritzer之後");
    // 講一半停下來的刪節號、破折號也拿掉，不能留下「. . .」
    expect(cleanText("欸 . . .我覺得還好", "none")).toBe("欸 我覺得還好");
    expect(cleanText("那如果——當初", "none")).toBe("那如果 當初");
    expect(cleanText("Ruben可以嗎?", "ccy")).toBe("Ruben 可以嗎？");
    expect(cleanText("對，這樣子罷了。", "ccy")).toBe("對 這樣子罷了");
  });

  it("舊存檔的「short」沿用成節目短片，斷句規則和名詞表搬過去", () => {
    expect(normalizePresetId("short")).toBe("short-show");
    expect(normalizePresetId("short-creative")).toBe("short-creative");
    expect(normalizePresetId("nope")).toBeNull();
    expect(basePreset("short" as never).id).toBe("short-show");
    localStorage.setItem("atsub.presetEdits.short", JSON.stringify({ maxChars: 9 }));
    localStorage.setItem("atsub.glossary.short", JSON.stringify({ v: 2, people: "小明", brands: "", malaysia: "", other: "" }));
    expect(getPreset("short-show").maxChars).toBe(9);
    expect(localStorage.getItem("atsub.presetEdits.short")).toBeNull();
    expect(loadGlossary("short-show").people).toBe("小明");
    expect(localStorage.getItem("atsub.glossary.short")).toBeNull();
    // 新的已經有存檔時，不拿舊的蓋掉
    localStorage.setItem("atsub.presetEdits.short", JSON.stringify({ maxChars: 5 }));
    expect(getPreset("short-show").maxChars).toBe(9);
  });

  it("兩個 preset 各自存修改，畫面數字也能改，恢復預設就還原", () => {
    savePresetEdits("short-show", { punct: "keep", look: { dialogSize: 50 } });
    expect(getPreset("short-show").punct).toBe("keep");
    expect(getPreset("short-show").look).toEqual({ ...SHOW_LOOK, dialogSize: 50 });
    expect(getPreset("short-show").look?.style).toBe("show");
    expect(getPreset("short-creative")).toEqual(basePreset("short-creative"));
    expect(loadPresetEdits("short-creative")).toEqual({});
    savePresetEdits("short-show", null);
    expect(getPreset("short-show")).toEqual(basePreset("short-show"));
  });
});

describe("預覽樣式", () => {
  const dialog: Card = { id: "d1", kind: "dialog", start: 0, end: 1, text: "比如講你叫冷飲" };

  it("節目短片的小字：46 px、中心 y 1229、粗黑體、25% 圓角黑底、柔邊陰影", () => {
    const l = cardLook(dialog, SHOW_LOOK);
    expect(l).toMatchObject({ x: 540, y: 1229, fontSize: 46, font: "sans", fontWeight: 900, color: "#FFFFFF", shadow: "soft" });
    expect(l.box).toMatchObject({ color: "#000000", opacity: 0.25 });
    // 底框高度約畫面高 4%（77 px）
    expect(46 * 1.25 + l.box!.padY * 2).toBeCloseTo(77, 0);
    const css = lookCss(l);
    expect(css.left).toBe("50%");
    expect(css.top).toBe("64.01%");
    expect(css.fontSize).toBe("4.26cqw");
    expect(css.background).toBe("rgba(0, 0, 0, 0.25)");
    expect(css.transform).toBe("translate(-50%, -50%)");
  });

  it("創作短片：小字 54 px 在 y 1400；角色分色時底框加深到 50%；第二人淺藍", () => {
    expect(cardLook(dialog, CREATIVE_LOOK)).toMatchObject({ fontSize: 54, y: 1400, fontWeight: 700 });
    expect(cardLook(dialog, CREATIVE_LOOK).box!.opacity).toBe(0.27);
    expect(cardLook({ ...dialog, role: "second" }, CREATIVE_LOOK, { roles: true })).toMatchObject({ color: "#7FE0FF", box: { opacity: 0.5 } });
  });

  it("創作短片的黃色大字、人物標籤、花字、內心話", () => {
    const big = cardLook({ id: "b", kind: "big", bigUse: "summary", start: 0, end: 1, text: "清爽又解渴" }, CREATIVE_LOOK);
    expect(big).toMatchObject({ fontSize: 140, y: 1250, color: "#F7F30B", shadow: "hard" });
    const label = cardLook({ id: "l", kind: "label", start: 0, end: 1, text: "老闆" }, CREATIVE_LOOK);
    expect(label).toMatchObject({ fontSize: 100, y: 640, color: "#F7F30B" });
    const v = cardLook({ id: "v", kind: "variety", varietyType: "reaction", start: 0, end: 1, text: "蛤?!" }, CREATIVE_LOOK);
    expect(v).toMatchObject({ color: "#FF6B5E", stroke: 10, angle: -5 });
    expect(lookCss(v).transform).toBe("translate(-50%, -50%) rotate(-5deg)");
    expect(lookCss(v).WebkitTextStroke).toContain("#000");
    const inner = cardLook({ id: "i", kind: "variety", varietyType: "inner", start: 0, end: 1, text: "(我才90後)" }, CREATIVE_LOOK);
    expect(inner).toMatchObject({ color: "#222222", box: { color: "#FFFFFF", opacity: 1 } });
  });

  it("節目短片的開場標題：粗明體、字距拉開、寬 80% 的深色底，在上方 15%；重點字白字黑邊", () => {
    const t = cardLook({ id: "t", kind: "big", bigUse: "title", start: 0, end: 3, text: "夜市一定要吃\n這個？！" }, SHOW_LOOK);
    expect(t).toMatchObject({ font: "serif", y: 288, color: "#FFFFFF" });
    expect(t.letterSpacing).toBeGreaterThan(0);
    expect(t.box!.width).toBe(864);
    expect(lookCss(t).width).toBe("80cqw");
    const e = cardLook({ id: "e", kind: "big", start: 0, end: 1, text: "少甜" }, SHOW_LOOK);
    expect(e).toMatchObject({ color: "#FFFFFF", stroke: 8, shadow: null });
  });

  it("使用者改過的數字會用在預覽上", () => {
    expect(cardLook(dialog, { ...SHOW_LOOK, dialogSize: 54, dialogY: 1300 })).toMatchObject({ fontSize: 54, y: 1300 });
  });

  it("同一時間的字卡依層排好（小字在最下面）", () => {
    const cards: Card[] = [
      { id: "v", kind: "variety", start: 0, end: 2, text: "蛤?!" },
      dialog,
      { id: "b", kind: "big", start: 0.5, end: 2, text: "重點" },
    ];
    expect(cardsAt(cards, 0.6).map((c) => c.id)).toEqual(["d1", "b", "v"]);
    expect(cardsAt(cards, 1.5).map((c) => c.id)).toEqual(["b", "v"]);
  });
});

describe("字卡合成和編輯", () => {
  const cues = [
    { start: 0, end: 2, text: "為什麼你們不愛喝" },
    { start: 2, end: 4, text: "它喝起來就有一點" },
    { start: 4, end: 6, text: "就是很解渴啊" },
  ];

  it("大字要收起小字時，同一時間的小字剪掉；保留的不動", () => {
    const extras: Card[] = [
      { id: "t", kind: "big", bigUse: "title", start: 0, end: 2, text: "為什麼不愛喝", hideDialog: true },
      { id: "s", kind: "big", bigUse: "complete", start: 3, end: 4, text: "海鹽", hideDialog: false },
      { id: "e", kind: "big", bigUse: "emotion", start: 4.2, end: 5, text: "太解渴了!!", hideDialog: true },
    ];
    const all = resolveCards(cues, extras);
    const dialogs = all.filter((c) => c.kind === "dialog");
    expect(dialogs.map((d) => [d.text, d.start, d.end])).toEqual([
      ["它喝起來就有一點", 2, 4],
      ["就是很解渴啊", 5, 6],
    ]);
    expect(all.filter((c) => c.kind === "big")).toHaveLength(3);
  });

  it("角色寫在字幕句上，合成時變成小字的角色", () => {
    const all = resolveCards([{ ...cues[0], role: "second" as const }], []);
    expect(all[0].role).toBe("second");
  });

  it("新增、換種類、內心話：種類和預設值照風格", () => {
    expect(hidesDialogByDefault("title", "creative")).toBe(true);
    expect(hidesDialogByDefault("summary", "creative")).toBe(false);
    expect(hidesDialogByDefault("title", "show")).toBe(false);
    const t = makeCard("title", 0, "show");
    expect(t).toMatchObject({ kind: "big", bigUse: "title", end: 3 });
    expect(kindValue(makeCard("emphasis", 1, "show"))).toBe("emphasis");
    const big = makeCard("big", 1, "creative", "0糖");
    const v = changeKind(big, "inner", "creative");
    expect(v).toMatchObject({ id: big.id, kind: "variety", varietyType: "inner", text: "0糖", start: 1, end: big.end });
  });

  it("字卡存在瀏覽器，同一支影片才拿回來", () => {
    const f = { name: "clip.mp4", size: 100 };
    saveExtras(f, [makeCard("big", 1, "creative", "0糖")]);
    expect(loadExtras(f).map((c) => c.text)).toEqual(["0糖"]);
    expect(loadExtras({ name: "clip.mp4", size: 99 })).toEqual([]);
    saveExtras(f, []);
    expect(loadExtras(f)).toEqual([]);
  });
});

describe("檢查照風格", () => {
  it("節目短片：全形問號可以、中英文要空格、沒有花字和人物標籤；一行一個畫面", () => {
    const cards: Card[] = [
      { id: "a", kind: "dialog", start: 0, end: 1, text: "Ruben 可以嗎？", position: { x: 540, y: 1229 } },
      { id: "b", kind: "dialog", start: 1, end: 2, text: "Ane哪一個少糖", position: { x: 540, y: 1229 } },
      { id: "c", kind: "dialog", start: 2, end: 2.3, text: "咦", position: { x: 540, y: 1229 } },
      { id: "t", kind: "big", bigUse: "title", start: 0, end: 3, text: "一\n二\n三" },
      { id: "v", kind: "variety", start: 3, end: 4, text: "蛤" },
    ];
    const v = checkCards(cards, { style: "show", dialogPosition: { x: 540, y: 1229 } });
    const rules = (id: string) => v.filter((x) => x.cardIds.includes(id)).map((x) => x.rule);
    expect(rules("a")).toEqual([]);
    expect(rules("b")).toContain("cjk-latin-space");
    // 單字反應自成一行可以；太短只提醒
    expect(rules("c")).not.toContain("dialog-too-short");
    expect(v.find((x) => x.cardIds.includes("c") && x.rule === "dialog-too-short-time")?.severity).toBe("warn");
    expect(rules("t")).toContain("title-lines");
    expect(rules("v")).toContain("show-no-kind");
  });

  it("創作短片照舊：小字不能有問號", () => {
    const v = checkCards([{ id: "a", kind: "dialog", start: 0, end: 1, text: "可以嗎?" }]);
    expect(v.map((x) => x.rule)).toContain("dialog-punct");
  });
});

describe("匯出 Premiere 照風格", () => {
  const cards: Card[] = [
    { id: "d1", kind: "dialog", start: 0, end: 1.5, text: "比如講你叫冷飲" },
    { id: "t", kind: "big", bigUse: "title", start: 0, end: 3, text: "夜市一定要吃這個？！" },
  ];

  it("節目短片：小字 46 px 在 y 1229，標題用 Noto Serif TC，面板 JSON 的檢查照節目短片", () => {
    expect(styleOf(cards[0], false, SHOW_LOOK)).toMatchObject({ fontSize: 46, position: { x: 540, y: 1229 }, fontFamily: "Noto Sans TC", box: { opacity: 0.25, rounded: true } });
    expect(styleOf(cards[1], false, SHOW_LOOK)).toMatchObject({ fontFamily: "Noto Serif TC", template: "subtitle-show-big-title" });
    const doc = exportPanelJson(cards, { frameRate: { fps: 30 }, look: SHOW_LOOK });
    expect(doc.cards.find((c) => c.id === "d1")!.position).toEqual({ x: 540, y: 1229 });
    expect(doc.checks.map((c) => c.rule)).not.toContain("fullwidth-punct");
    const xml = buildPremiereFiles(cards, { frameRate: { fps: 30 }, look: SHOW_LOOK }).find((f) => f.name.endsWith("cards.xml"))!.content;
    expect(xml).toContain("Noto Serif TC");
    // y 1229 換成以畫面中心為 0 的比例
    expect(xml).toContain(`<vert>${((1229 - 960) / 1920).toFixed(4)}</vert>`);
  });

  it("沒給風格時照《短影片字幕標準》（原本的行為）", () => {
    expect(styleOf(cards[0])).toMatchObject({ fontSize: 54, position: { x: 540, y: 1400 } });
    expect(styleOf(cards[0], false, CREATIVE_LOOK)).toMatchObject({ fontSize: 54, position: { x: 540, y: 1400 }, fontFamily: "Source Han Sans TC" });
  });
});

describe("字卡建議的費用", () => {
  it("一分鐘的短影片只要幾美分，越長越貴", () => {
    const one = cardsAiCost(60);
    expect(one).toBeGreaterThan(0.01);
    expect(one).toBeLessThan(0.15);
    expect(cardsAiCost(180)).toBeGreaterThan(one);
  });
});
