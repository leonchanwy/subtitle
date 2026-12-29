// 影音轉字幕：音訊切段、各家服務的請求格式與回應解析、斷句成 SRT
import { describe, expect, it, vi } from "vitest";
import { encodeWav, findCutPoints, splitToChunks } from "../lib/audio";
import {
  type ProviderId,
  type Word,
  azureUrl,
  buildCuesFromWords,
  cuesFromSegments,
  cuesToSrt,
  getProvider,
  isMostlyCjk,
  isRetired,
  parseTerms,
  transcribeChunks,
} from "../lib/transcribe";

const SR = 16000;
const opts = { apiKey: "test-key", language: "zh", prompt: "繁體！", terms: ["西西歪", "吉隆坡"], temperature: 0, endpoint: "https://demo.cognitiveservices.azure.com/" };

function tone(seconds: number, silentRanges: [number, number][] = []) {
  const s = new Float32Array(seconds * SR);
  for (let i = 0; i < s.length; i++) {
    const t = i / SR;
    s[i] = silentRanges.some(([a, b]) => t >= a && t < b) ? 0 : 0.5 * Math.sin(2 * Math.PI * 440 * t);
  }
  return s;
}

describe("音訊", () => {
  it("WAV 檔頭和長度正確", async () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]));
    const b = new DataView(await wav.arrayBuffer());
    expect(wav.size).toBe(44 + 10);
    expect(String.fromCharCode(b.getUint8(0), b.getUint8(1), b.getUint8(2), b.getUint8(3))).toBe("RIFF");
    expect(b.getUint32(24, true)).toBe(16000);
    expect(b.getUint16(22, true)).toBe(1);
    expect(b.getInt16(44 + 6, true)).toBe(32767);
    expect(b.getInt16(44 + 8, true)).toBe(-32768);
  });

  it("切點選在安靜的地方", () => {
    const s = tone(100, [[52, 53]]);
    const cuts = findCutPoints(s, SR, 60);
    expect(cuts).toHaveLength(1);
    expect(cuts[0] / SR).toBeGreaterThanOrEqual(52);
    expect(cuts[0] / SR).toBeLessThanOrEqual(53);
  });

  it("短檔案不切；長檔案每段不超過上限，時間接得起來", () => {
    expect(findCutPoints(tone(30), SR, 60)).toEqual([]);
    const chunks = splitToChunks(tone(130), 60);
    expect(chunks.length).toBe(3);
    let t = 0;
    for (const c of chunks) {
      expect(c.offsetSec).toBeCloseTo(t, 5);
      expect(c.durationSec).toBeLessThanOrEqual(60);
      t += c.durationSec;
    }
    expect(t).toBeCloseTo(130, 3);
  });
});

async function formOf(id: ProviderId) {
  const p = getProvider(id);
  const { url, init } = await p.buildRequest({ ...opts, model: p.models[0].id }, new Blob(["x"], { type: "audio/wav" }));
  return { url, init, headers: init.headers as Record<string, string> };
}

describe("各家服務的請求格式", () => {
  it("Groq：OpenAI 相容格式，verbose_json", async () => {
    const { url, init, headers } = await formOf("groq");
    expect(url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(headers.Authorization).toBe("Bearer test-key");
    const f = init.body as FormData;
    expect(f.get("model")).toBe("whisper-large-v3");
    expect(f.get("response_format")).toBe("verbose_json");
    expect(f.get("language")).toBe("zh");
    expect(f.get("prompt")).toBe("繁體！");
    expect(f.get("file")).toBeInstanceOf(Blob);
  });

  it("ElevenLabs：scribe_v3、逐字時間、專有名詞", async () => {
    const { url, init, headers } = await formOf("elevenlabs");
    expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(headers["xi-api-key"]).toBe("test-key");
    const f = init.body as FormData;
    expect(f.get("model_id")).toBe("scribe_v3");
    expect(f.get("timestamps_granularity")).toBe("word");
    expect(f.get("language_code")).toBe("zh");
    expect(f.getAll("keyterms")).toEqual(["西西歪", "吉隆坡"]);
    // 主稿預設分辨說話者、標出聲音事件
    expect(f.get("diarize")).toBe("true");
    expect(f.get("tag_audio_events")).toBe("true");
  });

  it("Gemini：interactions、verbatim、逐字時間、音訊用 base64", async () => {
    const { url, init, headers } = await formOf("gemini");
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(headers["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("gemini-transcribe-1");
    expect(body.store).toBe(false);
    expect(body.input[0]).toEqual({ type: "audio", mime_type: "audio/wav", data: btoa("x") });
    expect(body.generation_config.transcription_config).toEqual({
      mode: { type: "verbatim", timestamp_granularities: ["word"], diarization_mode: "speaker" },
      language_codes: ["cmn-Hans-CN"],
    });
  });

  it("xAI：file 放在最後，有語言才開 format", async () => {
    const { url, init, headers } = await formOf("xai");
    expect(url).toBe("https://api.grok.com/v1/stt");
    expect(headers.Authorization).toBe("Bearer test-key");
    const f = init.body as FormData;
    const keys = [...f.keys()];
    expect(keys[keys.length - 1]).toBe("file");
    expect(f.get("model")).toBe("grok-voice-transcribe-2.0");
    expect(f.get("format")).toBe("true");
    expect(f.getAll("keyterm")).toEqual(["西西歪", "吉隆坡"]);
  });

  it("Microsoft：資源網址 + MAI-Transcribe-2.5 + 逐字時間", async () => {
    const { url, init, headers } = await formOf("azure");
    expect(url).toBe("https://demo.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15");
    expect(headers["Ocp-Apim-Subscription-Key"]).toBe("test-key");
    const def = JSON.parse((init.body as FormData).get("definition") as string);
    expect(def.enhancedMode).toEqual({ enabled: true, model: "MAI-Transcribe-2.5" });
    expect(def.modelOptions).toEqual({ timestamps: "word" });
    expect(def.locales).toEqual(["zh"]);
    expect(def.phraseList.phrases).toEqual(["西西歪", "吉隆坡"]);
  });

  it("OpenAI whisper-1：粵語改送 zh", async () => {
    const p = getProvider("openai");
    const { init } = await p.buildRequest({ ...opts, language: "yue", model: "whisper-1" }, new Blob(["x"]));
    expect((init.body as FormData).get("language")).toBe("zh");
  });

  it("OpenAI whisper-1：停用日前照常；到了那天不再送出，說清楚換哪一家", async () => {
    const p = getProvider("openai");
    expect(isRetired(p, Date.parse("2027-02-25T23:59:59Z"))).toBe(false);
    expect(isRetired(p, Date.parse("2027-02-26T00:00:00Z"))).toBe(true);
    expect(isRetired(getProvider("groq"), Date.parse("2030-01-01"))).toBe(false);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-01"));
    await expect(p.buildRequest({ ...opts, model: "whisper-1" }, new Blob(["x"]))).rejects.toThrow("Groq");
    now.mockRestore();
  });

  it("Azure 網址檢查", () => {
    expect(() => azureUrl("")).toThrow();
    expect(() => azureUrl("https://evil.example.com")).toThrow();
    expect(azureUrl("https://x.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=1")).toContain("api-version=1");
  });
});

describe("各家回應解析", () => {
  it("Whisper verbose_json → 整句", () => {
    const r = getProvider("groq").parse({ text: "你好 世界", segments: [{ start: 0, end: 1.5, text: " 你好" }, { start: 1.5, end: 3, text: "世界" }] });
    expect(r.segments).toEqual([
      { text: "你好", start: 0, end: 1.5 },
      { text: "世界", start: 1.5, end: 3 },
    ]);
  });

  it("ElevenLabs → 只留 word，略過空白和音效", () => {
    const r = getProvider("elevenlabs").parse({
      text: "Hi there",
      words: [
        { text: "Hi", start: 0, end: 0.3, type: "word" },
        { text: " ", start: 0.3, end: 0.35, type: "spacing" },
        { text: "(laughs)", start: 0.35, end: 0.6, type: "audio_event" },
        { text: "there", start: 0.6, end: 0.9, type: "word" },
      ],
    });
    expect(r.words.map((w) => w.text)).toEqual(["Hi", "there"]);
  });

  it("Gemini → 找出所有 word_info，時間去掉 s", () => {
    const r = getProvider("gemini").parse({
      output_text: "你好",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: "你好",
              annotations: [
                { type: "word_info", text: "你", start_offset: "0.160s", end_offset: "0.400s", speaker: "spk:0" },
                { type: "word_info", text: "好", start_offset: "0.400s", end_offset: "0.700s", speaker: "spk:0" },
              ],
            },
          ],
        },
      ],
    });
    expect(r.words).toEqual([
      { text: "你", start: 0.16, end: 0.4, speaker: "spk:0" },
      { text: "好", start: 0.4, end: 0.7, speaker: "spk:0" },
    ]);
    expect(r.text).toBe("你好");
  });

  it("xAI → words", () => {
    const r = getProvider("xai").parse({ text: "a b", words: [{ text: "a", start: 0, end: 0.2 }, { text: "b", start: 0.3, end: 0.5 }] });
    expect(r.words).toHaveLength(2);
  });

  it("Microsoft → 毫秒轉秒", () => {
    const r = getProvider("azure").parse({
      combinedPhrases: [{ text: "Good afternoon." }],
      phrases: [
        {
          offsetMilliseconds: 960,
          durationMilliseconds: 640,
          text: "Good afternoon.",
          words: [
            { text: "Good", offsetMilliseconds: 960, durationMilliseconds: 240 },
            { text: "afternoon.", offsetMilliseconds: 1200, durationMilliseconds: 400 },
          ],
        },
      ],
    });
    expect(r.words).toEqual([
      { text: "Good", start: 0.96, end: 1.2 },
      { text: "afternoon.", start: 1.2, end: 1.6 },
    ]);
    expect(r.segments[0]).toEqual({ text: "Good afternoon.", start: 0.96, end: 1.6 });
    expect(r.text).toBe("Good afternoon.");
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noSleep = async () => {};

describe("執行與錯誤處理", () => {
  const chunks = [
    { blob: new Blob(["a"]), offsetSec: 0, durationSec: 600 },
    { blob: new Blob(["b"]), offsetSec: 600, durationSec: 300 },
  ];

  it("每段的時間加回原本的位置", async () => {
    const fake = (async () => json({ text: "t", words: [{ text: "字", start: 1, end: 2 }] })) as typeof fetch;
    const progress: number[] = [];
    const r = await transcribeChunks(getProvider("xai"), { ...opts, model: "grok-voice-transcribe-2.0" }, chunks, {
      fetchImpl: fake,
      sleep: noSleep,
      onProgress: (d) => progress.push(d),
    });
    expect(r.words.map((w) => w.start)).toEqual([1, 601]);
    expect(r.text).toBe("t\nt");
    expect(progress).toEqual([0, 1, 2]);
  });

  it("伺服器錯誤會重試，key 錯誤不重試", async () => {
    let n = 0;
    const flaky = (async () => (++n < 2 ? json({ error: { message: "busy" } }, 503) : json({ text: "ok", segments: [{ start: 0, end: 1, text: "ok" }] }))) as typeof fetch;
    const r = await transcribeChunks(getProvider("groq"), { ...opts, model: "whisper-large-v3" }, chunks.slice(0, 1), { fetchImpl: flaky, sleep: noSleep });
    expect(n).toBe(2);
    expect(r.segments).toHaveLength(1);

    let calls = 0;
    const bad = (async () => (calls++, json({ detail: { message: "invalid api key" } }, 401))) as typeof fetch;
    await expect(transcribeChunks(getProvider("elevenlabs"), { ...opts, model: "scribe_v3" }, chunks, { fetchImpl: bad, sleep: noSleep })).rejects.toThrow(/拒絕了這個 API key[\s\S]*invalid api key/);
    expect(calls).toBe(1);
  });

  it("連不上給看得懂的訊息，不寫工程詞", async () => {
    const down = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await expect(transcribeChunks(getProvider("gemini"), { ...opts, model: "gemini-transcribe-1" }, chunks, { fetchImpl: down, sleep: noSleep })).rejects.toThrow(/^(?!.*CORS).*連不到.*換一家服務再試/);
  });

  it("接了卻一直不回、或只回了一半：不會一直等，會說清楚；按停止還是停止", async () => {
    vi.useFakeTimers();
    try {
      const hang = ((_: string, i: RequestInit) => new Promise((_ok, no) => i.signal!.addEventListener("abort", () => no(new DOMException("x", "AbortError"))))) as unknown as typeof fetch;
      const run = (signal?: AbortSignal) => transcribeChunks(getProvider("groq"), { ...opts, model: "whisper-large-v3" }, chunks, { fetchImpl: hang, sleep: noSleep, signal });
      const waited = expect(run()).rejects.toThrow(/等了 10 分鐘都沒有回應/);
      await vi.advanceTimersByTimeAsync(601_000);
      await waited;
      const ctrl = new AbortController();
      const stopped = expect(run(ctrl.signal)).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(10);
      ctrl.abort();
      await stopped;
    } finally {
      vi.useRealTimers();
    }
    let n = 0;
    const cut = (async () => (++n < 2 ? new Response('{"text":"o') : json({ text: "ok", segments: [{ start: 0, end: 1, text: "ok" }] }))) as typeof fetch;
    const r = await transcribeChunks(getProvider("groq"), { ...opts, model: "whisper-large-v3" }, chunks.slice(0, 1), { fetchImpl: cut, sleep: noSleep });
    expect([n, r.segments.length]).toEqual([2, 1]);
  });
});

describe("斷句成字幕", () => {
  const cjkWords = (text: string, start = 0, per = 0.25): Word[] => [...text].map((ch, i) => ({ text: ch, start: start + i * per, end: start + (i + 1) * per }));

  it("中文逐字：句號斷句、每句不超過字數上限", () => {
    const words = [...cjkWords("今天我們去吉隆坡吃好吃的東西。", 0), ...cjkWords("這是一個非常非常非常長而且沒有標點符號的句子要被切開", 5)];
    const cues = buildCuesFromWords(words, { maxChars: 16, maxDuration: 20, maxGap: 0.8, stripPunct: false });
    expect(cues[0].text).toBe("今天我們去吉隆坡吃好吃的東西。");
    for (const c of cues) expect([...c.text].length).toBeLessThanOrEqual(16);
    expect(cues.map((c) => c.text).join("")).toBe("今天我們去吉隆坡吃好吃的東西。這是一個非常非常非常長而且沒有標點符號的句子要被切開");
  });

  it("停頓太久就換句；英文字中間補空格", () => {
    const words: Word[] = [
      { text: "Hello", start: 0, end: 0.4 },
      { text: "world", start: 0.5, end: 0.9 },
      { text: "again", start: 3, end: 3.4 },
    ];
    const cues = buildCuesFromWords(words, { maxChars: 42, maxDuration: 7, maxGap: 0.8, stripPunct: false });
    expect(cues.map((c) => c.text)).toEqual(["Hello world", "again"]);
  });

  it("時間不重疊、結束晚於開始，SRT 格式正確", () => {
    const cues = cuesFromSegments(
      [
        { text: "一", start: 0, end: 2 },
        { text: "二", start: 1.5, end: 1.5 },
      ],
      { maxChars: 16, maxDuration: 7, maxGap: 0.8, stripPunct: false },
    );
    expect(cues[0].end).toBe(1.5);
    expect(cues[1].end).toBeGreaterThan(cues[1].start);
    expect(cuesToSrt(cues)).toBe("1\n00:00:00,000 --> 00:00:01,500\n一\n\n2\n00:00:01,500 --> 00:00:02,000\n二\n");
  });

  it("中文標點換成空格", () => {
    const cues = buildCuesFromWords(cjkWords("你好，世界"), { maxChars: 16, maxDuration: 7, maxGap: 0.8, stripPunct: true });
    expect(cues[0].text).toBe("你好 世界");
  });

  it("其他小工具", () => {
    expect(isMostlyCjk("今天天氣很好 OK")).toBe(true);
    expect(isMostlyCjk("Good afternoon")).toBe(false);
    expect(parseTerms("西西歪, 吉隆坡\n西西歪\n")).toEqual(["西西歪", "吉隆坡"]);
  });
});
