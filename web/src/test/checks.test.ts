// 交片前檢查：每種問題至少一個例子（句子都是自己編的）
import { describe, expect, it } from "vitest";
import { type CheckCue, type IssueKind, groupIssues, issueSummary, loadToTraditional, malayBudget, runChecks, simplifiedFixer, stuckRuns } from "../lib/checks";
import { basePreset } from "../lib/presets";

const ccy = basePreset("ccy-long");
const malay = ccy.malay!;
const pairs: [string, string][] = [
  ["西西歪", "CCY"],
  ["小胖", "Lim Li"],
  ["Zaza", "Zaza"],
];

/** 一句 1.5 秒的雙語字幕 */
const cue = (text: string, ms?: string, start = 0, end = 1.5): CheckCue => ({ start, end, text, ms });
const kinds = (cues: CheckCue[], opts: Parameters<typeof runChecks>[2] = {}) => runChecks(cues, ccy, { pairs, ...opts }).map((x) => x.kind);
const only = (c: CheckCue, opts: Parameters<typeof runChecks>[2] = {}): IssueKind[] => [...new Set(kinds([c], opts))];

describe("中文行的檢查", () => {
  it("沒有問題的雙語句子不會被列出來", () => {
    expect(kinds([cue("我們一起搭 LRT 過去", "Kita naik LRT sama-sama"), cue("你最喜歡哪一站？", "Stesen mana awak paling suka?", 1.5, 3)])).toEqual([]);
  });

  it("中文超過 14 字算太長；英文單字和數字各算一個字", () => {
    expect(only(cue("我覺得那個時候大家都不太敢出門吃東西"))).toEqual(["zhLong"]);
    expect(only(cue("搭 LRT 去 KLCC 要多久"))).toEqual([]);
  });

  it("停留不到 0.8 秒算太短", () => {
    const issues = runChecks([cue("好啊", undefined, 0, 0.5)], ccy);
    expect(issues.map((x) => x.kind)).toEqual(["short"]);
    expect(issues[0].msg).toContain("0.50 秒");
  });

  it("和上一句時間重疊", () => {
    expect(kinds([cue("先去吃飯", undefined, 0, 2), cue("然後去逛街", undefined, 1.5, 3)])).toEqual(["overlap"]);
  });

  it("審片的人常要求改的寫法：講的語言寫華語、數字寫萬，只在 CCY 風格提醒；中文歌、4K 照舊", () => {
    const msg = (t: string, p = ccy) => runChecks([cue(t)], p).filter((x) => x.kind === "variant").map((x) => x.msg);
    expect(msg("他會講中文嗎？")).toEqual(["講的語言寫「華語」，不寫「中文」「華文」"]);
    expect(msg("你會中文嗎？")).toHaveLength(1);
    expect(msg("差不多 10K 追蹤者")).toEqual(["數字寫「萬」，不寫「k」（10k 寫 1 萬）"]);
    for (const t of ["我會唱中文歌", "他會講中文版的", "用 4K 拍的", "跑了 10k 路跑", "買了 iPhone 15", "我會講華語", "3kg 的米"]) expect(msg(t), t).toEqual([]);
    expect(msg("他會講中文嗎？", basePreset("long"))).toEqual([]);
    expect(msg("您和妳")).toEqual(["「您」要寫「你」", "「妳」要寫「你」"]);
  });
  it("SRT SOP 寫明不上字幕的：開場、開頭的業配、只有笑聲；「本集是由」兩邊說法不一樣，不提醒", () => {
    const no = (t: string, start = 20, p = ccy) => runChecks([{ start, end: start + 1.5, text: t }], p).filter((x) => x.kind === "noSub").map((x) => x.msg);
    expect(no("歡迎大家回到種族奇事")).toEqual(["開場「歡迎回到種族奇事」不上字幕"]);
    expect(no("某某牌冠名贊助播出")).toEqual(["開頭的業配台詞不上字幕"]);
    expect(no("哈哈哈哈", 900)).toEqual(["只有笑聲，不用上字幕"]);
    for (const [t, at] of [["本集是由", 20], ["歡迎回到我家", 900], ["哈哈你很好笑", 20], ["他們是我們的冠名贊助商", 900]] as const) expect(no(t, at), t).toEqual([]);
    expect(no("哈哈哈哈", 900, basePreset("long"))).toEqual([]);
    const word = (t: string) => runChecks([cue(t)], ccy).filter((x) => x.kind === "variant").length;
    expect(["他是伊斯蘭教", "我們也會講華文啊", "這是伊斯蘭教的規定", "他是穆斯林", "我的華文老師"].map(word)).toEqual([1, 1, 0, 0, 0]);
  });
  it("用字表：什麽、那麽、禮劵、无聊要改", () => {
    // 「喔、它」這種習慣寫法只自動套用，人自己打的不列出來
    const issues = runChecks([cue("你在說什麽"), cue("那麽我們走吧"), cue("送你一張禮劵"), cue("好无聊喔"), cue("它很好吃")], ccy);
    expect(issues.filter((x) => x.kind === "variant").map((x) => x.msg)).toEqual(["「什麽」要寫「什麼」", "「那麽」要寫「那麼」", "「禮劵」要寫「禮券」", "「无聊」要寫「無聊」"]);
  });

  it("中文用了半形問號", () => {
    expect(only(cue("你要去嗎?"))).toContain("halfQ");
  });

  it("只有語助詞的短句列出來，有反應作用的「蛤？」不算", () => {
    expect(only(cue("嗯"))).toEqual(["filler"]);
    expect(only(cue("對 對"))).toEqual(["filler"]);
    expect(only(cue("蛤？"))).toEqual([]);
  });

  it("金額 RM 5 要寫成 RM5", () => {
    expect(only(cue("一杯 RM 5 而已", "Secawan RM5 saja"))).toEqual(["money"]);
    expect(only(cue("一杯 RM5 而已", "Secawan RM 5 saja"))).toEqual(["money"]);
  });

  it("前後或中間有多餘的空格", () => {
    expect(only(cue("我們  走吧"))).toEqual(["space"]);
    expect(only(cue(" 我們走吧"))).toEqual(["space"]);
  });

  it("多了一行", () => {
    expect(only(cue("我們走吧", "Jom pergi\nJom pergi"))).toEqual(["lines"]);
  });

  it("簡體字：OpenCC 轉成繁體後不一樣就列出來；台、周末、了解這些繁體也常用的字不算", async () => {
    const toTraditional = await loadToTraditional();
    const issues = runChecks([cue("我们去吃饭"), cue("台灣的周末很熱"), cue("我了解他的意思"), cue("這個很无聊")], ccy, { toTraditional });
    const simp = issues.filter((x) => x.kind === "simplified");
    expect(simp.map((x) => x.i)).toEqual([0, 3]);
    expect(simp[0].msg).toContain("我們去吃飯");
  });

  it("包裝轉換器時只套用真正的簡體字", () => {
    const fake = (s: string) => s.replace("台", "臺").replace("们", "們");
    const fix = simplifiedFixer(fake);
    expect(fix("台灣")).toBe("台灣");
    expect(fix("我们在台灣")).toBe("我們在台灣");
  });
});

describe("馬來文行的檢查", () => {
  it("超過 42 個字元算太長", () => {
    const long = "Saya rasa sebab mereka tidak berani berjemur bawah matahari";
    expect(only(cue("他們不敢曬太陽", long, 0, 4))).toEqual(["msLong"]);
  });

  it("每秒超過 35 個字元算太快，訊息寫出這句最多幾個字元；停留很短的句子至少給 24 個", () => {
    const issues = runChecks([cue("最主要是我們去的地方", "Yang paling penting ialah tempat kita pergi", 0, 1)], ccy);
    expect(issues.map((x) => x.kind)).toEqual(["msFast"]);
    expect(issues[0].msg).toContain("最多 35 個");
    // 0.5 秒照每秒 35 個只有 17 個，寫不下意思；24 個以內不算太快
    expect(only(cue("你會幾點到", "Pukul berapa awak sampai", 0, 0.8))).toEqual([]);
  });

  it("馬來文句子中間有逗號、句號", () => {
    expect(only(cue("對 而且很熱", "Ya, panas"))).toEqual(["msPunct"]);
    expect(only(cue("沒關係 走吧", "Tak apa. Jom"))).toEqual(["msPunct"]);
    expect(only(cue("十四塊九毛九", "RM14.99"))).toEqual([]);
  });

  it("句尾有空格、句號，或用了全形問號", () => {
    expect(only(cue("好啊", "Boleh "))).toEqual(["space"]);
    expect(only(cue("好啊", "Boleh."))).toEqual(["msPunct"]);
    expect(only(cue("可以嗎？", "Boleh？"))).toContain("msPunct");
  });

  it("中文是問句，馬來文也要有 ?；反過來也一樣", () => {
    const a = runChecks([cue("你要去嗎？", "Awak nak pergi")], ccy);
    expect(a.map((x) => x.kind)).toEqual(["msQ"]);
    expect(a[0].msg).toContain("也要加 ?");
    expect(only(cue("我要去", "Saya nak pergi?"))).toEqual(["msQ"]);
  });

  it("句首要大寫、統一用 saja", () => {
    expect(only(cue("我們走吧", "jom pergi"))).toEqual(["msCase"]);
    // 一句話被切開的後半句可以小寫開頭
    expect(only({ ...cue("海邊玩水", "main air di pantai"), cont: true })).toEqual([]);
    expect(only(cue("只是這樣", "Macam itu sahaja"))).toEqual(["msWord"]);
  });

  it("對照表：中文有「小胖」，馬來文要寫 Lim Li；兩邊一樣的來賓名字不檢查", () => {
    const issues = runChecks([cue("小胖來了", "Xiao Pang sudah sampai"), cue("小胖來了", "Lim Li sudah sampai", 2, 3.5), cue("Zaza 來了", "Dia sudah sampai", 4, 5.5)], ccy, { pairs });
    expect(issues.map((x) => [x.i, x.kind])).toEqual([[0, "glossary"]]);
    expect(issues[0].msg).toBe("「小胖」的馬來文要寫「Lim Li」");
  });

  it("華馬混講：講馬來文的句子照馬來文規則檢查，不算中文字數", () => {
    const c: CheckCue = { start: 0, end: 3, text: "saya nak makan dekat kedai mamak.", lang: "ms" };
    expect(only(c)).toEqual(["msPunct", "msCase"]);
    const long: CheckCue = { start: 0, end: 1.2, text: "Saya nak makan nasi lemak dekat kedai mamak sebelah rumah", lang: "ms" };
    expect(only(long)).toEqual(["msLong", "msFast"]);
  });
});

describe("同一句一直重複（機器聽壞了）", () => {
  const same = (n: number, text: string, from = 10, len = 1) => Array.from({ length: n }, (_, k) => cue(text, undefined, from + k * len, from + (k + 1) * len));
  it("連續四條以上、加起來四秒以上才報，只報在第一條，說到哪裡為止", () => {
    const cues = [cue("歡迎收看", undefined, 0, 1.5), ...same(26, "我先來唱"), cue("好聽嗎？", undefined, 40, 41)];
    const got = runChecks(cues, ccy).filter((x) => x.kind === "stuck");
    expect(got).toEqual([{ i: 1, kind: "stuck", msg: "同一句連續 26 條（到 0:36），多半是機器聽壞了，這一段要重聽" }]);
    expect(issueSummary(got)).toBe("1 句一直重複");
  });
  it("正常的不報：剪輯切開的一兩條、真的講三次、快快喊四次、短短的「對」、中間隔開的、不同句", () => {
    expect(stuckRuns(same(3, "謝謝大家"))).toEqual([]);
    expect(stuckRuns(same(5, "快點快點", 0, 0.6))).toEqual([]);
    expect(stuckRuns(same(8, "對對"))).toEqual([]);
    expect(stuckRuns([0, 5, 10, 15].map((t) => cue("你覺得呢", undefined, t, t + 1)))).toEqual([]);
    expect(stuckRuns(["我先來唱", "你先來唱", "我先來唱", "你先來唱"].map((x, k) => cue(x, undefined, k, k + 1)))).toEqual([]);
  });
  it("標點、空格、大小寫不一樣也算同一句；空白的字幕不算", () => {
    expect(stuckRuns(["I am here", "i am here.", "I am here!", "I am  here"].map((x, k) => cue(x, undefined, k, k + 1)))).toEqual([{ i: 0, n: 4, end: 4 }]);
    expect(stuckRuns(same(9, " "))).toEqual([]);
  });
});

describe("閱讀速度和摘要", () => {
  it("馬來文上限照停留時間算：最少 24 個、1 秒 35 個、1.5 秒以上 50 個；沒設最少的風格是 10 個", () => {
    expect(malayBudget(0.4, malay)).toEqual({ target: 24, max: 24 });
    expect(malayBudget(1, malay)).toEqual({ target: 24, max: 35 });
    expect(malayBudget(1.5, malay)).toEqual({ target: 36, max: 50 });
    expect(malayBudget(3, malay)).toEqual({ target: 50, max: 50 });
    expect(malayBudget(0.1, { ...malay, minChars: undefined }).max).toBe(10);
  });

  it("依種類分組，一行摘要同一句只算一次", () => {
    const issues = runChecks([cue("你在說什麽什麽", undefined, 0, 0.5), cue("好无聊", undefined, 0.5, 0.9), cue("我覺得那個時候大家都不太敢出門吃東西", undefined, 1, 3)], ccy);
    expect(groupIssues(issues).map((g) => g.kind)).toEqual(["zhLong", "short", "variant"]);
    expect(issueSummary(issues)).toBe("1 句中文太長、2 句停留太短、2 句用字");
    expect(issueSummary([])).toBe("");
  });
});
