// 轉錄前後的整理（words.ts、textAlign.ts、zhConvert.ts）、第三家整段聽（coverWindows）和重聽（listen.ts）。句子都是編的，不打真的 API。
import { describe, expect, it, vi } from "vitest";
import { collapseRepeats, collapseWords, convertWords, tidyWords } from "../lib/pipeline/words";
import { alignUnits, assignWords } from "../lib/pipeline/textAlign";
import { loadToTraditional } from "../lib/checks";
import { loadTraditionalConverter } from "../lib/exactsub";
import { loadTranscriptTraditional } from "../lib/zhConvert";
import { coverWindows } from "../lib/pipeline/diverge";
import { audioListener, listenEstimate, listenSegments, listenerFor } from "../lib/pipeline/listen";
import { translationSetup } from "../lib/pipeline/translateSetup";
import { type LineRecord, lineId } from "../lib/pipeline/types";
import type { Word } from "../lib/transcribe";
import { listenReply, noSleep } from "./helpers/fakeServices";

const w = (text: string, start: number, end: number, speaker?: string): Word => ({ text, start, end, ...(speaker ? { speaker } : {}) });
const line = (n: number, start: number, end: number, text: string, second?: string): LineRecord => ({
  id: lineId(n),
  start,
  end,
  candidates: [{ source: "main", provider: "a", model: "m", text }, ...(second !== undefined ? [{ source: "second" as const, provider: "b", model: "m", text: second }] : [])],
  source: text,
  lang: "zh",
  flags: [],
  status: "auto",
});

describe("整理逐字結果", () => {
  it("拆開黏在一起的字，標點跟著前一個字，時間照長度分", () => {
    expect(tidyWords([w("你好", 0, 1), w("。But", 1, 2), w("，", 2, 2.5), w("RM3.50", 3, 4)]).map((x) => x.text)).toEqual(["你", "好。", "But，", "RM3.50"]);
    const [a, b] = tidyWords([w("你好", 0, 1)]);
    expect([a.start, a.end, b.start, b.end]).toEqual([0, 0.5, 0.5, 1]);
  });

  it("換人講話時，單獨的標點不會跑到別人的句子", () => {
    expect(tidyWords([w("好", 0, 1, "S1"), w("，", 1, 1.2, "S2"), w("走", 1.2, 2, "S2")]).map((x) => x.text)).toEqual(["好", "走"]);
  });

  it("重複的字只留一次；疊字詞、數字、笑聲、一個一個不動", () => {
    expect(collapseRepeats("對對對")).toBe("對");
    expect(collapseRepeats("你等一下 你等一下")).toBe("你等一下");
    expect(collapseRepeats("我 我不想去")).toBe("我不想去");
    for (const t of ["媽媽剛剛來", "二零二零年", "哈哈哈", "一個一個來", "好不好"]) expect(collapseRepeats(t)).toBe(t);
  });

  it("斷句前收掉重複，留下的那次從第一次的時間算起；停頓很久或換人就不收", () => {
    const got = collapseWords([w("如", 0, 0.2), w("果", 0.2, 0.4), w("如", 0.5, 0.7), w("果", 0.7, 0.9), w("去", 0.9, 1.1)]);
    expect(got.map((x) => x.text).join("")).toBe("如果去");
    expect(got[0].start).toBe(0);
    expect(collapseWords([w("如", 0, 0.2), w("果", 0.2, 0.4), w("如", 2, 2.2), w("果", 2.2, 2.4)])).toHaveLength(4);
  });
});

describe("簡轉繁看前後文", () => {
  it("繁體裡夾的簡體照詞轉，本來就對的字不動，字數不變", async () => {
    const conv = await loadTranscriptTraditional();
    expect(conv("然后我们准时出门")).toBe("然後我們準時出門");
    expect(conv("皇后在裡面")).toBe("皇后在裡面");
    expect(conv("台灣")).toBe("台灣");
    for (const t of ["你们几点要来", "借口很多", "jom 吃饭"]) expect([...conv(t)]).toHaveLength([...t].length);
    const words = convertWords([w("然", 0, 0.1), w("后", 0.1, 0.2), w("走", 0.2, 0.3)], conv);
    expect(words.map((x) => x.text)).toEqual(["然", "後", "走"]);
    expect(words[1].start).toBe(0.1);
  });
  it("本來就對的繁體，再轉一次一個字都不變（寫好的字幕最後都會經過這裡）", async () => {
    const all = [await loadTranscriptTraditional(), await loadTraditionalConverter(), await loadToTraditional()];
    const fine = ["就是只有辣的那種", "但是只要女生", "他最多只會講", "那只能說", "大家的支持", "曖昧對象", "發表聲明", "投資這個項目", "你看數據", "先讓你去台灣", "更了解彼此", "嘗試一下", "發布在網上", "回去念書", "按讚跟訂閱", "冠名贊助", "不贊成", "精神小伙", "天天沖涼", "一起乾杯", "從嘴巴裡講出來", "參巴裡面", "吃麵也可以", "做面膜", "吃面前這個", "一隻有病的狗", "三隻", "我就一直發", "頭髮", "理髮", "衝突", "幹什麼", "公里"];
    for (const conv of all) for (const s of fine) expect(conv(s)).toBe(s);
  });
  it("簡體照前後文轉對", async () => {
    const conv = await loadTranscriptTraditional();
    const pairs = [["就是只有辣的", "就是只有辣的"], ["一只鸡", "一隻雞"], ["按赞订阅", "按讚訂閱"], ["赞助商", "贊助商"], ["一起干杯", "一起乾杯"], ["天天冲凉", "天天沖涼"], ["从嘴巴里讲", "從嘴巴裡講"], ["巴里岛", "巴里島"], ["我来尝试", "我來嘗試"], ["头发", "頭髮"], ["一直发", "一直發"]];
    for (const [a, b] of pairs) expect(conv(a)).toBe(b);
  });
});

describe("對照的字分給每一句", () => {
  it("對照的時間整體偏早時，照文字對齊，句首的字不會掉到上一句", () => {
    const main = [..."今天去夜市"].map((t, i) => w(t, i * 0.2, i * 0.2 + 0.2)).concat([..."你要吃麵"].map((t, i) => w(t, 1 + i * 0.2, 1.2 + i * 0.2)));
    const early = main.map((x) => ({ ...x, start: x.start - 0.15, end: x.end - 0.15 }));
    const got = assignWords([line(1, 0, 1, "今天去夜市"), line(2, 1, 1.8, "你要吃麵")], main, early);
    expect(got.map((ws) => ws.map((x) => x.text).join(""))).toEqual(["今天去夜市", "你要吃麵"]);
  });

  it("對照多出來、離主稿很遠的字不算進任何一句", () => {
    const main = [..."大家好"].map((t, i) => w(t, i * 0.2, i * 0.2 + 0.2));
    const got = assignWords([line(1, 0, 0.6, "大家好")], main, [...main, w("喂", 9, 9.2)]);
    expect(got[0].map((x) => x.text).join("")).toBe("大家好");
  });

  it("alignUnits：對得上的回傳位置，多出來的是 -1", () => {
    const u = (s: string) => [...s].map((key, i) => ({ key, mid: i * 0.2 }));
    expect(alignUnits(u("甲乙丙"), u("甲丙"))).toEqual([0, 2]);
    expect(alignUnits(u("甲"), [])).toEqual([]);
    expect(alignUnits([], u("甲"))).toEqual([-1]);
  });
});

describe("第三家整段聽", () => {
  it("每一句都剛好在一段裡，一段不超過上限，停頓很久就分開", () => {
    const lines = Array.from({ length: 30 }, (_, i) => line(i + 1, i * 2 + (i >= 20 ? 30 : 0), i * 2 + 1.8 + (i >= 20 ? 30 : 0), "句子"));
    const clips = coverWindows(lines, 25);
    expect(clips.flatMap((c) => c.targetIds)).toEqual(lines.map((l) => l.id));
    for (const c of clips) expect(c.end - c.start).toBeLessThanOrEqual(25);
    expect(clips.some((c) => c.lineIds.includes(lineId(20)) && c.lineIds.includes(lineId(21)))).toBe(false);
  });
});

describe("重聽", () => {
  const lines = [line(1, 0, 2, "大家好", "大家好"), line(2, 2, 4, "高那嗎看阿爸", "kau nak makan apa"), line(3, 5, 7, "走吧", "走啊"), line(4, 60, 62, "再見", "再見了")];

  it("相近的句子合成一段；沒有句子不花錢", () => {
    expect(listenSegments(lines, ["l0002", "l0003", "l0004"]).map((s) => s.cues)).toEqual([[1, 2], [3]]);
    expect(listenEstimate(lines, [])).toBe(0);
    expect(listenEstimate(lines, ["l0002"], "gpt-6.3-astra")!).toBeGreaterThan(0);
  });

  it("選哪一家：OpenAI 優先，指定的那家沒有 key 就不重聽", () => {
    expect(listenerFor({ openai: "a", google: "b" })).toBe("openai");
    expect(listenerFor({ google: "b" })).toBe("gemini");
    expect(listenerFor({ openai: "a", google: "b" }, "gemini")).toBe("gemini");
    expect(listenerFor({ openai: "a" }, "gemini")).toBeNull();
    expect(listenerFor({})).toBeNull();
  });

  it("送出各家寫法和人名，照編號放回；聽不清楚的不當候選；不留在 OpenAI 那邊", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      return new Response(JSON.stringify(listenReply(body, (n) => (n === 2 ? { text: "kau nak makan apa", lang: "ms" } : null))), { status: 200 });
    });
    try {
      const out = await audioListener("openai", "sk-test", { sleep: noSleep }).listen({ pcm: new Float32Array(16000 * 10), sampleRate: 16000, lines, ids: ["l0002", "l0003"], names: ["阿明"], terms: ["夜市"], summary: "去夜市" }, {});
      expect(out.results).toEqual([{ id: "l0002", text: "kau nak makan apa", lang: "ms", confident: true }]);
      expect(out.unclear).toEqual(["l0003"]);
      expect(out.costUsd!).toBeGreaterThan(0);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].store).toBe(false);
      const text = JSON.stringify(bodies[0]);
      for (const t of ["阿明", "夜市", "高那嗎看阿爸", "kau nak makan apa"]) expect(text).toContain(t);
      expect(text).not.toContain("sk-test");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("翻譯設定", () => {
  it("這集的人名加進保留名單，名詞表照樣帶", () => {
    const s = translationSetup({ people: "小芳 | Fang", brands: "", malaysia: "", other: "" }, { extraPeople: ["阿明", "阿明"] });
    expect(s.people).toEqual(["小芳 → Fang", "阿明"]);
  });
});
