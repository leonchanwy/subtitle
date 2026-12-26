// 請便宜的模型看整段逐字稿，建議在哪裡換行。只拿「斷在哪個字前面」，字一個都不用它的：
// 對不回逐字稿的行就不算。最後怎麼切還是 presets.ts 的 segmentWords 決定（停頓、字數上限、不切開詞）。
import { llmCost } from "../cost";
import type { ApiProvider } from "../llm";
import { type SegmentOptions, displayLength, hangs, joinWords } from "../presets";
import { type ChunkResult, isMostlyChinese } from "../transcribe";
import { type AskFn, askWithRetry, defaultAsk } from "./translate";
import type { LineRecord, TimedWord } from "./types";

export const BREAKS_MODEL: Record<"openai" | "google", string> = { openai: "gpt-6-luna", google: "gemini-3.5-flash-lite" };
/** 一次最多送幾個字；長片切成幾段同時問 */
const CHUNK_CHARS = 1200;
const CONCURRENCY = 6;
/** 停多久標成「停了一下」「停比較久」（秒） */
const PAUSE = 0.18;
const LONG_PAUSE = 0.45;

const SCHEMA = {
  type: "json_schema",
  json_schema: {
    name: "subtitle_lines",
    strict: true,
    schema: { type: "object", properties: { lines: { type: "array", items: { type: "string" } } }, required: ["lines"], additionalProperties: false },
  },
};

export function breaksPrompt(maxChars: number, idealChars = 7): string {
  const long = idealChars > 9;
  return `你是華語影片的字幕師。把下面的逐字稿切成一行一行的字幕。

怎麼切：
- 一行是一個完整的意思或一個語氣停頓。大多 ${Math.max(4, idealChars - 3)} 到 ${idealChars + 3} 個字，最多 ${maxChars} 個字；放得下的短句就整句放一行，不要硬切碎。${long ? `
- 意思連著的短句接在同一行（「語言、傳統」「大人三粒，小孩兩粒」放一行），一行只有兩三個字的盡量併到前後。` : ""}
- 切在意思的交界：主題和說明之間、「然後、所以、但是、因為、其實、如果」這些連接詞前面、動作和下一個動作之間。
- 絕對不要把連在一起的詞切開：動詞和它的受詞、形容詞和名詞（「很好的／節目」不行）、數量和東西（「五個／同學」不行）、介詞和後面的地點時間（「在／學校」不行）、「的、了、嗎、啊、呢」和前面的字、專有名詞、英文片語。
- 一行的最後一個字不要停在「的、在、是、跟、把、一個、這個、很、都、也、就、要、會」這種後面一定還有東西的字（後面真的講完了除外）。
- 逐字稿裡的「|」是講話停了一下，「‖」是停比較久，「⇄」是換人說話；換人一定要換行，停頓通常是好的切點，但不要為了停頓切開一個詞。
- 單獨的反應（「對」「哇」「真的嗎」）自成一行。

只決定在哪裡換行。字照抄，一個字都不要改、不要加、不要刪（標點和「|」「‖」「⇄」不用抄）。輸出 JSON：{"lines":["第一行","第二行"]}`;
}

const SPLIT_PROMPT = `下面每一行字幕都太長，放不下。照每行前面括號裡的數字，把它切成那麼多行：切在意思的交界，每行長短差不多，不要切開詞、專有名詞、數量和東西、「的、了、嗎」和前面的字。
字照抄，一個字都不要改、不要加、不要刪。照原本的順序，全部切好的行放在同一個陣列。輸出 JSON：{"lines":["第一行","第二行"]}`;

const LATIN_END = /[A-Za-z0-9]$/;
const LATIN_START = /^[A-Za-z0-9]/;
const norm = (s: string) => [...s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")];

/** 送給模型看的逐字稿：停頓和換人用符號標出來 */
export function markedText(words: TimedWord[]): string {
  let out = "";
  words.forEach((w, i) => {
    const p = words[i - 1];
    if (p) {
      const gap = w.start - p.end;
      if (p.speaker && w.speaker && p.speaker !== w.speaker) out += "⇄";
      else if (gap >= LONG_PAUSE) out += "‖";
      else if (gap >= PAUSE) out += "|";
      else if (LATIN_END.test(p.text) && LATIN_START.test(w.text)) out += " ";
    }
    out += w.text.trim();
  });
  return out;
}

/**
 * 模型寫的字對回逐字稿：模型的第 j 個字是逐字稿的第幾個字，對不到是 -1。
 * 整段一起比（編輯距離），模型中間漏抄、多抄一整行，後面照樣對得上。
 */
function matchChars(a: string[], b: string[]): Int32Array {
  const out = new Int32Array(b.length).fill(-1);
  const w = b.length + 1;
  const cost = new Uint16Array((a.length + 1) * w);
  for (let j = 1; j < w; j++) cost[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cost[i * w] = i;
    for (let j = 1; j < w; j++) {
      const same = cost[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      cost[i * w + j] = Math.min(same, cost[(i - 1) * w + j] + 1, cost[i * w + j - 1] + 1);
    }
  }
  let i = a.length;
  let j = b.length;
  while (i && j) {
    const now = cost[i * w + j];
    if (a[i - 1] === b[j - 1] && now === cost[(i - 1) * w + j - 1]) out[--j] = --i;
    else if (now === cost[(i - 1) * w + j - 1] + 1) {
      i--;
      j--;
    } else if (now === cost[(i - 1) * w + j] + 1) i--;
    else j--;
  }
  return out;
}

/** 模型回的每一行對回逐字稿，回傳每一行最後一個字的下一個位置；結尾對不到的行跳過（那裡就沒有建議） */
export function alignBreaks(words: TimedWord[], lines: string[]): number[] {
  const chars: string[] = [];
  const owner: number[] = [];
  words.forEach((w, i) => {
    for (const c of norm(w.text)) {
      chars.push(c);
      owner.push(i);
    }
  });
  const rows = lines.map(norm).filter((l) => l.length);
  const wrote = rows.flat();
  // 亂寫一大堆的不用比
  if (!wrote.length || wrote.length > chars.length * 3 + 50) return [];
  const at = matchChars(chars, wrote);
  const out: number[] = [];
  let end = 0;
  for (const row of rows) {
    end += row.length;
    const hit = at[end - 1];
    // 最後兩個字都要連著對上，才不會剛好碰到一樣的字
    if (hit < 0 || (row.length > 1 && at[end - 2] !== hit - 1)) continue;
    const next = owner[hit] + 1;
    // 斷在一個字（英文單字、黏在一起的詞）中間的不算
    if (next < words.length && owner[hit + 1] === next) out.push(next);
  }
  return [...new Set(out)];
}

/** 切成幾段送：滿一千多字後，在下一個比較長的停頓切開 */
function chunksOf(words: TimedWord[]): TimedWord[][] {
  const out: TimedWord[][] = [];
  let cur: TimedWord[] = [];
  let n = 0;
  words.forEach((w, i) => {
    if (n >= CHUNK_CHARS && (w.start - words[i - 1].end >= LONG_PAUSE || n >= CHUNK_CHARS * 1.3)) {
      out.push(cur);
      cur = [];
      n = 0;
    }
    cur.push(w);
    n += w.text.length;
  });
  if (cur.length) out.push(cur);
  return out;
}

/** skip：沒問成的那幾段（開始、結束秒數），那裡照停頓和字數斷 */
export type BreaksResult = { at: number[]; skip?: [number, number][]; inputTokens: number; outputTokens: number };
export type PipelineBreaker = {
  provider: string;
  model: string;
  label?: string;
  /** 這麼多分鐘大約要多少錢 */
  estimate(minutes: number): number;
  /** 回傳建議的斷點：斷點後面那個字的開始時間 */
  run(words: TimedWord[], o: { maxChars: number; idealChars?: number; signal?: AbortSignal }): Promise<BreaksResult>;
};

export async function suggestBreaks(words: TimedWord[], o: { maxChars: number; idealChars?: number; ask: AskFn; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> }): Promise<BreaksResult> {
  const live = words.filter((w) => norm(w.text).length);
  let inputTokens = 0;
  let outputTokens = 0;
  const ask = async (system: string, user: string): Promise<string[]> => {
    const r = await askWithRetry(o.ask, { system, user, schema: SCHEMA, kind: "translate" }, o);
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    const parsed = JSON.parse(r.text) as { lines?: unknown } | null;
    const lines = parsed && typeof parsed === "object" ? parsed.lines : undefined;
    return Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [];
  };
  const chunks = chunksOf(live);
  const parts: number[][] = [];
  const skip: [number, number][] = [];
  let failed: unknown = null;
  let next = 0;
  const one = async (chunk: TimedWord[]): Promise<number[]> => {
    const first = async () => alignBreaks(chunk, await ask(breaksPrompt(o.maxChars, o.idealChars), markedText(chunk))).filter((i) => !hangs(chunk, i));
    // 一個都對不上（回空的、亂寫）：不能當成「都不用斷」，那樣會比沒問還差。再問一次，還是不行就算這段沒問成
    const need = chunk.reduce((n, w) => n + displayLength(w.text), 0) > o.maxChars * 1.5;
    let cuts = await first();
    if (!cuts.length && need) cuts = await first();
    if (!cuts.length && need) throw new Error("模型沒有回傳看得懂的斷句");
    // 還是太長的行：該切成幾行由程式算，模型只決定切在哪裡
    const bounds = [0, ...cuts, chunk.length];
    const long = bounds.slice(0, -1).flatMap((a, i) => {
      const part = chunk.slice(a, bounds[i + 1]);
      const text = part.reduce((s, w) => joinWords(s, w.text.trim()), "");
      const n = displayLength(text);
      return n > o.maxChars ? [{ a, part, text, pieces: Math.max(2, Math.ceil(n / o.maxChars)) }] : [];
    });
    if (long.length) {
      const words = long.flatMap((l) => l.part);
      // 每一行的頭在 chunk 裡的位置，把第二次問到的斷點換算回去
      const where = long.flatMap((l) => l.part.map((_, k) => l.a + k));
      const again = await ask(SPLIT_PROMPT, long.map((l) => `(${l.pieces}) ${l.text}`).join("\n")).catch((e) => {
        if (o.signal?.aborted) throw e;
        return [] as string[];
      });
      for (const k of alignBreaks(words, again)) cuts.push(where[k]);
    }
    return [...new Set(cuts)].map((i) => chunk[i].start);
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, async () => {
      while (next < chunks.length) {
        const i = next++;
        try {
          parts[i] = await one(chunks[i]);
        } catch (e) {
          if (o.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
          // 只有這一段照停頓斷，別段問好的照用
          failed = e;
          parts[i] = [];
          skip.push([chunks[i][0].start, chunks[i][chunks[i].length - 1].start]);
        }
      }
    }),
  );
  if (skip.length === chunks.length && failed) throw failed;
  // 段和段之間本來就停得比較久，也是斷點
  const heads = chunks.slice(1).map((c) => c[0].start);
  return { at: [...parts.flat(), ...heads].sort((a, b) => a - b), ...(skip.length ? { skip: skip.sort((a, b) => a[0] - b[0]) } : {}), inputTokens, outputTokens };
}

export function createBreaker(by: "openai" | "google", apiKey: string, o: { sleep?: (ms: number) => Promise<void> } = {}): PipelineBreaker {
  const model = BREAKS_MODEL[by];
  const provider: ApiProvider = by === "openai" ? "OpenAI" : "Gemini";
  return {
    provider: by,
    model,
    label: by === "openai" ? "GPT-6 Luna" : "Gemini Flash-Lite",
    // 一分鐘約 260 個字，問一次、太長的再問一次
    estimate: (minutes) => llmCost(model, 700 + minutes * 420, minutes * 520) ?? 0,
    run: (words, r) => suggestBreaks(words, { ...r, sleep: o.sleep, ask: defaultAsk({ apiKey, provider, model, reasoningEffort: by === "openai" ? "none" : undefined, signal: r.signal }) }),
  };
}

/** 這份逐字稿要不要請 AI 斷句：有逐字時間、大多是中文才問 */
export const asksBreaks = (t: Pick<ChunkResult, "words" | "text">): boolean => t.words.length > 0 && isMostlyChinese(t.text || t.words.map((w) => w.text).join(""));

/** 斷句會不會切得不一樣：只比會影響切在哪裡的那幾項（標點、補空檔不影響） */
export const cutsDiffer = (a: SegmentOptions, b: SegmentOptions): boolean =>
  (["maxChars", "idealChars", "maxDuration", "minDuration", "hardGap"] as const).some((k) => a[k] !== b[k]) || !!a.houseBreaks !== !!b.houseBreaks;

/**
 * 重寫字幕時，第三家（GPT Transcribe）要不要再聽一次：上次沒聽過、或句子會切得不一樣（聽過的是照句子對的）。
 * 「只重寫字幕」的卡片要先說清楚會不會多付這一筆。
 */
export function thirdAgain(o: { lines: Pick<LineRecord, "candidates">[]; ran?: SegmentOptions; next: SegmentOptions; main: ChunkResult | null; aiBreaks: boolean }): boolean {
  if (!o.lines.some((l) => l.candidates.some((c) => c.source === "third"))) return true;
  if (!o.ran || cutsDiffer(o.ran, o.next)) return true;
  const b = o.main?.breaks;
  const had = !!b && !b.off && b.max === o.next.maxChars;
  return had !== (o.aiBreaks && !!o.main && asksBreaks(o.main));
}

/** 有哪把 key 就用哪家；都沒有就不問 */
export function breakerFor(keys: { openai?: string; google?: string }, o: { sleep?: (ms: number) => Promise<void> } = {}): PipelineBreaker | null {
  if (keys.openai) return createBreaker("openai", keys.openai, o);
  return keys.google ? createBreaker("google", keys.google, o) : null;
}
