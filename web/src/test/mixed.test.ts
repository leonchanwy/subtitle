// 華馬混講：語言判斷、轉錄參數、Opus 改語言、翻譯只補另一行
import { describe, expect, it } from "vitest";
import { cleanForLang, detectLang, keepSpokenLines, labelLangs } from "../lib/lang";
import { applyChanges, opusSystemPrompt, parseChanges } from "../lib/review";
import { getProvider, singleLanguage } from "../lib/transcribe";
import { getPreset, mergeCues, splitCue } from "../lib/presets";
import { downloadFormats } from "../lib/translator";
import { formatSrt } from "../lib/srt";

// 自己寫的示範句子
describe("從字面判斷語言", () => {
  it("中文為主算華文，馬來文算馬來文，夾雜的標不確定", () => {
    expect(detectLang("我們今天去吃飯好不好")).toEqual({ lang: "zh", unsure: false });
    expect(detectLang("我們去 Pasar Seni 吃飯")).toMatchObject({ lang: "zh", unsure: false });
    expect(detectLang("Saya tak pernah pergi sana")).toEqual({ lang: "ms", unsure: false });
    expect(detectLang("那個 makan sini atau bungkus").unsure).toBe(true);
    expect(detectLang("ok").unsure).toBe(true);
  });
  it("labelLangs 不動已經標好的", () => {
    const r = labelLangs([{ text: "Saya suka", lang: "zh" as const }, { text: "Apa khabar semua" }]);
    expect(r[0].lang).toBe("zh");
    expect(r[1].lang).toBe("ms");
  });
  it("馬來文的行用半形問號，中文的行照 CCY 規則", () => {
    expect(cleanForLang("Awak dah makan?", "ccy", "ms")).toBe("Awak dah makan?");
    expect(cleanForLang("Okay, jom pergi.", "ccy", "ms")).toBe("Okay jom pergi");
    expect(cleanForLang("你吃飯了嗎?", "ccy", "zh")).toBe("你吃飯了嗎？");
  });
});

describe("轉錄服務的語言參數", () => {
  const blob = new Blob(["x"], { type: "audio/wav" });
  const base = { apiKey: "k", language: "zh+ms", endpoint: "https://demo.cognitiveservices.azure.com/" };
  it("ElevenLabs：主要華文，第二語言馬來文（只有 scribe_v3）", async () => {
    const p = getProvider("elevenlabs");
    const { init } = await p.buildRequest({ ...base, model: "scribe_v3" }, blob);
    const f = init.body as FormData;
    expect(f.get("language_code")).toBe("zh");
    expect(f.getAll("secondary_language_codes")).toEqual(["ms"]);
    const old = await p.buildRequest({ ...base, model: "scribe_v2" }, blob);
    expect((old.init.body as FormData).getAll("secondary_language_codes")).toEqual([]);
  });
  it("Gemini：兩種語言都列出來", async () => {
    const { init } = await getProvider("gemini").buildRequest({ ...base, model: "gemini-transcribe-1" }, blob);
    expect(JSON.parse(String(init.body)).generation_config.transcription_config.language_codes).toEqual(["cmn-Hans-CN", "ms-MY"]);
  });
  it("只能指定一種語言的服務就不指定，讓它自己偵測", async () => {
    expect(singleLanguage("zh+ms")).toBe("");
    for (const id of ["groq", "xai", "openai"] as const) {
      const p = getProvider(id);
      const { init } = await p.buildRequest({ ...base, model: p.models[0].id }, blob);
      expect((init.body as FormData).get("language")).toBeNull();
    }
  });
});

describe("Opus 校對時改語言", () => {
  const preset = getPreset("ccy-long");
  it("提示詞說明格式和 lang 修改", () => {
    const s = opusSystemPrompt(preset, 14, false, "", [], true);
    expect(s).toContain("編號|語言|字幕");
    expect(s).toContain("不要把一行改成另一種語言");
  });
  it("lang 修改會套用，unsure 留給人確認；改字時馬來文用半形標點", () => {
    const cues = [
      { start: 0, end: 1, text: "我們走吧", lang: "zh" as const },
      { start: 1, end: 2, text: "Jom pergi", lang: "zh" as const, langUnsure: true },
      { start: 2, end: 3, text: "Ok la", lang: "ms" as const, langUnsure: true },
    ];
    const changes = parseChanges(
      JSON.stringify({
        changes: [
          { id: 2, op: "lang", text: "ms", status: "fixed", reason: "講馬來文" },
          { id: 2, op: "edit", text: "Jom pergi?", status: "fixed", reason: "問句" },
          { id: 3, op: "lang", text: "ms", status: "unsure", reason: "太短" },
        ],
      }),
    );
    const r = applyChanges(cues, changes, "ccy");
    expect(r[1]).toMatchObject({ lang: "ms", langUnsure: false, text: "Jom pergi?" });
    expect(r[2]).toMatchObject({ lang: "ms", langUnsure: true });
  });
  it("合併不同語言的句子標成要確認，切開保留語言", () => {
    const m = mergeCues({ start: 0, end: 1, text: "我們去", lang: "zh" }, { start: 1, end: 2, text: "makan", lang: "ms" });
    expect(m.langUnsure).toBe(true);
    const s = splitCue({ start: 0, end: 2, text: "Saya suka makan", lang: "ms" }, 5)!;
    expect(s[0].lang).toBe("ms");
    expect(s[1].lang).toBe("ms");
  });
});

describe("翻譯只補另一行", () => {
  const subs = [
    { id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "我們走吧" },
    { id: "2", timestamp: "00:00:01,000 --> 00:00:02,000", text: "Jom pergi sekarang" },
  ];
  const trans = [
    { original: "我們走吧", 馬來語: "Jom kita pergi", 繁體中文: "我們走吧！（被改寫）" },
    { original: "Jom pergi sekarang", 馬來語: "Jom pergi sekarang juga", 繁體中文: "現在走吧" },
  ];
  it("講的那個語言放原話", () => {
    const r = keepSpokenLines(subs, trans, ["zh", "ms"]);
    expect(r[0]).toMatchObject({ 繁體中文: "我們走吧", 馬來語: "Jom kita pergi" });
    expect(r[1]).toMatchObject({ 繁體中文: "現在走吧", 馬來語: "Jom pergi sekarang" });
  });
  it("沒有交接的語言資料就從字面判斷", () => {
    const r = keepSpokenLines(subs, trans);
    expect(r[1]["馬來語"]).toBe("Jom pergi sekarang");
  });
  it("CCY 雙語（華馬混講）是上中文、下馬來文", () => {
    const f = downloadFormats("馬來語", "繁體中文", true)[0];
    const out = formatSrt(subs, keepSpokenLines(subs, trans, ["zh", "ms"]), f.type, f.l1, f.l2, f.color);
    expect(out).toContain("<font color=#32347CFF>現在走吧</font>\n<font color=#32347CFF>Jom pergi sekarang</font>");
    expect(out).toContain("<font color=#32347CFF>我們走吧</font>\n<font color=#32347CFF>Jom kita pergi</font>");
  });
});
