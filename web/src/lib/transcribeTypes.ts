// 影音轉字幕共用的型別定義（從 transcribe.ts 拆出來，讓 transcribe.ts 維持在行數上限內）
import type { Provider as KeyId } from "./keys";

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
  /** 沒有 key，這台電腦自己聽的（localEar.ts）：聽不懂的、沒聽成的是哪幾段（秒） */
  here?: { odd: { from: number; to: number }[]; most: boolean; missed: { from: number; to: number }[] };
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
