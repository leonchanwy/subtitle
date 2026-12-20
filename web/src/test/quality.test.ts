// 轉錄和 Claude 校對品質：專有名詞送到各家、混講的英文句子、斷句不切開片語、語助詞、兩家分歧、片頭預告。
// 句子都是自己編的示範。
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import { getPreset, segmentWords, lockedBoundaries, optionsFromPreset, finishTimes } from "../lib/presets";
import { detectLang, cleanForLang, keepSpokenLines, mixedPair, nextLang, zhOnlyText, latinLang } from "../lib/lang";
import { REVIEW_MODEL, applyChanges, chunkBody, fillerOnly, fixShortCues, opusReview, opusSystemPrompt, parseChanges, relistenList, flagIntroMismatch } from "../lib/review";
import { diverges, introPairs, textDiff } from "../lib/similar";
import { runChecks } from "../lib/checks";
import { elevenKeyterms, getProvider, promptWithTerms } from "../lib/transcribe";
import { opusCost } from "../lib/cost";
import { handOff, takeHandoff } from "../lib/srt";

afterEach(() => setClientOverridesForTests({}));

const preset = getPreset("ccy-long");

describe("專有名詞送到每一家轉錄服務", () => {
  const blob = new Blob(["x"], { type: "audio/wav" });
  it("Whisper 類（Groq、OpenAI）沒有名單欄位：名單接在提示詞後面，太長就截掉後面的", () => {
    expect(promptWithTerms("繁體！", ["Amira", "Kenji"])).toBe("繁體！ Amira、Kenji");
    expect(promptWithTerms("", ["Amira"])).toBe("Amira");
    expect(promptWithTerms("繁體！", [])).toBe("繁體！");
    const long = Array.from({ length: 100 }, (_, i) => `名字${i}`);
    expect(promptWithTerms("繁體！", long).length).toBeLessThan(200);
    expect(promptWithTerms("繁體！", long)).toContain("名字0");
  });
  it("ElevenLabs：拿掉不允許的符號、超過五個字的不送，最多 100 個", async () => {
    expect(elevenKeyterms(["Amira", "a b c d e f", "<Kenji>", "Amira", "x".repeat(80)])).toEqual(["Amira", "Kenji", "x".repeat(50)]);
    expect(elevenKeyterms(Array.from({ length: 150 }, (_, i) => `t${i}`))).toHaveLength(100);
    const { init } = await getProvider("elevenlabs").buildRequest({ apiKey: "k", model: "scribe_v3", language: "zh", terms: ["Amira", "Kenji"] }, blob);
    expect((init.body as FormData).getAll("keyterms")).toEqual(["Amira", "Kenji"]);
  });
  it("Gemini：官方的專有名詞欄位不能和逐字時間一起用，所以不送", async () => {
    const p = getProvider("gemini");
    expect(p.supportsTerms).toBe(false);
    const { init } = await p.buildRequest({ apiKey: "k", model: "gemini-transcribe-1", language: "zh", terms: ["Amira"] }, blob);
    expect(String(init.body)).not.toContain("Amira");
    expect(JSON.parse(String(init.body)).generation_config.transcription_config.mode.timestamp_granularities).toEqual(["word"]);
  });
});

describe("給 Claude 的脈絡", () => {
  it("節目名、影片在講什麼、這集人名都放進提示詞，沒填就不放", () => {
    const s = opusSystemPrompt(preset, 14, false, "", ["示範品牌"], false, { show: "示範節目", topic: "大家聊吃宵夜", names: ["Amira", "Kenji", "Amira"] });
    expect(s).toContain("節目：示範節目");
    expect(s).toContain("這支影片在講：大家聊吃宵夜");
    expect(s).toContain("這集出現的人：Amira、Kenji。");
    expect(s).toContain("被聽成發音相近的中文詞、地名");
    const empty = opusSystemPrompt(preset, 14, false);
    expect(empty).not.toContain("影片資訊");
    expect(empty).not.toContain("這集出現的人");
  });
  it("CCY 長影片的風格：中文行夾的外語一般詞寫中文意思、重複只寫一次、語助詞句用 delete", () => {
    const s = opusSystemPrompt(preset, 14, false);
    expect(s).toContain("weekend 寫「週末」");
    expect(s).toContain("只寫一次");
    expect(s).toContain("delete");
  });
});

describe("混講多了英文", () => {
  it("從字面分出英文和馬來文", () => {
    expect(detectLang("where should we go for dinner tonight")).toEqual({ lang: "en", unsure: false });
    expect(detectLang("Saya tak tahu nak makan apa")).toEqual({ lang: "ms", unsure: false });
    // 地名、人名這種沒有常見小字的，分不出英文還是馬來文，標成不確定
    expect(detectLang("Bukit Indah Raya")).toEqual({ lang: "ms", unsure: true });
    expect(latinLang("so saya pun")).toMatchObject({ unsure: true });
  });
  it("英文的行用半形標點；切換順序是華、馬、英", () => {
    expect(cleanForLang("Are you okay?", "ccy", "en")).toBe("Are you okay?");
    expect(nextLang("zh")).toBe("ms");
    expect(nextLang("ms")).toBe("en");
    expect(nextLang("en")).toBe("zh");
  });
  it("Claude 可以把一行標成英文", () => {
    const changes = parseChanges(JSON.stringify({ changes: [{ id: 1, op: "lang", text: "en", status: "fixed", reason: "講英文" }] }));
    const out = applyChanges([{ start: 0, end: 1, text: "so sorry ya", lang: "ms" as const, langUnsure: true }], changes, "ccy");
    expect(out[0]).toMatchObject({ lang: "en", langUnsure: false });
  });
  it("翻譯：講英文的句子中文和馬來文都用翻譯", () => {
    const subs = [{ id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "I am very sorry" }];
    const trans = [{ original: "I am very sorry", 繁體中文: "我很抱歉", 馬來語: "Saya minta maaf" }];
    expect(keepSpokenLines(subs, trans, ["en"])[0]).toMatchObject({ 繁體中文: "我很抱歉", 馬來語: "Saya minta maaf" });
    expect(mixedPair("I am very sorry", "en", { zh: "我很抱歉", ms: "Saya minta maaf" })).toEqual({ zh: "我很抱歉", ms: "Saya minta maaf" });
  });
  it("只有中文的 SRT：外語句子可以保留原話、標待翻譯或只寫待翻譯", () => {
    const en = { text: "I am very sorry", lang: "en" as const };
    expect(zhOnlyText(en, "keep")).toBe("I am very sorry");
    expect(zhOnlyText(en, "mark")).toBe("〔待翻譯〕I am very sorry");
    expect(zhOnlyText(en, "blank")).toBe("〔待翻譯〕");
    expect(zhOnlyText({ text: "我們走吧", lang: "zh" }, "blank")).toBe("我們走吧");
  });
  it("交給翻譯頁時英文的語言標記也帶過去", () => {
    handOff("a.srt", "1\n00:00:00,000 --> 00:00:01,000\nhi\n", "ccy-long", ["en"]);
    expect(takeHandoff()?.langs).toEqual(["en"]);
  });
  it("交片前檢查：英文的行不套中文和馬來文的規則", () => {
    const issues = runChecks([{ start: 0, end: 2, text: "what do you want?", lang: "en" }], preset);
    expect(issues.filter((x) => x.kind === "halfQ" || x.kind === "msCase")).toEqual([]);
  });
});

describe("斷句不切開英文片語和專有名詞", () => {
  // 每個英文單字 0.3 秒，中間停 0.65 秒（超過 CCY 的 0.6 秒停頓）
  const latin = (text: string, gap: number) => {
    let t = 0;
    return text.split(" ").map((w) => {
      const x = { text: w, start: t, end: t + 0.3 };
      t += 0.3 + gap;
      return x;
    });
  };
  const opt = optionsFromPreset(preset);
  it("兩個英文單字之間停頓不到一秒，不斷在中間", () => {
    const cues = segmentWords(latin("where should we go for dinner", 0.65), { ...opt, maxDuration: 10 });
    expect(cues.map((c) => c.text)).toEqual(["where should we go for dinner"]);
  });
  it("停很久（一秒以上）還是會斷", () => {
    const cues = segmentWords(latin("okay sure", 1.2), opt);
    expect(cues).toHaveLength(2);
  });
  it("專有名詞表裡的詞不從中間切", () => {
    const toks = Array.from("我們去看示範節目吧").map((c, i) => ({ text: c, start: i * 0.25, end: i * 0.25 + 0.25 }));
    const lock = lockedBoundaries(toks, ["示範節目"]);
    // 「示範節目」是第 4 到 7 個字，中間三個斷點不能斷
    expect(lock.slice(5, 8)).toEqual([10, 10, 10]);
    expect(lock[4]).toBe(0);
    expect(lock[8]).toBe(0);
  });
  it("提示詞要 Claude 把被切開的片語合起來", () => {
    expect(opusSystemPrompt(preset, 14, false)).toContain("「where should we」和「go for dinner？」要合起來");
  });
});

describe("語助詞和太短的句子", () => {
  const base = [
    { start: 0, end: 1, text: "我們走吧" },
    { start: 1, end: 1.3, text: "嗯" },
    { start: 1.3, end: 2.5, text: "好啊" },
    { start: 2.5, end: 2.8, text: "對對對" },
  ];
  it("有把握又真的只有語助詞才刪；不確定的、不是語助詞的只標成要確認", () => {
    const out = applyChanges(
      base,
      [
        { id: 2, op: "delete", text: "", status: "fixed", reason: "只有語助詞" },
        { id: 3, op: "delete", text: "", status: "fixed", reason: "語助詞" },
        { id: 4, op: "delete", text: "", status: "unsure", reason: "可能是反應" },
      ],
      "ccy",
    );
    expect(out.map((c) => c.text)).toEqual(["我們走吧", "好啊", "對對對"]);
    expect(out[1].review).toMatchObject({ status: "unsure", suggestion: "好啊", original: "好啊" });
    expect(out[2].review?.reason).toContain("可以刪掉嗎");
    expect(fillerOnly("蛤？")).toBe(false);
    expect(fillerOnly("對 對對")).toBe(true);
  });
  it("太短的句子先跟下一句借時間，借不到又非常短就併到前後句", () => {
    const cues = [
      { start: 0, end: 2, text: "我覺得" },
      { start: 2, end: 2.1, text: "對" },
      { start: 2.1, end: 4, text: "而且很熱" },
    ];
    const out = fixShortCues(cues, { minDuration: 0.8, maxChars: 14 });
    // 「對」跟下一句借 0.3 秒、跟上一句借 0.3 秒，變成 0.7 秒，沒有被合併
    expect(out).toHaveLength(3);
    expect(out[1].end - out[1].start).toBeCloseTo(0.7, 3);
    expect(out[2].start).toBeCloseTo(2.4, 3);
    // 前後都很短、借不到：併到前後句
    const tight = fixShortCues(
      [
        { start: 0, end: 0.9, text: "我們" },
        { start: 0.9, end: 0.95, text: "走" },
        { start: 0.95, end: 1.8, text: "吧好不好" },
      ],
      { minDuration: 0.8, maxChars: 14 },
    );
    expect(tight.map((c) => c.text)).toEqual(["我們", "走吧好不好"]);
  });
  it("Claude 模式也套用最短時間（finishTimes）", () => {
    const out = finishTimes([{ start: 0, end: 0.2, text: "對" }], { minDuration: 0.8, fillGap: 0.6 });
    expect(out[0].end).toBeCloseTo(0.8);
  });
});

describe("兩家轉錄的分歧", () => {
  it("字差一半以上算差很多；太短的不算", () => {
    expect(textDiff("今天我們去吃飯", "今天我們去吃飯")).toBe(0);
    expect(diverges("我們六點在門口等", "So we got clap")).toBe(true);
    expect(diverges("今天我們去吃飯", "今天我们去吃饭")).toBe(false);
    expect(diverges("對", "哦")).toBe(false);
  });
  it("送給 Claude 時每行附上第二家聽到的，差很多的特別標出來", () => {
    const base = [
      { start: 0, end: 1, text: "我們六點在門口等" },
      { start: 1, end: 2, text: "好啊" },
    ];
    const body = chunkBody(base, { first: 0, lines: base.map((c) => c.text), b: "" }, { alts: ["So we got clap", "好啊"], diverge: new Set([1]) });
    expect(body).toBe("1|我們六點在門口等 ‖b：So we got clap ‖兩家差很多\n2|好啊 ‖b：好啊");
  });
  it("差很多、Claude 又沒改的行標成要確認，不默默選一家；Claude 沒把握但字沒改的也標", () => {
    const base = [
      { start: 0, end: 1, text: "我們六點在門口等" },
      { start: 1, end: 2, text: "好啊" },
      { start: 2, end: 3, text: "那我們走" },
    ];
    const out = applyChanges(base, [{ id: 3, op: "edit", text: "那我們走", status: "unsure", reason: "聽不清楚" }], "ccy", { diverge: new Set([1]) });
    expect(out[0].review).toMatchObject({ status: "unsure", reason: "兩家聽到的差很多，請聽一下" });
    expect(out[1].review).toBeUndefined();
    expect(out[2].review).toMatchObject({ status: "unsure", suggestion: "那我們走" });
    // 還沒把握的句子就是之後要重聽的清單
    expect(relistenList(out).map((r) => r.index)).toEqual([0, 2]);
  });
});

describe("片頭預告和正片一致", () => {
  const cues = [
    { start: 1, end: 3, text: "我很抱歉讓大家等那麼久" },
    { start: 3, end: 5, text: "因為路上一直塞車" },
    { start: 10, end: 12, text: "歡迎回到示範節目" },
    { start: 60, end: 62, text: "然後會有什麼活動呢" },
    { start: 100, end: 102, text: "今天天氣很好" },
    { start: 200, end: 202, text: "然後通常會有什麼活動呢" },
    { start: 400, end: 402, text: "我很抱歉讓大家等這麼久" },
    { start: 402, end: 404, text: "因為路上一直塞車" },
  ];
  it("前 90 秒連著好幾句在後面找到很像的才配對；只有一句像的不算", () => {
    expect(introPairs(cues).map((p) => [p.intro, p.main])).toEqual([
      [0, 6],
      [1, 7],
    ]);
  });
  it("校對後兩處還是不一樣：兩句都標成要確認，字不自動改（正片那句也可能聽錯）", () => {
    const out = flagIntroMismatch(cues);
    expect(out[0].text).toBe("我很抱歉讓大家等那麼久");
    expect(out[0].review).toMatchObject({ status: "unsure", reason: "正片寫成「我很抱歉讓大家等這麼久」，兩處要一樣" });
    expect(out[6].review?.reason).toContain("片頭預告寫成「我很抱歉讓大家等那麼久」");
    expect(out[1].review).toBeUndefined();
    expect(out[3].review).toBeUndefined();
  });
  it("交片前檢查列出不一樣的預告句", () => {
    const issues = runChecks(cues, preset).filter((x) => x.kind === "intro");
    expect(issues.map((x) => x.i)).toEqual([0]);
  });
  it("送給 Claude 時在兩段都附上補充", () => {
    const body = chunkBody(cues, { first: 0, lines: cues.map((c) => c.text), b: "" }, { pairs: introPairs(cues) });
    expect(body).toContain("補充：\n第 1 行是片頭預告，和後面第 7 行「我很抱歉讓大家等這麼久」是同一句");
    expect(body).toContain("第 7 行在片頭預告出現過");
  });
});

const reply = (changes: unknown[]) =>
  new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: REVIEW_MODEL, content: [{ type: "text", text: JSON.stringify({ changes }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("opusReview 整段流程", () => {
  it("標出兩家差很多的行、刪掉語助詞、回傳要重聽的清單", async () => {
    let content = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        content = JSON.parse(String(init?.body)).messages[0].content;
        return reply([{ id: 2, op: "delete", text: "", status: "fixed", reason: "語助詞" }]);
      },
    });
    const base = [
      { start: 0, end: 1.5, text: "我們六點在門口等" },
      { start: 1.5, end: 2, text: "嗯" },
      { start: 2, end: 3, text: "好啊好啊" },
    ];
    const at = (text: string, start: number) => text.split(" ").map((w, i) => ({ text: w, start: start + i * 0.3, end: start + i * 0.3 + 0.3 }));
    const alt = { words: [...at("So we got clap", 0), ...at("嗯", 1.6), ...at("好啊好啊", 2.1)], segments: [], text: "" };
    const out = await opusReview(base, alt, { apiKey: "k", preset, maxChars: 14, punct: "ccy" });
    expect(content).toContain("1|我們六點在門口等 ‖b：So we got clap ‖兩家差很多");
    expect(out.cues.map((c) => c.text)).toEqual(["我們六點在門口等", "好啊好啊"]);
    expect(out.deletes).toBe(1);
    expect(out.diverged).toBe(1);
    expect(out.relisten).toEqual([{ index: 0, start: 0, end: 1.5, reason: "兩家聽到的差很多，請聽一下" }]);
    // 刪掉的語助詞那段時間的字，算給前一句
    expect(out.cues[0].review?.alt).toContain("So we got clap");
  });
});

describe("費用估算跟著提示詞變長", () => {
  it("有第二家、混講都比較貴；27 分鐘的長片還是在一塊美金左右", () => {
    expect(opusCost(27, true, true)).toBeGreaterThan(opusCost(27, true));
    expect(opusCost(27, true)).toBeGreaterThan(opusCost(27, false));
    expect(opusCost(27, true, true)).toBeGreaterThan(0.7);
    expect(opusCost(27, true, true)).toBeLessThan(1.2);
  });
});
