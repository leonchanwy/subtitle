// Claude Opus 一次做完斷句和校對；有第二家轉錄時當參考，標出改過和不確定的句子。
import { anthropicClient } from "./llm";
import type { Cue, Word } from "./transcribe";
import { type Preset, type PunctMode, joinWords, mergeCues, splitCue, wordsFromSegments } from "./presets";
import { cleanForLang, detectLang, mergedLang } from "./lang";

function detectLangFields(text: string) {
  const d = detectLang(text);
  return { lang: d.lang, langUnsure: d.unsure };
}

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

/** 一段送給 Claude 的字幕：先依停頓斷好的句子，加上這段時間第二家聽到的內容 */
export type ReviewChunk = { first: number; lines: string[]; b: string };

const CHUNK_CHARS = 1100;

/** 把依停頓斷好的字幕分成幾段，每段大約 1,100 字；第二家的字依時間分到各段 */
export function chunkCues(cues: Cue[], alt: Transcript | null): ReviewChunk[] {
  const out: (ReviewChunk & { start: number })[] = [];
  let cur: ReviewChunk & { start: number } = { first: 0, lines: [], b: "", start: 0 };
  let len = 0;
  cues.forEach((c, i) => {
    if (!cur.lines.length) cur = { first: i, lines: [], b: "", start: c.start };
    cur.lines.push(c.text);
    len += [...c.text].length;
    if (len >= CHUNK_CHARS) {
      out.push(cur);
      cur = { first: i + 1, lines: [], b: "", start: 0 };
      len = 0;
    }
  });
  if (cur.lines.length) out.push(cur);
  const altWords = alt ? (alt.words.length ? alt.words : wordsFromSegments(alt.segments)) : [];
  if (altWords.length) {
    let j = 0;
    for (let k = 0; k < out.length; k++) {
      const until = k + 1 < out.length ? out[k + 1].start : Infinity;
      let text = "";
      while (j < altWords.length && (altWords[j].start + altWords[j].end) / 2 < until) {
        text = joinWords(text, altWords[j].text.trim());
        j++;
      }
      out[k].b = text.trim();
    }
  }
  return out.map(({ first, lines, b }) => ({ first, lines, b }));
}

export function opusSystemPrompt(p: Preset, maxChars: number, hasAlt: boolean, extra = "", terms: string[] = [], mixed = false): string {
  const style = p.aiRules.map((r) => r.replace(/最多 \d+ 個字|不超過 \d+ 個(中文)?字/, (m) => m.replace(/\d+/, String(maxChars))));
  const lines = [
    "你是影片字幕的校對員。輸入是語音辨識後、已經依說話停頓斷好的字幕，每行是「編號|字幕」" + (hasAlt ? "，最後的 b 是另一家語音辨識服務在同一段時間聽到的內容（只當參考，沒有斷行）" : "") + "。",
    "請找出需要修改的地方，只回傳要改的行；沒問題的行不要回傳，也不要重寫整份字幕。",
    "可以做三種修改：",
    "1. edit：改這一行的字。text 填改好的整行。用來改正聽錯的字、錯的人名或專有名詞、漏字或多字，以及照下面的字幕風格補問號、調整空格。輸出繁體中文。",
    "2. join：這一行和下一行合成一行。text 留空字串。只用在斷得不自然、或其中一行太短又和另一行是同一個意思的時候。",
    "3. split：這一行從中間切成兩行。text 填切開後的前半段（一字不差照抄這一行的開頭，如果同一行也有 edit，照抄改好後的文字）。只用在太長或一行裡有兩個意思的時候。",
    "字幕風格：",
    ...style.map((r, i) => `${i + 1}. ${r}`),
    "規則：",
    "1. 不要改寫語氣、不要把口語改成書面語，也不要加減語氣詞。",
    "2. status：有把握的改法填 fixed；" + (hasAlt ? "和 b 說法不同、你也無法判斷，或者" : "") + "聽起來怪但你不確定，填 unsure（只用在 edit），text 填你覺得最可能的寫法。",
    "3. reason 用繁體中文，十五個字以內。",
    "4. 不確定要不要改的斷點，就保持原樣。",
  ];
  if (mixed) {
    lines.push(
      "這支影片是華文和馬來文混講。每行的格式改成「編號|語言|字幕」，語言是程式依字面猜的（華＝華文，馬＝馬來文，後面有 ? 代表沒把握）。",
      "1. 每一行只能照實際講的語言校對：講馬來文的行就寫馬來文（照講的拼，口語縮寫照實），不要翻成中文；講華文的行寫繁體中文。不要把一行改成另一種語言。",
      "2. lang：如果猜的語言不對，或者後面有 ?，回傳 op 為 lang、text 填 zh 或 ms，有把握填 fixed，聽不出來填 unsure。猜對而且沒有 ? 的行不用回傳。",
      "3. 一行裡同時講了兩種語言而且很長時，可以用 split 在換語言的地方切開；華文句子裡夾幾個馬來文詞（例如地名、食物）照常算華文。",
      "4. 馬來文的行不套用上面的中文字幕風格：用半形問號，不加中文標點。",
    );
  }
  if (terms.length) {
    lines.push(`專有名詞表（人名、品牌、地名等，字幕裡聽起來像這些詞時，改成這裡的寫法；不確定是不是同一個詞時填 unsure）：${terms.join("、")}`);
  }
  if (extra.trim()) lines.push(`額外指令：${extra.trim()}`);
  return lines.join("\n");
}

const SCHEMA = {
  type: "object",
  properties: {
    changes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          op: { type: "string", enum: ["edit", "join", "split", "lang"] },
          text: { type: "string" },
          status: { type: "string", enum: ["fixed", "unsure"] },
          reason: { type: "string" },
        },
        required: ["id", "op", "text", "status", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["changes"],
  additionalProperties: false,
} as const;

export type Change = { id: number; op: "edit" | "join" | "split" | "lang"; text: string; status: "fixed" | "unsure"; reason: string };

export function parseChanges(raw: string): Change[] {
  try {
    const j = JSON.parse(raw) as { changes?: unknown };
    if (!Array.isArray(j.changes)) return [];
    return j.changes.filter(
      (x): x is Change =>
        !!x &&
        typeof x === "object" &&
        Number.isInteger((x as Change).id) &&
        ["edit", "join", "split", "lang"].includes((x as Change).op) &&
        typeof (x as Change).text === "string" &&
        ((x as Change).status === "fixed" || (x as Change).status === "unsure"),
    );
  } catch {
    return [];
  }
}

const noSpace = (s: string) => s.replace(/\s+/g, "");

/** 在 text 裡找到前半段 head 結束的位置（以字計，不管空格） */
function splitPoint(text: string, head: string): number | null {
  const want = [...noSpace(head)];
  if (!want.length) return null;
  const chars = [...text];
  let k = 0;
  for (let i = 0; i < chars.length; i++) {
    if (/\s/.test(chars[i])) continue;
    if (chars[i] !== want[k]) return null;
    k++;
    if (k === want.length) return i + 1 < chars.length ? i + 1 : null;
  }
  return null;
}

/** 把 Claude 回傳的修改套用到依停頓斷好的字幕上。編號從 1 開始。 */
export function applyChanges(cues: Cue[], changes: Change[], punct: PunctMode): ReviewedCue[] {
  const out: (ReviewedCue | null)[] = cues.map((c) => ({ ...c }));
  // 華馬混講：先改語言，後面改字時才知道要用哪種標點
  for (const ch of changes) {
    if (ch.op !== "lang") continue;
    const c = out[ch.id - 1];
    const lang = ch.text.trim().toLowerCase();
    if (!c || (lang !== "zh" && lang !== "ms")) continue;
    out[ch.id - 1] = { ...c, lang, langUnsure: ch.status === "unsure", text: cleanForLang(c.text, punct, lang) };
  }
  // 再改字
  for (const ch of changes) {
    if (ch.op !== "edit") continue;
    const i = ch.id - 1;
    const c = out[i];
    if (!c) continue;
    const suggestion = cleanForLang(ch.text, punct, c.lang);
    const original = c.text;
    if (!suggestion || suggestion === original) continue;
    // 只差空格或問號這類風格調整，直接套用，不打擾使用者
    if (noSpace(suggestion).replace(/[？?]/g, "") === noSpace(original).replace(/[？?]/g, "")) {
      out[i] = { ...c, text: suggestion };
      continue;
    }
    const review: ReviewFlag = { status: ch.status, suggestion, original, alt: "", reason: ch.reason.trim().slice(0, 40) };
    out[i] = { ...c, text: ch.status === "fixed" ? suggestion : original, review };
  }
  // 再調整斷點：從後面往前做，前面的編號才不會跑掉
  const structural = changes.filter((ch) => (ch.op === "join" || ch.op === "split") && ch.status === "fixed").sort((a, b) => b.id - a.id);
  const result: ReviewedCue[][] = out.map((c) => (c ? [c] : []));
  for (const ch of structural) {
    const i = ch.id - 1;
    if (!result[i]?.length) continue;
    if (ch.op === "split") {
      const c = result[i][0];
      const at = splitPoint(c.text, ch.text);
      if (at === null) continue;
      const r = splitCue(c, at);
      if (!r) continue;
      // 切開後各自重新判斷語言（常常就是在換語言的地方切）
      const relabel = (x: { text: string }) => (c.lang ? detectLangFields(x.text) : {});
      result[i] = [{ ...c, ...r[0], ...relabel(r[0]) }, { start: r[1].start, end: r[1].end, text: r[1].text, ...relabel(r[1]) }, ...result[i].slice(1)];
    } else {
      if (i + 1 >= result.length || !result[i + 1].length) continue;
      const a = result[i][result[i].length - 1];
      const b = result[i + 1][0];
      const m = mergeCues(a, b);
      result[i] = [...result[i].slice(0, -1), { ...m, ...mergedLang(a, b, m.text), review: a.review ?? b.review }, ...result[i + 1].slice(1)];
      result[i + 1] = [];
    }
  }
  return result.flat();
}

export class OpusError extends Error {}

export type OpusResult = { cues: ReviewedCue[]; edits: number; breaks: number };

/**
 * 請 Claude Opus 校對依停頓斷好的字幕：只回傳要改的行（改字、合併、切開），前端再套用。
 * fixed 直接套用（原文留著可以還原）；unsure 保留原文，等使用者決定。
 */
export async function opusReview(
  base: Cue[],
  alt: Transcript | null,
  opts: { apiKey: string; preset: Preset; maxChars: number; punct: PunctMode; terms?: string[]; extraPrompt?: string; signal?: AbortSignal; onProgress?: (done: number, total: number) => void; concurrency?: number; mixed?: boolean },
): Promise<OpusResult> {
  const client = anthropicClient(opts.apiKey);
  const chunks = chunkCues(base, alt);
  const system = opusSystemPrompt(opts.preset, opts.maxChars, !!alt, opts.extraPrompt, opts.terms ?? [], !!opts.mixed);
  const all: Change[] = [];
  let done = 0;
  let next = 0;
  opts.onProgress?.(0, chunks.length);
  async function worker() {
    while (next < chunks.length) {
      const c = chunks[next++];
      const tag = (k: number) => {
        const cue = base[c.first + k];
        return opts.mixed && cue.lang ? `${cue.lang === "ms" ? "馬" : "華"}${cue.langUnsure ? "?" : ""}|` : "";
      };
      const body = c.lines.map((t, k) => `${c.first + k + 1}|${tag(k)}${t}`).join("\n") + (alt ? `\n\nb：${c.b}` : "");
      const res = await client.beta.messages.create(
        {
          model: REVIEW_MODEL,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
          system,
          messages: [{ role: "user", content: body }],
        },
        { signal: opts.signal },
      );
      if (res.stop_reason === "refusal") throw new OpusError("Claude 拒絕處理其中一段字幕，沒有完成。");
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const lo = c.first + 1;
      const hi = c.first + c.lines.length;
      all.push(...parseChanges(text).filter((ch) => ch.id >= lo && ch.id <= hi && !(ch.op === "join" && ch.id === hi && hi === base.length)));
      opts.onProgress?.(++done, chunks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, chunks.length) }, worker));
  const cues = applyChanges(base, all, opts.punct);
  if (alt) {
    const alts = altTextForCues(cues, alt);
    cues.forEach((c, i) => c.review && (c.review.alt = alts[i]));
  }
  return { cues, edits: all.filter((c) => c.op === "edit").length, breaks: all.filter((c) => c.op === "join" || c.op === "split").length };
}
