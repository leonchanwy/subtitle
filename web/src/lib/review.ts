// 雙服務比對：用第二家轉錄的結果當參考，請 Claude 逐句校對主字幕，標出改過和不確定的句子。
import { anthropicClient } from "./llm";
import type { Cue, Word } from "./transcribe";
import { joinWords, wordsFromSegments } from "./presets";

export const REVIEW_MODEL = "claude-opus-5-5";
const BATCH = 60;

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

export function reviewSystemPrompt(styleRules: string[]): string {
  return [
    "你是影片字幕的校對員。每一行有兩份轉錄：a 是主字幕（時間軸已經排好），b 是另一家語音辨識服務在同一段時間聽到的內容。",
    "請比對兩份，找出 a 裡聽錯的字、錯的人名或專有名詞、漏字或多字，校對成正確的繁體中文。",
    "規則：",
    "1. 只回傳要改的行或你不確定的行；沒問題的行不要回傳。",
    "2. 每一行各自校對，不要合併或拆開行，也不要把字移到別的行。",
    "3. 你有把握的改法，status 填 fixed；兩份說法不同、你也無法判斷哪個對，或者聽起來怪但你不確定，status 填 unsure，text 填你覺得最可能的寫法。",
    "4. reason 用繁體中文，十五個字以內，說明為什麼改或為什麼不確定。",
    "5. 不要改寫語氣、不要把口語改成書面語，也不要加減語氣詞。",
    styleRules.length ? `6. 字幕格式：${styleRules.join("；")}。` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          text: { type: "string" },
          status: { type: "string", enum: ["fixed", "unsure"] },
          reason: { type: "string" },
        },
        required: ["id", "text", "status", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

type Item = { id: number; text: string; status: "fixed" | "unsure"; reason: string };

export function parseReviewItems(raw: string): Item[] {
  try {
    const j = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(j.items)) return [];
    return j.items.filter(
      (x): x is Item =>
        !!x && typeof x === "object" && Number.isInteger((x as Item).id) && typeof (x as Item).text === "string" && ((x as Item).status === "fixed" || (x as Item).status === "unsure"),
    );
  } catch {
    return [];
  }
}

export class ReviewError extends Error {}

/**
 * 分批送給 Claude，回傳每一句的校對結果。
 * fixed 會直接套用建議的文字（原文留在 review.original，可以還原）；unsure 保留原文，等使用者決定。
 */
export async function reviewCues(
  cues: Cue[],
  alts: string[],
  opts: { apiKey: string; styleRules: string[]; signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
): Promise<ReviewedCue[]> {
  const client = anthropicClient(opts.apiKey);
  const system = reviewSystemPrompt(opts.styleRules);
  const out: ReviewedCue[] = cues.map((c) => ({ ...c }));
  const batches = Math.ceil(cues.length / BATCH);
  for (let b = 0; b < batches; b++) {
    opts.onProgress?.(b, batches);
    const lines = cues.slice(b * BATCH, (b + 1) * BATCH).map((c, i) => ({ id: b * BATCH + i + 1, a: c.text, b: alts[b * BATCH + i] ?? "" }));
    const res = await client.beta.messages.create(
      {
        model: REVIEW_MODEL,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
        system,
        messages: [{ role: "user", content: JSON.stringify(lines) }],
      },
      { signal: opts.signal },
    );
    if (res.stop_reason === "refusal") throw new ReviewError("Claude 拒絕處理這一批字幕，沒有完成校對。");
    const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    for (const it of parseReviewItems(text)) {
      const idx = it.id - 1;
      const cue = out[idx];
      if (!cue || idx < b * BATCH || idx >= (b + 1) * BATCH) continue;
      const suggestion = it.text.trim();
      if (!suggestion || (suggestion === cue.text && it.status === "fixed")) continue;
      const flag: ReviewFlag = { status: it.status, suggestion, original: cues[idx].text, alt: alts[idx] ?? "", reason: it.reason.trim().slice(0, 40) };
      out[idx] = { ...cue, text: it.status === "fixed" ? suggestion : cue.text, review: flag };
    }
  }
  opts.onProgress?.(batches, batches);
  return out;
}
