// 影音轉字幕：可以切換不同的轉錄服務。全部從使用者的瀏覽器直接呼叫，key 用使用者自己的。
import { type AudioChunk, TARGET_SAMPLE_RATE, splitToChunks } from "./audio";
import { type TimeRange, rangeChunks } from "./ranges";
import type { Provider as KeyId } from "./keys";
import { msToSrtTime } from "./timesync";
import { rowsText } from "./twoRows";

/** speaker：轉錄服務給的說話者編號（例如 ElevenLabs 的 speaker_0、Gemini 的 spk_1），沒有就不放 */
/** lineStart：轉錄自己分的一句從這個字開始（只有 Whisper 會標：它的逐字時間沒有停頓，斷句要靠這個） */
export type Word = { text: string; start: number; end: number; speaker?: string; lineStart?: true };
export type Segment = { text: string; start: number; end: number; speaker?: string };
/** 笑聲、掌聲、音樂這類聲音事件：只留在結果裡給後面參考，不寫進字幕文字 */
export type SoundEvent = { type: string; text: string; start: number; end: number };
/**
 * breaks：AI 建議的斷點（照每行最多幾個字問的），存起來重寫時不用再問、句子也不會變。
 * skip 是其中幾段沒問成（那幾段照停頓斷）；off 是整次沒問成、照停頓斷的：接回來也要照停頓斷，不然句子變了，已經送出去的工作會對不上、要重新付錢。
 */
export type ChunkResult = {
  words: Word[];
  segments: Segment[];
  text: string;
  events?: SoundEvent[];
  breaks?: { max: number; at: number[]; skip?: [number, number][]; off?: true };
  /** 從 Premiere 來的免費草稿，另外花錢請這一家聽的（FreeFix）；免費聽的沒有 */
  by?: { provider: ProviderId; model: string };
  /** 面板在 Mac 上用別的模型聽到的，只拿來給 Claude 對照；一段一段的，沒有每個字的時間 */
  more?: { name: string; parts: { start: number; end: number; text: string }[] }[];
  /** Mac 上加裝了、但這一份沒用到它：為什麼。畫面要說，還可以再試 */
  missed?: string;
};
export type Cue = {
  start: number;
  end: number;
  text: string;
  /** 雙語字幕的第二行（見 twoRows.ts）；一行的字幕沒有這一格 */
  sub?: string;
  lang?: "zh" | "ms" | "en";
  langUnsure?: boolean;
};

export type TranscribeOptions = {
  apiKey: string;
  model: string;
  language: string; // "" = 自動偵測；"zh+ms" = 華馬混講；其他是 LANGUAGES 的 code
  prompt?: string;
  terms?: string[];
  temperature?: number;
  endpoint?: string; // Azure 資源網址
  /** 分辨說話者（服務支援時才送）；沒填當作 true */
  diarize?: boolean;
};

export type ProviderId = "groq" | "elevenlabs" | "gemini" | "xai" | "azure" | "openai";

export type ProviderDef = {
  id: ProviderId;
  label: string;
  short: string;
  tag?: string;
  blurb: string;
  /** 推薦的服務排前面 */
  recommended?: boolean;
  keyId: KeyId;
  keyLabel: string;
  models: { id: string; label: string }[];
  chunkSec: number;
  supportsPrompt: boolean;
  supportsTerms: boolean;
  /** 能分辨說話者（混音也行），以及官方寫的限制 */
  speakers?: { max: number; note: string };
  /** 能標出笑聲等聲音事件 */
  soundEvents?: boolean;
  needsEndpoint?: boolean;
  /** 那家公告的停用日（UTC）。到那天就不再列出、不再自動選，也不再送 */
  retiresOn?: string;
  note: string;
  buildRequest: (o: TranscribeOptions, chunk: Blob) => Promise<{ url: string; init: RequestInit }>;
  parse: (json: unknown) => ChunkResult;
};

export const LANGUAGES: { code: string; label: string }[] = [
  { code: "", label: "自動偵測" },
  { code: "zh+ms", label: "華文＋馬來文混講" },
  { code: "zh", label: "中文（普通話）" },
  { code: "yue", label: "粵語" },
  { code: "en", label: "English" },
  { code: "ms", label: "Bahasa Melayu" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
];

const GEMINI_LANG: Record<string, string> = {
  zh: "cmn-Hans-CN",
  yue: "yue-Hant-HK",
  en: "en-US",
  ms: "ms-MY",
  ja: "ja-JP",
  ko: "ko-KR",
};

// ---------- 小工具 ----------
/** 只能指定一種語言的服務：混講時不指定，讓服務自己偵測 */
export function singleLanguage(code: string): string {
  return code === "zh+ms" ? "" : code;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === "number" ? v : parseFloat(String(v ?? "0").replace(/s$/, "")) || 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(bin);
}

function whisperForm(o: TranscribeOptions, chunk: Blob, whisperLang: string) {
  const form = new FormData();
  form.append("file", chunk, "audio.wav");
  form.append("model", o.model);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  form.append("timestamp_granularities[]", "word");
  if (whisperLang) form.append("language", whisperLang);
  if (o.prompt) form.append("prompt", o.prompt);
  if (o.temperature !== undefined) form.append("temperature", String(o.temperature));
  return form;
}

function parseWhisper(json: unknown): ChunkResult {
  const j = obj(json);
  const segments = arr(j.segments).map((s) => {
    const x = obj(s);
    return { text: str(x.text).trim(), start: num(x.start), end: num(x.end) };
  });
  const words = arr(j.words)
    .map((w) => {
      const x = obj(w);
      return { text: str(x.word).trim(), start: num(x.start), end: num(x.end) };
    })
    .filter((w) => w.text);
  return separateSoundTags({ words: markLineStarts(words, segments), segments: segments.filter((s) => s.text), text: str(j.text).trim() });
}

/**
 * Whisper 的逐字時間一個接一個，看不出哪裡停頓；它另外分好一句一句（segments）。標出每句從哪個字開始：
 * 時間接近、開頭幾個字對得上的那個。只看時間不夠：句尾的字常常是 0 秒，和下一句第一個字同時。
 */
export function markLineStarts(words: Word[], segments: Segment[]): Word[] {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const starts = new Set<number>();
  let from = 0;
  for (const s of segments) {
    while (from < words.length && words[from].start < s.start - 0.3) from++;
    const head = plain(s.text).slice(0, 3);
    let best = -1;
    let bestScore = -Infinity;
    for (let i = from; i < words.length && words[i].start <= s.start + 0.3; i++) {
      const at = plain(words.slice(i, i + 3).map((w) => w.text).join(""));
      let same = 0;
      while (same < head.length && at[same] === head[same]) same++;
      const score = same - Math.abs(words[i].start - s.start);
      // 一樣好就選後面那個：前面那個是上一句 0 秒的句尾
      if (score >= bestScore) [best, bestScore] = [i, score];
    }
    if (best < 0) continue;
    if (best > 0) starts.add(best);
    from = best + 1;
  }
  return starts.size ? words.map((w, i) => (starts.has(i) ? { ...w, lineStart: true as const } : w)) : words;
}

// ---------- 聲音事件 ----------

/** 常見的聲音標記，例如 (laughter)、[笑聲]、（掌聲）。只認得這些字，不會把一般括號裡的話當成聲音。 */
const SOUND_WORDS =
  "laughter|laughs?|laughing|chuckles?|giggles?|applause|clapping|music|cough(?:s|ing)?|sighs?|breath(?:ing)?|inhales?|exhales?|crosstalk|silence|noise|background noise|footsteps|cheering|crying|screams?|whistl(?:e|es|ing)|beep|sniff(?:s|ing)?|笑聲|笑|大笑|掌聲|鼓掌|音樂|咳嗽|嘆氣|歡呼|噪音|雜音|靜音";
const SOUND_TAG = new RegExp(`[(\\[（【]\\s*(?:${SOUND_WORDS})\\s*[)\\]）】]`, "giu");
const SOUND_ONLY = new RegExp(`^[(\\[（【]\\s*(${SOUND_WORDS})\\s*[)\\]）】]$`, "iu");

/** 這個字是不是只有一個聲音標記（例如 "(laughter)"） */
export function isSoundTag(text: string): boolean {
  return SOUND_ONLY.test(text.trim());
}

/** 從文字裡拿掉聲音標記，字幕不顯示「(laughter)」這類東西 */
export function stripSoundTags(text: string): string {
  // 標記兩邊是英文、馬來文的字才留一個空白，中文之間直接接起來
  const latin = /[A-Za-z0-9]/;
  return text
    .replace(SOUND_TAG, (m: string, ...rest: unknown[]) => {
      const at = rest[rest.length - 2] as number;
      const whole = rest[rest.length - 1] as string;
      return latin.test(whole[at - 1] ?? "") && latin.test(whole[at + m.length] ?? "") ? " " : "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/** "(Laughter)" → "laughter"；ElevenLabs 的事件也可能是其他字，照原樣去掉括號、轉小寫 */
export function soundType(text: string): string {
  return (
    text
      .trim()
      .replace(/^[(\[（【]\s*|\s*[)\]）】]$/g, "")
      .toLowerCase() || "sound"
  );
}

/** 把混在逐字結果裡的聲音標記移到 events，字的部分不留標記 */
export function separateSoundTags(r: ChunkResult): ChunkResult {
  const events: SoundEvent[] = [...(r.events ?? [])];
  const words: Word[] = [];
  for (const w of r.words) {
    if (isSoundTag(w.text)) events.push({ type: soundType(w.text), text: w.text.trim(), start: w.start, end: w.end });
    else words.push(w);
  }
  const segments = r.segments.map((x) => ({ ...x, text: stripSoundTags(x.text) })).filter((x) => x.text);
  events.sort((a, b) => a.start - b.start);
  return { ...r, words, segments, text: stripSoundTags(r.text), ...(events.length ? { events } : {}) };
}

// ---------- 各家服務 ----------

export const PROVIDERS: ProviderDef[] = [
  {
    id: "groq",
    label: "Groq · Whisper large-v3",
    short: "Groq Whisper",
    tag: "最便宜",
    recommended: true,
    blurb: "Whisper large-v3，很快",
    keyId: "groq",
    keyLabel: "Groq",
    models: [
      { id: "whisper-large-v3", label: "whisper-large-v3（準確）" },
      { id: "whisper-large-v3-turbo", label: "whisper-large-v3-turbo（便宜、快）" },
    ],
    chunkSec: 600, // 免費方案每個檔案最多 25MB，10 分鐘的 WAV 約 19MB
    supportsPrompt: true,
    supportsTerms: false,
    note: "和 OpenAI Whisper 同一套格式，一小時約 US$0.04–0.11。免費方案每段最多 25MB（網站會自動切段）。",
    async buildRequest(o, chunk) {
      return {
        url: "https://api.groq.com/openai/v1/audio/transcriptions",
        init: { method: "POST", headers: { Authorization: `Bearer ${o.apiKey}` }, body: whisperForm(o, chunk, singleLanguage(o.language)) },
      };
    },
    parse: parseWhisper,
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs · Scribe v3",
    short: "ElevenLabs",
    tag: "最準",
    recommended: true,
    blurb: "Scribe v3，逐字時間",
    keyId: "elevenlabs",
    keyLabel: "ElevenLabs",
    models: [
      { id: "scribe_v3", label: "scribe_v3（最新）" },
      { id: "scribe_v2", label: "scribe_v2" },
    ],
    // 官方上限每個檔案 5GB、15 小時；16kHz 單聲道 WAV 一小時約 115MB。
    // 兩小時一段：一般一集整段送出，說話者編號整集一致（切開的話每段的編號各自獨立）
    chunkSec: 7200,
    supportsPrompt: false,
    supportsTerms: true,
    speakers: { max: 32, note: "最多 32 位說話者，不另外收費" },
    soundEvents: true,
    note: "主稿：逐字時間、說話者（最多 32 位）、笑聲等聲音事件。填專有名詞每小時多收 US$0.05（官方價格頁）。",
    async buildRequest(o, chunk) {
      const form = new FormData();
      form.append("model_id", o.model);
      form.append("file", chunk, "audio.wav");
      form.append("timestamps_granularity", "word");
      // 笑聲等聲音事件會以 type=audio_event 回來，解析時放進 events，不進字幕
      form.append("tag_audio_events", "true");
      if (o.diarize !== false) form.append("diarize", "true");
      if (o.language === "zh+ms") {
        // 主要語言華文，第二語言馬來文（只有 scribe_v3 支援第二語言）
        form.append("language_code", "zh");
        if (o.model === "scribe_v3") form.append("secondary_language_codes", "ms");
      } else if (o.language) form.append("language_code", o.language);
      for (const t of elevenKeyterms(o.terms ?? [])) form.append("keyterms", t);
      return { url: "https://api.elevenlabs.io/v1/speech-to-text", init: { method: "POST", headers: { "xi-api-key": o.apiKey }, body: form } };
    },
    parse(json) {
      const j = obj(json);
      const words: Word[] = [];
      const events: SoundEvent[] = [];
      for (const w of arr(j.words).map(obj)) {
        const type = w.type ?? "word";
        if (type === "audio_event") events.push({ type: soundType(str(w.text)), text: str(w.text).trim(), start: num(w.start), end: num(w.end) });
        else if (type === "word") words.push({ text: str(w.text), start: num(w.start), end: num(w.end), ...(str(w.speaker_id) ? { speaker: str(w.speaker_id) } : {}) });
      }
      return separateSoundTags({ words, segments: [], text: str(j.text).trim(), ...(events.length ? { events } : {}) });
    },
  },
  {
    id: "gemini",
    label: "Google · Gemini Transcribe 1",
    short: "Gemini",
    tag: "有免費額度",
    recommended: true,
    blurb: "Gemini Transcribe 1",
    keyId: "google",
    keyLabel: "Google AI Studio",
    models: [{ id: "gemini-transcribe-1", label: "gemini-transcribe-1" }],
    // 聲音直接放在請求裡（base64），一次請求最大 20MB：16kHz WAV 七分鐘約 13.4MB，base64 後約 17.9MB。
    // 說話者分辨官方寫「15 分鐘以內」，七分鐘一段也在範圍內
    chunkSec: 420,
    supportsPrompt: false,
    // 官方文件的 custom_vocabulary 不能和逐字時間（timestamp_granularities）、說話者分辨一起用，字幕一定要逐字時間，所以不送專有名詞
    supportsTerms: false,
    speakers: { max: 8, note: "最多 8 位，15 分鐘以內的錄音；3 位以上官方標為實驗性" },
    note: "對照：逐字時間、說話者（最多 8 位）。Google AI Studio 有免費額度（免費額度的資料會被 Google 拿去改進產品）。專有名詞不能和逐字時間一起用，所以不會收到名單；Claude 定案時仍會照名單改。",
    async buildRequest(o, chunk) {
      const mode: Json = { type: "verbatim", timestamp_granularities: ["word"] };
      if (o.diarize !== false) mode.diarization_mode = "speaker";
      const transcription_config: Json = { mode };
      if (o.language === "zh+ms") transcription_config.language_codes = [GEMINI_LANG.zh, GEMINI_LANG.ms];
      else if (o.language && GEMINI_LANG[o.language]) transcription_config.language_codes = [GEMINI_LANG[o.language]];
      const body = {
        model: o.model,
        store: false,
        input: [{ type: "audio", mime_type: "audio/wav", data: await blobToBase64(chunk) }],
        generation_config: { transcription_config },
      };
      return {
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        init: {
          method: "POST",
          headers: { "x-goog-api-key": o.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      };
    },
    parse(json) {
      const words: Word[] = [];
      const texts: string[] = [];
      const walk = (v: unknown) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== "object") return;
        const x = v as Json;
        if (x.type === "word_info") {
          words.push({ text: str(x.text), start: num(x.start_offset), end: num(x.end_offset), ...(str(x.speaker) ? { speaker: str(x.speaker) } : {}) });
          return;
        }
        if (x.type === "text" && typeof x.text === "string") texts.push(x.text);
        Object.values(x).forEach(walk);
      };
      walk(json);
      const j = obj(json);
      return separateSoundTags({ words, segments: [], text: (str(j.output_text) || texts.join("")).trim() });
    },
  },
  {
    id: "xai",
    label: "xAI · Grok Voice Transcribe 2.0",
    short: "Grok",
    blurb: "Grok Voice Transcribe 2.0",
    keyId: "xai",
    keyLabel: "xAI",
    models: [{ id: "grok-voice-transcribe-2.0", label: "grok-voice-transcribe-2.0" }],
    chunkSec: 1800,
    supportsPrompt: false,
    supportsTerms: true,
    note: "逐字時間戳，每個檔案最多 500MB，專有名詞最多 100 個。",
    async buildRequest(o, chunk) {
      const form = new FormData();
      form.append("model", o.model);
      if (singleLanguage(o.language)) {
        form.append("language", o.language);
        form.append("format", "true");
      }
      for (const t of (o.terms ?? []).slice(0, 100)) form.append("keyterm", t);
      form.append("file", chunk, "audio.wav"); // 官方文件要求 file 放最後
      return { url: "https://api.grok.com/v1/stt", init: { method: "POST", headers: { Authorization: `Bearer ${o.apiKey}` }, body: form } };
    },
    parse(json) {
      const j = obj(json);
      const words = arr(j.words)
        .map(obj)
        .map((w) => ({ text: str(w.text), start: num(w.start), end: num(w.end) }));
      return { words, segments: [], text: str(j.text).trim() };
    },
  },
  {
    id: "azure",
    label: "Microsoft · MAI-Transcribe-2.5",
    short: "Microsoft",
    blurb: "MAI-Transcribe-2.5，要 Azure",
    keyId: "azure",
    keyLabel: "Azure Speech",
    models: [
      { id: "MAI-Transcribe-2.5", label: "MAI-Transcribe-2.5" },
      { id: "MAI-Transcribe-2", label: "MAI-Transcribe-2" },
    ],
    chunkSec: 1800,
    supportsPrompt: false,
    supportsTerms: true,
    needsEndpoint: true,
    note: "需要先在 Azure 建一個 Speech 資源（選有 MAI-Transcribe 的地區，例如 eastus、southeastasia），填它的網址和 key。",
    async buildRequest(o, chunk) {
      const definition: Json = {
        enhancedMode: { enabled: true, model: o.model },
        modelOptions: { timestamps: "word" },
      };
      if (singleLanguage(o.language)) definition.locales = [o.language];
      if (o.terms?.length) definition.phraseList = { phrases: o.terms };
      const form = new FormData();
      form.append("audio", chunk, "audio.wav");
      form.append("definition", JSON.stringify(definition));
      return { url: azureUrl(o.endpoint ?? ""), init: { method: "POST", headers: { "Ocp-Apim-Subscription-Key": o.apiKey }, body: form } };
    },
    parse(json) {
      const j = obj(json);
      const words: Word[] = [];
      const segments: Segment[] = [];
      for (const p of arr(j.phrases).map(obj)) {
        const ps = num(p.offsetMilliseconds) / 1000;
        segments.push({ text: str(p.text).trim(), start: ps, end: ps + num(p.durationMilliseconds) / 1000 });
        for (const w of arr(p.words).map(obj)) {
          const s = num(w.offsetMilliseconds) / 1000;
          words.push({ text: str(w.text), start: s, end: s + num(w.durationMilliseconds) / 1000 });
        }
      }
      const combined = arr(j.combinedPhrases).map((c) => str(obj(c).text)).join("\n");
      return { words, segments: segments.filter((s) => s.text), text: (combined || segments.map((s) => s.text).join(" ")).trim() };
    },
  },
  {
    id: "openai",
    label: "OpenAI · whisper-1（2027/2/26 停用）",
    short: "OpenAI",
    tag: "2027/2/26 停用",
    blurb: "whisper-1，2027/2/26 停",
    keyId: "openai",
    keyLabel: "OpenAI",
    models: [{ id: "whisper-1", label: "whisper-1" }],
    chunkSec: 600,
    supportsPrompt: true,
    supportsTerms: false,
    retiresOn: "2027-02-26",
    note: "OpenAI 公告 whisper-1 在 2027 年 2 月 26 日停用。新的 GPT Transcribe 沒有逐字時間，不能當主稿，但可以當第三家，只重聽前兩家有分歧的片段。",
    async buildRequest(o, chunk) {
      if (isRetired(this)) throw new TranscribeError(WHISPER1_ENDED); // 停用前做到一半、之後才接著做的
      const lang = o.language === "yue" ? "zh" : singleLanguage(o.language);
      return {
        url: "https://api.openai.com/v1/audio/transcriptions",
        init: { method: "POST", headers: { Authorization: `Bearer ${o.apiKey}` }, body: whisperForm(o, chunk, lang) },
      };
    },
    parse: parseWhisper,
  },
];

/** 這家的轉錄已經停用了 */
export function isRetired(p: ProviderDef, now = Date.now()): boolean {
  return !!p.retiresOn && now >= Date.parse(p.retiresOn);
}

/** OpenAI 沒有另一個會給逐字時間的模型；Groq 跑的是同一系列的 Whisper，格式一樣、也比較便宜 */
const INSTEAD = "請填 Groq 的 key（同一系列的 Whisper，一小時約 US$0.11，原本是 US$0.36），或填 ElevenLabs 的 key（最準）。";
export const WHISPER1_ENDING = `OpenAI 的轉錄（whisper-1）在 2027 年 2 月 26 日停用，之後只有 OpenAI 的 key 就不能轉錄。${INSTEAD}`;
export const WHISPER1_ENDED = `OpenAI 的轉錄（whisper-1）已經停用，OpenAI 的 key 只能用來寫字幕和校對。${INSTEAD}`;

export function getProvider(id: ProviderId): ProviderDef {
  return PROVIDERS.find((p) => p.id === id)!;
}

const AZURE_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(cognitiveservices\.azure\.com|api\.cognitive\.microsoft\.com)$/i;

export function azureUrl(endpoint: string): string {
  const e = endpoint.trim().replace(/\/+$/, "");
  if (!e) throw new TranscribeError("請先填 Azure Speech 資源的網址（例如 https://你的資源名稱.cognitiveservices.azure.com）。");
  const bad = () => new TranscribeError("Azure 網址格式不對，應該像 https://你的資源名稱.cognitiveservices.azure.com");
  let u: URL;
  try {
    u = new URL(e);
  } catch {
    throw bad();
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !AZURE_HOST.test(u.hostname)) throw bad();
  if (u.pathname.startsWith("/speechtotext/")) return u.href;
  return `${u.origin}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`;
}

// ---------- 錯誤 ----------

export class TranscribeError extends Error {
  status: number;
  fatal: boolean;
  constructor(message: string, status = 0, fatal = true) {
    super(message);
    this.status = status;
    this.fatal = fatal;
  }
}

export async function errorFromResponse(res: Response, label: string): Promise<TranscribeError> {
  let detail = "";
  try {
    const t = await res.text();
    try {
      const j = obj(JSON.parse(t));
      const e = j.error ?? j.detail ?? j.message;
      detail = typeof e === "string" ? e : str(obj(e).message) || str(obj(e).msg) || t;
    } catch {
      detail = t;
    }
  } catch {
    /* ignore */
  }
  detail = detail.slice(0, 300);
  const s = res.status;
  // ElevenLabs 額度用完也回 401：不要叫人去檢查 key。429 多半只是短時間送太多，照下面原本的說法
  if (s !== 429 && s < 500 && /quota|credits? (remaining|required)|insufficient (balance|funds|credit)/i.test(detail)) return new TranscribeError(`${label} 的額度用完了，key 沒有問題。請到 ${label} 加值，或換一家轉錄再試。\n${detail}`, s);
  if (s === 401 || s === 403) return new TranscribeError(`${label} 拒絕了這個 API key（${s}），請檢查 key 是否正確、有沒有開通這個功能。${detail ? `\n${detail}` : ""}`, s);
  if (s === 413) return new TranscribeError(`檔案太大，${label} 不收（413）。${detail}`, s);
  if (s === 429) return new TranscribeError(`${label} 回覆請求太多或額度不足（429）。${detail}`, s, false);
  if (s >= 500) return new TranscribeError(`${label} 伺服器錯誤（${s}）。${detail}`, s, false);
  return new TranscribeError(`${label} 回覆錯誤（${s}）：${detail}`, s);
}

export function networkErrorMessage(label: string): string {
  return `瀏覽器連不到 ${label}。請確認網路，或換一家服務再試。`;
}

// ---------- 執行 ----------

export type RunHooks = {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function transcribeChunk(p: ProviderDef, o: TranscribeOptions, chunk: Blob, hooks: RunHooks = {}): Promise<ChunkResult> {
  const f = hooks.fetchImpl ?? fetch;
  const sleep = hooks.sleep ?? defaultSleep;
  const retries = hooks.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    const { url, init } = await p.buildRequest(o, chunk);
    let res: Response;
    try {
      res = await f(url, { ...init, signal: hooks.signal });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      if (attempt < retries) {
        await sleep(3000 * (attempt + 1));
        continue;
      }
      throw new TranscribeError(networkErrorMessage(p.label));
    }
    if (res.ok) return p.parse(await res.json());
    const err = await errorFromResponse(res, p.label);
    if (err.fatal || attempt >= retries) throw err;
    await sleep(4000 * (attempt + 1));
  }
}

/**
 * 依序轉錄每一段，把時間加回原本的位置（只跑幾個時間範圍時，offsetSec 就是範圍在整集裡的位置）。
 * 切成好幾段時，每段的說話者編號是各自分的（第一段的 speaker_0 不一定是第二段的 speaker_0），
 * 所以編號前面加上段號，例如「2/speaker_0」，免得把不同人當成同一個人。
 */
export async function transcribeChunks(p: ProviderDef, o: TranscribeOptions, chunks: AudioChunk[], hooks: RunHooks = {}): Promise<ChunkResult> {
  const all: ChunkResult = { words: [], segments: [], text: "" };
  const events: SoundEvent[] = [];
  const texts: string[] = [];
  const many = chunks.length > 1;
  hooks.onProgress?.(0, chunks.length);
  for (let i = 0; i < chunks.length; i++) {
    if (hooks.signal?.aborted) throw new DOMException("已停止", "AbortError");
    const c = chunks[i];
    const r = await transcribeChunk(p, o, c.blob, hooks);
    const shift = <T extends { start: number; end: number; speaker?: string }>(x: T): T => ({
      ...x,
      start: x.start + c.offsetSec,
      end: x.end + c.offsetSec,
      ...(x.speaker && many ? { speaker: `${i + 1}/${x.speaker}` } : {}),
    });
    all.words.push(...r.words.map(shift));
    all.segments.push(...r.segments.map(shift));
    events.push(...(r.events ?? []).map(shift));
    if (r.text) texts.push(r.text);
    hooks.onProgress?.(i + 1, chunks.length);
  }
  all.text = texts.join("\n");
  if (events.length) all.events = events;
  return all;
}

/** 這次送出去的段落：沒有指定時間範圍就整集切段；有的話只切那幾段，時間照整集算 */
export function chunksFor(samples: Float32Array, chunkSec: number, ranges?: TimeRange[] | null, sampleRate = TARGET_SAMPLE_RATE): AudioChunk[] {
  return ranges?.length ? rangeChunks(samples, ranges, chunkSec, sampleRate) : splitToChunks(samples, chunkSec, sampleRate);
}

/** 說話者數：結果裡出現幾個不同的說話者編號 */
export function speakerCount(r: ChunkResult): number {
  return new Set([...r.words, ...r.segments].map((w) => w.speaker).filter(Boolean)).size;
}

// ---------- 斷句成字幕 ----------

export type CueOptions = { maxChars: number; maxDuration: number; maxGap: number; stripPunct: boolean };

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const SENTENCE_END = /[。！？!?…]$|[^.]\.$/;
const SOFT_BREAK = /[，、；：,;:]$/;

export function isMostlyCjk(text: string): boolean {
  const letters = text.replace(/[\s\p{P}\d]/gu, "");
  if (!letters) return false;
  let cjk = 0;
  for (const ch of letters) if (CJK.test(ch)) cjk++;
  return cjk / [...letters].length > 0.3;
}

/** 日文：有一定比例的假名。日文漢字不能轉成繁體中文 */
export function isJapanese(text: string): boolean {
  const letters = text.replace(/[\s\p{P}\d]/gu, "");
  return (letters.match(/[\u3040-\u30ff]/g)?.length ?? 0) > [...letters].length * 0.1;
}
/** 韓文：看比例，中文裡夾一兩個韓文詞不算 */
const isKorean = (text: string) => (text.match(/[\uac00-\ud7af]/g)?.length ?? 0) > [...text.replace(/[\s\p{P}\d]/gu, "")].length * 0.3;
/** 可以簡轉繁的文字：日文、韓文不行；英文、馬來文裡夾的中文要轉，其他字不會動 */
export const canTraditional = (text: string) => !isJapanese(text) && !isKorean(text);
/** 大半是中文 */
export const isMostlyChinese = (text: string) => isMostlyCjk(text) && !isJapanese(text) && !isKorean(text);

export function defaultCueOptions(sampleText: string): CueOptions {
  return { maxChars: isMostlyCjk(sampleText) ? 16 : 42, maxDuration: 7, maxGap: 0.8, stripPunct: false };
}

function joinToken(a: string, b: string): string {
  if (!a) return b;
  if (/[A-Za-z0-9'’]$/.test(a) && /^[A-Za-z0-9]/.test(b)) return `${a} ${b}`;
  if (/[,.!?;:]$/.test(a) && /^[A-Za-z0-9]/.test(b)) return `${a} ${b}`;
  return a + b;
}

const visibleLength = (s: string) => [...s.replace(/\s+/g, " ").trim()].length;

export function cleanCueText(text: string, stripPunct: boolean): string {
  // 聲音標記（例如 (laughter)）不進字幕
  let t = stripSoundTags(text).replace(/\s+/g, " ").trim();
  if (stripPunct) t = t.replace(/[，。、；：！？]+/g, " ").replace(/\s+/g, " ").trim();
  return t;
}

export function buildCuesFromWords(words: Word[], opt: CueOptions): Cue[] {
  const cues: Cue[] = [];
  let cur: { text: string; start: number; end: number } | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) cues.push({ ...cur });
    cur = null;
  };
  for (const w of words) {
    const t = w.text.trim();
    if (!t) continue;
    if (cur) {
      const c: { text: string; start: number; end: number } = cur;
      const gap = w.start - c.end;
      const joined = joinToken(c.text, t);
      if (gap > opt.maxGap || w.end - c.start > opt.maxDuration || visibleLength(joined) > opt.maxChars) flush();
    }
    if (!cur) cur = { text: t, start: w.start, end: w.end };
    else {
      const c: { text: string; start: number; end: number } = cur;
      c.text = joinToken(c.text, t);
      c.end = Math.max(c.end, w.end);
    }
    const c2: { text: string } = cur;
    const len = visibleLength(c2.text);
    if ((SENTENCE_END.test(t) && len >= 2) || (SOFT_BREAK.test(t) && len >= opt.maxChars * 0.6)) flush();
  }
  flush();
  return fixTimes(cues.map((c) => ({ ...c, text: cleanCueText(c.text, opt.stripPunct) })).filter((c) => c.text));
}

export function cuesFromSegments(segments: Segment[], opt: CueOptions): Cue[] {
  return fixTimes(segments.map((s) => ({ start: s.start, end: s.end, text: cleanCueText(s.text, opt.stripPunct) })).filter((c) => c.text));
}

/** 確保每一句結束時間比開始晚，而且不和下一句重疊。 */
export function fixTimes(cues: Cue[]): Cue[] {
  const out = [...cues].sort((a, b) => a.start - b.start);
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    const c = out[i];
    let end = Math.max(c.end, c.start + 0.5);
    if (next) end = Math.min(end, next.start);
    if (end <= c.start) end = c.start + 0.01;
    out[i] = { ...c, end };
  }
  return out;
}

export function buildCues(result: ChunkResult, opt: CueOptions): Cue[] {
  return result.words.length ? buildCuesFromWords(result.words, opt) : cuesFromSegments(result.segments, opt);
}

export function cuesToSrt(cues: Cue[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${msToSrtTime(Math.round(c.start * 1000))} --> ${msToSrtTime(Math.round(c.end * 1000))}\n${rowsText(c)}\n`)
    .join("\n");
}

/**
 * ElevenLabs 的 keyterms：官方文件寫每個最多 50 個字元、最多 5 個字、不能有 < > { } [ ] \，最多 1,000 個。
 * 超過 100 個每次請求最少算 20 秒，這裡只送前 100 個（人名排最前面）。
 */
export function elevenKeyterms(terms: string[]): string[] {
  const out: string[] = [];
  for (const raw of terms) {
    const t = raw.replace(/[<>{}[\]\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 50);
    if (!t || t.split(" ").length > 5 || out.includes(t)) continue;
    out.push(t);
  }
  return out.slice(0, 100);
}

/**
 * Whisper 類的服務（Groq、OpenAI）沒有專有名詞欄位，但會參考提示詞裡的寫法：把名單接在提示詞後面。
 * Whisper 只看提示詞的最後 224 個 token，名單太長就截掉後面的（人名排最前面）。
 */
export function promptWithTerms(prompt: string, terms: string[], maxChars = 180): string {
  const list: string[] = [];
  let len = 0;
  for (const t of terms) {
    if (len + t.length + 1 > maxChars) break;
    list.push(t);
    len += t.length + 1;
  }
  if (!list.length) return prompt;
  return [prompt.trim(), list.join("、")].filter(Boolean).join(" ");
}

export function parseTerms(text: string): string[] {
  return [...new Set(text.split(/[\n,，、]+/).map((t) => t.trim()).filter(Boolean))].map((t) => t.slice(0, 50));
}
