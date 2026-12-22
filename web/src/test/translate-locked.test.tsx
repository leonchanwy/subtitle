// 翻譯階段：從鎖定的原文產生全中文版和雙語版。句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { translateLinesCost, translateZhMsCost } from "../lib/cost";
import { clearHistory, episodeFiles, getEntry, listHistory, recordTranslate } from "../lib/history";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { editSource, editZh, exportIssues, linesToSrt, lockLines } from "../lib/pipeline/lock";
import { type AskFn, foreignWords, hasAmount, lineNeeds, planTranslation, retranslateStale, staleLineIds, translateLines } from "../lib/pipeline/translate";
import { type Episode, type LineRecord, emptyLine } from "../lib/pipeline/types";
import { handOff, takeHandoff } from "../lib/srt";
import { downloadsFor } from "../pages/History";

const line = (id: string, start: number, source: string, lang: LineRecord["lang"], o: Partial<LineRecord> = {}): LineRecord => ({ ...emptyLine(id, start, start + 2), source, lang, ...o });

/** 編的一小段：華文、馬來文、英文、夾雜馬來文詞的華文 */
const sample = (): LineRecord[] => [
  line("l0001", 0, "我們今天去夜市", "zh"),
  line("l0002", 3, "saya suka makan sate, sedap.", "ms"),
  line("l0003", 6, "That is so cool", "en"),
  line("l0004", 9, "我想去 pasar 買菜", "zh"),
];

const setup = { rules: ["句尾不加句號。"], register: "formal" as const, contLower: false, pairs: [["阿明", "Amin"]] as [string, string][], misheard: [], people: ["阿明 → Amin"] };

type Item = { id: string; text: string; lang: string; need?: string[] };
/** 假的模型：記下每次送了哪些句子，照 need 回傳 */
function fakeAsk(o: { zh?: (it: Item) => string; ms?: (it: Item) => string; fail?: boolean } = {}) {
  const sent: Item[][] = [];
  const ask: AskFn = async ({ user, kind }) => {
    if (o.fail) throw new Error("暫時連不上");
    if (kind === "fix") return { text: '{"items":[]}', inputTokens: 10, outputTokens: 2 };
    const json = user.slice(user.indexOf("翻譯以下字幕 (JSON):\n") + "翻譯以下字幕 (JSON):\n".length).split("\n\n")[0];
    const items = JSON.parse(json) as Item[];
    sent.push(items);
    const out = items.map((it) => ({
      id: it.id,
      ...(it.need?.includes("ms") ? { ms: o.ms ? o.ms(it) : `Terjemahan ${it.id}` } : {}),
      ...(it.need?.includes("zh") ? { zh: o.zh ? o.zh(it) : it.lang === "zh" ? it.text.replace(" pasar ", "巴剎") : `中文意思${"零一二三四"[Number(it.id.slice(-1))]}` } : {}),
    }));
    return { text: JSON.stringify({ items: out }), inputTokens: 1000, outputTokens: 200 };
  };
  return { ask, sent };
}

const base = { apiKey: "k", provider: "Claude" as const, model: "claude-opus-5-5", setup, sleep: async () => {} };

describe("每句要做什麼", () => {
  const locked = lockLines(sample());
  it("華文句中文行直接用原話、只翻馬來文；馬來文句只翻中文；英文句兩行都翻", () => {
    const o = { target: "bilingual" as const, zhRow: "source" as const };
    expect(lineNeeds(locked[0], o)).toEqual({ fill: [], need: ["ms"], spoken: ["zh"] });
    expect(lineNeeds(locked[1], o)).toEqual({ fill: ["ms"], need: ["zh"], spoken: ["ms"] });
    expect(lineNeeds(locked[2], o)).toEqual({ fill: [], need: ["zh", "ms"] });
    // 雙語中文行用原話：夾雜馬來文詞的華文句不用改寫中文行
    expect(lineNeeds(locked[3], o)).toEqual({ fill: [], need: ["ms"], spoken: ["zh"] });
  });
  it("全中文：夾雜外語詞的華文句中文行要送模型；只要全中文版時不翻馬來文", () => {
    expect(lineNeeds(locked[3], { target: "bilingual", zhRow: "zh" }).need).toEqual(["zh", "ms"]);
    expect(lineNeeds(locked[0], { target: "zh" })).toEqual({ fill: [], need: [], spoken: ["zh"] });
    expect(lineNeeds(locked[1], { target: "zh" })).toEqual({ fill: [], need: ["zh"] });
    expect(lineNeeds(locked[3], { target: "zh" }).need).toEqual(["zh"]);
  });
  it("沒鎖定的句子什麼都不做", () => {
    expect(lineNeeds(sample()[2], { target: "bilingual" })).toEqual({ fill: [], need: [] });
    expect(planTranslation(sample(), { target: "bilingual" }).send).toBe(0);
  });
  it("夾雜外語詞：名單上的人名品牌、縮寫、OK、對照表裡的詞不算；名單外大寫開頭的（地名）要算", () => {
    expect(foreignWords("我想去 pasar 買菜")).toEqual(["pasar"]);
    expect(foreignWords("Zaza 你 OK 嗎 LRT 很擠 RM5", new Set(["zaza"]))).toEqual([]);
    expect(foreignWords("我們住 Kampung Baru")).toEqual(["Kampung", "Baru"]);
    expect(foreignWords("But 我覺得很 chill")).toEqual(["But", "chill"]);
    expect(foreignWords("我們去 mamak", new Set(["mamak"]))).toEqual([]);
    expect(foreignWords("來 いただきます")).toEqual(["いただきます"]); // 日文也要寫成中文
  });

  it("講到價錢的句子要送模型（CCY 定稿寫 RM）；約數和一般數字不送", () => {
    for (const t of ["一碗才三塊半", "十塊錢", "花了一千五", "兩千三這樣", "50 令吉"]) expect(hasAmount(t)).toBe(true);
    for (const t of ["幾百塊而已", "一起去吧", "等了二十分鐘", "一千個人", "今天很熱"]) expect(hasAmount(t)).toBe(false);
  });
});

describe("translateLines", () => {
  it("依語言填和翻：講的語言那一行不送模型，結果記下模型", async () => {
    const { ask, sent } = fakeAsk();
    const r = await translateLines(lockLines(sample()), { ...base, ask, target: "bilingual", zhRow: "zh" });
    const byId = Object.fromEntries(r.lines.map((l) => [l.id, l]));
    expect(byId.l0001.zh).toEqual({ text: "我們今天去夜市" });
    expect(byId.l0001.ms).toMatchObject({ text: "Terjemahan l0001", model: "claude-opus-5-5", stale: false });
    // 馬來文句：馬來文行用原話，只整理標點和大小寫
    expect(byId.l0002.ms!.text).toBe("Saya suka makan sate sedap");
    expect(byId.l0002.ms!.model).toBeUndefined();
    expect(byId.l0002.zh).toMatchObject({ text: "中文意思二", model: "claude-opus-5-5" });
    expect(byId.l0003.zh!.text).toBe("中文意思三");
    expect(byId.l0003.ms!.text).toBe("Terjemahan l0003");
    expect(byId.l0004.zh).toMatchObject({ text: "我想去巴剎買菜", model: "claude-opus-5-5" });
    // 送出去的內容：每句帶 need，馬來文句只要中文行
    const items = sent.flat();
    expect(items.map((i) => [i.id, i.need])).toEqual([
      ["l0001", ["ms"]],
      ["l0002", ["zh"]],
      ["l0003", ["zh", "ms"]],
      ["l0004", ["zh", "ms"]],
    ]);
    expect(r.asked).toEqual({ zh: 3, ms: 3 });
    expect(r.filled).toEqual({ zh: 0, ms: 1 });
    expect(r.spoken).toEqual({ zh: 1, ms: 1 });
    // 用量照兩行的句數分給 translate-zh 和 translate-ms
    expect(r.usage.map((u) => u.stage)).toEqual(["translate-zh", "translate-ms"]);
    expect(r.usage.reduce((s, u) => s + (u.inputTokens ?? 0), 0)).toBe(1000);
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it("沒鎖定的句子不翻、不送", async () => {
    const { ask, sent } = fakeAsk();
    const lines = lockLines(sample(), ["l0001"]);
    const r = await translateLines(lines, { ...base, ask, target: "bilingual" });
    expect(sent.flat().map((i) => i.id)).toEqual(["l0001"]);
    expect(r.lines[2].zh).toBeUndefined();
    expect(r.lines[2].ms).toBeUndefined();
  });

  it("只要全中文版：只送需要中文行的句子，不翻馬來文", async () => {
    const { ask, sent } = fakeAsk();
    const r = await translateLines(lockLines(sample()), { ...base, ask, target: "zh" });
    expect(sent.flat().map((i) => [i.id, i.need])).toEqual([
      ["l0002", ["zh"]],
      ["l0003", ["zh"]],
      ["l0004", ["zh"]],
    ]);
    expect(r.lines[0].ms).toBeUndefined();
    expect(r.lines[2].ms).toBeUndefined();
    expect(r.usage.map((u) => u.stage)).toEqual(["translate-zh"]);
    expect(linesToSrt(r.lines, "zh")).toContain("我想去巴剎買菜");
  });

  it("已經翻好的不重送；改原文後只重翻需要更新的句子", async () => {
    const first = fakeAsk();
    const r1 = await translateLines(lockLines(sample()), { ...base, ask: first.ask, target: "bilingual" });
    const again = fakeAsk();
    await translateLines(r1.lines, { ...base, ask: again.ask, target: "bilingual" });
    expect(again.sent.flat()).toEqual([]);
    // 改英文句的原文：兩行都要更新
    const edited = r1.lines.map((l) => (l.id === "l0003" ? editSource(l, "That is very cool") : l));
    expect(staleLineIds(edited, "bilingual")).toEqual(["l0003"]);
    const upd = fakeAsk({ ms: () => "Sangat hebat", zh: () => "很酷" });
    const r2 = await retranslateStale(edited, { ...base, ask: upd.ask, target: "bilingual" });
    expect(upd.sent.flat().map((i) => i.id)).toEqual(["l0003"]);
    expect(r2.lines[2].zh).toMatchObject({ text: "很酷", stale: false });
    expect(r2.lines[2].ms).toMatchObject({ text: "Sangat hebat", stale: false });
    expect(staleLineIds(r2.lines, "bilingual")).toEqual([]);
  });

  it("全中文改寫過的華文句，改原文後中文行也標成要更新", async () => {
    const r1 = await translateLines(lockLines(sample()), { ...base, ask: fakeAsk().ask, target: "zh" });
    const edited = r1.lines.map((l) => (l.id === "l0004" ? editSource(l, "我想去 pasar 買魚") : l));
    expect(edited[3].zh).toEqual({ text: "我想去 pasar 買魚", stale: true });
    expect(exportIssues(edited, "zh").stale).toBe(1);
    // 還沒更新前，全中文版先用原話
    expect(linesToSrt(edited, "zh")).toContain("我想去 pasar 買魚");
    const upd = fakeAsk();
    const r2 = await retranslateStale(edited, { ...base, ask: upd.ask, target: "zh" });
    expect(upd.sent.flat().map((i) => i.id)).toEqual(["l0004"]);
    expect(r2.lines[3].zh!.text).toBe("我想去巴剎買魚");
  });

  it("批次失敗：不寫入翻譯，回報失敗的句子", async () => {
    const r = await translateLines(lockLines(sample()), { ...base, ask: fakeAsk({ fail: true }).ask, target: "bilingual" });
    expect(r.failures.flatMap((f) => f.ids)).toEqual(["l0001", "l0002", "l0003", "l0004"]);
    expect(r.lines[0].ms).toBeUndefined();
    expect(r.lines[2].zh).toBeUndefined();
  });

  describe("從校對好的中文行翻（CCY 一次寫定稿）", () => {
    const done = (l: LineRecord, zh: string): LineRecord => ({ ...l, zh: { text: zh, model: "composer" } });
    const zhLines = () => {
      const [a, b, c, d] = lockLines(sample());
      return [done(a, a.source), done(b, "我喜歡吃沙爹"), done(c, "好酷"), done(d, "我想去巴剎買菜")];
    };
    it("送出去的是中文行，原話只當參考；人改過的中文行不會被 AI 重寫", async () => {
      const { ask, sent } = fakeAsk({ zh: () => "AI 重寫的中文" });
      const lines = zhLines();
      lines[3] = editZh(lines[3], "我想去菜市場買菜");
      const r = await translateLines(lines, { ...base, ask, target: "bilingual", fromZh: true });
      const items = sent.flat() as unknown as { id: string; text: string; lang: string; need: string[]; heard?: string }[];
      expect(items.map((i) => i.text)).toEqual([lines[0].source, "我喜歡吃沙爹", "好酷", "我想去菜市場買菜"]);
      expect(items.every((i) => i.lang === "zh" && i.need.join() === "ms")).toBe(true);
      expect(items[1].heard).toBe(lines[1].source);
      expect(items[0].heard).toBeUndefined();
      // 只有本來就整句講馬來文的才要忠實照寫；英文句照意思翻
      expect(items.map((i) => !!(i as { verbatim?: boolean }).verbatim)).toEqual([false, true, false, false]);
      expect(r.lines[3].zh!.text).toBe("我想去菜市場買菜");
      expect(r.asked).toEqual({ zh: 0, ms: 4 });
      // 講馬來文的那句也有 AI 寫的馬來文行，不是照抄沒校對過的原話
      expect(r.lines[1].ms?.model).toBe(base.model);
      expect(planTranslation(r.lines, { target: "bilingual", fromZh: true }).send).toBe(0);
    });
    it("改了中文行：只更新那一句", async () => {
      const r = await translateLines(zhLines(), { ...base, ask: fakeAsk().ask, target: "bilingual", fromZh: true });
      const edited = r.lines.map((l) => (l.id === "l0002" ? editZh(l, "我很喜歡吃沙爹") : l));
      const again = fakeAsk();
      const r2 = await retranslateStale(edited, { ...base, ask: again.ask, target: "bilingual", fromZh: true });
      expect(again.sent.flat().map((i) => i.id)).toEqual(["l0002"]);
      expect(r2.lines[1].zh!.text).toBe("我很喜歡吃沙爹");
      expect(r2.lines[1].ms!.stale).toBe(false);
    });
  });

  it("模型只回前幾句就停：漏掉的自動再問，不用人再按一次", async () => {
    const asked: string[][] = [];
    const ask: AskFn = async ({ user }) => {
      const items = JSON.parse(user.slice(user.indexOf("["), user.lastIndexOf("]") + 1).replace(/^[\s\S]*?(\[\{)/, "$1")) as { id: string }[];
      asked.push(items.map((i) => i.id));
      return { text: JSON.stringify({ items: [{ id: items[0].id, ms: "Terjemahan", zh: "中文意思" }] }) };
    };
    const lines = lockLines(sample()).slice(0, 3);
    const r = await translateLines(lines, { ...base, ask, target: "bilingual" });
    expect(asked.map((a) => a.length)).toEqual([3, 2, 1]);
    expect(r.failures).toEqual([]);
    expect(r.lines.every((l) => (l.lang === "ms" ? l.zh?.text : l.ms?.text))).toBe(true);
  });

  it("一直漏同一句：問三次就停，那句回報失敗，其他照樣寫入", async () => {
    let n = 0;
    const ask: AskFn = async () => (n++, { text: JSON.stringify({ items: [{ id: "l0001", ms: "Kami pergi pasar malam" }] }) });
    const r = await translateLines(lockLines(sample()).slice(0, 2), { ...base, ask, target: "bilingual" });
    expect(n).toBe(3);
    expect(r.failures.flatMap((f) => f.ids)).toEqual(["l0002"]);
    expect(r.lines[0].ms?.text).toBe("Kami pergi pasar malam");
  });

  it("模型覺得語意不通：馬來文行留空、記下原因，下次不會一直重送", async () => {
    const ask: AskFn = async () => ({ text: JSON.stringify({ items: [{ id: "l0001", ms: "", unclear: "像是人名聽錯" }] }) });
    const lines = lockLines([sample()[0]]);
    const r = await translateLines(lines, { ...base, ask, target: "bilingual" });
    expect(r.lines[0].ms).toMatchObject({ text: "", unsure: "可能是轉錄錯：像是人名聽錯" });
    expect(r.flags.map((f) => f.kind)).toContain("unclear");
    expect(planTranslation(r.lines, { target: "bilingual" }).send).toBe(0);
  });
});

describe("三種輸出", () => {
  const translated = () =>
    lockLines(sample()).map((l) =>
      l.id === "l0001"
        ? { ...l, ms: { text: "Kami pergi pasar malam", model: "m" } }
        : l.id === "l0002"
          ? { ...l, zh: { text: "我喜歡吃沙爹 很好吃", model: "m" }, ms: { text: "Saya suka makan sate sedap" } }
          : l.id === "l0003"
            ? { ...l, zh: { text: "太酷了", model: "m" }, ms: { text: "Hebatnya", model: "m" } }
            : { ...l, zh: { text: "我想去巴剎買菜", model: "m" }, ms: { text: "Saya nak ke pasar beli sayur", model: "m" } },
    );
  it("原話版照實際講的話；全中文版外語詞也寫成中文", () => {
    const src = linesToSrt(translated(), "source");
    expect(src).toContain("saya suka makan sate, sedap.");
    expect(src).toContain("我想去 pasar 買菜");
    const zh = linesToSrt(translated(), "zh");
    expect(zh).toContain("我喜歡吃沙爹 很好吃");
    expect(zh).toContain("我想去巴剎買菜");
    expect(zh).not.toContain("pasar");
  });
  it("雙語：中文在上、馬來文在下；中文行可選全中文或原話；馬來文句用整理過的原話", () => {
    const full = linesToSrt(translated(), "bilingual").split("\n\n");
    expect(full[3].split("\n").slice(2).filter(Boolean)).toEqual(["我想去巴剎買菜", "Saya nak ke pasar beli sayur"]);
    expect(full[1].split("\n").slice(2).filter(Boolean)).toEqual(["我喜歡吃沙爹 很好吃", "Saya suka makan sate sedap"]);
    const raw = linesToSrt(translated(), "bilingual", { zhRow: "source" }).split("\n\n");
    expect(raw[3].split("\n").slice(2).filter(Boolean)).toEqual(["我想去 pasar 買菜", "Saya nak ke pasar beli sayur"]);
    // 外語句的中文行一律是中文意思
    expect(raw[1].split("\n")[2]).toBe("我喜歡吃沙爹 很好吃");
  });
  it("說話者不寫進字幕", () => {
    const withSpeaker = translated().map((l) => ({ ...l, speaker: "S1", speakerName: "阿明" }));
    expect(linesToSrt(withSpeaker, "bilingual")).not.toMatch(/S1|阿明/);
  });
});

describe("費用估算", () => {
  it("華文句不送中文、馬來文句只翻中文：比舊的估算便宜；只要全中文更便宜", () => {
    const lines = lockLines(Array.from({ length: 300 }, (_, i) => line(`l${i}`, i * 2, i % 10 === 0 ? "saya suka makan sate sedap" : "我們今天去夜市吃東西", i % 10 === 0 ? "ms" : "zh")));
    const bi = planTranslation(lines, { target: "bilingual" });
    const zh = planTranslation(lines, { target: "zh" });
    expect(bi.ms.n).toBe(270);
    expect(bi.zh.n).toBe(30);
    expect(zh.send).toBe(30);
    const old = translateZhMsCost("claude-opus-5-5", { lines: 300, chars: 270 * 9 + 30 * 26 })!;
    expect(translateLinesCost("claude-opus-5-5", bi)!).toBeLessThan(old);
    expect(translateLinesCost("claude-opus-5-5", zh)!).toBeLessThan(translateLinesCost("claude-opus-5-5", bi)! / 3);
    expect(translateLinesCost("unknown-model", bi)).toBeNull();
  });
});

describe("交接和紀錄", () => {
  const ep = (): Episode => ({ v: 1, ranges: null, lines: lockLines(sample()), terms: [] });
  it("handOff 帶 Episode，takeHandoff 取回；格式不對的 Episode 不收", () => {
    handOff("a.srt", "1\n00:00:00,000 --> 00:00:01,000\n你好\n", "ccy-long", undefined, { episode: ep() });
    const h = takeHandoff()!;
    expect(h.episode!.lines.map((l) => l.id)).toEqual(["l0001", "l0002", "l0003", "l0004"]);
    sessionStorage.setItem("atsub.handoff", JSON.stringify({ name: "b.srt", content: "x", episode: { lines: [{ id: 1 }] } }));
    expect(takeHandoff()!.episode).toBeUndefined();
  });
  it("紀錄存 episode；舊紀錄沒有 episode 照舊產生下載格式", async () => {
    await clearHistory();
    const e = await recordTranslate({ subs: [], trans: [], lang1: "馬來語", lang2: "繁體中文", name: "ep1", standard: true, mixed: true, episode: ep(), target: "zh", zhRow: "source" }, "Claude claude-opus-5-5", "ccy-long");
    const got = (await getEntry(e.id))!;
    expect(got.data).toMatchObject({ kind: "translate", target: "zh", zhRow: "source" });
    expect(got.lines).toBe(4);
    expect(downloadsFor(got).map((f) => f.label)).toEqual(["雙語：上中文、下馬來文", "全中文版", "原話版（照實際講的話）"]);
    expect(episodeFiles("x", ep())[2].content).toContain("我想去 pasar 買菜");
    const old = await recordTranslate({ subs: [{ id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "你好" }], trans: [{ original: "你好", 馬來語: "Hai", 繁體中文: "你好" }], lang1: "馬來語", lang2: "繁體中文", name: "old", standard: true, mixed: false });
    expect(downloadsFor((await getEntry(old.id))!)[0].content).toContain("Hai");
  });
});

// ---------------- 翻譯頁帶 Episode 的流程 ----------------

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

describe("翻譯頁：從影音轉字幕帶來 Episode", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    clearKeys();
    setClientOverridesForTests({});
    window.location.hash = "";
    await clearHistory();
  });
  const wait = async (cond: () => boolean, ms = 5000) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 400));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }
  };
  const button = (t: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === t);

  it("沒鎖定先鎖定，選雙語、中文行預設全中文，翻完三種都能下載並存進紀錄", async () => {
    const userTexts: string[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init!.body));
        const user = body.messages.at(-1).content as string;
        userTexts.push(user);
        const json = user.slice(user.indexOf("(JSON):\n") + 8).split("\n\n")[0];
        const items = (JSON.parse(json) as Item[]).map((it) => ({
          id: it.id,
          ms: it.need?.includes("ms") ? `Terjemahan ${it.id}` : "",
          zh: it.need?.includes("zh") ? (it.lang === "zh" ? it.text.replace(" pasar ", "巴剎") : "中文意思") : "",
        }));
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify({ items }) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 500, output_tokens: 100 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    setKey("anthropic", "sk-ant-test");
    const episode: Episode = { v: 1, ranges: null, lines: sample(), terms: [] };
    handOff("ep.srt", linesToSrt(episode.lines, "source"), "ccy-long", undefined, { episode });
    window.location.hash = "#/translate";
    await act(async () => root.render(<App />));
    await wait(() => !!container.textContent?.includes("已接上剛才校對好的 4 句"));
    expect(container.textContent).toContain("還有 4 句原文沒有鎖定");
    await act(async () => button("鎖定全部原文")!.click());
    await wait(() => !!container.textContent?.includes("全部 4 句原文都鎖定了"));
    expect(container.textContent).toContain("雙語的中文行");
    expect(container.textContent).toContain("這次要送 4 句：3 句寫中文行、3 句寫馬來文行");
    await act(async () => button("開始翻譯")!.click());
    await wait(() => !!container.textContent?.includes("翻譯完成"));
    expect(container.textContent).toContain("送模型翻了 3 句中文行、3 句馬來文行");
    const preview = () => container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value;
    expect(preview()).toContain("我想去巴剎買菜\nTerjemahan l0004");
    expect(preview()).toContain("我們今天去夜市\nTerjemahan l0001");
    const row = (n: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${n}"]`)!;
    const pick = async (n: string, v: string) =>
      act(async () => {
        row(n).value = v;
        row(n).dispatchEvent(new Event("change", { bubbles: true }));
      });
    expect(Array.from(row("第一行").options).map((o) => o.textContent)).toEqual(["中文", "馬來文", "原話（照實際講的話）"]);
    expect([row("第一行").value, row("第二行").value]).toEqual(["zh", "ms"]);
    // 上馬來文、下中文
    await pick("第一行", "ms");
    expect(preview()).toContain("Terjemahan l0001\n我們今天去夜市");
    // 原話版：第一行原話、不要第二行
    await pick("第一行", "source");
    await pick("第二行", "");
    expect(preview()).toContain("我想去 pasar 買菜");
    expect(preview()).not.toContain("Terjemahan");
    let saved: Awaited<ReturnType<typeof listHistory>> = [];
    await wait(() => (void listHistory().then((l) => (saved = l)), saved.some((e) => e.tool === "translate")));
    const entry = saved.find((e) => e.tool === "translate")!;
    expect(entry.data).toMatchObject({ target: "bilingual", zhRow: "zh" });
    expect((entry.data as { episode: Episode }).episode.lines[0].ms).toMatchObject({ text: "Terjemahan l0001" });
    // 華文句的中文行沒有送模型（送出的內容裡沒有要它寫中文）
    expect(userTexts.join("")).toContain('"id":"l0001","text":"我們今天去夜市","lang":"zh","need":["ms"]');
  }, 20000);
});
