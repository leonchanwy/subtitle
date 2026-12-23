// 免費加馬來文：貼給 Claude 的題目、貼回來的回答。句子是編的。
import { describe, expect, it } from "vitest";
import { malayAsk, malayTake, needMalay, withoutMalay } from "../lib/pipeline/freeMalay";
import type { ProofCue } from "../lib/proofread";

const O = { presetId: "ccy-long" as const, glossary: { people: "", brands: "", malaysia: "夜市 | pasar malam", other: "" }, people: ["Aina", "小美 → Siew Mei"] };
const C: ProofCue[] = [
  { start: 0, end: 2, text: "我們去夜市吃飯" },
  { start: 2, end: 3, text: "因為" },
  { start: 3, end: 5, text: "很便宜" },
  { start: 6, end: 7, text: "小美你吃過嗎？" },
  { start: 7, end: 8, text: "蝦米碗糕" },
];
const code = (ask: string) => /「代碼 (\w+)」/.exec(ask)![1];
const answer = (ask: string, ...rows: string[]) => ["```", `代碼 ${code(ask)}`, ...rows, "完", "```"].join("\n");

describe("題目", () => {
  it("一句一行：編號、最多幾個字、中文；同一句話切開的標出來；只列這份用得到的人名", () => {
    const ask = malayAsk(C, O);
    expect(ask).toMatch(/\n1\|\d+\|我們去夜市吃飯\n/);
    expect(ask).toMatch(/\n3\+\|\d+\|很便宜\n/);
    expect(ask).toContain("小美 → Siew Mei");
    expect(ask).not.toContain("Aina");
    expect(ask).toContain("夜市 → pasar malam");
    expect(ask).toContain("馬來文行不能有中文字"); // 寫法規則和付費版同一份
  });
  it("補幾句的時候，寫好的只當前後文；都有了就不用問", () => {
    const some = C.map((c, i) => ({ ...c, sub: i === 3 ? "" : "Ayat" }));
    expect(needMalay(some)).toEqual([3]);
    const ask = malayAsk(some, O);
    expect(ask).toContain("（不用寫）　很便宜");
    expect(ask).not.toContain("我們去夜市吃飯");
    expect(needMalay([{ start: 0, end: 1, text: "你好", sub: "Hai" }, { start: 1, end: 2, text: "OK", sub: "" }])).toEqual([]);
    expect(() => malayAsk(C.map((c) => ({ ...c, sub: "Ayat" })), O)).toThrow("每一句都有第二行了");
  });
});

describe("收回答", () => {
  const ask = malayAsk(C, O);
  it("照編號放上去，標點、大小寫、問號照規則整理；寫不出來的請人看", () => {
    const r = malayTake(answer(ask, "1|kami makan di pasar malam.", "2|sebab", "3+|40|ia sangat murah", "4|Siew Mei, awak pernah makan", "5|? 看不出在講什麼"), C, O);
    expect(r.cues.map((c) => c.sub)).toEqual(["Kami makan di pasar malam", "Sebab", "Ia sangat murah", "Siew Mei awak pernah makan?", ""]);
    expect(r.cues.map((c) => c.text)).toEqual(C.map((c) => c.text));
    expect([r.wrote, r.check, r.left]).toEqual([4, 1, 0]);
    expect(r.cues[4].review).toMatchObject({ status: "unsure", reason: "馬來文：Claude 寫不出來，看不出在講什麼" });
    expect(needMalay(r.cues)).toEqual([]); // 說寫不出來的不再問
    expect(withoutMalay(r.cues)).toEqual(C);
  });
  it("沒寫完：寫好的先收，剩下的再請它補", () => {
    const r = malayTake(answer(ask, "1|Kami makan di pasar malam", "2|Sebab").replace("完\n", ""), C, O);
    expect([r.wrote, r.left]).toEqual([2, 3]);
    const again = malayAsk(r.cues, O);
    expect(again).toMatch(/\n3\+?\|\d+\|很便宜/);
    const r2 = malayTake(answer(again, "3|Sangat murah", "4|Siew Mei pernah makan?", "5|Kuih apa ini"), r.cues, O);
    expect(r2.cues.map((c) => c.sub)).toEqual(["Kami makan di pasar malam", "Sebab", "Sangat murah", "Siew Mei pernah makan?", "Kuih apa ini"]);
    expect(r2.left).toBe(0);
  });
  it("等的時候改過字、切開過：那幾句先空著，其他照樣放對句子", () => {
    const now = [{ ...C[0], text: "我們昨天去夜市" }, { ...C[1] }, { start: 3, end: 4, text: "很" }, { start: 4, end: 5, text: "便宜" }, C[3], C[4]];
    const r = malayTake(answer(ask, "1|Kami", "2|Sebab", "3|Sangat murah", "4|Pernah makan?", "5|Kuih"), now, O, C);
    expect(r.cues.map((c) => c.sub)).toEqual(["", "Sebab", "", "", "Pernah makan?", "Kuih"]);
    expect(r.left).toBe(3);
  });
  it("貼錯東西：說得出是什麼錯", () => {
    expect(() => malayTake(" ", C, O)).toThrow("還沒有複製到東西");
    expect(() => malayTake(ask, C, O)).toThrow("這是要給 Claude 的指令");
    expect(() => malayTake("代碼 zzz\n1|Kami", C, O)).toThrow("另一份字幕");
    expect(() => malayTake("好的，我來幫你翻譯", C, O)).toThrow("看不懂這個回答");
  });
});
