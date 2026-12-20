import { describe, expect, it } from "vitest";
import { lineDivergence, markDivergence, pickThirdClips } from "../lib/pipeline/diverge";
import { computeFlags, containsTerm, flagCounts, isHighRisk, numberIn, punchlineReasons, unknownCapitalized } from "../lib/pipeline/flags";
import { applyGlossary, linesAffectedByGlossary, replaceTerms } from "../lib/pipeline/glossaryLayer";
import type { Candidate, LineRecord } from "../lib/pipeline/types";
import { lineId } from "../lib/pipeline/types";
import { simpleToTraditional } from "../lib/pipeline/normalize";

const cand = (source: Candidate["source"], text: string): Candidate => ({ source, provider: source, model: "m", text });
function line(n: number, start: number, end: number, a: string, b?: string, extra: Partial<LineRecord> = {}): LineRecord {
  return { id: lineId(n), start, end, candidates: [cand("main", a), ...(b !== undefined ? [cand("second", b)] : [])], source: a, lang: "zh", flags: [], status: "auto", ...extra };
}
const norm = { toTraditional: simpleToTraditional };
const limits = { maxChars: 14, minDuration: 0.8, msMaxChars: 42 };

describe("找分歧", () => {
  it("繁簡、數字寫法不同不算分歧", () => {
    expect(lineDivergence(line(1, 0, 1, "我們等了二十分鐘", "我们等了20分钟"), { normalize: norm }).agreement).toBe("same");
  });

  it("差一點是 minor，差很多是 diverge", () => {
    expect(lineDivergence(line(1, 0, 1, "我們明天去海邊", "我們明天去海灘"), { normalize: norm }).agreement).toBe("minor");
    expect(lineDivergence(line(1, 0, 1, "你要不要吃榴槤", "nak makan durian tak"), { normalize: norm }).agreement).toBe("diverge");
  });

  it("只有一家沒得比；某家沒聽到、另一家夠長算 diverge", () => {
    expect(lineDivergence(line(1, 0, 1, "大家好")).agreement).toBe("single");
    expect(lineDivergence(line(1, 0, 1, "我覺得可以", "")).agreement).toBe("diverge");
    expect(lineDivergence(line(1, 0, 1, "對", "")).agreement).toBe("same");
  });

  it("markDivergence 填分數、加旗標，可以重跑", () => {
    const once = markDivergence([line(1, 0, 1, "你要不要吃榴槤", "nak makan durian tak")], { normalize: norm });
    expect(once[0].flags).toEqual(["diverge"]);
    expect(once[0].diverge).toBe(1);
    expect(once[0].candidates[0].norm).toBe("你要不要吃榴槤");
    expect(markDivergence(once, { normalize: norm })[0].flags).toEqual(["diverge"]);
  });
});

describe("挑送第三家的片段", () => {
  const lines = markDivergence(
    [
      line(1, 0, 2, "第一句沒問題", "第一句沒問題"),
      line(2, 2.2, 3.5, "你叫阿花嗎", "kau nama Ahua"),
      line(3, 3.6, 5, "對我叫阿花", "betul saya Ahua"),
      line(4, 5.2, 7, "好的", "好的"),
      line(5, 40, 41, "最後這句差很多", "totally different words"),
    ],
    { normalize: norm },
  );

  it("相鄰的合成一段，帶上下文、補到最短秒數", () => {
    const clips = pickThirdClips(lines);
    expect(clips).toHaveLength(2);
    expect(clips[0].targetIds).toEqual(["l0002", "l0003"]);
    expect(clips[0].lineIds).toContain("l0001");
    expect(clips[0].end - clips[0].start).toBeLessThanOrEqual(10);
    expect(clips[1].end - clips[1].start).toBeGreaterThanOrEqual(5);
    expect(clips[1].targetIds).toEqual(["l0005"]);
  });

  it("句數上限：分數高的先挑", () => {
    expect(pickThirdClips(lines, { maxLines: 1 }).flatMap((c) => c.targetIds)).toHaveLength(1);
  });

  it("總秒數上限", () => {
    expect(pickThirdClips(lines, { maxTotalSec: 6 }).length).toBe(1);
  });
});

describe("高風險旗標", () => {
  it("人名：名單上的名字各家一致不標，只有一家寫出來要標", () => {
    const names = ["阿花", "Ahua", "Dayana"];
    const [same, diff, single] = computeFlags(
      [line(1, 0, 1, "阿花你好", "阿花你好"), line(2, 1, 2, "Dayana 你好", "Diana 你好"), line(3, 2, 3, "阿花來了")],
      { names, limits },
    );
    expect(same.flags).not.toContain("name");
    expect(diff.flags).toContain("name");
    expect(single.flags).toContain("name");
    expect(single.flagNotes?.name).toContain("只有一家");
  });

  it("名單上沒有、大寫開頭的英文字可能是人名", () => {
    expect(unknownCapitalized("我覺得 Kelvin 很好", [])).toEqual(["Kelvin"]);
    expect(unknownCapitalized("搭 LRT 去 OK", [])).toEqual([]);
    expect(unknownCapitalized("Saya suka makan", [])).toEqual([]);
  });

  it("英文名要整個字對上", () => {
    expect(containsTerm("Alibaba 很大", "Ali")).toBe(false);
    expect(containsTerm("Ali 來了", "Ali")).toBe(true);
  });

  it("數字、金額、時間；常見的「一起」「一樣」不算", () => {
    expect(numberIn("一杯 RM8")).toBe("8");
    expect(numberIn("我等了二十分鐘")).not.toBeNull();
    expect(numberIn("四點見")).not.toBeNull();
    expect(numberIn("seratus ringgit")).toBe("ringgit");
    expect(numberIn("我們一起去")).toBeNull();
    expect(numberIn("一樣好吃")).toBeNull();
    expect(numberIn("一個人")).toBeNull();
  });

  it("笑點：問句後馬上接的短反應、下一句有笑聲", () => {
    const lines = [line(1, 0, 1, "你結婚了嗎？"), line(2, 1.2, 1.6, "蛤？"), line(3, 2, 3, "我已經三個孩子了"), line(4, 3.1, 4, "(笑)")];
    const r = punchlineReasons(lines);
    expect(r.get(1)).toBe("問句後的短反應");
    expect(r.get(2)).toBe("下一句有笑聲");
    // 單純的「對」不算
    expect(punchlineReasons([line(1, 0, 1, "你是華人嗎？"), line(2, 1.1, 1.5, "對")]).size).toBe(0);
  });

  it("外語、太短、太長、分不出語言", () => {
    const [ms, short, long] = computeFlags(
      [line(1, 0, 2, "saya suka makan nasi lemak", undefined, { lang: "ms" }), line(2, 2, 2.3, "好啊"), line(3, 3, 6, "這一句話實在是太長了長到超過字數的上限了")],
      { limits },
    );
    expect(ms.flags).toContain("foreign");
    expect(short.flags).toContain("short");
    expect(long.flags).toContain("long");
    expect(isHighRisk(long)).toBe(false);
  });

  it("重算時只動自己負責的旗標", () => {
    const l = line(1, 0, 1, "好", undefined, { flags: ["diverge", "short"] });
    const out = computeFlags([{ ...l, end: 2 }], { limits })[0];
    expect(out.flags).toContain("diverge");
    expect(out.flags).not.toContain("short");
    expect(flagCounts([out]).diverge).toBe(1);
  });
});

describe("名詞表規則層", () => {
  const rules: [string, string][] = [["Diana", "Dayana"], ["吉隆波", "吉隆坡"]];

  it("英文整個字換，中文直接換", () => {
    expect(replaceTerms("Diana 和 Dianamo", rules).text).toBe("Dayana 和 Dianamo");
    expect(replaceTerms("我在吉隆波", rules).text).toBe("我在吉隆坡");
  });

  it("各家都聽成錯寫：換掉並記成名詞表定案", () => {
    const [l] = applyGlossary([line(1, 0, 1, "Diana 來了", "Diana 來了")], rules);
    expect(l.source).toBe("Dayana 來了");
    expect(l.flags).toContain("glossary");
    expect(l.decision).toMatchObject({ by: "glossary", confidence: "high" });
  });

  it("有一家寫對：原文照換，但不記成名詞表定案（交給 Opus）", () => {
    const [l] = applyGlossary([line(1, 0, 1, "Diana 來了", "Dayana 來了")], rules);
    expect(l.source).toBe("Dayana 來了");
    expect(l.decision).toBeUndefined();
  });

  it("人改過的句子不動", () => {
    const [l] = applyGlossary([line(1, 0, 1, "Diana 來了", undefined, { decision: { by: "human", confidence: "high" } })], rules);
    expect(l.source).toBe("Diana 來了");
  });

  it("改了名詞表：只列出受影響的句子", () => {
    const lines = [line(1, 0, 1, "Diana 來了"), line(2, 1, 2, "今天很熱"), line(3, 2, 3, "去 Mid Valley")];
    expect(linesAffectedByGlossary(lines, [["吉隆波", "吉隆坡"]], [["吉隆波", "吉隆坡"], ["Diana", "Dayana"]])).toEqual(["l0001"]);
    expect(linesAffectedByGlossary(lines, [], [], [], ["Mid Valley"])).toEqual(["l0003"]);
    expect(linesAffectedByGlossary(lines, rules, rules)).toEqual([]);
  });
});
