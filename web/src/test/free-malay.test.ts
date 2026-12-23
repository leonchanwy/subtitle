// 免費加馬來文：貼給 Claude 的題目、貼回來的回答。句子是編的。
import { beforeEach, describe, expect, it } from "vitest";
import { asksOf, malayAsk, malayTake, needMalay, withoutMalay } from "../lib/pipeline/freeMalay";
import type { ProofCue } from "../lib/proofread";

const O = { presetId: "ccy-long" as const, glossary: { people: "", brands: "", malaysia: "夜市 | pasar malam", other: "" }, people: ["Aina", "小美 → Siew Mei", "小美"] };
const C: ProofCue[] = [
  { start: 0, end: 2, text: "我們去夜市吃飯" },
  { start: 2, end: 3, text: "因為" },
  { start: 3, end: 5, text: "很便宜" },
  { start: 6, end: 7, text: "小美你吃過嗎？" },
  { start: 7, end: 8, text: "蝦米碗糕" },
];
/** 每個測試一份新的字幕：問過的會記在這一頁 */
let doc = "";
let n = 0;
beforeEach(() => void (doc = `t${++n}`));
const code = (ask: string) => /「代碼 (\w+)」/.exec(ask)![1];
const answer = (ask: string, ...rows: string[]) => ["```", `代碼 ${code(ask)}`, ...rows, "完", "```"].join("\n");
const subs = (cues: ProofCue[]) => cues.map((c) => c.sub);

describe("題目", () => {
  it("一句一行：編號、最多幾個字、中文；同一句話切開的標出來；只列這份用得到的人名", () => {
    const ask = malayAsk(doc, C, O);
    expect(ask).toMatch(/\n1\|\d+\|我們去夜市吃飯\n/);
    expect(ask).toMatch(/\n3\+\|\d+\|很便宜\n/);
    expect(ask).toMatch(/中文 → 馬來文）：小美 → Siew Mei\n/);
    expect(ask).not.toContain("Aina");
    expect(ask).toContain("夜市 → pasar malam");
    expect(ask).toContain("馬來文行不能有中文字"); // 寫法規則和付費版同一份
  });
  it("補幾句的時候，寫好的只當前後文；都有了就不用問", () => {
    const some = C.map((c, i) => ({ ...c, sub: i === 3 ? "" : "Ayat" }));
    expect(needMalay(some)).toEqual([3]);
    const ask = malayAsk(doc, some, O);
    expect(ask).toContain("（不用寫）　很便宜");
    expect(ask).not.toContain("我們去夜市吃飯");
    expect(needMalay([{ start: 0, end: 1, text: "你好", sub: "Hai" }, { start: 1, end: 2, text: "OK", sub: "" }])).toEqual([]);
    expect(() => malayAsk(doc, C.map((c) => ({ ...c, sub: "Ayat" })), O)).toThrow("每一句都有第二行了");
  });
});

describe("收回答", () => {
  it("照編號放上去，標點、大小寫、問號照規則整理；寫不出來的請人看", () => {
    const ask = malayAsk(doc, C, O);
    const r = malayTake(doc, answer(ask, "1|kami makan di pasar malam.", "2|sebab", "3+|40|ia sangat murah", "4|Siew Mei, awak pernah makan", "5|24|? 看不出在講什麼"), C, O);
    expect(subs(r.cues)).toEqual(["Kami makan di pasar malam", "Sebab", "Ia sangat murah", "Siew Mei awak pernah makan?", ""]);
    expect(r.cues.map((c) => c.text)).toEqual(C.map((c) => c.text));
    expect([r.wrote, r.check, r.left]).toEqual([4, 1, 0]);
    expect(r.cues[4].review).toMatchObject({ status: "unsure", reason: "馬來文：Claude 寫不出來，看不出在講什麼" });
    expect(withoutMalay(r.cues)).toEqual(C);
  });
  it("表格、粗體、把中文或字元數一起抄回來、全形直線：都收得乾淨", () => {
    const ask = malayAsk(doc, C, O);
    const said = `好的，以下是翻譯：\n\n**代碼 ${code(ask)}**\n\n| 編號 | 馬來文 |\n|---|---|\n| 1 | Kami makan di pasar malam |\n**2**|Sebab\n**3|Sangat murah**\n4｜小美你吃過嗎？｜Siew Mei pernah makan?\n5|Kuih apa ini|26\n\n完`;
    expect(subs(malayTake(doc, said, C, O).cues)).toEqual(["Kami makan di pasar malam", "Sebab", "Sangat murah", "Siew Mei pernah makan?", "Kuih apa ini"]);
  });
  it("每一句都把中文一起抄回來：照收，不會當成是中文的回答", () => {
    const ask = malayAsk(doc, C, O);
    expect(subs(malayTake(doc, answer(ask, ...C.map((c, i) => `${i + 1}|${c.text}|Ayat ${"abcde"[i]}`)), C, O).cues)).toEqual(["Ayat a", "Ayat b", "Ayat c", "Ayat d?", "Ayat e"]);
    expect(() => malayTake(doc, C.map((c, i) => `${i + 1}|${c.text}`).join("\n"), C, O)).toThrow("這是中文的回答");
  });
  it("有一句留空：就是那一句沒有，後面的不會往前遞補", () => {
    const ask = malayAsk(doc, C, O);
    const r = malayTake(doc, answer(ask, "1|Kami makan", "2|", "3|Sangat murah", "4|Pernah makan?", "5|"), C, O);
    expect(subs(r.cues)).toEqual(["Kami makan", "", "Sangat murah", "Pernah makan?", ""]);
    expect(r.left).toBe(2);
  });
  it("分兩次答完，中間先切開了一句：第二段有沒有寫代碼都放對句子", () => {
    for (const head of [(c: string) => `代碼 ${c}\n`, () => "接著寫：\n"]) {
      doc = `t${++n}`;
      const ask = malayAsk(doc, C, O);
      const first = malayTake(doc, answer(ask, "1|Kami makan di pasar malam", "2|Sebab").replace("完\n", ""), C, O);
      expect([first.wrote, first.left]).toEqual([2, 3]);
      const [a, ...rest] = first.cues;
      const cut = [{ ...a, end: 1, text: "我們去", sub: "Kami makan" }, { start: 1, end: 2, text: "夜市吃飯", sub: "Di pasar malam" }, ...rest];
      const r = malayTake(doc, `${head(code(ask))}3|Sangat murah\n4|Pernah makan?\n5|Kuih apa ini\n完`, cut, O);
      expect(subs(r.cues)).toEqual(["Kami makan", "Di pasar malam", "Sebab", "Sangat murah", "Pernah makan?", "Kuih apa ini"]);
      expect(r.left).toBe(0);
    }
  });
  it("重新複製剩下的那幾句：整句英文的也算；舊的那份回答晚一點才貼，一樣放得對", () => {
    const mix: ProofCue[] = [C[0], C[2], { start: 8, end: 9, text: "Oh my god" }, { start: 9, end: 10, text: "走吧" }];
    const one = malayAsk(doc, mix, O);
    const r = malayTake(doc, answer(one, "1|Kami makan"), mix, O);
    expect(r.left).toBe(3);
    const two = malayAsk(doc, r.cues, O);
    expect(two).toMatch(/\n3\|\d+\|Oh my god\n/);
    expect(code(two)).not.toBe(code(one));
    const late = malayTake(doc, answer(one, "1|Lain", "2|Murah"), r.cues, O); // 第一份的後半
    expect(subs(late.cues)).toEqual(["Kami makan", "Murah", "", ""]); // 已經有的不蓋掉
    expect(subs(malayTake(doc, answer(two, "2|Beza", "3|Ya Tuhan", "4|Jom"), late.cues, O).cues)).toEqual(["Kami makan", "Murah", "Ya Tuhan", "Jom"]);
  });
  it("等的時候改過字、切開過：那幾句先空著，其他照樣放對句子", () => {
    const ask = malayAsk(doc, C, O);
    const now = [{ ...C[0], text: "我們昨天去夜市" }, { ...C[1] }, { start: 3, end: 4, text: "很" }, { start: 4, end: 5, text: "便宜" }, C[3], C[4]];
    const r = malayTake(doc, answer(ask, "1|Kami", "2|Sebab", "3|Sangat murah", "4|Pernah makan?", "5|Kuih"), now, O);
    expect(subs(r.cues)).toEqual(["", "Sebab", "", "", "Pernah makan?", "Kuih"]);
    expect(r.left).toBe(3);
  });
  it("寫不出來的不再問；中文改對了就再問；重新整理過也記得", () => {
    const ask = malayAsk(doc, C, O);
    const r = malayTake(doc, answer(ask, "1|Kami", "2|Sebab", "3|Murah", "4|Pernah?", "5|? 不懂"), C, O);
    expect(needMalay(r.cues, asksOf(doc))).toEqual([]);
    const fixed = r.cues.map((c, i) => (i === 4 ? { ...c, text: "這是什麼糕" } : c));
    expect(needMalay(fixed, asksOf(doc))).toEqual([4]);
    expect(JSON.parse(sessionStorage.getItem("atsub.malayAsked")!).at(-1)).toMatchObject({ doc, cannot: [4], whole: true });
  });
  it("中文那行本來就要人聽的：原因留著，拿掉馬來文之後也還在", () => {
    const review = { status: "unsure" as const, suggestion: "我們去夜市吃飯", original: "我們去爺市吃飯", alt: "", reason: "兩家聽到的差很多" };
    const cues = [{ ...C[0], review }, ...C.slice(1)];
    const r = malayTake(doc, answer(malayAsk(doc, cues, O), "1|Kami makan di pasar", "2|Sebab", "3|Murah", "4|Pernah?", "5|Kuih"), cues, O);
    expect(r.cues[0].review).toMatchObject({ original: "我們去爺市吃飯", reason: "兩家聽到的差很多；馬來文：「夜市」的馬來文要寫「pasar malam」" });
    expect(withoutMalay(r.cues)[0].review).toEqual(review);
  });
  it("貼錯東西：說得出是什麼錯；對不上的不收", () => {
    const ask = malayAsk(doc, C, O);
    expect(() => malayTake(doc, " ", C, O)).toThrow("還沒有複製到東西");
    expect(() => malayTake(doc, ask, C, O)).toThrow("這是要給 Claude 的指令");
    expect(() => malayTake(doc, "代碼 zzz\n1|Kami", C, O)).toThrow("對不上這份字幕");
    expect(() => malayTake("別的字幕", "1|Kami\n2|Sebab", C, O)).toThrow("對不上這份字幕"); // 這一份沒複製過，又沒有代碼
    expect(() => malayTake(doc, "好的，我來幫你翻譯", C, O)).toThrow("看不懂這個回答");
  });
});
