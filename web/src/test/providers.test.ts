// 三家轉錄：說話者、聲音事件、第三家只重聽分歧片段、只跑幾段、費用（全部用自己編的資料，不打真的 API）
import { describe, expect, it } from "vitest";
import { encodeWav } from "../lib/audio";
import { THIRD_SHARE, estimate, sttCost } from "../lib/cost";
import { cutRanges, formatClock, inRanges, mergeRanges, parseClock, parseRanges, rangeChunks, rangesSeconds } from "../lib/ranges";
import { GPT_TRANSCRIBE_MODEL, MAX_KEYWORDS, buildClips, clipForm, clipKeywords, clipPrompt, thirdListenCost, transcribeClips } from "../lib/thirdListen";
import { buildCuesFromWords, chunksFor, cleanCueText, getProvider, isSoundTag, speakerCount, stripSoundTags, transcribeChunks } from "../lib/transcribe";

const SR = 16000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noSleep = async () => {};
const opts = { apiKey: "test-key", language: "zh", model: "scribe_v3" };
const silence = (sec: number) => new Float32Array(Math.round(sec * SR));

describe("說話者", () => {
  it("ElevenLabs 的 speaker_id 帶進每個字", () => {
    const r = getProvider("elevenlabs").parse({
      text: "你好 我是阿明",
      words: [
        { text: "你好", start: 0, end: 0.5, type: "word", speaker_id: "speaker_0" },
        { text: " ", start: 0.5, end: 0.6, type: "spacing", speaker_id: "speaker_0" },
        { text: "我是阿明", start: 0.6, end: 1.4, type: "word", speaker_id: "speaker_1" },
      ],
    });
    expect(r.words.map((w) => w.speaker)).toEqual(["speaker_0", "speaker_1"]);
    expect(speakerCount(r)).toBe(2);
  });

  it("沒有說話者的服務不放 speaker 欄位", () => {
    const r = getProvider("xai").parse({ text: "a", words: [{ text: "a", start: 0, end: 0.2 }] });
    expect(r.words[0]).toEqual({ text: "a", start: 0, end: 0.2 });
    expect(speakerCount(r)).toBe(0);
  });

  it("切成好幾段時，每段的說話者編號前面加段號，免得把不同人當成同一個人", async () => {
    const chunks = [
      { blob: new Blob(["a"]), offsetSec: 0, durationSec: 420 },
      { blob: new Blob(["b"]), offsetSec: 420, durationSec: 100 },
    ];
    const fake = (async () => json({ text: "字", words: [{ text: "字", start: 1, end: 2, type: "word", speaker_id: "speaker_0" }] })) as typeof fetch;
    const r = await transcribeChunks(getProvider("elevenlabs"), opts, chunks, { fetchImpl: fake, sleep: noSleep });
    expect(r.words.map((w) => [w.start, w.speaker])).toEqual([
      [1, "1/speaker_0"],
      [421, "2/speaker_0"],
    ]);
    const one = await transcribeChunks(getProvider("elevenlabs"), opts, chunks.slice(0, 1), { fetchImpl: fake, sleep: noSleep });
    expect(one.words[0].speaker).toBe("speaker_0");
  });

  it("可以關掉說話者分辨；主稿預設整段送（一般一集不切）", async () => {
    const el = await getProvider("elevenlabs").buildRequest({ ...opts, diarize: false }, new Blob(["x"]));
    expect((el.init.body as FormData).get("diarize")).toBeNull();
    const ge = await getProvider("gemini").buildRequest({ ...opts, model: "gemini-transcribe-1", diarize: false }, new Blob(["x"]));
    expect(JSON.parse(ge.init.body as string).generation_config.transcription_config.mode.diarization_mode).toBeUndefined();
    expect(getProvider("elevenlabs").chunkSec).toBeGreaterThanOrEqual(3600);
    expect(getProvider("elevenlabs").speakers?.max).toBe(32);
    expect(getProvider("gemini").speakers?.max).toBe(8);
    // Gemini 聲音放在請求裡，一次最多 20MB：每段的 WAV 轉成 base64 後要在上限內
    expect(Math.ceil((getProvider("gemini").chunkSec * SR * 2 + 44) / 3) * 4).toBeLessThan(20 * 1024 * 1024);
  });
});

describe("聲音事件", () => {
  it("ElevenLabs 的笑聲放進 events，不進字和整段文字", () => {
    const r = getProvider("elevenlabs").parse({
      text: "真的嗎 (laughter) 好笑",
      words: [
        { text: "真的嗎", start: 0, end: 0.8, type: "word", speaker_id: "speaker_0" },
        { text: "(laughter)", start: 0.9, end: 1.6, type: "audio_event", speaker_id: "speaker_1" },
        { text: "好笑", start: 1.7, end: 2.1, type: "word", speaker_id: "speaker_0" },
      ],
    });
    expect(r.words.map((w) => w.text)).toEqual(["真的嗎", "好笑"]);
    expect(r.events).toEqual([{ type: "laughter", text: "(laughter)", start: 0.9, end: 1.6 }]);
    expect(r.text).not.toContain("laughter");
  });

  it("Whisper 類寫在句子裡的（笑聲）、[Music] 也拿掉，移到 events", () => {
    const r = getProvider("groq").parse({
      text: "[Music] 大家好（笑聲）今天吃什麼",
      segments: [
        { start: 0, end: 2, text: "[Music]" },
        { start: 2, end: 5, text: "大家好（笑聲）今天吃什麼" },
      ],
      words: [
        { word: "[Music]", start: 0, end: 2 },
        { word: "大家好", start: 2, end: 3 },
      ],
    });
    expect(r.segments).toEqual([{ text: "大家好今天吃什麼", start: 2, end: 5 }]);
    expect(r.words.map((w) => w.text)).toEqual(["大家好"]);
    expect(r.events?.map((e) => e.type)).toEqual(["music"]);
    expect(r.text).toBe("大家好今天吃什麼");
  });

  it("只認得聲音的字，一般括號裡的話不會被拿掉", () => {
    expect(isSoundTag("(Laughter)")).toBe(true);
    expect(isSoundTag("【掌聲】")).toBe(true);
    expect(stripSoundTags("我說 (laughs) okay")).toBe("我說 okay");
    expect(stripSoundTags("go (laughs) home")).toBe("go home");
    expect(stripSoundTags("他叫阿明（就是隔壁那位）")).toBe("他叫阿明（就是隔壁那位）");
  });

  it("斷句成字幕時，混進來的標記不會出現在字幕上", () => {
    expect(cleanCueText("哈哈 (laughter) 對啊", false)).toBe("哈哈 對啊");
    const cues = buildCuesFromWords(
      [
        { text: "對啊", start: 0, end: 0.5 },
        { text: "(applause)", start: 0.5, end: 0.9 },
        { text: "真的", start: 0.9, end: 1.3 },
      ],
      { maxChars: 16, maxDuration: 7, maxGap: 0.8, stripPunct: false },
    );
    expect(cues.map((c) => c.text).join("")).not.toMatch(/applause/);
  });

  it("每段的聲音事件時間也加回原本的位置", async () => {
    const chunks = [{ blob: new Blob(["a"]), offsetSec: 600, durationSec: 60 }];
    const fake = (async () => json({ text: "x", words: [{ text: "(laughter)", start: 2, end: 3, type: "audio_event" }] })) as typeof fetch;
    const r = await transcribeChunks(getProvider("elevenlabs"), opts, chunks, { fetchImpl: fake, sleep: noSleep });
    expect(r.events).toEqual([{ type: "laughter", text: "(laughter)", start: 602, end: 603 }]);
  });
});

describe("第三家：GPT Transcribe 只重聽分歧片段", () => {
  const ctx = {
    show: "拉茶時間",
    topic: "各族朋友怎麼借錢、還錢",
    names: ["阿明", "Siti <主持>", "阿明"],
    terms: ["拉茶", "Janji Melayu", "多一行\n換行"],
  };
  const clip = (start: number, end: number) => ({ start, end, wav: encodeWav(silence(end - start)) });

  it("請求內容：模型、只給摘要的背景、整理過的關鍵詞、可能的語言", () => {
    const f = clipForm({ ...clip(10, 18), note: "在講借錢" }, { ...ctx, summary: "主持人問來賓有沒有借錢給朋友。" });
    expect(f.get("model")).toBe(GPT_TRANSCRIBE_MODEL);
    expect(f.get("response_format")).toBe("json");
    expect(f.get("file")).toBeInstanceOf(Blob);
    const prompt = String(f.get("prompt"));
    expect(prompt).toContain("拉茶時間");
    expect(prompt).toContain("這段在講：在講借錢");
    expect(prompt).toContain("阿明");
    expect(prompt).toContain("主持人問來賓有沒有借錢給朋友");
    // 官方規定關鍵詞一個一行、不能有 < >；重複的去掉
    expect(f.getAll("keywords[]")).toEqual(["阿明", "Siti 主持", "拉茶", "Janji Melayu", "多一行 換行"]);
    expect(f.getAll("languages[]")).toEqual(["zh", "ms", "en"]);
    expect(f.get("timestamp_granularities[]")).toBeNull();
  });

  it("背景太長時縮短，規則那句一定保留；關鍵詞有上限", () => {
    const p = clipPrompt({ summary: "很長的摘要。".repeat(300) });
    expect([...p].length).toBeLessThanOrEqual(600);
    expect(p).toContain("請照實際講的話逐字寫");
    expect(clipKeywords({ terms: Array.from({ length: 80 }, (_, i) => `名詞${i}`) })).toHaveLength(MAX_KEYWORDS);
  });

  it("送到 OpenAI、帶 key，回傳每段文字和語言，並算出費用", async () => {
    const seen: { url: string; auth: string }[] = [];
    const fake = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), auth: (init?.headers as Record<string, string>).Authorization });
      return json({ text: "我借他五百塊 (laughter)", languages: [{ code: "zh" }], usage: { type: "duration", seconds: 8 } });
    }) as typeof fetch;
    const out = await transcribeClips("sk-test", [clip(10, 18), clip(30, 38)], ctx, { fetchImpl: fake, sleep: noSleep });
    expect(seen.every((s) => s.url === "https://api.openai.com/v1/audio/transcriptions" && s.auth === "Bearer sk-test")).toBe(true);
    expect(out.results.map((r) => [r.index, r.start, r.text, r.languages])).toEqual([
      [0, 10, "我借他五百塊", ["zh"]],
      [1, 30, "我借他五百塊", ["zh"]],
    ]);
    expect(out.failures).toEqual([]);
    expect(out.seconds).toBe(16);
    expect(out.costUsd).toBeCloseTo((16 / 60) * 0.0045, 6);
  });

  it("一段伺服器出錯重試一次還是失敗，不影響其他段", async () => {
    let calls = 0;
    const fake = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const isFirst = ((init?.body as FormData).get("file") as Blob).size === encodeWav(silence(8)).size;
      return isFirst ? json({ error: { message: "busy" } }, 503) : json({ text: "好啊" });
    }) as typeof fetch;
    const out = await transcribeClips("sk-test", [clip(0, 8), clip(20, 30)], ctx, { fetchImpl: fake, sleep: noSleep, concurrency: 1 });
    expect(calls).toBe(3);
    expect(out.results.map((r) => r.index)).toEqual([1]);
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0]).toMatchObject({ index: 0, kind: "server" });
    expect(out.failures[0].message).toContain("重試後還是失敗");
  });

  it("key 錯誤：說明白，剩下的段不再送", async () => {
    let calls = 0;
    const fake = (async () => (calls++, json({ error: { message: "Incorrect API key" } }, 401))) as typeof fetch;
    const out = await transcribeClips("sk-bad", [clip(0, 6), clip(10, 16), clip(20, 26)], ctx, { fetchImpl: fake, sleep: noSleep, concurrency: 1 });
    expect(calls).toBe(1);
    expect(out.results).toEqual([]);
    expect(out.failures.map((f) => f.kind)).toEqual(["auth", "auth", "auth"]);
    expect(out.failures[0].message).toContain("OpenAI 拒絕了這個 API key");
  });

  it("請求格式被拒、連不上：中文說明，各自記成失敗", async () => {
    const bad = (async () => json({ error: { message: "Invalid keyword" } }, 400)) as typeof fetch;
    const out = await transcribeClips("sk-test", [clip(0, 6)], ctx, { fetchImpl: bad, sleep: noSleep });
    expect(out.failures[0].kind).toBe("format");
    expect(out.failures[0].message).toContain("OpenAI 不收這段的請求內容");
    let calls = 0;
    const down = (async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    const out2 = await transcribeClips("sk-test", [clip(0, 6)], ctx, { fetchImpl: down, sleep: noSleep });
    expect(calls).toBe(2); // 重試一次
    expect(out2.failures[0].kind).toBe("network");
    expect(out2.failures[0].message).toContain("瀏覽器連不到");
  });

  it("按停止時直接停下", async () => {
    const ctrl = new AbortController();
    const fake = (async () => {
      ctrl.abort();
      throw new DOMException("已停止", "AbortError");
    }) as typeof fetch;
    await expect(transcribeClips("sk-test", [clip(0, 6)], ctx, { fetchImpl: fake, signal: ctrl.signal })).rejects.toThrow(/已停止/);
  });

  it("切片段：太短往兩邊補到 5 秒，太長切成幾段，每段不超過 12 秒", () => {
    const samples = silence(120);
    const short = buildClips(samples, [{ start: 50, end: 51 }]);
    expect(short).toHaveLength(1);
    expect(short[0].end - short[0].start).toBeCloseTo(5, 1);
    expect(short[0].start).toBeCloseTo(48, 1);
    const long = buildClips(samples, [{ start: 10, end: 40, note: "借錢" }]);
    expect(long.length).toBeGreaterThan(1);
    for (const c of long) expect(c.end - c.start).toBeLessThanOrEqual(12.01);
    expect(long[0].note).toBe("借錢");
    // 碰到開頭會縮短
    expect(buildClips(samples, [{ start: 0, end: 1 }])[0].start).toBe(0);
  });
});

describe("只跑幾段", () => {
  it("讀時間：m:ss、h:mm:ss、純秒數", () => {
    expect(parseClock("9:00")).toBe(540);
    expect(parseClock("1:02:30")).toBe(3750);
    expect(parseClock("23:20.5")).toBe(1400.5);
    expect(parseClock("75")).toBe(75);
    expect(parseClock("9:75")).toBeNull();
    expect(parseClock("abc")).toBeNull();
    expect(formatClock(1400)).toBe("23:20");
    expect(formatClock(3750)).toBe("1:02:30");
  });

  it("讀範圍：多組、各種分隔，格式不對給中文說明，重疊的合併", () => {
    const ok = parseRanges("9:00–11:00\n23:20-26:20, 10:30 到 11:30");
    expect(ok.errors).toEqual([]);
    expect(ok.ranges).toEqual([
      { start: 540, end: 690 },
      { start: 1400, end: 1580 },
    ]);
    const bad = parseRanges("11:00-9:00\n9點到10點\n12:00");
    expect(bad.ranges).toEqual([]);
    expect(bad.errors).toHaveLength(3);
    expect(bad.errors[0]).toContain("結束時間要比開始晚");
    expect(bad.errors[1]).toContain("m:ss 或 h:mm:ss");
    expect(bad.errors[2]).toContain("開始–結束");
    const over = parseRanges("40:00-41:00, 29:00-31:00", 30 * 60);
    expect(over.errors[0]).toContain("超過影片長度");
    expect(over.ranges).toEqual([{ start: 1740, end: 1800 }]);
    expect(rangesSeconds(ok.ranges)).toBe(330);
    expect(mergeRanges([{ start: 5, end: 10 }, { start: 0, end: 5 }])).toEqual([{ start: 0, end: 10 }]);
    expect(inRanges(600, ok.ranges)).toBe(true);
    expect(inRanges(700, ok.ranges)).toBe(false);
    expect(inRanges(700, null)).toBe(true);
  });

  it("切段：只切這幾段，長度正確；太長的範圍照服務上限再切，時間照整集算", () => {
    const samples = silence(100);
    const pieces = cutRanges(samples, [{ start: 10, end: 20 }, { start: 90, end: 120 }]);
    expect(pieces.map((p) => [p.start, p.end, p.samples.length / SR])).toEqual([
      [10, 20, 10],
      [90, 100, 10],
    ]);
    const chunks = rangeChunks(samples, [{ start: 10, end: 40 }], 12);
    expect(chunks.map((c) => c.offsetSec)[0]).toBe(10);
    expect(chunks.reduce((s, c) => s + c.durationSec, 0)).toBeCloseTo(30, 3);
    for (const c of chunks) expect(c.durationSec).toBeLessThanOrEqual(12);
    expect(chunksFor(samples, 60).length).toBe(2);
    expect(chunksFor(samples, 60, [{ start: 10, end: 20 }]).length).toBe(1);
  });

  it("各家轉錄只拿到這幾段的聲音，回來的時間加回範圍起點", async () => {
    const samples = silence(30 * 60);
    const sizes: number[] = [];
    const fake = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      sizes.push(((init?.body as FormData).get("file") as Blob).size);
      return json({ text: "你好", words: [{ text: "你好", start: 0.5, end: 1, type: "word", speaker_id: "speaker_0" }] });
    }) as typeof fetch;
    const { ranges } = parseRanges("9:00–11:00, 23:20–26:20");
    const r = await transcribeChunks(getProvider("elevenlabs"), opts, chunksFor(samples, getProvider("elevenlabs").chunkSec, ranges), { fetchImpl: fake, sleep: noSleep });
    expect(sizes).toEqual([44 + 120 * SR * 2, 44 + 180 * SR * 2]);
    expect(r.words.map((w) => [w.start, w.speaker])).toEqual([
      [540.5, "1/speaker_0"],
      [1400.5, "2/speaker_0"],
    ]);
  });
});

describe("費用", () => {
  it("第三家只算一成五的時間（假設），加進總費用", () => {
    expect(THIRD_SHARE).toBe(0.15);
    const base = { minutes: 60, main: { id: "elevenlabs" as const, model: "scribe_v3", label: "ElevenLabs" }, second: { id: "gemini" as const, model: "gemini-transcribe-1", label: "Gemini" }, opus: false };
    const two = estimate(base);
    const three = estimate({ ...base, third: { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe" } });
    expect(three.total - two.total).toBeCloseTo(0.27 * 0.15, 6);
    expect(three.parts.map((p) => p.label)).toEqual(["ElevenLabs", "Gemini", "GPT Transcribe"]);
    expect(thirdListenCost(60)).toBeCloseTo(0.0405, 6);
    expect(thirdListenCost(60, 0.3)).toBeCloseTo(0.081, 6);
    // 送專有名詞：ElevenLabs 加價，Gemini 不收名單所以不加
    expect(estimate({ ...base, terms: true }).total - two.total).toBeCloseTo(0.05, 6);
    // 只跑幾段：照那幾段的分鐘數算
    expect(sttCost("elevenlabs", "scribe_v3", 5.5)).toBeCloseTo((0.2 * 5.5) / 60, 6);
  });
});
