// 針對性重聽：只把有疑問的句子那一小段聲音（前後多留幾秒上下文）切出來，
// 送給能直接聽音訊的 Gemini 重新逐字聽寫，回傳每句的新建議，交給 Opus 或使用者定案。
//
// 為什麼是 Gemini：Claude 的 Messages API 目前沒有音訊輸入（只收文字、圖片、PDF 等），
// Gemini 的 generateContent 可以直接把聲音放在請求裡（inlineData）。查證的網址寫在 web/docs/relisten.md。
import { AuthenticationError, DEFAULT_GEMINI_MODEL, QuotaExceededError, getClientOverrides } from "./llm";
import { TARGET_SAMPLE_RATE, encodeWav } from "./audio";
import { blobToBase64 } from "./transcribe";
import type { ReviewFlag, ReviewedCue } from "./review";
import { type Glossary, episodePairs, glossaryEntries } from "./glossary";
import { cleanForLang } from "./lang";
import type { PunctMode } from "./presets";

/** 重聽預設用的模型：Gemini 3.8 Flash（官方模型頁寫明可輸入音訊） */
export const DEFAULT_RELISTEN_MODEL = DEFAULT_GEMINI_MODEL;

/** Gemini 一次請求（含提示和聲音）最大 20 MB；base64 會變大三分之一，留一點空間給提示 */
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = Math.floor(((MAX_REQUEST_BYTES - 512 * 1024) * 3) / 4);

// ---------- 挑句 ----------

/** 挑這句的原因：unsure Opus 沒把握、fixed Opus 改過、disagree 兩家差很多、foreign 含馬來文或英文、name 含人名 */
export type RelistenReason = "unsure" | "fixed" | "disagree" | "foreign" | "name";

export type PickOptions = {
  /** 最多重聽幾句，預設 60 */
  maxCues?: number;
  /** 送出的聲音總秒數上限（含每段前後的上下文），預設 600 秒 */
  maxTotalSec?: number;
  /** 每段前後多留的秒數，用來估算總秒數，要和 relisten 的 padSec 一樣，預設 3 */
  padSec?: number;
  /** 兩句間隔不超過幾秒就合成同一段，預設 1.5 */
  mergeGapSec?: number;
  /** 一段最長幾秒（不含前後上下文），預設 30 */
  maxSegmentSec?: number;
  /** 兩家寫法的差異比例超過多少算「差很多」，0 到 1，預設 0.4 */
  disagreeRatio?: number;
  /** 每句第二家轉錄的寫法（例如 altTextForCues 的結果）；沒給就只看 review.alt */
  alts?: string[];
  /** 人名：中文、馬來文、常被聽錯的寫法都可以放（relistenNames 可以從名單產生） */
  names?: string[];
  /** 把某個條件設成 false 就不用它挑句 */
  reasons?: Partial<Record<RelistenReason, boolean>>;
  /** 比較兩家寫法前先轉換，例如第二家是簡體時先轉成繁體 */
  normalize?: (s: string) => string;
};

/** 一段要重聽的聲音：裡面有一句或幾句相鄰的字幕 */
export type RelistenSegment = {
  /** 字幕的位置（從 0 開始），依時間排好 */
  cues: number[];
  /** 這幾句的開始和結束（秒），還沒加上前後的上下文 */
  start: number;
  end: number;
  /** 和 cues 同樣順序，每句被挑中的原因 */
  reasons: RelistenReason[][];
};

const WEIGHT: Record<RelistenReason, number> = { unsure: 5, disagree: 3, name: 2, foreign: 2, fixed: 1 };
const LATIN = /[A-Za-z]{2,}/;

/** 拿掉空白和標點，英文轉小寫，方便比較 */
function bare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .trim();
}

/** 兩段文字差多少：0 一樣，1 完全不同（以字為單位的編輯距離） */
export function textDifference(a: string, b: string): number {
  const x = [...bare(a)];
  const y = [...bare(b)];
  if (!x.length && !y.length) return 0;
  if (!x.length || !y.length) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length] / Math.max(x.length, y.length);
}

/** 從專有名詞表的「主持人和固定來賓」和這集人名，整理出挑句用的人名清單 */
export function relistenNames(glossary: Glossary | null | undefined, episodeNamesRaw = ""): string[] {
  const out = new Set<string>();
  for (const e of glossary ? glossaryEntries(glossary) : []) {
    if (e.group !== "people") continue;
    [e.zh, e.ms, ...e.misheard].forEach((n) => n.trim() && out.add(n.trim()));
  }
  for (const [zh, ms] of episodePairs(episodeNamesRaw)) [zh, ms].forEach((n) => n.trim() && out.add(n.trim()));
  return [...out];
}

/** 一句字幕為什麼值得重聽；回傳空陣列表示不用 */
export function relistenReasons(cue: ReviewedCue, alt: string, o: PickOptions = {}): RelistenReason[] {
  const on = (r: RelistenReason) => o.reasons?.[r] !== false;
  const norm = o.normalize ?? ((s: string) => s);
  const out: RelistenReason[] = [];
  if (on("unsure") && cue.review?.status === "unsure") out.push("unsure");
  if (on("fixed") && cue.review?.status === "fixed") out.push("fixed");
  if (on("disagree")) {
    const a = norm(cue.text);
    const b = norm(alt);
    // 第二家完全沒聽到，只有這句夠長時才算（一兩個字的語氣詞常常漏掉）
    const missing = !bare(b) && [...bare(a)].length >= 3;
    if (missing || (bare(b) && textDifference(a, b) >= (o.disagreeRatio ?? 0.4))) out.push("disagree");
  }
  if (on("foreign") && (cue.lang === "ms" || LATIN.test(cue.text) || LATIN.test(alt))) out.push("foreign");
  if (on("name")) {
    const hay = `${cue.text}\n${alt}`.toLowerCase();
    if ((o.names ?? []).some((n) => [...n.trim()].length >= 2 && hay.includes(n.trim().toLowerCase()))) out.push("name");
  }
  return out;
}

/** 把挑中的句子依時間合成一段一段 */
function groupSegments(cues: ReviewedCue[], picked: { i: number; reasons: RelistenReason[] }[], o: PickOptions): RelistenSegment[] {
  const gap = o.mergeGapSec ?? 1.5;
  const maxLen = o.maxSegmentSec ?? 30;
  const sorted = [...picked].sort((a, b) => cues[a.i].start - cues[b.i].start || a.i - b.i);
  const out: RelistenSegment[] = [];
  for (const p of sorted) {
    const c = cues[p.i];
    const cur = out[out.length - 1];
    if (cur && c.start - cur.end <= gap && Math.max(cur.end, c.end) - cur.start <= maxLen) {
      cur.cues.push(p.i);
      cur.reasons.push(p.reasons);
      cur.end = Math.max(cur.end, c.end);
    } else {
      out.push({ cues: [p.i], start: c.start, end: c.end, reasons: [p.reasons] });
    }
  }
  return out;
}

/** 已經挑好的句子（位置）依時間合成一段一段，規則和 pickRelisten 一樣 */
export function groupLines(cues: ReviewedCue[], indexes: number[], o: Pick<PickOptions, "mergeGapSec" | "maxSegmentSec"> = {}): RelistenSegment[] {
  return groupSegments(cues, indexes.map((i) => ({ i, reasons: [] })), o);
}

/** 這些段落實際要送出的聲音秒數（每段前後各加 padSec） */
export function segmentsSeconds(segments: RelistenSegment[], padSec = 3): number {
  return segments.reduce((s, g) => s + (g.end - g.start) + 2 * padSec, 0);
}

/**
 * 從字幕挑出值得重聽的句子，相鄰的合成一段。
 * 先算每句的分數（Opus 沒把握 5、兩家差很多 3、含人名 2、含外語 2、Opus 改過 1），
 * 分數高的先挑，直到句數或總秒數用完；使用者已經處理過的句子不挑。
 */
export function pickRelisten(cues: ReviewedCue[], opts: PickOptions = {}): RelistenSegment[] {
  const maxCues = opts.maxCues ?? 60;
  const maxSec = opts.maxTotalSec ?? 600;
  const pad = opts.padSec ?? 3;
  const scored = cues
    .map((c, i) => {
      if (c.review?.resolved || !(c.end > c.start)) return null;
      const alt = opts.alts?.[i] ?? c.review?.alt ?? "";
      const reasons = relistenReasons(c, alt, opts);
      if (!reasons.length) return null;
      const diff = reasons.includes("disagree") ? textDifference(c.text, alt) : 0;
      return { i, reasons, score: reasons.reduce((s, r) => s + WEIGHT[r], 0) + diff };
    })
    .filter((x): x is { i: number; reasons: RelistenReason[]; score: number } => x !== null)
    .sort((a, b) => b.score - a.score || cues[a.i].start - cues[b.i].start);
  const picked: { i: number; reasons: RelistenReason[] }[] = [];
  for (const s of scored) {
    if (picked.length >= maxCues) break;
    const next = [...picked, s];
    if (segmentsSeconds(groupSegments(cues, next, opts), pad) > maxSec) continue;
    picked.push(s);
  }
  return groupSegments(cues, picked, opts);
}

// ---------- 切聲音 ----------

/**
 * 切出 start 到 end（秒）這一段，前後各多留 padSec 秒上下文，編成 16-bit WAV。
 * 回傳的 start、end 是實際切出來的範圍（碰到影片開頭或結尾會縮短）。
 */
export function cutSegment(samples: Float32Array, start: number, end: number, padSec = 3, sampleRate = TARGET_SAMPLE_RATE): { wav: Blob; start: number; end: number } {
  const total = samples.length / sampleRate;
  const s = Math.max(0, Math.min(total, Math.min(start, end) - Math.max(0, padSec)));
  const e = Math.max(s, Math.min(total, Math.max(start, end) + Math.max(0, padSec)));
  const a = Math.round(s * sampleRate);
  const b = Math.max(a, Math.round(e * sampleRate));
  return { wav: encodeWav(samples.subarray(a, b), sampleRate), start: a / sampleRate, end: b / sampleRate };
}

// ---------- 送給 Gemini ----------

export type RelistenLang = "zh" | "ms" | "en";

/** 一句重聽的結果 */
export type RelistenLine = {
  /** 字幕的位置（從 0 開始） */
  cue: number;
  /** 聽到的原話 */
  heard: string;
  lang: RelistenLang;
  confident: boolean;
  /** 聽不清楚、被蓋過，或在聲音裡找不到這句 */
  unclear: boolean;
  /** 外語時的中文意思；華語時是空字串 */
  meaning: string;
};

export type RelistenErrorKind = "auth" | "quota" | "refused" | "format" | "network" | "too_large" | "other";

export class RelistenError extends Error {
  kind: RelistenErrorKind;
  constructor(kind: RelistenErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export type RelistenFailure = { segment: number; cues: number[]; kind: RelistenErrorKind; message: string };

export type RelistenContext = {
  /** 不是特定節目：不說這是馬來西亞節目，也不指定繁簡 */
  general?: boolean;
  /** 全部字幕（挑句時用的同一份） */
  cues: ReviewedCue[];
  /** 整支影片的聲音：16kHz 單聲道（decodeToMono16k 的結果） */
  samples: Float32Array;
  sampleRate?: number;
  /** 每句第二家轉錄的寫法；沒給就用 review.alt */
  alts?: string[];
  /** 每句第三家轉錄的寫法；空的不寫進題目 */
  thirds?: string[];
  /** 專有名詞表 */
  glossary?: Glossary | null;
  /** 這集人名，格式和畫面上一樣：「中文名|馬來文名」，用逗號、頓號或換行分隔 */
  episodeNames?: string;
  /** 另外要保留的寫法 */
  terms?: string[];
  /** 節目背景的補充說明 */
  background?: string;
};

/** 哪一家的模型來聽：Gemini Flash，或 OpenAI 的 GPT-6.3 Astra（Responses API，直接收聲音） */
export type RelistenProvider = "gemini" | "openai";

export type RelistenOptions = {
  /** 預設 gemini */
  provider?: RelistenProvider;
  /** 不要中文意思那一欄（只拿來比對聽到什麼時用，輸出少三成） */
  brief?: boolean;
  model?: string;
  /** 每段前後多留的秒數，預設 3 */
  padSec?: number;
  /** 同時送幾段，預設 3 */
  concurrency?: number;
  /** Gemini 的思考程度，預設 low（聽寫不需要想太久，也比較省） */
  thinkingLevel?: "low" | "medium" | "high";
  /** 額度或伺服器暫時出錯時重試幾次，預設 1 */
  retries?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** 一段最多等幾毫秒，超過就斷掉重試，預設 90 秒 */
  timeoutMs?: number;
  /** 測試用：重試前的等待 */
  sleep?: (ms: number) => Promise<void>;
};

export type RelistenOutcome = {
  results: RelistenLine[];
  failures: RelistenFailure[];
  /** 實際送出的聲音秒數 */
  audioSec: number;
  /** Gemini 回報的 token 用量（輸出含思考） */
  usage: { input: number; output: number };
  /** 依實際用量算的費用；價格沒查到時是 null */
  costUsd: number | null;
};

const DEFAULT_BACKGROUND = "這是馬來西亞的華語節目，主持人和來賓以華語為主，常夾雜馬來文和英文，偶爾有福建話、廣東話的用語。";

/** 給 Gemini 的規則和名單 */
export function relistenSystemPrompt(ctx: Pick<RelistenContext, "glossary" | "episodeNames" | "terms" | "background" | "general">, brief = false): string {
  const entries = ctx.glossary ? glossaryEntries(ctx.glossary) : [];
  const fmt = (zh: string, ms: string) => (ms && ms !== zh ? `${zh}｜${ms}` : zh);
  const people = [...entries.filter((e) => e.group === "people").map((e) => fmt(e.zh, e.ms)), ...episodePairs(ctx.episodeNames ?? "").map(([zh, ms]) => fmt(zh, ms))];
  const others = [...entries.filter((e) => e.group !== "people").map((e) => fmt(e.zh, e.ms)), ...(ctx.terms ?? [])];
  const misheard = entries.flatMap((e) => e.misheard.map((m) => `${m} → ${e.zh}`));
  const lines = [
    "你是字幕聽寫員，負責把一小段聲音裡指定的幾句話重新逐字聽寫。",
    `節目背景：${ctx.general ? "以聽到的語言為準。" : DEFAULT_BACKGROUND}${ctx.background ? ctx.background.trim() : ""}`,
    "",
    "規則：",
    "1. 只依照聲音寫出實際聽到的話，逐字照講，不要潤飾、不要改成書面語、不要補上沒講的字；語氣詞照實際講的寫。",
    ctx.general ? "2. 講什麼語言就寫什麼語言，不要翻譯，也不要音譯。" : "2. 華語寫成繁體中文，保留馬來西亞華語的說法。馬來文和英文照原話用拉丁字母寫，不要翻成中文，也不要音譯成中文字。",
    "3. 人名、品牌和專有名詞照下面名單的寫法。名單有「中文｜馬來文」兩種寫法時，講華語的句子用中文寫法，講馬來文的句子用馬來文寫法。",
    "4. 題目給的「目前的寫法」是幾家轉錄服務聽到的，可能是錯的，只能當參考，一切以聲音為準。",
    "5. 上下文的句子只用來理解意思和對齊時間，不要寫進答案；聲音前後多留的幾秒也不要寫進答案。",
    "6. 聽不清楚、被音樂或笑聲蓋過，或在聲音裡找不到這句時，unclear 設為 true，heard 只寫有把握的部分（可以是空字串），不要用猜的補完。",
    `7. 每個要聽寫的編號回傳一筆：id（編號）、heard（聽到的原話）、lang（這句主要講的語言：zh 華語、ms 馬來文、en 英文）、confident（有沒有把握）、unclear（聽不清楚）${brief ? "" : "、meaning（heard 是馬來文或英文時寫中文意思，華語時寫空字串）"}。`,
    "只回傳 JSON。",
  ];
  if (people.length) lines.push("", `人名（中文｜馬來文）：${[...new Set(people)].join("、")}`);
  if (others.length) lines.push("", `其他專有名詞：${[...new Set(others)].join("、")}`);
  if (misheard.length) lines.push("", `常被聽錯的寫法（聽錯 → 正確）：${misheard.join("、")}`);
  return lines.join("\n");
}

/** 秒數寫成 分:秒.十分之一秒；超過一小時加上小時；負的（在這段聲音之前）前面加減號 */
export function clock(sec: number): string {
  const t = Math.round(Math.abs(sec) * 10) / 10;
  if (sec < 0 && t > 0) return `-${clock(t)}`;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}

/** 一段的題目：聲音的位置、要聽寫的句子（兩家寫法）、前後兩句和中間不用聽寫的句子 */
export function relistenUserPrompt(seg: RelistenSegment, clip: { start: number; end: number }, ctx: Pick<RelistenContext, "cues" | "alts" | "thirds">): string {
  const { cues } = ctx;
  const alt = (i: number) => ctx.alts?.[i] ?? cues[i].review?.alt ?? "";
  const original = (i: number) => cues[i].review?.original;
  const rel = (i: number) => `${clock(cues[i].start - clip.start)}–${clock(cues[i].end - clip.start)}`;
  const targets = new Set(seg.cues);
  const first = Math.min(...seg.cues);
  const last = Math.max(...seg.cues);
  const out = [`這段聲音是影片的 ${clock(clip.start)} 到 ${clock(clip.end)}，長 ${(clip.end - clip.start).toFixed(1)} 秒。下面的時間都是從這段聲音的開頭算起。`, "", "要重新聽寫的句子："];
  for (const i of seg.cues) {
    out.push(`[${i + 1}] 約在 ${rel(i)}`);
    out.push(`  目前的寫法：${cues[i].text || "（空白）"}`);
    const o = original(i);
    if (o && o !== cues[i].text) out.push(`  主轉錄原本：${o}`);
    out.push(`  第二家轉錄：${alt(i) || "（沒有）"}`);
    if (ctx.thirds?.[i]?.trim()) out.push(`  第三家轉錄：${ctx.thirds[i].trim()}`);
  }
  const ctxLine = (i: number) => `  ${i + 1}. ${clock(cues[i].start - clip.start)} ${cues[i].text}`;
  const before = [first - 2, first - 1].filter((i) => i >= 0);
  const middle = Array.from({ length: last - first + 1 }, (_, k) => first + k).filter((i) => !targets.has(i));
  const after = [last + 1, last + 2].filter((i) => i < cues.length);
  if (before.length || middle.length || after.length) {
    out.push("", "上下文（不用聽寫，時間是負的表示在這段聲音之前）：");
    if (before.length) out.push("前兩句：", ...before.map(ctxLine));
    if (middle.length) out.push("中間的句子：", ...middle.map(ctxLine));
    if (after.length) out.push("後兩句：", ...after.map(ctxLine));
  }
  out.push("", `請回傳 ${seg.cues.map((i) => i + 1).join("、")} 這幾個編號的結果。`);
  return out.join("\n");
}

export const RELISTEN_SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer", description: "句子的編號" },
          heard: { type: "string", description: "實際聽到的原話" },
          lang: { type: "string", enum: ["zh", "ms", "en"] },
          confident: { type: "boolean" },
          unclear: { type: "boolean" },
          meaning: { type: "string", description: "外語句子的中文意思；華語句子寫空字串" },
        },
        required: ["id", "heard", "lang", "confident", "unclear", "meaning"],
      },
    },
  },
  required: ["lines"],
} as const;

/** 不要中文意思的版本 */
const BRIEF_SCHEMA = (() => {
  const item = RELISTEN_SCHEMA.properties.lines.items;
  const { meaning: _m, ...properties } = item.properties;
  return { ...RELISTEN_SCHEMA, properties: { lines: { type: "array", items: { ...item, properties, required: item.required.filter((k) => k !== "meaning") } } } };
})();
type RelistenSchema = typeof RELISTEN_SCHEMA | typeof BRIEF_SCHEMA;

/** 讀 Gemini 的回覆：容許外面包了 ```json，或直接回傳陣列；只收這段要聽寫的編號 */
export function parseRelisten(raw: string, wanted: number[]): RelistenLine[] {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RelistenError("format", "回傳的不是 JSON，這段沒有結果。");
  }
  const list = Array.isArray(data) ? data : (data as { lines?: unknown })?.lines;
  if (!Array.isArray(list)) throw new RelistenError("format", "回傳的格式不對（找不到 lines），這段沒有結果。");
  const want = new Set(wanted);
  const seen = new Set<number>();
  const out: RelistenLine[] = [];
  for (const item of list) {
    const x = (item ?? {}) as Record<string, unknown>;
    const id = typeof x.id === "number" ? x.id : parseInt(String(x.id ?? ""), 10);
    const cue = id - 1;
    if (!Number.isInteger(id) || !want.has(cue) || seen.has(cue)) continue;
    seen.add(cue);
    const lang = x.lang === "ms" || x.lang === "en" ? x.lang : "zh";
    const heard = typeof x.heard === "string" ? x.heard.replace(/\s+/g, " ").trim() : "";
    const unclear = x.unclear === true || !heard;
    out.push({ cue, heard, lang, confident: x.confident === true && !unclear, unclear, meaning: lang === "zh" || typeof x.meaning !== "string" ? "" : x.meaning.trim() });
  }
  if (!out.length && list.length) throw new RelistenError("format", "回傳的編號對不上要聽寫的句子，這段沒有結果。");
  return out;
}

type GeminiResponse = {
  error?: { message?: string; status?: string };
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
};

const REFUSAL_REASONS = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY", "LANGUAGE"]);

/** 送一段聲音給 Gemini，回傳文字和用量；錯誤一律換成 RelistenError */
async function callGemini(
  apiKey: string,
  model: string,
  system: string,
  user: string,
  audioB64: string,
  thinkingLevel: string,
  signal?: AbortSignal,
  timeoutMs = 90_000,
  provider: RelistenProvider = "gemini",
  schema: RelistenSchema = RELISTEN_SCHEMA,
): Promise<{ text: string; input: number; output: number }> {
  // Gemini 偶爾收了請求卻一直不回；超過時間就自己斷掉，當成連線問題重試，不要整集卡住
  const ctrl = new AbortController();
  let late = false;
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => ((late = true), ctrl.abort()), timeoutMs);
  try {
    return await (provider === "openai" ? callOpenAiOnce : callGeminiOnce)(apiKey, model, system, user, audioB64, thinkingLevel, ctrl.signal, schema);
  } catch (e) {
    if (late && !signal?.aborted) throw new RelistenError("network", `${provider === "openai" ? "OpenAI" : "Gemini"} 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應，這段沒有結果。`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function callGeminiOnce(
  apiKey: string,
  model: string,
  system: string,
  user: string,
  audioB64: string,
  thinkingLevel: string,
  signal: AbortSignal,
  shape: RelistenSchema,
): Promise<{ text: string; input: number; output: number }> {
  const o = getClientOverrides();
  const base = o.baseURL ?? "https://generativelanguage.googleapis.com";
  const f = o.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: "audio/wav", data: audioB64 } }, { text: user }] }],
        generationConfig: {
          responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: shape } },
          thinkingConfig: { thinkingLevel },
        },
      }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted || (e as { name?: string })?.name === "AbortError") throw e;
    throw new RelistenError("network", "連不到 Gemini，請確認網路連線，或稍後再試。");
  }
  const data = (await res.json().catch(() => ({}))) as GeminiResponse;
  if (!res.ok) {
    const msg = data.error?.message ?? `HTTP ${res.status}`;
    if ((res.status === 400 && /api key/i.test(msg)) || res.status === 401 || res.status === 403) {
      throw new RelistenError("auth", "Gemini 的 API key 無效，請檢查 key 是否正確。");
    }
    if (res.status === 429) throw new RelistenError("quota", `Gemini 的額度用完，或短時間內送太多次。請稍後再試，或到 Google AI Studio 確認額度和帳單。（${(msg.match(/Quota exceeded[\s\S]*/i)?.[0] ?? msg).replace(/\s+/g, " ").slice(0, 400)}）`);
    if (res.status === 413) throw new RelistenError("too_large", "這段聲音太大，超過 Gemini 單次 20 MB 的上限。");
    if (res.status >= 500) throw new RelistenError("other", `Gemini 暫時出錯（${res.status}），請稍後再試。`);
    throw new RelistenError("other", `Gemini：${msg}`.slice(0, 200));
  }
  if (data.promptFeedback?.blockReason) throw new RelistenError("refused", `Gemini 拒絕處理這段聲音（${data.promptFeedback.blockReason}），這幾句維持原本的寫法。`);
  const c = data.candidates?.[0];
  if (c?.finishReason && REFUSAL_REASONS.has(c.finishReason)) throw new RelistenError("refused", `Gemini 拒絕處理這段聲音（${c.finishReason}），這幾句維持原本的寫法。`);
  const text = (c?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? "")
    .join("");
  if (!text.trim()) throw new RelistenError("format", `Gemini 沒有回傳內容${c?.finishReason ? `（${c.finishReason}）` : ""}，這段沒有結果。`);
  const u = data.usageMetadata ?? {};
  return { text, input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
}

/**
 * 送一段聲音給 OpenAI 的 Responses API（GPT-6.3 Astra 是目前唯一能在這裡聽聲音的模型，
 * https://developers.openai.com/api/docs/guides/audio-understanding ）。不留在 OpenAI 的伺服器上（store: false）。
 */
async function callOpenAiOnce(
  apiKey: string,
  model: string,
  system: string,
  user: string,
  audioB64: string,
  effort: string,
  signal: AbortSignal,
  shape: RelistenSchema,
): Promise<{ text: string; input: number; output: number }> {
  const f = getClientOverrides().fetch ?? fetch;
  const item = shape.properties.lines.items;
  const schema = { ...shape, additionalProperties: false, properties: { lines: { type: "array", items: { ...item, additionalProperties: false } } } };
  let res: Response;
  try {
    res = await f("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        store: false,
        reasoning: { effort },
        // 每段聲音都不一樣，不用快取；沒指定的話 OpenAI 會把整份輸入寫進快取、收 1.25 倍
        prompt_cache_options: { mode: "explicit" },
        instructions: system,
        input: [{ role: "user", content: [{ type: "input_audio", audio_url: `data:audio/wav;base64,${audioB64}` }, { type: "input_text", text: user }] }],
        text: { format: { type: "json_schema", name: "relisten", strict: true, schema } },
      }),
      signal,
    });
  } catch (e) {
    if (signal.aborted || (e as { name?: string })?.name === "AbortError") throw e;
    throw new RelistenError("network", "連不到 OpenAI，請確認網路連線，或稍後再試。");
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string } | null;
    output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
    incomplete_details?: { reason?: string } | null;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  if (!res.ok) {
    const msg = data.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new RelistenError("auth", "OpenAI 的 API key 無效或沒有權限，請檢查 key。");
    if (res.status === 429) throw new RelistenError("quota", `OpenAI 的額度用完，或短時間內送太多次。（${msg.slice(0, 200)}）`);
    if (res.status >= 500) throw new RelistenError("other", `OpenAI 暫時出錯（${res.status}），請稍後再試。`);
    throw new RelistenError("other", `OpenAI：${msg}`.slice(0, 300));
  }
  const parts = (data.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  if (parts.some((p) => p.type === "refusal")) throw new RelistenError("refused", "OpenAI 拒絕處理這段聲音，這幾句維持原本的寫法。");
  const text = parts.map((p) => (p.type === "output_text" ? (p.text ?? "") : "")).join("");
  if (!text.trim()) throw new RelistenError("format", `OpenAI 沒有回傳內容${data.incomplete_details?.reason ? `（${data.incomplete_details.reason}）` : ""}，這段沒有結果。`);
  return { text, input: data.usage?.input_tokens ?? 0, output: data.usage?.output_tokens ?? 0 };
}

/** 把其他地方丟出的錯誤（例如 llm.ts 的錯誤類別）也換成看得懂的說法 */
function asRelistenError(e: unknown): RelistenError {
  if (e instanceof RelistenError) return e;
  if (e instanceof AuthenticationError) return new RelistenError("auth", "Gemini 的 API key 無效，請檢查 key 是否正確。");
  if (e instanceof QuotaExceededError) return new RelistenError("quota", "Gemini 的額度用完，或短時間內送太多次。");
  return new RelistenError("other", String((e as { message?: string })?.message ?? e).slice(0, 200));
}

/**
 * 一段一段（小併發）送給 Gemini 重新聽寫。
 * 一段失敗不影響其他段，失敗的段放在 failures；key 無效時剩下的段不再送（每段都會一樣失敗）。
 * 使用者按停止（signal）時直接丟出 AbortError。
 */
export async function relisten(apiKey: string, segments: RelistenSegment[], ctx: RelistenContext, opts: RelistenOptions = {}): Promise<RelistenOutcome> {
  const model = opts.model ?? DEFAULT_RELISTEN_MODEL;
  const pad = opts.padSec ?? 3;
  const rate = ctx.sampleRate ?? TARGET_SAMPLE_RATE;
  const retries = opts.retries ?? 1;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const system = relistenSystemPrompt(ctx, opts.brief);
  const results: RelistenLine[] = [];
  const failures: RelistenFailure[] = [];
  const usage = { input: 0, output: 0 };
  let audioSec = 0;
  let stopAll: RelistenError | null = null;
  let next = 0;
  let done = 0;
  opts.onProgress?.(0, segments.length);

  async function runOne(k: number) {
    const seg = segments[k];
    const fail = (e: RelistenError) => failures.push({ segment: k, cues: [...seg.cues], kind: e.kind, message: e.message });
    if (stopAll) return fail(stopAll);
    try {
      const clip = cutSegment(ctx.samples, seg.start, seg.end, pad, rate);
      if (clip.wav.size > MAX_AUDIO_BYTES) throw new RelistenError("too_large", "這段聲音太長，超過 Gemini 單次 20 MB 的上限，請把每段的最長秒數調小。");
      const b64 = await blobToBase64(clip.wav);
      const user = relistenUserPrompt(seg, clip, ctx);
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await callGemini(apiKey, model, system, user, b64, opts.thinkingLevel ?? "low", opts.signal, opts.timeoutMs, opts.provider, opts.brief ? BRIEF_SCHEMA : RELISTEN_SCHEMA);
          usage.input += r.input;
          usage.output += r.output;
          audioSec += clip.end - clip.start;
          results.push(...parseRelisten(r.text, seg.cues));
          return;
        } catch (e) {
          const err = e instanceof RelistenError ? e : null;
          const temporary = err && (err.kind === "quota" || /暫時出錯/.test(err.message) || err.kind === "network");
          if (!temporary || attempt >= retries || opts.signal?.aborted) throw e;
          await sleep(2000 * (attempt + 1));
        }
      }
    } catch (e) {
      if (opts.signal?.aborted || (e as { name?: string })?.name === "AbortError") throw e;
      const err = asRelistenError(e);
      if (err.kind === "auth") stopAll = err;
      fail(err);
    }
  }

  async function worker() {
    while (next < segments.length) {
      const k = next++;
      await runOne(k);
      opts.onProgress?.(++done, segments.length);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, segments.length)) }, worker));
  results.sort((a, b) => a.cue - b.cue);
  failures.sort((a, b) => a.segment - b.segment);
  return { results, failures, audioSec, usage, costUsd: priceFor(model) ? tokensCost(model, usage.input + (opts.provider === "openai" ? audioSec * OPENAI_AUDIO_EXTRA_PER_SEC : 0), usage.output) : null };
}

// ---------- 套用結果 ----------

/** 重聽的紀錄，放在每句字幕上 */
export type RelistenNote = RelistenLine & {
  /** 聽到的和目前的寫法一樣（不算空白和標點） */
  same: boolean;
};

export type RelistenedCue = ReviewedCue & { relisten?: RelistenNote };

/**
 * 把重聽結果放到字幕上，不直接改字：
 * - 聽到的和目前一樣：只記下 relisten（same 為 true），原本的標記不動。
 * - 聽到的不一樣：標成要確認（review.status = unsure），建議是聽到的原話，說明寫「重聽後聽到：…」，字幕本身不改。
 * - 聽不清楚：標成要確認，建議維持目前的寫法，說明寫「重聽後還是聽不清楚」。
 * 使用者已經處理過（review.resolved）的句子只記下 relisten，不改標記。
 */
export function applyRelisten(cues: ReviewedCue[], results: RelistenLine[], opts: { punct?: PunctMode; alts?: string[] } = {}): RelistenedCue[] {
  const out: RelistenedCue[] = cues.map((c) => ({ ...c }));
  for (const r of results) {
    const c = out[r.cue];
    if (!c) continue;
    const spoken = r.lang === "zh" ? "zh" : "ms";
    const heard = opts.punct ? cleanForLang(r.heard, opts.punct, spoken) : r.heard;
    const same = !r.unclear && bare(heard) === bare(c.text);
    c.relisten = { ...r, heard, same };
    if (same || c.review?.resolved) continue;
    const meaning = r.meaning ? `（${r.meaning}）` : "";
    const reason = r.unclear ? `重聽後還是聽不清楚${heard ? `，只聽到「${heard}」` : ""}` : `重聽後聽到：${heard}${meaning}${r.confident ? "" : "，沒有把握"}`;
    const review: ReviewFlag = {
      status: "unsure",
      suggestion: r.unclear ? c.text : heard,
      original: c.review?.original ?? c.text,
      alt: c.review?.alt ?? opts.alts?.[r.cue] ?? "",
      reason: reason.slice(0, 80),
    };
    c.review = review;
  }
  return out;
}

// ---------- 費用 ----------

/**
 * 會聽音訊的模型價格（美元／每百萬 token），2026-12-20 查 Google 官方定價頁。
 * Gemini 3.8 Flash 的輸入（文字、圖片、影片、音訊同一個價）優惠價到 2026-12-31，之後是 $1.50／$7.50。
 * 其他模型的音訊價格沒有在官方頁確認，不放，畫面寫「價格未公布」。
 */
const AUDIO_PRICES: Record<string, { until?: string; in: number; out: number }[]> = {
  "gemini-3.8-flash": [
    { until: "2026-12-31", in: 0.75, out: 3.75 },
    { in: 1.5, out: 7.5 },
  ],
  // 2026-12-21 查 OpenAI 官方定價頁
  "gpt-6.3-astra": [{ in: 8, out: 40 }],
};

/** OpenAI 的聲音每秒約 10 個 token，但計價加倍（官方寫每分鐘算 1,200 個）；用量只回報沒加倍的數字，另外補上 */
const OPENAI_AUDIO_EXTRA_PER_SEC = 10;

/** Gemini 把每秒聲音算成 32 個 token（官方「音訊理解」文件） */
export const AUDIO_TOKENS_PER_SEC = 32;

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function priceFor(model: string, at = new Date()): { in: number; out: number } | null {
  const list = AUDIO_PRICES[model];
  if (!list) return null;
  const day = ymd(at);
  return list.find((p) => !p.until || day <= p.until) ?? null;
}

function tokensCost(model: string, input: number, output: number, at = new Date()): number | null {
  const p = priceFor(model, at);
  return p ? (input * p.in + output * p.out) / 1e6 : null;
}

/**
 * 估算重聽的費用（美元）。seconds 是送出的聲音總秒數（含前後上下文，可以用 segmentsSeconds 算），lines 是句數。
 * 估法：聲音每秒 32 token；每段的提示和名單約 700 token 加上名單字數；每句的題目和上下文約 150 token；
 * 每句回答約 70 token，每段思考（low）約 500 token。價格查不到時回傳 null。
 */
export function relistenCost(seconds: number, lines: number, opts: { model?: string; segments?: number; glossaryChars?: number; at?: Date; /** 不要中文意思那一欄（PipelineListener 用） */ brief?: boolean } = {}): number | null {
  const model = opts.model ?? DEFAULT_RELISTEN_MODEL;
  const segments = opts.segments ?? lines;
  const perSegment = 700 + (opts.glossaryChars ?? 300) * 1.3;
  // OpenAI 官方寫一分鐘聲音算 1,200 個輸入 token
  const audioTokens = model.startsWith("gpt-") ? 20 : AUDIO_TOKENS_PER_SEC;
  const input = seconds * audioTokens + segments * perSegment + lines * 150;
  const output = lines * (opts.brief ? 45 : 70) + segments * 500;
  return tokensCost(model, input, output, opts.at);
}
