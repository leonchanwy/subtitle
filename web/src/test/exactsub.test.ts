// ExactSub：和 Python 版 exactsub_generator.py 的輸出逐字比對（fixtures/exactsub_golden.json 由 Python 產生）
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CostTracker,
  alignTranscript,
  applyReplacementsToLines,
  buildGlossaryInstruction,
  buildSegmentationPrompt,
  cleanSubtitleText,
  contentLength,
  convertLinesToTraditional,
  correctionPrompt,
  formatTimestamp,
  generateSrtString,
  normalizeText,
  parseJsonDataList,
  parseKeywordRules,
  parseLinesFromJson,
  splitLinesIntoBatches,
  splitTextIntoBatches,
  transcribeWithScribe,
  translationPrompt,
  validateAndFixLines,
} from "../lib/exactsub";

const G = JSON.parse(readFileSync(resolve(process.cwd(), "src/test/fixtures/exactsub_golden.json"), "utf8"));

describe("ExactSub 和 Python 版逐字相同", () => {
  it("時間軸對齊（含字元、整字估算、對不上的行）", () => {
    const r = alignTranscript(G.raw, G.seg);
    expect(r.srt).toEqual(G.align.srt);
    expect([r.matched, r.total]).toEqual([G.align.matched, G.align.total]);
  });

  it("沒有時間戳時用音訊長度估算", () => {
    const r = alignTranscript({ text: "x", audio_duration: 12.0, words: [] }, "第一行字幕\n第二行\n");
    expect(r.srt).toEqual(G.fallback.srt);
    expect([r.matched, r.total]).toEqual([G.fallback.matched, G.fallback.total]);
    expect(alignTranscript({ text: "x", words: [] }, "沒有長度資訊的一行").srt).toEqual(G.fallback2);
  });

  it("長文分批", () => {
    expect(splitTextIntoBatches(G.long_text)).toEqual(G.batches);
  });

  it("斷句 prompt", () => {
    expect(buildSegmentationPrompt(16, "youtube", "保留語氣詞。")).toBe(G.prompts.youtube);
    expect(buildSegmentationPrompt(8, "tiktok", "")).toBe(G.prompts.tiktok);
  });

  it("時間格式（四捨六入五成雙，和 Python round 一樣）", () => {
    const inputs: Record<string, unknown> = { "0": 0, "0.0005": 0.0005, "0.0015": 0.0015, "0.0025": 0.0025, "1.2345": 1.2345, "59.9995": 59.9995, "3661.5": 3661.5, "-3": -3, None: null, abc: "abc", "0.30000000000000004": 0.1 + 0.2 };
    for (const [k, v] of Object.entries(inputs)) expect(formatTimestamp(v), k).toBe(G.timestamps[k]);
  });

  it("詞彙表、取代、批次、清理標點、SRT", () => {
    const rules = parseKeywordRules("# 註解\n王小明=小明\nOpenAI=>OpenAI\nfoo -> bar\nHokage\n=空\n a = b \n");
    expect([rules.replacements, rules.keepTerms]).toEqual(G.keyword_rules);
    expect(applyReplacementsToLines(["王小明說OpenAI很好", "foo foo"], [["王小明", "小明"], ["foo", "bar"]])).toEqual(G.replaced);
    expect(buildGlossaryInstruction([["王小明", "小明"]], ["Hokage", "鬼滅"])).toBe(G.glossary);
    expect(splitLinesIntoBatches([...Array(50).fill("字".repeat(100)), ...Array(45).fill("短")]).map((b) => b.length)).toEqual(G.line_batches);
    for (const [k, v] of Object.entries(G.clean)) expect(cleanSubtitleText(k)).toBe(v);
    expect(generateSrtString(G.align.srt, true)).toBe(G.srt_clean);
    expect(generateSrtString(G.align.srt, false)).toBe(G.srt_raw);
    expect(generateSrtString([], true)).toBe(G.srt_empty);
  });

  it("JSON 解析與字數計算", () => {
    expect(['{"lines":["a","b"]}', '{"lines":"a"}', "[1]", "nope", '{"lines":[1,2]}'].map(parseLinesFromJson)).toEqual(G.parse_lines);
    expect(['{"data":["a"]}', '{"data":1}', "x"].map(parseJsonDataList)).toEqual(G.parse_data);
    expect(contentLength("你好，世界！ AI")).toBe(G.content_len);
    expect(normalizeText("Hello, 世界！ AI—~")).toBe(G.normalize);
  });

  it("校正與翻譯的 prompt", () => {
    const [c1, c2, t1, t2] = G.transform_prompts.map((p: [string, number]) => p[0]);
    expect(correctionPrompt("faithful", "youtube", [["王小明", "小明"]], ["Hokage"])).toBe(c1);
    expect(correctionPrompt("fluent", "tiktok", [], [])).toBe(c2);
    expect(translationPrompt("英文", "faithful", "tiktok", [], ["Hokage"])).toBe(t1);
    expect(translationPrompt("日文", "fluent", "youtube", [], [])).toBe(t2);
  });

  it("超長行二次斷句（假的模型）", async () => {
    const calls: unknown[] = [];
    const fake = async (model: string, _sys: string, text: string, effort: string | null) => {
      calls.push([model, text, effort]);
      if (text.includes("失敗")) throw new Error("boom");
      if (text.includes("仍然")) return { lines: [text], usage: { input_tokens: 5, output_tokens: 1 } };
      const a = Array.from(text);
      const n = Math.floor(a.length / 2);
      return { lines: [a.slice(0, n).join(""), a.slice(n).join("")], usage: { input_tokens: 10, output_tokens: 2 } };
    };
    const v = G.validate;
    const r = await validateAndFixLines(v.in, 10, v.in.join(""), fake, "SYS");
    expect(r.lines).toEqual(v.fixed);
    expect(r.usage).toEqual(v.usage);
    expect(calls).toEqual(v.calls);
    const many = [...Array(5).fill("長".repeat(20)), "短"];
    const r2 = await validateAndFixLines(many, 10, many.join(""), fake, "SYS");
    expect(r2.lines).toEqual(v.fixed2);
    expect(r2.usage).toEqual(v.usage2);
  });

  // 這一項故意和 Python 版不一樣：那邊會連用詞一起換（軟件→軟體、對象→物件、支持→支援），把本來就對的字幕改壞
  it("簡轉繁只轉字形，不換用詞", async () => {
    expect(await convertLinesToTraditional(G.opencc_in)).toEqual(["這是一個軟件測試", "我們在網絡上下載程序", "頭髮和麵條"]);
  });
});

describe("ElevenLabs 上傳", () => {
  it("字元級時間戳、語言、說話者、保留詞，連線失敗會重試", async () => {
    let n = 0;
    let form: FormData | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      if (++n === 1) throw new TypeError("Failed to fetch");
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: "ok", words: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const logs: string[] = [];
    const r = await transcribeWithScribe(new Blob(["x"]), "a.mp3", {
      apiKey: "k",
      model: "scribe_v3",
      languageCode: "zho",
      diarize: true,
      keyterms: ["Hokage", "很長".repeat(40)],
      fetchImpl: fake,
      sleep: async () => {},
      log: (m) => logs.push(m),
    });
    expect(r.text).toBe("ok");
    expect(n).toBe(2);
    const f = form as unknown as FormData;
    expect(f.get("timestamps_granularity")).toBe("character");
    expect(f.get("language_code")).toBe("zho");
    expect(f.get("diarize")).toBe("true");
    expect(f.get("tag_audio_events")).toBe("false");
    expect((f.getAll("keyterms")[1] as string).length).toBe(50);
    expect(logs.some((l) => l.includes("重試"))).toBe(true);
  });

  it("費用估算", () => {
    const c = new CostTracker();
    c.trackElevenLabs(600);
    c.trackOpenAI("gpt-4.1", { input_tokens: 1_000_000, output_tokens: 500_000 });
    expect(c.elevenlabsCost).toBeCloseTo(0.08);
    expect(c.openaiCost).toBeCloseTo(6);
    c.trackOpenAI("gpt-4.1-mini", { input_tokens: 1, output_tokens: 1 });
    expect(c.pricingAvailable).toBe(false);
  });
});
