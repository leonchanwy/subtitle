// Claude Opus 一次做完斷句和校對；有第二家轉錄時當參考，標出改過和不確定的句子。
import { alignTranscript } from "./exactsub";
import { anthropicClient } from "./llm";
import type { Cue, Word } from "./transcribe";
import { type Preset, cleanText, joinWords, parseSrtTime, toAlignRaw, wordsFromSegments } from "./presets";

export const REVIEW_MODEL = "claude-opus-5-5";

export type ReviewFlag = {
  status: "fixed" | "unsure";
  /** Claude 建議的文字 */
  suggestion: string;
  /** 主字幕原本的文字 */
  original: string;
  /** 第二家服務在同一段時間聽到的文字 */
  alt: string;
  reason: string;
  /** 使用者處理過了：accepted 用建議，kept 保留原文 */
  resolved?: "accepted" | "kept";
};

export type ReviewedCue = Cue & { review?: ReviewFlag };

/** 把第二家的逐字結果，依時間放到每一句字幕底下 */
export function altTextForCues(cues: Cue[], alt: { words: Word[]; segments: { text: string; start: number; end: number }[] }): string[] {
  const words = alt.words.length ? alt.words : wordsFromSegments(alt.segments);
  const out = cues.map(() => "");
  let j = 0;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    // 下一句的開始當作這一句的範圍上限，句和句之間的字算給前一句
    const until = i + 1 < cues.length ? cues[i + 1].start : Infinity;
    while (j < words.length && (words[j].start + words[j].end) / 2 < c.start) j++;
    let text = "";
    let k = j;
    while (k < words.length && (words[k].start + words[k].end) / 2 < until) {
      text = joinWords(text, words[k].text.trim());
      k++;
    }
    out[i] = text.trim();
    j = k;
  }
  return out;
}


type Transcript = { words: Word[]; segments: { text: string; start: number; end: number }[]; text: string };

/** 一段送給 Claude 的文字：主字幕 a 和這段時間第二家聽到的 b */
export type OpusChunk = { a: string; b: string; start: number; end: number };

const CHUNK_CHARS = 450;
const CHUNK_MAX = 650;

/** 把逐字結果切成幾段，盡量在停頓或句尾切開 */
export function chunkTranscript(main: Transcript, alt: Transcript | null): OpusChunk[] {
  const words = main.words.length ? main.words : wordsFromSegments(main.segments);
  const altWords = alt ? (alt.words.length ? alt.words : wordsFromSegments(alt.segments)) : [];
  const out: OpusChunk[] = [];
  let cur: Word[] = [];
  let len = 0;
  const flush = () => {
    if (!cur.length) return;
    const start = cur[0].start;
    const end = cur[cur.length - 1].end;
    out.push({ a: cur.reduce((t, w) => joinWords(t, w.text.trim()), "").trim(), b: "", start, end });
    cur = [];
    len = 0;
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push(w);
    len += [...w.text.trim()].length;
    const next = words[i + 1];
    const gap = next ? next.start - w.end : 0;
    const sentenceEnd = /[。！？!?.]$/.test(w.text.trim());
    if (len >= CHUNK_MAX || (len >= CHUNK_CHARS && (gap >= 0.5 || sentenceEnd))) flush();
  }
  flush();
  if (altWords.length) {
    // 每個字依中間時間分到某一段；段和段之間的字給前一段
    let j = 0;
    for (let i = 0; i < out.length; i++) {
      const until = i + 1 < out.length ? out[i + 1].start : Infinity;
      let text = "";
      while (j < altWords.length && (altWords[j].start + altWords[j].end) / 2 < until) {
        text = joinWords(text, altWords[j].text.trim());
        j++;
      }
      out[i].b = text.trim();
    }
  }
  return out;
}

export function opusSystemPrompt(p: Preset, maxChars: number, hasAlt: boolean, extra = ""): string {
  const style = p.aiRules.map((r) => r.replace(/最多 \d+ 個字|不超過 \d+ 個(中文)?字/, (m) => m.replace(/\d+/, String(maxChars))));
  const lines = [
    "你是影片字幕的編輯和校對員。輸入是一段語音辨識的逐字稿 a" + (hasAlt ? "，以及另一家語音辨識服務在同一段時間聽到的內容 b（只當參考，時間不一定完全對齊）" : "") + "。",
    "請一次做完兩件事：把 a 斷成一行一行的字幕，並校對每一行。",
    "斷句風格：",
    ...style.map((r, i) => `${i + 1}. ${r}`),
    "校對規則：",
    "1. 改正聽錯的字、錯的人名或專有名詞、漏字或多字；輸出繁體中文。" + (hasAlt ? "a 和 b 說法不同時，依上下文判斷哪個對。" : ""),
    "2. 不要改寫語氣、不要把口語改成書面語，也不要加減語氣詞。",
    "3. 每一行輸出 orig 和 text：orig 是這一行在 a 裡的原文，一字不差照抄（包括繁簡體和錯字），所有行的 orig 依序接起來要等於 a（空格和標點可以不同）；text 是校對後、照斷句風格整理好的字幕。",
    "4. status：text 和 orig 只差標點或空格就填 ok；有把握的改字填 fixed；" + (hasAlt ? "兩份說法不同、你也無法判斷，或者" : "") + "聽起來怪但你不確定，填 unsure，text 填你覺得最可能的寫法。",
    "5. reason 用繁體中文，十五個字以內，說明為什麼改或為什麼不確定；ok 的行留空字串。",
    "6. 不要漏掉 a 的任何部分，也不要加入 a 沒有的句子。",
  ];
  if (extra.trim()) lines.push(`額外指令：${extra.trim()}`);
  return lines.join("\n");
}

const SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          orig: { type: "string" },
          text: { type: "string" },
          status: { type: "string", enum: ["ok", "fixed", "unsure"] },
          reason: { type: "string" },
        },
        required: ["orig", "text", "status", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["lines"],
  additionalProperties: false,
} as const;

export type OpusLine = { orig: string; text: string; status: "ok" | "fixed" | "unsure"; reason: string };

export function parseOpusLines(raw: string): OpusLine[] {
  try {
    const j = JSON.parse(raw) as { lines?: unknown };
    if (!Array.isArray(j.lines)) return [];
    return j.lines.filter(
      (x): x is OpusLine =>
        !!x && typeof x === "object" && typeof (x as OpusLine).orig === "string" && typeof (x as OpusLine).text === "string" && ["ok", "fixed", "unsure"].includes((x as OpusLine).status),
    );
  } catch {
    return [];
  }
}

export class OpusError extends Error {}

export type OpusResult = { cues: ReviewedCue[]; matchRate: number };

const hasText = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * 請 Claude Opus 斷句加校對，再用 orig 對回每個字的時間。
 * fixed 直接套用（原文留著可以還原）；unsure 保留原文，等使用者決定。
 */
export async function opusSegment(
  main: Transcript,
  alt: Transcript | null,
  opts: { apiKey: string; preset: Preset; maxChars: number; extraPrompt?: string; signal?: AbortSignal; onProgress?: (done: number, total: number) => void; concurrency?: number },
): Promise<OpusResult> {
  const client = anthropicClient(opts.apiKey);
  const chunks = chunkTranscript(main, alt);
  const system = opusSystemPrompt(opts.preset, opts.maxChars, !!alt, opts.extraPrompt);
  const results: OpusLine[][] = new Array(chunks.length);
  let done = 0;
  opts.onProgress?.(0, chunks.length);
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const i = next++;
      const c = chunks[i];
      const res = await client.beta.messages.create(
        {
          model: REVIEW_MODEL,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
          system,
          messages: [{ role: "user", content: JSON.stringify(alt ? { a: c.a, b: c.b } : { a: c.a }) }],
        },
        { signal: opts.signal },
      );
      if (res.stop_reason === "refusal") throw new OpusError("Claude 拒絕處理其中一段字幕，沒有完成。");
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const lines = parseOpusLines(text).filter((l) => hasText(l.orig) || hasText(l.text));
      if (!lines.length) throw new OpusError("Claude 回傳的格式看不懂，請再試一次。");
      results[i] = lines;
      opts.onProgress?.(++done, chunks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, chunks.length) }, worker));

  const all = results.flat().map((l) => ({ ...l, orig: hasText(l.orig) ? l.orig : l.text }));
  const aligned = alignTranscript(toAlignRaw(main), all.map((l) => l.orig.replace(/\n/g, " ")).join("\n"));
  const punct = opts.preset.punct;
  const cues: ReviewedCue[] = aligned.srt.map((item, i) => {
    const l = all[i];
    const base = { start: parseSrtTime(item.start), end: parseSrtTime(item.end) };
    if (!l) return { ...base, text: cleanText(item.text, punct) };
    const original = cleanText(l.orig, punct);
    const suggestion = cleanText(l.text, punct) || original;
    if (l.status === "ok" || suggestion === original) return { ...base, text: l.status === "ok" ? suggestion : original };
    const review: ReviewFlag = { status: l.status, suggestion, original, alt: "", reason: l.reason.trim().slice(0, 40) };
    return { ...base, text: l.status === "fixed" ? suggestion : original, review };
  });
  if (alt) {
    const alts = altTextForCues(cues, alt);
    cues.forEach((c, i) => c.review && (c.review.alt = alts[i]));
  }
  return { cues, matchRate: aligned.total ? (aligned.matched / aligned.total) * 100 : 0 };
}
