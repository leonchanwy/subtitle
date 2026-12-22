// 一次寫定稿（pipeline/compose.ts）：分批、題目和回覆的格式、漏行補問、失敗時的退路，以及接進整條流程。句子和名字都是編的。
import { describe, expect, it } from "vitest";
import { COMPOSE_PLANS, type ComposeAsk, ComposeError, closestCandidate, composeBatches, composeLines, composeRow, composeSystemPrompt, parseComposed, unheardNumber, unwrittenLines } from "../lib/pipeline/compose";
import { createDeps, estimateRun, pickPlan } from "../lib/pipeline/deps";
import { type PipelineCheckpoint, type PipelineInput, runPipeline } from "../lib/pipeline/run";
import { validateRunResult } from "../lib/pipeline/runResult";
import { composeCostFor, composeModelCost } from "../lib/cost";
import { basePreset, optionsFromPreset } from "../lib/presets";
import { editZh, linesToSrt, lockNew } from "../lib/pipeline/lock";
import { linesToCues, syncLinesFromCues } from "../lib/lineCues";
import type { CandidateSource, LineRecord } from "../lib/pipeline/types";
import { setClientOverridesForTests } from "../lib/llm";
import { fakeFetch, noSleep, type Said } from "./helpers/fakeServices";

const cand = (source: CandidateSource, text: string) => ({ source, provider: "x", model: "x", text });
const line = (n: number, texts: string[], x: Partial<LineRecord> = {}): LineRecord => ({
  id: `l${String(n).padStart(4, "0")}`,
  start: n * 2,
  end: n * 2 + 1.5,
  source: texts[0],
  lang: "zh",
  candidates: texts.map((t, i) => cand((["main", "second", "third"] as const)[i], t)),
  flags: [],
  status: "auto",
  ...x,
});
const pcm = new Float32Array(16000 * 30);
const usage = { inputTokens: 10, outputTokens: 5, cachedTokens: 0 };
const opts = { pcm, apiKey: "k", model: "gpt-6.3-astra", terms: [] as string[], sleep: noSleep };
/** 照每次的題目回答，記下每次送了什麼 */
function scripted(replies: (string | Error)[]) {
  const sent: Parameters<ComposeAsk>[0][] = [];
  const ask: ComposeAsk = async (q) => {
    sent.push(q);
    const r = replies[Math.min(sent.length, replies.length) - 1];
    if (r instanceof Error) throw r;
    return { text: r, ...usage };
  };
  return { ask, sent };
}

describe("題目和回覆的格式", () => {
  it("寫法一樣的幾家合在一起，沒聽到的不寫", () => {
    expect(composeRow(3, line(1, ["我們去夜市", "我們去夜市。", "我們去夜是"]), ["main", "second", "third"], "S1")).toBe("3 S1 AB我們去夜市 ┃ C我們去夜是");
    expect(composeRow(4, line(1, ["weekend 去哪裡", "", ""]), ["main", "second", "third"], null)).toBe("4 A weekend 去哪裡");
    expect(composeRow(5, line(1, ["", ""]), ["main"], null)).toBe("5 （沒聽到）");
  });
  it("讀回覆：? 是沒把握、- 是不上字幕；解釋、重複的編號不收", () => {
    const r = parseComposed("好的，以下是字幕：\n1|我們去夜市\n2?|他叫阿明\n3｜-\n1|重複的\n");
    expect([...r.values()]).toEqual([
      { n: 1, text: "我們去夜市", unsure: false },
      { n: 2, text: "他叫阿明", unsure: true },
      { n: 3, text: "", unsure: false },
    ]);
  });
  it("系統提示帶名詞表、腳本摘要", () => {
    const s = composeSystemPrompt({ terms: ["阿明", "阿明"], scriptSummary: "這集逛夜市。" });
    expect(s).toContain("名詞表（正確寫法）：阿明\n");
    expect(s).toContain("這集逛夜市。");
    expect(composeSystemPrompt({ terms: [] })).not.toContain("名詞表（正確寫法）");
  });
  it("分批：每批不超過 200 句、240 秒，中間隔很久也分開", () => {
    const t = (start: number) => ({ start, end: start + 1 });
    expect(composeBatches(Array.from({ length: 450 }, (_, i) => t(i * 1.1))).map((b) => b.length)).toEqual([200, 200, 50]);
    expect(composeBatches([t(0), t(120), t(239.5)].map((x, i, a) => ({ ...x, end: a[i + 1]?.start ?? x.end })))).toEqual([[0, 1], [2]]);
    expect(composeBatches([t(0), t(2), t(60)])).toEqual([[0, 1], [2]]);
    expect(composeBatches([])).toEqual([]);
  });
  it("原話留最接近定稿的那一家", () => {
    expect(closestCandidate(line(1, ["高那嗎看阿爸", "我們去 pasar malam"]), "我們去夜市", ["main", "second"])).toEqual({ text: "我們去 pasar malam", source: "second" });
    expect(closestCandidate(line(1, [""]), "好", ["main"])).toBeNull();
  });
});

describe("寫整集", () => {
  it("寫進中文行；沒把握的要確認；只有嗯的拿掉；外語句留原話；人改過的不動", async () => {
    const lines = [line(1, ["我們公事也不弱"]), line(2, ["kau nak makan apa"], { lang: "ms" }), line(3, ["嗯"]), line(4, ["weekend 去哪裡"]), line(5, ["人改過"], { status: "reviewed", decision: { by: "human", confidence: "high" } })];
    const { ask, sent } = scripted(["1|我們攻勢也不弱\n2|你要吃什麼？\n3|-\n4?|週末去哪裡？\n5|模型寫的"]);
    const r = await composeLines(lines, { ...opts, ask });
    expect(r.lines.map((l) => l.zh?.text)).toEqual(["我們攻勢也不弱", "你要吃什麼？", undefined, "週末去哪裡？", undefined]);
    expect(r.lines.map((l) => l.source)).toEqual(["我們攻勢也不弱", "kau nak makan apa", "", "weekend 去哪裡", "人改過"]);
    expect(r.lines.map((l) => l.status)).toEqual(["auto", "auto", "auto", "needs_review", "reviewed"]);
    expect(r.lines[3].decision).toMatchObject({ confidence: "low", reason: "模型沒把握，請聽一次" });
    expect(r.unsure).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].wav!.length).toBeGreaterThan(1000);
    // 每一行前面的時間是在這段聲音裡的位置（這段從第一句前一秒開始）
    expect(sent[0].user).toContain("1 [00:01.0] A我們公事也不弱");
    expect(linesToSrt(r.lines, "zh")).not.toContain("嗯");
  });
  it("漏掉的行補問一次，還是沒有就用主稿並標成要確認", async () => {
    const { ask, sent } = scripted(["1|一", "2|二"]);
    const r = await composeLines([line(1, ["一"]), line(2, ["二"]), line(3, ["三"])], { ...opts, ask });
    expect(sent).toHaveLength(2);
    expect(sent[1].user).toContain("要寫的 2 行");
    expect(sent[1].user).toContain("1|一");
    expect(r.missing).toEqual(["l0003"]);
    expect(r.lines[2]).toMatchObject({ source: "三", status: "needs_review", decision: { by: "main", confidence: "low" } });
  });
  it("字幕裡還留著外文：不附聲音再問一次；名詞表裡的名字不算", async () => {
    const { ask, sent } = scripted(["1|我們 chill 一下\n2|Amira 很好", "1|我們放鬆一下"]);
    const r = await composeLines([line(1, ["我們 chill 一下"]), line(2, ["Amira 很好"])], { ...opts, terms: ["Amira"], ask });
    expect(sent).toHaveLength(2);
    expect(sent[1].wav).toBeUndefined();
    expect(sent[1].user).not.toContain("Amira 很好");
    expect(r.lines[0].zh?.text).toBe("我們放鬆一下");
  });
  it("暫時的錯誤會再試；額度用完、key 不對就整集停手，不一批一批試", async () => {
    const lines = [line(1, ["一"]), line(40, ["二"])]; // 隔很久，分成兩批
    const again = scripted([new ComposeError("太快", false), "1|一", "2|二"]);
    expect((await composeLines(lines, { ...opts, ask: again.ask })).failures).toEqual([]);
    const dead = scripted([new ComposeError("額度用完了", true)]);
    const r = await composeLines(lines, { ...opts, ask: dead.ask });
    expect(dead.sent).toHaveLength(1);
    expect(r.failures.flatMap((f) => f.ids)).toEqual(["l0001", "l0040"]);
    expect(r.lines.every((l) => l.status === "needs_review" && l.source)).toBe(true);
  });
  it("按停止就停，不當成失敗", async () => {
    const ctrl = new AbortController();
    const ask: ComposeAsk = async () => {
      ctrl.abort();
      throw new DOMException("已停止", "AbortError");
    };
    await expect(composeLines([line(1, ["一"])], { ...opts, ask, signal: ctrl.signal })).rejects.toThrow("已停止");
  });
});

describe("省錢：快取、半價慢速通道、補寫", () => {
  it("OpenAI：聲音不寫進快取；好幾批才在系統提示後面放快取點", async () => {
    const ff = fakeFetch({ main: [] });
    setClientOverridesForTests({ fetch: ff.fetch });
    try {
      const run = (lines: LineRecord[]) => composeLines(lines, { pcm, apiKey: "k", model: "gpt-6.3-astra", terms: [], sleep: noSleep });
      await run([line(1, ["一"])]);
      await run([line(1, ["一"]), line(40, ["二"])]);
    } finally {
      setClientOverridesForTests({});
    }
    const bodies = ff.calls.map((c) => c.body as { instructions?: string; prompt_cache_options: unknown; input: { role: string; content: { type: string; prompt_cache_breakpoint?: unknown }[] }[] });
    expect(bodies).toHaveLength(3);
    for (const b of bodies) {
      expect(b.instructions).toBeUndefined();
      expect(b.prompt_cache_options).toEqual({ mode: "explicit" });
      expect(b.input.map((m) => m.role)).toEqual(["developer", "user"]);
      expect(b.input[1].content.some((c) => c.prompt_cache_breakpoint)).toBe(false);
    }
    expect(bodies.map((b) => !!b.input[0].content[0].prompt_cache_breakpoint)).toEqual([false, true, true]);
  });
  it("OpenAI 不收快取參數：自動改回不帶快取的送法，不會整集停住", async () => {
    const sent: Record<string, unknown>[] = [];
    const f = (async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init!.body));
      sent.push(b);
      return b.prompt_cache_options
        ? new Response(JSON.stringify({ error: { message: "Unknown parameter: 'prompt_cache_options'." } }), { status: 400 })
        : new Response(JSON.stringify({ output: [{ type: "message", content: [{ text: "1|一\n2|二" }] }], usage: { input_tokens: 10, output_tokens: 1 } }), { status: 200 });
    }) as typeof fetch;
    setClientOverridesForTests({ fetch: f });
    try {
      const r = await composeLines([line(1, ["一"]), line(40, ["二"])], opts);
      expect(r.failures).toEqual([]);
      expect(sent.map((b) => !!b.prompt_cache_options)).toEqual([true, false, false]);
    } finally {
      setClientOverridesForTests({});
    }
  });
  it("寫進快取的 token 算 1.25 倍", () => {
    expect(composeModelCost("gpt-6.3-astra", { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 1_000_000 })).toBeCloseTo(10);
  });
  describe("OpenAI 背景折扣", () => {
    /** 假的 OpenAI：POST 給編號，GET 照劇本回狀態 */
    function backend(states: (id: string, n: number) => { status: string; text?: string } | number) {
      const log: string[] = [];
      const bodies: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      const polls: Record<string, number> = {};
      let made = 0;
      const f = (async (u: unknown, init?: RequestInit) => {
        const url = String(u);
        const id = url.match(/responses\/([^/]+)/)?.[1];
        if (!id) {
          bodies.push(JSON.parse(String(init!.body)));
          log.push("送");
          if (!bodies[bodies.length - 1].background) return Response.json({ output: [{ type: "message", content: [{ text: "1|原價寫的\n2|原價寫的" }] }], usage: { input_tokens: 1000, output_tokens: 100 } });
          return Response.json({ id: `job${++made}`, status: "queued" });
        }
        if (url.endsWith("/cancel")) {
          log.push(`取消 ${id}`);
          return Response.json({ id, status: "cancelled" });
        }
        log.push(`問 ${id}`);
        const s = states(id, (polls[id] = (polls[id] ?? 0) + 1));
        if (typeof s === "number") return Response.json({ error: { message: "x" } }, { status: s });
        return Response.json({ id, status: s.status, output: s.text ? [{ type: "message", content: [{ text: s.text }] }] : [], usage: { input_tokens: 1000, output_tokens: 100 } });
      }) as typeof fetch;
      return { f, log, bodies };
    }
    const two = [line(1, ["一"]), line(40, ["二"])];
    const go = async (b: ReturnType<typeof backend>, x: Partial<Parameters<typeof composeLines>[1]> = {}, lines = two) => {
      setClientOverridesForTests({ fetch: b.f });
      try {
        return await composeLines(lines, { ...opts, window: "2h", ...x });
      } finally {
        setClientOverridesForTests({});
      }
    };
    it("各批一起送、等做完再拿；斷線一下不算失敗；付七成；不付寫快取的錢；編號回報出去", async () => {
      const b = backend((id, n) => (n === 1 ? { status: "queued" } : n === 2 ? 502 : { status: "completed", text: id === "job1" ? "1|一樓" : "2|二樓" }));
      const jobs: Record<string, string> = {};
      const r = await go(b, { onJob: (k, id) => (jobs[k] = id) });
      expect(b.log.slice(0, 2)).toEqual(["送", "送"]);
      expect(b.bodies[0]).toMatchObject({ background: true, service_tier: "default", store: false, background_options: { completion_window: "2h" } });
      expect(JSON.stringify(b.bodies)).not.toContain("prompt_cache_breakpoint");
      expect(r.lines.map((l) => l.zh?.text)).toEqual(["一樓", "二樓"]);
      expect(Object.values(jobs).sort()).toEqual(["job1", "job2"]);
      expect(r.usage.costUsd).toBeCloseTo(2 * composeModelCost("gpt-6.3-astra", { inputTokens: 1000, outputTokens: 100, cachedTokens: 0 })! * 0.7);
      // 關掉分頁再回來：直接去拿，不重送
      const again = backend((id) => ({ status: "completed", text: id === "job1" ? "1|一樓" : "2|二樓" }));
      expect((await go(again, { jobs })).lines.map((l) => l.zh?.text)).toEqual(["一樓", "二樓"]);
      expect(again.log).not.toContain("送");
    });
    it("上次的工作過期或被取消：重送一次", async () => {
      const jobs: Record<string, string> = {};
      await go(backend((id) => ({ status: "completed", text: id === "job1" ? "1|一" : "2|二" })), { onJob: (k, id) => (jobs[k] = `old-${id}`) });
      const b = backend((id) => (id === "old-job1" ? 404 : id === "old-job2" ? { status: "cancelled" } : { status: "completed", text: "1|新的\n2|新的" }));
      const r = await go(b, { jobs });
      expect(r.lines.map((l) => l.zh?.text)).toEqual(["新的", "新的"]);
      expect(b.log.filter((x) => x === "送")).toHaveLength(2);
    });
    it("折扣通道不能用：改走原價，照原價算錢", async () => {
      const base = backend(() => 404);
      const f = (async (u: unknown, init?: RequestInit) => (init?.method === "POST" && String(init.body).includes('"background":true') ? Response.json({ error: { message: "Batch/Background limit" } }, { status: 400 }) : base.f(u as string, init))) as typeof fetch;
      const r = await go({ ...base, f }, {}, [line(1, ["一"])]);
      expect(r.failures).toEqual([]);
      expect(r.lines[0].zh?.text).toBe("原價寫的");
      expect(r.usage.costUsd).toBeCloseTo(composeModelCost("gpt-6.3-astra", { inputTokens: 1000, outputTokens: 100, cachedTokens: 0 })!);
    });
    it("按停止：取消送出去的工作", async () => {
      const ctrl = new AbortController();
      const b = backend((_id, n) => {
        if (n === 2) ctrl.abort();
        return { status: "in_progress" };
      });
      await expect(go(b, { signal: ctrl.signal }, [line(1, ["一"])])).rejects.toMatchObject({ name: "AbortError" });
      expect(b.log).toContain("取消 job1");
    });
  });
  describe("只寫要改的行（lean）", () => {
    it("沒寫的照整理好的 A；提示和題目說清楚；沒寫到「完」就把後面的補問一次", async () => {
      const lines = [line(1, ["这个八块钱。", "這個八塊錢"]), line(2, ["我們去買菜", "我們去賣菜"]), line(3, ["好吃"]), line(4, ["走吧"])];
      const { ask, sent } = scripted(["1|這個 RM8\n2?|我們去買菜", "4|走囉\n完"]);
      const r = await composeLines(lines, { ...opts, ask, lean: true, toTraditional: (s) => s.replace("这个八块钱", "這個八塊錢") });
      expect(sent[0].system).toContain("只輸出要改的行");
      expect(sent[0].user).toMatch(/1 \S+ AB這個八塊錢\n/);
      expect(sent[0].user).toContain("A我們去買菜 ┃ B我們去賣菜");
      expect(sent[1].user).toContain("要看的 2 行");
      expect(r.lines.map((l) => l.zh?.text)).toEqual(["這個 RM8", "我們去買菜", "好吃", "走囉"]);
      expect(r.lines.map((l) => l.status)).toEqual(["auto", "needs_review", "auto", "auto"]);
      expect(r.missing).toEqual([]);
    });
    it("一行都不用改：回「完」就好，不算漏寫", async () => {
      const { ask, sent } = scripted(["完"]);
      const r = await composeLines([line(1, ["好吃"]), line(2, ["走吧"])], { ...opts, ask, lean: true });
      expect(sent).toHaveLength(1);
      expect(r.lines.map((l) => l.zh?.text)).toEqual(["好吃", "走吧"]);
    });
  });
  it("半價慢速只是一時太忙：等一下再試慢速，不馬上改走原價", async () => {
    const tries: boolean[] = [];
    const ask = async (q: { flex?: boolean }) => {
      tries.push(!!q.flex);
      if (tries.length === 1) throw new ComposeError("太忙", false, true);
      return { text: "1|一", inputTokens: 1000, outputTokens: 100, cachedTokens: 0, flex: q.flex };
    };
    await composeLines([line(1, ["一"])], { ...opts, model: "gemini-helium", flex: true, ask, sleep: noSleep });
    expect(tries).toEqual([true, true]);
  });
  it("Gemini 半價慢速：送 service_tier，對方說是 flex 才算半價", async () => {
    let tier = "flex";
    const sent: Record<string, unknown>[] = [];
    const f = (async (_u: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "1|一" }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, serviceTier: tier } }), { status: 200 });
    }) as typeof fetch;
    setClientOverridesForTests({ fetch: f });
    try {
      const go = () => composeLines([line(1, ["一"])], { ...opts, model: "gemini-helium", flex: true });
      const half = (await go()).usage.costUsd!;
      tier = "standard";
      expect((await go()).usage.costUsd! / half).toBeCloseTo(2);
      expect(sent[0].service_tier).toBe("flex");
    } finally {
      setClientOverridesForTests({});
    }
  });
  it("慢速通道滿了：這批起改走原價，不再試；按停止照樣停", async () => {
    const tries: boolean[] = [];
    const ask: ComposeAsk = async (q) => {
      tries.push(!!q.flex);
      if (q.flex) throw new ComposeError("滿了", true);
      return { text: "1|一\n2|二", ...usage };
    };
    const r = await composeLines([line(1, ["一"]), line(40, ["二"])], { ...opts, model: "gemini-helium", flex: true, ask });
    expect(tries).toEqual([true, false, false]);
    expect(r.failures).toEqual([]);
  });
  it("補寫：只送沒寫成的句子，其他句當前後文、原樣留著", async () => {
    const lines = [line(1, ["一"]), line(2, ["二"]), line(3, ["三"])];
    const first = await composeLines(lines, { ...opts, ask: scripted(["1|一樓\n3|三樓", "沒有"]).ask });
    expect(unwrittenLines(first.lines)).toEqual(["l0002"]);
    const { ask, sent } = scripted(["2|二樓"]);
    const r = await composeLines(first.lines, { ...opts, ask, only: unwrittenLines(first.lines) });
    expect(sent).toHaveLength(1);
    expect(sent[0].user).toContain("要寫的 1 行");
    expect(sent[0].user).toContain("1|一樓");
    expect(r.lines.map((l) => l.zh?.text)).toEqual(["一樓", "二樓", "三樓"]);
    expect(r.lines[0]).toBe(first.lines[0]);
    expect(unwrittenLines(r.lines)).toEqual([]);
  });
});

describe("沒有一家聽到的數字要請人聽", () => {
  const odd = (heard: string[], zh: string, x: Partial<LineRecord> = {}) => unheardNumber(line(1, heard, x), zh);
  it("寫法不同、意思一樣的不標", () => {
    expect(odd(["這個八塊錢"], "這個 RM8")).toBeNull();
    expect(odd(["三塊半"], "RM3.50")).toBeNull();
    expect(odd(["兩塊五"], "RM2.50")).toBeNull();
    // 轉錄給簡體字也要認得
    expect(odd(["那个大的要三块半"], "那個大的要 RM3.50")).toBeNull();
    expect(odd(["两块五"], "RM2.50")).toBeNull();
    expect(odd(["三万二"], "32,000")).toBeNull();
    expect(odd(["一千五一個月"], "RM1,500 一個月")).toBeNull();
    expect(odd(["早上六點半"], "早上 6 點半")).toBeNull();
    expect(odd(["百分之十五"], "15%")).toBeNull();
    for (const t of ["一共30萬人", "一共30万人", "3.5億", "5萬塊", "3千人", "200萬訂閱", "12,000元", "3万円です", "三点五"]) expect(odd([t], t)).toBeNull();
    expect(odd(["兩百萬訂閱"], "200萬訂閱")).toBeNull();
    expect(odd(["六点三十"], "6:30")).toBeNull();
    expect(odd(["三點二十分"], "3點20分")).toBeNull();
    expect(odd(["四百", "十百"], "RM400")).toBeNull();
    expect(odd(["我們去夜市"], "我們一起去夜市")).toBeNull();
  });
  it("真的不一樣才標；外語句比不出來，不標", () => {
    expect(odd(["這個八塊錢", "這個八塊"], "這個 RM18")).toBe(18);
    expect(odd(["兩個人 八塊"], "兩個人 RM80")).toBe(80);
    expect(odd(["lapan ringgit"], "RM8", { lang: "ms" })).toBeNull();
    expect(odd(["那個 eight 塊"], "那個 RM8")).toBeNull();
  });
  it("標成要確認，寫明是哪個數字", async () => {
    const r = await composeLines([line(1, ["這個八塊錢"])], { ...opts, ask: scripted(["1|這個 RM18"]).ask });
    expect(r.lines[0]).toMatchObject({ status: "needs_review", decision: { confidence: "low", reason: "轉錄沒聽到「18」這個數字，請聽一次" }, zh: { text: "這個 RM18" } });
    expect(r.unsure).toBe(1);
  });
});

describe("費用", () => {
  it("讀快取的部分照快取價算", () => {
    expect(composeModelCost("gpt-6.3-astra", { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0 })).toBeCloseTo(8);
    expect(composeModelCost("gpt-6.3-astra", { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 1_000_000 })).toBeCloseTo(0.4);
  });
  it("估算和兩集整集實測差不到兩成（2026-12-22，只寫要改的行）：US$0.745、0.936；等一下打 7 折、放過夜 6 折", () => {
    expect(Math.abs(composeCostFor(1261, 27.4, "gpt-6.3-astra")! / 0.745 - 1)).toBeLessThan(0.2);
    expect(Math.abs(composeCostFor(1453, 32.9, "gpt-6.3-astra")! / 0.936 - 1)).toBeLessThan(0.2);
    const full = composeCostFor(1000, 30, "gpt-6.3-astra")!;
    expect(composeCostFor(1000, 30, "gpt-6.3-astra", { window: "2h" })! / full).toBeCloseTo(0.7);
    expect(composeCostFor(1000, 30, "gpt-6.3-astra", { window: "8h" })! / full).toBeCloseTo(0.6);
  });
});

describe("一般寫法（不是 CCY 的風格）", () => {
  const g = { ...opts, writing: "general" as const, punct: "keep" as const };
  it("提示裡沒有任何節目的規則：不翻譯、不寫 RM、不提馬來西亞節目", () => {
    const p = composeSystemPrompt({ terms: [], writing: "general", punct: "keep" });
    expect(p).toContain("講什麼語言就寫什麼語言");
    expect(p).toContain("編號|字幕");
    expect(p).not.toMatch(/RM|馬來西亞|巴剎|老公|全部寫成中文/);
    expect(composeSystemPrompt({ terms: [] })).toContain("全部寫成中文");
  });
  it("寫好的就是原文，不寫 zh；標點照風格；外文不補翻；和主稿一樣的不算改過", async () => {
    const { ask, sent } = scripted(["1|今天去 weekend market，好嗎？\n2|第二句\n3?|第三句"]);
    const r = await composeLines([line(1, ["今天去weekend market好嗎"]), line(2, ["第三句", "第二句"]), line(3, ["第三句"])], { ...g, ask });
    expect(sent).toHaveLength(1);
    expect(r.lines.map((l) => l.source)).toEqual(["今天去 weekend market，好嗎？", "第二句", "第三句"]);
    expect(r.lines.every((l) => !l.zh)).toBe(true);
    expect(r.lines.map((l) => l.decision?.picked)).toEqual(["main", "second", "main"]);
    expect(r.lines.map((l) => l.status)).toEqual(["auto", "auto", "needs_review"]);
    // 下載過才補寫：舊的中文行、馬來文行不能留著
    const locked = { ...line(1, ["舊的"]), locked: true, zh: { text: "舊的" }, ms: { text: "lama" } };
    const again = await composeLines([locked], { ...g, ask: scripted(["1|新的"]).ask });
    expect(again.lines[0]).toMatchObject({ source: "新的", locked: false, zh: null, ms: null });
    const none = await composeLines([line(1, ["好嗎"])], { ...g, punct: "none", ask: scripted(["1|好嗎？"]).ask });
    expect(none.lines[0].source).toBe("好嗎");
  });
});

describe("選方案", () => {
  const both = { openai: "o", google: "g" };
  it("預設最準確；缺 key 換另一個並說明；都沒有就分步", () => {
    expect(pickPlan(both)).toEqual({ plan: "best" });
    expect(pickPlan(both, { want: "saver" })).toEqual({ plan: "saver" });
    expect(pickPlan({ google: "g" })).toMatchObject({ plan: "saver", note: expect.stringContaining("沒有 OpenAI 的 key") });
    expect(pickPlan({ openai: "o" }, { want: "saver" }).plan).toBe("best");
    expect(pickPlan({})).toMatchObject({ plan: "steps", note: expect.stringContaining("分步") });
  });
  it("指定分步就分步", () => {
    expect(pickPlan(both, { want: "steps" })).toEqual({ plan: "steps" });
  });
});

// ---------- 接進整條流程 ----------

const KEYS = { elevenlabs: "el-secret-111111", google: "AIzaSecret222222", openai: "sk-proj-secret333333", anthropic: "sk-ant-secret444444" };
const MAIN: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明", speaker: "speaker_0" },
  { start: 3.5, end: 5, text: "今天我們去夜市", speaker: "speaker_0" },
  { start: 6, end: 7.2, text: "高那嗎看阿爸", speaker: "speaker_1" },
];
const SECOND: Said = [MAIN[0], MAIN[1], { start: 6, end: 7.2, text: "kau nak makan apa" }];
const input = (): PipelineInput => ({ sourceName: "測試.wav", pcm: new Float32Array(16000 * 20), segment: (s) => optionsFromPreset(basePreset("ccy-long"), s), terms: ["阿明"], names: ["阿明"], mixed: true, appVersion: "test" });
const hosts = (calls: { url: string }[]) => [...new Set(calls.map((c) => new URL(c.url).host))].sort();

describe("接進整條流程", () => {
  it("最準確：兩家轉錄（不請 Gemini），一次寫完；不重聽、不叫 Claude；結果檔記下用量、不含 key", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "", compose: (n, heard, audio) => (audio && n === 3 ? "你要吃什麼？" : heard.replace(/^.*?AC?(?=[^A-Z])/, "").split(" ┃ ")[0]) });
    const deps = createDeps(KEYS, { plan: "best", fetch: ff.fetch, sleep: noSleep });
    expect([deps.listener, deps.judge]).toEqual([null, null]);
    const run = await runPipeline(input(), deps);
    const ep = run.result.episode;
    expect(ep.lines.map((l) => l.zh?.text)).toEqual(["大家好我是阿明", "今天我們去夜市", "你要吃什麼？"]);
    expect(hosts(ff.calls)).toEqual(["api.elevenlabs.io", "api.openai.com"]);
    expect(run.result.usage.map((u) => u.stage)).toEqual(["transcribe-main", "relisten", "judge"]);
    expect(run.result.usage[2]).toMatchObject({ model: "gpt-6.3-astra", inputTokens: 4000, outputTokens: 100 });
    expect(run.result.settings.services).toMatchObject({ judge: null, composer: { provider: "openai", model: "gpt-6.3-astra" } });
    expect(validateRunResult(run.result).ok).toBe(true);
    for (const k of Object.values(KEYS)) expect(JSON.stringify(run.result)).not.toContain(k);
    expect(run.warnings).toEqual([]);
  });
  it("平衡：只有主稿和 Gemini，思考的內容不會寫進字幕", async () => {
    const ff = fakeFetch({ main: MAIN });
    const deps = createDeps(KEYS, { plan: "saver", fetch: ff.fetch, sleep: noSleep });
    expect([deps.second, deps.third, deps.notes.length]).toEqual([null, null, 0]);
    const run = await runPipeline(input(), deps);
    expect(hosts(ff.calls)).toEqual(["api.elevenlabs.io", "generativelanguage.googleapis.com"]);
    expect(run.result.episode.lines.map((l) => l.zh?.text)).toEqual(MAIN.map((m) => m.text));
    expect(run.result.usage[1]).toMatchObject({ model: COMPOSE_PLANS.saver.model, inputTokens: 4000, outputTokens: 100 });
  });
  it("預算不夠就停在寫字幕之前；服務壞掉時用主稿、寫明原因", async () => {
    const ff = fakeFetch({ main: MAIN });
    const deps = createDeps(KEYS, { plan: "saver", fetch: ff.fetch, sleep: noSleep });
    const broke = await runPipeline(input(), deps, { budgetUsd: 0.003 });
    expect(broke.stopped).toMatchObject({ stage: "judge" });
    expect(broke.result.episode.lines.every((l) => l.source && l.decision)).toBe(true);
    const bad = fakeFetch({ main: MAIN, fail: { gemini: { status: 429, body: JSON.stringify({ error: { message: "You exceeded your current quota" } }) } } });
    const run = await runPipeline(input(), createDeps(KEYS, { plan: "saver", fetch: bad.fetch, sleep: noSleep }));
    expect(run.warnings[0]).toContain("有 3 句沒有寫成");
    expect(run.warnings[0]).toContain("額度用完了");
    expect(bad.calls.filter((c) => c.url.includes("googleapis"))).toHaveLength(1);
    expect(run.result.episode.stages?.judge).toBeUndefined();
  });
  it("中途失敗：轉錄好的先回報，下次接著用，不再付轉錄費", async () => {
    const got: PipelineCheckpoint = {};
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "" });
    const ctrl = new AbortController();
    const deps = createDeps(KEYS, { plan: "best", fetch: ff.fetch, sleep: noSleep });
    const stop = runPipeline(input(), { ...deps, composer: { ...deps.composer!, run: async () => (ctrl.abort(), Promise.reject(new DOMException("已停止", "AbortError"))) } }, { signal: ctrl.signal, onCheckpoint: (c) => Object.assign(got, c) });
    await expect(stop).rejects.toThrow("已停止");
    expect([!!got.main, !!got.second, !!got.heard]).toEqual([true, false, true]);
    const again = fakeFetch({ main: MAIN });
    const run = await runPipeline(input(), createDeps(KEYS, { plan: "best", fetch: again.fetch, sleep: noSleep }), { reuse: got });
    expect(again.calls.map((c) => c.url)).toEqual(["https://api.openai.com/v1/responses"]);
    expect(run.result.episode.lines.map((l) => l.zh?.text)).toHaveLength(3);
    expect(run.warnings).toEqual([]);
  });
  it("缺對應的 key 不能硬跑；跑之前的估算只有轉錄和寫字幕", () => {
    expect(() => createDeps({ elevenlabs: "e" }, { plan: "best" })).toThrow(/OpenAI/);
    const est = estimateRun({ duration: 1800, ranges: null }, createDeps(KEYS, { plan: "best" }));
    expect(est.parts.map((p) => p.stage)).toEqual(["transcribe-main", "relisten", "judge"]);
    expect(est.total).toBeLessThan(estimateRun({ duration: 1800, ranges: null }, createDeps(KEYS, { plan: "steps" })).total / 2);
  });
});

describe("校對全中文版", () => {
  const done = () => [line(1, ["我們去夜市"], { locked: true, zh: { text: "我們去夜市", model: "m" }, decision: { by: "opus", picked: "main", confidence: "high" } }), line(2, ["kau nak makan apa"], { lang: "ms", locked: true, zh: { text: "你要吃什麼？", model: "m" }, ms: { text: "kau nak makan apa" }, status: "needs_review", decision: { by: "opus", picked: "second", confidence: "low", reason: "模型沒把握，請聽一次" } })];
  it("校對頁顯示中文行；只有沒把握的要確認，其他不列成 AI 改過", () => {
    const cues = linesToCues(done(), { mixed: true, row: "zh" });
    expect(cues.map((c) => c.text)).toEqual(["我們去夜市", "你要吃什麼？"]);
    expect(cues.map((c) => c.review?.status)).toEqual([undefined, "unsure"]);
  });
  it("分不出講哪種語言，中文行不用因此確認，旗標也留著", () => {
    const lines = [{ ...done()[0], flags: ["lang-unsure" as const] }];
    const cues = linesToCues(lines, { mixed: true, row: "zh" });
    expect(cues[0].langUnsure).toBe(false);
    expect(linesToCues(lines, { mixed: true })[0].langUnsure).toBe(true);
    expect(syncLinesFromCues(lines, cues, { row: "zh" })[0].flags).toEqual(["lang-unsure"]);
  });
  it("改字改的是中文行，外語句的原話留著、馬來文標成要更新；整句華語的原話跟著改", () => {
    const lines = done();
    const cues = linesToCues(lines, { mixed: true, row: "zh" }).map((c, i) => ({ ...c, text: ["我們去巴剎", "你想吃什麼？"][i] }));
    const out = syncLinesFromCues(lines, cues, { row: "zh" });
    expect(out.map((l) => [l.source, l.zh?.text])).toEqual([["我們去巴剎", "我們去巴剎"], ["kau nak makan apa", "你想吃什麼？"]]);
    expect(out[1]).toMatchObject({ ms: { stale: true }, decision: { by: "human" }, status: "reviewed", before: "你要吃什麼？" });
    expect(linesToSrt(lockNew(out), "zh")).toContain("你想吃什麼？");
  });
  it("沒有改就原樣；新的一句中文行和原話一樣", () => {
    const l = done()[0];
    expect(editZh(l, "我們去夜市")).toBe(l);
    const [, , added] = syncLinesFromCues(done(), [...linesToCues(done(), { row: "zh" }), { start: 9, end: 10, text: "再見" }], { row: "zh" });
    expect(added).toMatchObject({ source: "再見", locked: true, zh: { text: "再見" } });
  });
});
