// 針對性重聽：挑句、切聲音、送給 Gemini 的內容、解析和套用結果、錯誤處理（全部用假的 fetch，不打真的 API）
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import type { Glossary } from "../lib/glossary";
import type { ReviewedCue } from "../lib/review";
import {
  DEFAULT_RELISTEN_MODEL,
  RelistenError,
  applyRelisten,
  clock,
  cutSegment,
  parseRelisten,
  pickRelisten,
  relisten,
  relistenCost,
  relistenNames,
  relistenReasons,
  segmentsSeconds,
  textDifference,
} from "../lib/relisten";

afterEach(() => setClientOverridesForTests({}));

const RATE = 16000;
const cue = (start: number, end: number, text: string, extra: Partial<ReviewedCue> = {}): ReviewedCue => ({ start, end, text, ...extra });
const unsure = (alt = "", original = "") => ({ status: "unsure" as const, suggestion: "", original, alt, reason: "" });

const glossary: Glossary = {
  people: "小方／曉芳=小芳 | Fang\n阿傑",
  brands: "拉茶王",
  malaysia: "",
  other: "",
};

type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function reply(lines: unknown, usage = { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 200 }) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(lines) }] }, finishReason: "STOP" }], usageMetadata: usage }), { status: 200 });
}

/** 假的 Gemini：依送來的題目裡的編號決定回什麼 */
function fakeGemini(handler: (body: Record<string, unknown>, n: number) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push({ url, headers: init.headers as Record<string, string>, body });
    return handler(body, seen.length);
  }) as unknown as typeof fetch;
  setClientOverridesForTests({ baseURL: "https://fake.test", fetch: f });
  return seen;
}

const userText = (b: Record<string, unknown>) => ((b.contents as { parts: { text?: string }[] }[])[0].parts[1].text ?? "") as string;
const idsIn = (b: Record<string, unknown>) => [...userText(b).matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
const noSleep = async () => {};

describe("textDifference", () => {
  it("一樣是 0，完全不同是 1，空白和標點不算", () => {
    expect(textDifference("今天 去吃飯？", "今天去吃飯")).toBe(0);
    expect(textDifference("早安", "晚上")).toBe(1);
    expect(textDifference("我們去吃飯", "我們去吃麵")).toBeCloseTo(0.2);
    expect(textDifference("", "")).toBe(0);
    expect(textDifference("有字", "")).toBe(1);
    expect(textDifference("Makan Sini", "makan sini")).toBe(0);
  });
});

describe("relistenReasons", () => {
  it("Opus 沒把握、改過、兩家差很多、含外語、含人名都會被挑出來", () => {
    expect(relistenReasons(cue(0, 1, "我們走吧", { review: unsure() }), "我們走吧")).toEqual(["unsure"]);
    expect(relistenReasons(cue(0, 1, "我們走吧", { review: { ...unsure(), status: "fixed" } }), "我們走吧")).toEqual(["fixed"]);
    expect(relistenReasons(cue(0, 1, "明天三點出門"), "明天十點出去玩")).toEqual(["disagree"]);
    expect(relistenReasons(cue(0, 1, "那個 makan sini 嗎"), "那個 makan sini 嗎")).toEqual(["foreign"]);
    expect(relistenReasons(cue(0, 1, "Boleh tak", { lang: "ms" }), "Boleh tak")).toEqual(["foreign"]);
    expect(relistenReasons(cue(0, 1, "小方你好"), "小方你好", { names: ["小方"] })).toEqual(["name"]);
  });

  it("第二家完全沒聽到：三個字以上才算差很多，短的語氣詞不算", () => {
    expect(relistenReasons(cue(0, 1, "等一下我"), "")).toEqual(["disagree"]);
    expect(relistenReasons(cue(0, 1, "對啊"), "")).toEqual([]);
  });

  it("可以關掉某個條件，也可以先把第二家轉成繁體再比", () => {
    expect(relistenReasons(cue(0, 1, "Okay 啦"), "Okay 啦", { reasons: { foreign: false } })).toEqual([]);
    const toTrad = (s: string) => s.replace(/们/g, "們").replace(/饭/g, "飯");
    expect(relistenReasons(cue(0, 1, "我們吃飯"), "我们吃饭")).toEqual(["disagree"]);
    expect(relistenReasons(cue(0, 1, "我們吃飯"), "我们吃饭", { normalize: toTrad })).toEqual([]);
  });
});

describe("relistenNames", () => {
  it("從名單的人名（含馬來文和常聽錯的寫法）和這集人名整理出清單", () => {
    expect(relistenNames(glossary, "阿明|Ming、Siti")).toEqual(["小芳", "Fang", "小方", "曉芳", "阿傑", "阿明", "Ming", "Siti"]);
    expect(relistenNames(null)).toEqual([]);
  });
});

describe("pickRelisten", () => {
  const plain = (i: number, text = "今天天氣很好") => cue(i * 3, i * 3 + 2, text);

  it("分數高的先挑；使用者處理過的不挑；結果依時間排好", () => {
    const cues = [
      plain(0),
      cue(3, 5, "好啦好啦", { review: unsure() }),
      cue(6, 8, "我們 lepak 一下"),
      cue(9, 11, "已經處理", { review: { ...unsure(), resolved: "kept" } }),
      cue(12, 14, "還有 Fang 啦", { review: unsure() }),
    ];
    const segs = pickRelisten(cues, { names: ["Fang"], alts: ["今天天氣很好", "好啦好啦", "我們 lepak 一下", "已經處理", "還有 Fang 啦"], maxCues: 2 });
    // 第 5 句（unsure + 外語 + 人名）分數最高，再來是第 2 句（unsure）
    expect(segs.flatMap((s) => s.cues)).toEqual([1, 4]);
    expect(segs[1].reasons[0]).toEqual(["unsure", "foreign", "name"]);
  });

  it("間隔短的相鄰句子合成一段，超過最長秒數就分開", () => {
    const cues = [cue(0, 2, "甲", { review: unsure() }), cue(2.5, 4, "乙", { review: unsure() }), cue(10, 12, "丙", { review: unsure() })];
    const segs = pickRelisten(cues);
    expect(segs.map((s) => [s.cues, s.start, s.end])).toEqual([
      [[0, 1], 0, 4],
      [[2], 10, 12],
    ]);
    const short = pickRelisten(cues, { maxSegmentSec: 3 });
    expect(short.map((s) => s.cues)).toEqual([[0], [1], [2]]);
  });

  it("總秒數（含每段前後的上下文）不超過上限", () => {
    const cues = Array.from({ length: 20 }, (_, i) => cue(i * 10, i * 10 + 2, `第${i}句`, { review: unsure() }));
    const segs = pickRelisten(cues, { maxTotalSec: 40, padSec: 3 });
    // 每段 2 秒 + 前後各 3 秒 = 8 秒，40 秒只放得下 5 段
    expect(segs).toHaveLength(5);
    expect(segmentsSeconds(segs, 3)).toBe(40);
  });

  it("沒有值得重聽的句子就回傳空陣列", () => {
    expect(pickRelisten([plain(0), plain(1)], { alts: ["今天天氣很好", "今天天氣很好"] })).toEqual([]);
  });
});

describe("cutSegment", () => {
  // 每一秒填一個不同的值，才看得出切到哪裡
  const samples = Float32Array.from({ length: 20 * RATE }, (_, i) => Math.floor(i / RATE) / 100);
  const firstSample = async (wav: Blob) => new DataView(await wav.arrayBuffer()).getInt16(44, true) / 0x7fff;

  it("前後各多留幾秒，長度和 WAV 大小正確", async () => {
    const c = cutSegment(samples, 8, 10, 3);
    expect([c.start, c.end]).toEqual([5, 13]);
    expect(c.wav.size).toBe(44 + 8 * RATE * 2);
    expect(c.wav.type).toBe("audio/wav");
    expect(await firstSample(c.wav)).toBeCloseTo(0.05, 3);
  });

  it("碰到開頭或結尾就縮短，不會超出範圍", () => {
    const a = cutSegment(samples, 1, 2, 3);
    expect([a.start, a.end]).toEqual([0, 5]);
    const b = cutSegment(samples, 18, 19.5, 3);
    expect([b.start, b.end]).toEqual([15, 20]);
    expect(b.wav.size).toBe(44 + 5 * RATE * 2);
  });

  it("開始和結束寫反了也照樣切", () => {
    const c = cutSegment(samples, 10, 8, 0);
    expect([c.start, c.end]).toEqual([8, 10]);
  });
});

describe("relisten：送出的請求", () => {
  const samples = new Float32Array(30 * RATE);
  const cues = [
    cue(0, 2, "大家好"),
    cue(2, 4, "今天我們來到"),
    cue(5, 7, "拉茶網這邊", { review: unsure("拉茶王這邊", "拉茶網這邊") }),
    cue(7.5, 9, "小方你好"),
    cue(10, 12, "好啊"),
    cue(12, 14, "走吧"),
  ];

  it("音訊用 base64 的 WAV，提示有名單、兩家寫法和前後兩句", async () => {
    const seen = fakeGemini((b) => reply({ lines: idsIn(b).map((id) => ({ id, heard: "拉茶王這邊", lang: "zh", confident: true, unclear: false, meaning: "" })) }));
    const segs = pickRelisten(cues, { names: relistenNames(glossary), alts: ["", "", "拉茶王這邊", "小芳你好", "", ""], reasons: { disagree: false } });
    expect(segs.map((s) => s.cues)).toEqual([[2, 3]]);
    const out = await relisten("g-key", segs, { cues, samples, glossary, episodeNames: "Siti|Siti Nur", alts: ["", "", "拉茶王這邊", "小芳你好", "", ""] }, { sleep: noSleep });

    expect(seen).toHaveLength(1);
    const { url, headers, body } = seen[0];
    expect(url).toBe(`https://fake.test/v1beta/models/${DEFAULT_RELISTEN_MODEL}:generateContent`);
    expect(headers["x-goog-api-key"]).toBe("g-key");
    const parts = (body.contents as { parts: { inlineData?: { mimeType: string; data: string } }[] }[])[0].parts;
    expect(parts[0].inlineData?.mimeType).toBe("audio/wav");
    const wav = atob(parts[0].inlineData!.data);
    expect(wav.slice(0, 4)).toBe("RIFF");
    // 5 到 9 秒，前後各加 3 秒 → 2 到 12 秒，共 10 秒
    expect(wav.length).toBe(44 + 10 * RATE * 2);

    const system = (body.systemInstruction as { parts: { text: string }[] }).parts[0].text;
    expect(system).toContain("小芳｜Fang");
    expect(system).toContain("Siti｜Siti Nur");
    expect(system).toContain("拉茶王");
    expect(system).toContain("小方 → 小芳");
    expect(system).toContain("馬來西亞");
    expect(system).toContain("繁體中文");

    const user = userText(body);
    expect(user).toContain("影片的 00:02.0 到 00:12.0");
    expect(user).toContain("[3] 約在 00:03.0–00:05.0");
    expect(user).toContain("目前的寫法：拉茶網這邊");
    expect(user).toContain("第二家轉錄：拉茶王這邊");
    expect(user).toContain("第二家轉錄：小芳你好");
    expect(user).toContain("1. -00:02.0 大家好"); // 這句在聲音開始之前，時間是負的
    expect(user).toContain("2. 00:00.0 今天我們來到");
    expect(user).toContain("5. 00:08.0 好啊");
    expect(user).toContain("6. 00:10.0 走吧");
    expect(user).toContain("請回傳 3、4 這幾個編號");

    const gen = body.generationConfig as { thinkingConfig: { thinkingLevel: string }; responseFormat: { text: { mimeType: string; schema: { required: string[] } } } };
    expect(gen.thinkingConfig.thinkingLevel).toBe("low");
    expect(gen.responseFormat.text.mimeType).toBe("APPLICATION_JSON");
    expect(gen.responseFormat.text.schema.required).toEqual(["lines"]);

    expect(out.results.map((r) => r.cue)).toEqual([2, 3]);
    expect(out.failures).toEqual([]);
    expect(out.audioSec).toBe(10);
    expect(out.usage).toEqual({ input: 1000, output: 300 });
    expect(out.costUsd).not.toBeNull();
  });

  it("中間沒被挑中的句子列在上下文，不要求聽寫", async () => {
    const seen = fakeGemini((b) => reply({ lines: idsIn(b).map((id) => ({ id, heard: "x", lang: "zh", confident: true, unclear: false, meaning: "" })) }));
    await relisten("k", [{ cues: [1, 3], start: 2, end: 9, reasons: [["unsure"], ["unsure"]] }], { cues, samples }, { sleep: noSleep });
    const user = userText(seen[0].body);
    expect(user).toContain("中間的句子：");
    expect(user).toContain("3. 00:05.0 拉茶網這邊"); // 聲音從影片開頭切起，時間和影片一樣
    expect(idsIn(seen[0].body)).toEqual([2, 4]);
  });
});

describe("clock", () => {
  it("分:秒.十分之一秒，超過一小時加小時，負的加減號", () => {
    expect(clock(63.25)).toBe("01:03.3");
    expect(clock(3725)).toBe("1:02:05.0");
    expect(clock(-2)).toBe("-00:02.0");
    expect(clock(-0.01)).toBe("00:00.0");
  });
});

describe("parseRelisten", () => {
  it("只收這段的編號，去掉 ```json 外框，外語才保留中文意思", () => {
    const raw =
      "```json\n" +
      JSON.stringify({
        lines: [
          { id: 3, heard: " Boleh  tak ", lang: "ms", confident: true, unclear: false, meaning: "可以嗎" },
          { id: 4, heard: "你好", lang: "zh", confident: true, unclear: false, meaning: "hello" },
          { id: 9, heard: "別段的", lang: "zh", confident: true, unclear: false, meaning: "" },
          { id: 3, heard: "重複的", lang: "zh", confident: true, unclear: false, meaning: "" },
        ],
      }) +
      "\n```";
    expect(parseRelisten(raw, [2, 3])).toEqual([
      { cue: 2, heard: "Boleh tak", lang: "ms", confident: true, unclear: false, meaning: "可以嗎" },
      { cue: 3, heard: "你好", lang: "zh", confident: true, unclear: false, meaning: "" },
    ]);
  });

  it("直接回傳陣列也可以；沒聽到字就算聽不清楚，也不算有把握", () => {
    expect(parseRelisten(JSON.stringify([{ id: "1", heard: "", lang: "xx", confident: true, unclear: false }]), [0])).toEqual([{ cue: 0, heard: "", lang: "zh", confident: false, unclear: true, meaning: "" }]);
  });

  it("格式不對時丟出看得懂的錯誤", () => {
    expect(() => parseRelisten("不是 JSON", [0])).toThrow(/不是 JSON/);
    expect(() => parseRelisten('{"answer":1}', [0])).toThrow(/格式不對/);
    expect(() => parseRelisten('{"lines":[{"id":7,"heard":"a"}]}', [0])).toThrow(/對不上/);
    try {
      parseRelisten("x", [0]);
    } catch (e) {
      expect((e as RelistenError).kind).toBe("format");
    }
  });
});

describe("applyRelisten", () => {
  const cues: ReviewedCue[] = [
    cue(0, 1, "明天我三點出門"),
    cue(1, 2, "我很犯蕩", { review: { status: "unsure", suggestion: "我很犯蕩", original: "我很犯蕩", alt: "我很方便", reason: "" } }),
    cue(2, 3, "Ok 啦"),
    cue(3, 4, "對啦對啦"),
    cue(4, 5, "已經處理", { review: { ...unsure(), resolved: "accepted" } }),
  ];

  it("聽到的不一樣：標成要確認，附上重聽後聽到的說明，字幕本身不改", () => {
    const out = applyRelisten(cues, [
      { cue: 0, heard: "明天我三點出門", lang: "zh", confident: true, unclear: false, meaning: "" },
      { cue: 1, heard: "我很避忌", lang: "zh", confident: false, unclear: false, meaning: "" },
      { cue: 2, heard: "Okay lah", lang: "ms", confident: true, unclear: false, meaning: "好啦" },
      { cue: 3, heard: "", lang: "zh", confident: false, unclear: true, meaning: "" },
      { cue: 4, heard: "別的", lang: "zh", confident: true, unclear: false, meaning: "" },
    ]);
    // 一樣：只記下，不加標記
    expect(out[0].review).toBeUndefined();
    expect(out[0].relisten?.same).toBe(true);
    // 不一樣：建議是聽到的，原文和第二家的寫法留著
    expect(out[1].text).toBe("我很犯蕩");
    expect(out[1].review).toMatchObject({ status: "unsure", suggestion: "我很避忌", original: "我很犯蕩", alt: "我很方便", reason: "重聽後聽到：我很避忌，沒有把握" });
    expect(out[2].review?.reason).toBe("重聽後聽到：Okay lah（好啦）");
    expect(out[2].text).toBe("Ok 啦");
    // 聽不清楚：建議維持目前的寫法
    expect(out[3].review).toMatchObject({ status: "unsure", suggestion: "對啦對啦", reason: "重聽後還是聽不清楚" });
    // 使用者處理過的：只記下，不改標記
    expect(out[4].review?.resolved).toBe("accepted");
    expect(out[4].relisten?.heard).toBe("別的");
    // 不會改到傳進來的陣列
    expect(cues[1].review?.suggestion).toBe("我很犯蕩");
  });

  it("給標點規則時，聽到的話先照字幕的標點整理", () => {
    const out = applyRelisten([cue(0, 1, "你去哪裡")], [{ cue: 0, heard: "你去哪裡，", lang: "zh", confident: true, unclear: false, meaning: "" }], { punct: "basic" });
    expect(out[0].relisten?.heard).toBe("你去哪裡");
    expect(out[0].review).toBeUndefined();
  });
});

describe("relisten：錯誤處理", () => {
  const samples = new Float32Array(60 * RATE);
  const cues = Array.from({ length: 4 }, (_, i) => cue(i * 10, i * 10 + 2, `第${i + 1}句`, { review: unsure() }));
  const segs = pickRelisten(cues);
  const ok = (b: Record<string, unknown>) => reply({ lines: idsIn(b).map((id) => ({ id, heard: "好", lang: "zh", confident: true, unclear: false, meaning: "" })) });
  const err = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status });

  it("key 無效：清楚的中文錯誤，剩下的段不再送", async () => {
    const seen = fakeGemini(() => err(400, "API key not valid. Please pass a valid API key."));
    const out = await relisten("bad", segs, { cues, samples }, { concurrency: 1, sleep: noSleep });
    expect(seen).toHaveLength(1);
    expect(out.results).toEqual([]);
    expect(out.failures).toHaveLength(4);
    expect(out.failures.every((f) => f.kind === "auth" && /API key 無效/.test(f.message))).toBe(true);
  });

  it("額度或頻率限制：重試一次，成功就沒事", async () => {
    const seen = fakeGemini((b, n) => (n === 1 ? err(429, "Resource exhausted") : ok(b)));
    const out = await relisten("k", segs.slice(0, 1), { cues, samples }, { sleep: noSleep });
    expect(seen).toHaveLength(2);
    expect(out.failures).toEqual([]);
    expect(out.results).toHaveLength(1);
  });

  it("一段失敗（額度、拒絕、格式不對、連不上）不影響其他段", async () => {
    fakeGemini((b) => {
      const id = idsIn(b)[0];
      if (id === 1) return err(429, "Resource exhausted");
      if (id === 2) return new Response(JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), { status: 200 });
      if (id === 3) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "我聽到的是……" }] }, finishReason: "STOP" }] }), { status: 200 });
      return ok(b);
    });
    const out = await relisten("k", segs, { cues, samples }, { sleep: noSleep });
    expect(out.results.map((r) => r.cue)).toEqual([3]);
    expect(out.failures.map((f) => [f.segment, f.kind])).toEqual([
      [0, "quota"],
      [1, "refused"],
      [2, "format"],
    ]);
    expect(out.failures[0].message).toMatch(/額度/);
    expect(out.failures[1].message).toMatch(/拒絕處理這段聲音（SAFETY）/);
  });

  it("模型因為安全理由中途停下、或沒有回傳內容，都算失敗並說明原因", async () => {
    fakeGemini((b) => {
      const id = idsIn(b)[0];
      if (id === 1) return new Response(JSON.stringify({ candidates: [{ finishReason: "PROHIBITED_CONTENT" }] }), { status: 200 });
      if (id === 2) return new Response(JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: "MAX_TOKENS" }] }), { status: 200 });
      if (id === 3) return err(500, "internal");
      return ok(b);
    });
    const out = await relisten("k", segs, { cues, samples }, { sleep: noSleep, retries: 0 });
    expect(out.failures.map((f) => f.kind)).toEqual(["refused", "format", "other"]);
    expect(out.failures[1].message).toMatch(/MAX_TOKENS/);
    expect(out.failures[2].message).toMatch(/暫時出錯/);
    expect(out.results.map((r) => r.cue)).toEqual([3]);
  });

  it("連不上網路：說明是連線問題", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    const out = await relisten("k", segs.slice(0, 1), { cues, samples }, { sleep: noSleep });
    expect(out.failures[0]).toMatchObject({ kind: "network" });
    expect(out.failures[0].message).toMatch(/連不到 Gemini/);
  });

  it("使用者按停止：直接中斷，不當成某一段失敗", async () => {
    const ctrl = new AbortController();
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: (async () => {
        ctrl.abort();
        throw new DOMException("aborted", "AbortError");
      }) as unknown as typeof fetch,
    });
    await expect(relisten("k", segs, { cues, samples }, { signal: ctrl.signal, sleep: noSleep })).rejects.toThrow(/aborted/);
  });

  it("進度回報每段一次", async () => {
    fakeGemini(ok);
    const progress: [number, number][] = [];
    await relisten("k", segs, { cues, samples }, { onProgress: (d, t) => progress.push([d, t]), sleep: noSleep });
    expect(progress[0]).toEqual([0, 4]);
    expect(progress[progress.length - 1]).toEqual([4, 4]);
  });
});

describe("relistenCost", () => {
  it("27 分鐘的片重聽 60 句（40 段、約 390 秒聲音）大約一角多美元", () => {
    const usd = relistenCost(390, 60, { segments: 40, at: new Date(2026, 11, 20) })!;
    expect(usd).toBeGreaterThan(0.08);
    expect(usd).toBeLessThan(0.2);
  });

  it("2027 年起 Gemini 3.8 Flash 的價格變兩倍", () => {
    const now = relistenCost(390, 60, { segments: 40, at: new Date(2026, 11, 31) })!;
    const later = relistenCost(390, 60, { segments: 40, at: new Date(2027, 0, 1) })!;
    expect(later).toBeCloseTo(now * 2, 6);
  });

  it("沒查到音訊價格的模型回傳 null", () => {
    expect(relistenCost(100, 10, { model: "gemini-helium" })).toBeNull();
  });

  it("聲音每秒算 32 個 token", () => {
    const a = relistenCost(0, 10, { segments: 5, at: new Date(2026, 11, 20) })!;
    const b = relistenCost(1000, 10, { segments: 5, at: new Date(2026, 11, 20) })!;
    expect(b - a).toBeCloseTo((1000 * 32 * 0.75) / 1e6, 8);
  });
});
