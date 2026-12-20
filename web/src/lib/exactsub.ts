// ExactSub 精準字幕：ElevenLabs Scribe 的逐字時間戳 + OpenAI 語意斷句，再把兩者對齊。
// 純邏輯部分逐行照 exactsub_generator.py 搬過來，測試用 Python 版的輸出逐字比對（test/exactsub.test.ts）。
import { openaiClient } from "./llm";

// ---------- 常數（和 Python 版相同） ----------

export const SCRIBE_MODELS = [
  { id: "scribe_v3", label: "Scribe v3（最新）" },
  { id: "scribe_v2", label: "Scribe v2（舊版預設）" },
];
export const OPENAI_MODELS = [
  { id: "gpt-4.1", label: "GPT-4.1（預設）" },
  { id: "gpt-4.1-mini", label: "GPT-4.1 mini" },
  { id: "gpt-5.2", label: "GPT-5.2" },
  { id: "gpt-5-mini", label: "GPT-5-mini" },
];
export const REASONING_OPTIONS: Record<string, string[]> = {
  "gpt-5.2": ["none", "low", "medium", "high", "xhigh"],
  "gpt-5-mini": ["minimal", "low", "medium", "high"],
};
export const LANGUAGE_OPTIONS = [
  { code: "auto", label: "自動偵測" },
  { code: "zho", label: "中文" },
  { code: "eng", label: "英文" },
  { code: "jpn", label: "日文" },
  { code: "kor", label: "韓文" },
  { code: "yue", label: "粵語" },
];
export const TRANSLATION_OPTIONS = [
  { value: "source", label: "不翻譯（原文）" },
  { value: "繁體中文", label: "繁體中文" },
  { value: "英文", label: "英文" },
  { value: "日文", label: "日文" },
  { value: "馬來文", label: "馬來文" },
];

export const MODEL_PRICING: Record<string, { input: number; output: number } | null> = {
  "gpt-5.2": { input: 1.75, output: 14.0 },
  "gpt-5-mini": { input: 0.25, output: 2.0 },
  "gpt-4.1": { input: 2.0, output: 8.0 },
  "gpt-4.1-mini": null,
};
export const ELEVENLABS_SCRIBE_PRICE_PER_MINUTE = 0.008;

export const SEGMENTATION_BATCH_MAX_CHARS = 600;
const SEGMENTATION_BATCH_DELIMITERS = new Set([..."。！？!?.；;"]);
const SEGMENTATION_BATCH_SOFT_DELIMITERS = new Set([..."，,、 \t"]);

const NORMALIZE_IGNORE_CHARS = new Set([..." \t\n\r，。？！：；、,.?!:;\"'()（）[]{}-—－~～《》"]);
const ALIGNMENT_SEARCH_WINDOW = 50;
const ALIGNMENT_FALLBACK_CHAR_DURATION = 0.25;
const ALIGNMENT_FALLBACK_CHARS_PER_SEC = 4.0;

const RESEG_TOLERANCE = 1.1;
const RESEG_SKIP_RATIO = 0.3;
const RESEG_MAX_CALLS = 20;
export const RESEG_MODEL = "gpt-5.2";
export const RESEG_REASONING_EFFORT = "high";

export const FEW_SHOT_EXAMPLES: Record<"youtube" | "tiktok", { input: string; output: string[] }> = {
  youtube: {
    input: "今天我想跟大家聊一下關於人工智慧的發展其實最近這幾年AI的進步真的非常快從語音辨識到圖像生成每一個領域都有突破性的變化",
    output: ["今天我想跟大家聊一下", "關於人工智慧的發展", "其實最近這幾年", "AI的進步真的非常快", "從語音辨識到圖像生成", "每一個領域都有突破性的變化"],
  },
  tiktok: {
    input: "今天我想跟大家聊一下關於人工智慧的發展其實最近這幾年AI的進步真的非常快從語音辨識到圖像生成每一個領域都有突破性的變化",
    output: ["今天我想跟大家", "聊一下", "關於人工智慧", "的發展", "其實最近這幾年", "AI的進步", "真的非常快", "從語音辨識", "到圖像生成", "每一個領域都有", "突破性的變化"],
  },
};

export type SubtitleStyle = "youtube" | "tiktok";
export type Usage = { input_tokens: number; output_tokens: number };
export type SrtItem = { index: number; start: string; end: string; text: string };
export type Logger = (msg: string) => void;

// ---------- 和 Python 一樣的小工具 ----------

const chars = (s: string) => Array.from(s);
const pyLen = (s: string) => chars(s).length;

/** Python 的 round()：剛好一半時取偶數 */
function pyRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function pyStripChars(s: string, set: string, side: "left" | "right"): string {
  const a = chars(s);
  if (side === "left") {
    let i = 0;
    while (i < a.length && set.includes(a[i])) i++;
    return a.slice(i).join("");
  }
  let j = a.length;
  while (j > 0 && set.includes(a[j - 1])) j--;
  return a.slice(0, j).join("");
}

/** json.dumps(..., ensure_ascii=False) 的格式（", " 和 ": "） */
function pyJsonList(key: string, items: string[]): string {
  return `{"${key}": [${items.map((x) => JSON.stringify(x)).join(", ")}]}`;
}

export function formatTimestamp(seconds: unknown): string {
  if (seconds === null || seconds === undefined) return "00:00:00,000";
  const v = typeof seconds === "number" ? seconds : Number(seconds);
  if (typeof seconds === "string" && seconds.trim() === "") return "00:00:00,000";
  if (!Number.isFinite(v)) return "00:00:00,000";
  let total = pyRound(v * 1000);
  if (total < 0) total = 0;
  const h = Math.floor(total / 3600000);
  total -= h * 3600000;
  const m = Math.floor(total / 60000);
  total -= m * 60000;
  const s = Math.floor(total / 1000);
  const ms = total - s * 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

export function parseLinesFromJson(raw: string): string[] | null {
  let r: unknown;
  try {
    r = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const lines = (r as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return null;
  return lines.map((l) => String(l));
}

export function parseJsonDataList(raw: string): string[] | null {
  let r: unknown;
  try {
    r = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const data = (r as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  return data.map((l) => String(l));
}

export function splitTextIntoBatches(text: string, maxChars = SEGMENTATION_BATCH_MAX_CHARS): string[] {
  if (pyLen(text) <= maxChars) return [text];
  const batches: string[] = [];
  let remaining = chars(text);
  while (remaining.length) {
    if (remaining.length <= maxChars) {
      batches.push(remaining.join(""));
      break;
    }
    let split = -1;
    const lo = Math.floor(maxChars / 2);
    for (let i = Math.min(maxChars, remaining.length) - 1; i > lo; i--) {
      if (SEGMENTATION_BATCH_DELIMITERS.has(remaining[i])) {
        split = i + 1;
        break;
      }
    }
    if (split === -1) {
      for (let i = Math.min(maxChars, remaining.length) - 1; i > lo; i--) {
        if (SEGMENTATION_BATCH_SOFT_DELIMITERS.has(remaining[i])) {
          split = i + 1;
          break;
        }
      }
    }
    if (split === -1) split = maxChars;
    batches.push(remaining.slice(0, split).join(""));
    remaining = remaining.slice(split);
  }
  return batches;
}

export function contentLength(text: string): number {
  return chars(text).filter((c) => !NORMALIZE_IGNORE_CHARS.has(c)).length;
}

export function normalizeText(text: string): string {
  return chars(text)
    .filter((c) => !NORMALIZE_IGNORE_CHARS.has(c))
    .join("")
    .toLowerCase();
}

export function buildSegmentationPrompt(maxChars: number, style: SubtitleStyle, extra: string): string {
  const styleHint = style === "tiktok" ? `每行字幕要短，通常 3-8 個字，不超過 ${maxChars} 個字。` : `每行字幕不超過 ${maxChars} 個中文字。`;
  const ex = FEW_SHOT_EXAMPLES[style];
  let p =
    "你是一個專業的字幕編輯員。你的任務是將輸入的逐字稿重新斷句，使其符合字幕閱讀習慣。\n" +
    "規則：\n" +
    `1. ${styleHint}\n` +
    "2. 重要：請嚴格保持輸入文本的原始字元（包括繁簡體），不要進行繁簡轉換，僅進行斷句。絕對不要改寫文字內容，不要刪減字，不要增加字（除了標點符號）。\n" +
    "3. 請依照語氣和語意進行換行。\n" +
    "4. 如果遇到語氣詞（如：啦、喔、耶），請保留。\n" +
    "5. 請以 JSON 格式輸出，將每行字幕放入 lines 陣列中。\n" +
    "\n" +
    "--- 範例 ---\n" +
    `輸入：${ex.input}\n` +
    `輸出：${pyJsonList("lines", ex.output)}\n` +
    "--- 範例結束 ---";
  if (extra) p += `\n額外指令: ${extra}`;
  return p;
}

// ---------- 對齊 ----------

type RawChar = { text: string; start: number; end: number };
type Json = Record<string, unknown>;

function toFloat(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || v === 0 || v === false) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function alignTranscript(raw: Json, segmented: string, log: Logger = () => {}): { srt: SrtItem[]; matched: number; total: number } {
  const rawChars: RawChar[] = [];
  const words = Array.isArray(raw.words) ? raw.words : [];
  for (const w of words) {
    if (!w || typeof w !== "object" || Array.isArray(w)) continue;
    const word = w as Json;
    if ("characters" in word && word.characters !== null && word.characters !== undefined) {
      for (const c of (word.characters as unknown[]) ?? []) {
        if (c && typeof c === "object" && "text" in (c as Json) && "start" in (c as Json) && "end" in (c as Json)) {
          const co = c as Json;
          rawChars.push({ text: String(co.text), start: co.start as number, end: co.end as number });
        }
      }
    } else if ("text" in word && "start" in word && "end" in word) {
      const wt = String(word.text ?? "");
      let ws = toFloat(word.start);
      let we = toFloat(word.end);
      if (ws === null || we === null) continue;
      if (we < ws) [ws, we] = [we, ws];
      const a = chars(wt);
      if (a.length) {
        const per = (we - ws) / a.length;
        a.forEach((ch, i) => rawChars.push({ text: ch, start: ws! + i * per, end: i < a.length - 1 ? ws! + (i + 1) * per : we! }));
      }
    }
  }
  log(`共取得 ${rawChars.length} 個字元時間戳`);

  const lines = segmented.split("\n");
  if (!rawChars.length) {
    log("沒有字元時間戳，改用估算時間");
    const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
    let duration = raw.audio_duration as number | null | undefined;
    if (duration === null || duration === undefined) {
      const len = nonEmpty.reduce((s, l) => s + pyLen(l), 0);
      duration = len > 0 ? len / ALIGNMENT_FALLBACK_CHARS_PER_SEC : 60.0;
    }
    const totalChars = nonEmpty.reduce((s, l) => s + pyLen(l), 0);
    const charDur = totalChars > 0 ? duration / totalChars : ALIGNMENT_FALLBACK_CHAR_DURATION;
    let t = 0;
    const srt: SrtItem[] = [];
    for (const line of nonEmpty) {
      const d = pyLen(line) * charDur;
      srt.push({ index: srt.length + 1, start: formatTimestamp(t), end: formatTimestamp(t + d), text: line });
      t += d;
    }
    return { srt, matched: totalChars, total: totalChars };
  }

  const searchable = rawChars.filter((rc) => !NORMALIZE_IGNORE_CHARS.has(rc.text)).map((rc) => ({ char: rc.text.toLowerCase(), start: rc.start, end: rc.end }));
  const srt: SrtItem[] = [];
  let cur = 0;
  let matched = 0;
  let totalLlm = 0;
  let lastEnd = 0;
  for (const line of lines) {
    const clean = line.trim();
    if (!clean) continue;
    const lineChars = chars(clean)
      .filter((c) => !NORMALIZE_IGNORE_CHARS.has(c))
      .map((c) => c.toLowerCase());
    totalLlm += lineChars.length;
    if (!lineChars.length) continue;
    let tmp = cur;
    let lineMatches = 0;
    let firstStart: number | null = null;
    let lastMatchEnd: number | null = null;
    for (const lc of lineChars) {
      let found = -1;
      for (let off = 0; off < ALIGNMENT_SEARCH_WINDOW; off++) {
        if (tmp + off >= searchable.length) break;
        if (searchable[tmp + off].char === lc) {
          found = tmp + off;
          break;
        }
      }
      if (found !== -1) {
        if (firstStart === null) firstStart = searchable[found].start;
        lastMatchEnd = searchable[found].end;
        tmp = found + 1;
        lineMatches++;
        matched++;
      }
    }
    let start: number;
    let end: number;
    if (lineMatches > 0) {
      start = firstStart!;
      end = lastMatchEnd!;
      cur = tmp;
      lastEnd = end;
    } else {
      start = lastEnd;
      end = lastEnd + lineChars.length * ALIGNMENT_FALLBACK_CHAR_DURATION;
      lastEnd = end;
    }
    srt.push({ index: srt.length + 1, start: formatTimestamp(start), end: formatTimestamp(end), text: clean });
  }
  log(`對齊完成：${matched}/${totalLlm} 個字對上`);
  return { srt, matched, total: totalLlm };
}

// ---------- 詞彙表、校正、翻譯 ----------

export function parseKeywordRules(raw: string): { replacements: [string, string][]; keepTerms: string[] } {
  const replacements: [string, string][] = [];
  const keepTerms: string[] = [];
  if (!raw) return { replacements, keepTerms };
  for (let line of raw.split(/\r\n|\r|\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#")) continue;
    const sep = ["=>", "->", "="].find((s) => line.includes(s));
    if (sep) {
      const i = line.indexOf(sep);
      const src = line.slice(0, i).trim();
      const dst = line.slice(i + sep.length).trim();
      if (src && dst) replacements.push([src, dst]);
    } else keepTerms.push(line);
  }
  return { replacements, keepTerms };
}

export function applyReplacementsToLines(lines: string[], replacements: [string, string][]): string[] {
  if (!replacements.length) return lines;
  return lines.map((line) => replacements.reduce((t, [s, d]) => (s ? t.split(s).join(d) : t), line));
}

export function splitLinesIntoBatches(lines: string[], maxChars = 3000, maxLines = 40): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let len = 0;
  for (const line of lines) {
    const l = pyLen(line);
    if (current.length && (current.length >= maxLines || len + l > maxChars)) {
      batches.push(current);
      current = [line];
      len = l;
    } else {
      current.push(line);
      len += l;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

export function buildGlossaryInstruction(replacements: [string, string][], keepTerms: string[]): string {
  const lines: string[] = [];
  if (replacements.length) {
    lines.push("請使用以下對應詞彙：");
    for (const [s, d] of replacements) lines.push(`${s} -> ${d}`);
  }
  if (keepTerms.length) {
    lines.push("請原樣保留以下詞彙：");
    lines.push(...keepTerms);
  }
  return lines.join("\n");
}

export type OutputStyle = "faithful" | "fluent";

export function correctionPrompt(outputStyle: OutputStyle, style: SubtitleStyle, replacements: [string, string][], keepTerms: string[]): string {
  const styleHint = outputStyle === "faithful" ? "忠實呈現：只修正明顯錯字，不改寫語句" : "通順自然：可小幅調整語序但不增刪資訊";
  const lengthHint = style === "tiktok" ? "保持短句、節奏快" : "保持字幕閱讀舒適";
  const glossary = buildGlossaryInstruction(replacements, keepTerms);
  let p =
    "你是字幕校對員，請修正轉錄錯字與聽錯詞。\n" +
    `輸出風格：${styleHint}\n` +
    `字幕風格：${lengthHint}\n` +
    "規則：\n" +
    "1. 每行獨立處理，不合併、不拆行。\n" +
    "2. 保留原意，不增加或刪減資訊。\n" +
    '3. 僅輸出 JSON 格式：{"data": [...]}，長度需與輸入一致。\n';
  if (glossary) p += `\n${glossary}`;
  return p;
}

export function translationPrompt(target: string, outputStyle: OutputStyle, style: SubtitleStyle, replacements: [string, string][], keepTerms: string[]): string {
  const styleHint = outputStyle === "faithful" ? "忠實呈現：盡量直譯，保留語氣" : "通順自然：可適度潤飾但不改變意思";
  const lengthHint = style === "tiktok" ? "保持短句、節奏快" : "保持字幕閱讀舒適";
  const glossary = buildGlossaryInstruction(replacements, keepTerms);
  let p =
    `你是字幕翻譯員，請將每行字幕翻譯成${target}。\n` +
    `輸出風格：${styleHint}\n` +
    `字幕風格：${lengthHint}\n` +
    "規則：\n" +
    "1. 每行獨立翻譯，不合併、不拆行。\n" +
    "2. 保留原意，不增加或刪減資訊。\n" +
    '3. 僅輸出 JSON 格式：{"data": [...]}，長度需與輸入一致。\n';
  if (glossary) p += `\n${glossary}`;
  return p;
}

export function cleanSubtitleText(text: string): string {
  if (!text) return text;
  let t = pyStripChars(text, "-—－", "left");
  t = pyStripChars(t, "，。、,.-—－;；:：", "right");
  return t.trim();
}

export function generateSrtString(items: SrtItem[], clean = true): string {
  const parts = items.map((it) => `${it.index}\n${it.start} --> ${it.end}\n${clean ? cleanSubtitleText(it.text) : it.text}\n`);
  return parts.length ? parts.join("\n") + "\n" : "";
}

let converter: ((s: string) => string) | null = null;
/** 和 Python 版一樣用 OpenCC s2twp（簡體轉台灣繁體，含常用詞） */
export async function convertLinesToTraditional(lines: string[]): Promise<string[]> {
  const conv = await loadTraditionalConverter();
  return lines.map((l) => conv(l));
}

/** 簡轉繁（台灣用詞，含詞組，例如「然后」→「然後」）的同步函式：第一次呼叫時載入 OpenCC */
export async function loadTraditionalConverter(): Promise<(s: string) => string> {
  if (!converter) {
    const OpenCC = await import("opencc-js/cn2t");
    converter = OpenCC.Converter({ from: "cn", to: "twp" });
  }
  return converter;
}

// ---------- 費用 ----------

export class CostTracker {
  elevenlabsMinutes = 0;
  elevenlabsCost = 0;
  openaiInput = 0;
  openaiOutput = 0;
  openaiCost = 0;
  pricingAvailable = true;
  pricingModel = "";
  get total() {
    return this.elevenlabsCost + this.openaiCost;
  }
  trackElevenLabs(seconds: number) {
    const minutes = seconds / 60;
    this.elevenlabsMinutes += minutes;
    this.elevenlabsCost += minutes * ELEVENLABS_SCRIBE_PRICE_PER_MINUTE;
  }
  trackOpenAI(model: string, usage: Usage) {
    this.openaiInput += usage.input_tokens;
    this.openaiOutput += usage.output_tokens;
    const p = MODEL_PRICING[model];
    if (!p) {
      this.pricingAvailable = false;
      this.pricingModel = model;
      return;
    }
    this.openaiCost += (usage.input_tokens / 1e6) * p.input + (usage.output_tokens / 1e6) * p.output;
  }
}

// ---------- 呼叫 API ----------

export type ScribeOptions = {
  apiKey: string;
  model: string;
  languageCode: string;
  diarize: boolean;
  keyterms: string[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  retries?: number;
  backoffSec?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: Logger;
};

export async function transcribeWithScribe(file: Blob, fileName: string, o: ScribeOptions): Promise<Json> {
  const f = o.fetchImpl ?? fetch;
  const log = o.log ?? (() => {});
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 2;
  const backoff = o.backoffSec ?? 5;
  const build = () => {
    const form = new FormData();
    form.append("model_id", o.model);
    form.append("tag_audio_events", "false");
    form.append("timestamps_granularity", "character");
    if (o.languageCode && o.languageCode !== "auto") form.append("language_code", o.languageCode);
    if (o.diarize) form.append("diarize", "true");
    for (const t of o.keyterms.slice(0, 100)) form.append("keyterms", chars(t).slice(0, 50).join(""));
    form.append("file", file, fileName);
    return form;
  };
  log(`上傳到 ElevenLabs ${o.model} 轉錄中…`);
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": o.apiKey }, body: build(), signal: o.signal });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      if (attempt < retries) {
        const s = backoff * 2 ** attempt;
        log(`連線失敗，${s} 秒後重試（第 ${attempt + 1}/${retries} 次）`);
        await sleep(s * 1000);
        continue;
      }
      throw new Error("瀏覽器連不到 ElevenLabs。可能是網路問題，也可能是 ElevenLabs 不允許網頁直接呼叫（CORS）。可以改用 Streamlit 備用版。");
    }
    if (res.ok) {
      log("轉錄完成");
      return (await res.json()) as Json;
    }
    const text = await res.text().catch(() => "");
    if (res.status === 401) throw new Error("ElevenLabs API key 無效（401）。");
    throw new Error(`ElevenLabs API 錯誤（${res.status}）：${text.slice(0, 300)}`);
  }
}

export async function validateElevenLabsKey(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const r = await fetchImpl("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": apiKey } });
    if (r.status === 401) return "❌ ElevenLabs：API Key 無效";
    if (!r.ok) return `❌ ElevenLabs：API 錯誤 ${r.status}`;
    const d = (await r.json()) as Json;
    const used = Number(d.character_count) || 0;
    const limit = Number(d.character_limit) || 0;
    return `✅ ElevenLabs：${String(d.tier ?? "unknown")}，剩餘 ${Math.max(0, limit - used).toLocaleString()} 字元額度`;
  } catch {
    return "❌ ElevenLabs：連不到（可能是網路或瀏覽器限制）";
  }
}

export async function validateOpenAIKey(apiKey: string): Promise<string> {
  try {
    await openaiClient(apiKey).models.list();
    return "✅ OpenAI：API Key 有效";
  } catch (e) {
    const s = (e as { status?: number })?.status;
    return s === 401 ? "❌ OpenAI：API Key 無效" : `❌ OpenAI：${String((e as Error)?.message ?? e).slice(0, 120)}`;
  }
}

type SegCaller = (model: string, systemPrompt: string, text: string, reasoningEffort: string | null) => Promise<{ lines: string[]; usage: Usage }>;

const isGpt5 = (m: string) => m.startsWith("gpt-5");

/** 和 Python 版 call_llm_segmentation 相同：json_schema → json_object → 純文字，三層退路 */
export function makeSegCaller(apiKey: string, log: Logger, signal?: AbortSignal): SegCaller {
  const client = openaiClient(apiKey);
  return async (model, systemPrompt, text, reasoningEffort) => {
    const usage: Usage = { input_tokens: 0, output_tokens: 0 };
    const addUsage = (u: { input_tokens?: number; output_tokens?: number } | null | undefined) => {
      usage.input_tokens += u?.input_tokens ?? 0;
      usage.output_tokens += u?.output_tokens ?? 0;
    };
    const base = (format: unknown) => {
      const p: Json = {
        model,
        input: [
          { role: "system", content: systemPrompt },
          { role: "user", content: text },
        ],
        text: { format },
      };
      if (isGpt5(model)) {
        if (reasoningEffort) p.reasoning = { effort: reasoningEffort };
      } else p.temperature = 0;
      return p;
    };
    try {
      const r = (await client.responses.create(
        base({ type: "json_schema", name: "segmentation_output", strict: true, schema: SEGMENTATION_SCHEMA }) as never,
        { signal },
      )) as { output_text: string; usage?: Usage };
      addUsage(r.usage);
      const lines = parseLinesFromJson(r.output_text);
      if (lines === null) throw new Error("Responses API JSON parsing failed");
      return { lines, usage };
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      log(`Responses API 失敗，改用 JSON 模式：${String((e as Error)?.message ?? e).slice(0, 120)}`);
      try {
        const r = (await client.responses.create(base({ type: "json_object" }) as never, { signal })) as { output_text: string; usage?: Usage };
        addUsage(r.usage);
        const lines = parseLinesFromJson(r.output_text);
        if (lines === null) throw new Error("JSON-object parsing failed");
        return { lines, usage };
      } catch (e2) {
        if ((e2 as Error)?.name === "AbortError") throw e2;
        log(`JSON 模式失敗，改用純文字：${String((e2 as Error)?.message ?? e2).slice(0, 120)}`);
        const plain = systemPrompt.replace(/(\d+)\. 請以 JSON 格式輸出，將每行字幕放入 lines 陣列中。/, "$1. 輸出格式為純文字，行與行之間用換行符號分隔。");
        const p: Json = {
          model,
          messages: [
            { role: "system", content: plain },
            { role: "user", content: text },
          ],
        };
        if (!isGpt5(model)) p.temperature = 0;
        const r = (await client.chat.completions.create(p as never, { signal })) as {
          choices: { message: { content: string | null } }[];
          usage?: { prompt_tokens: number; completion_tokens: number };
        };
        usage.input_tokens += r.usage?.prompt_tokens ?? 0;
        usage.output_tokens += r.usage?.completion_tokens ?? 0;
        const raw = (r.choices[0]?.message.content ?? "").trim().split("\n");
        return { lines: raw.map((l) => l.trim()).filter(Boolean), usage };
      }
    }
  };
}

export const SEGMENTATION_SCHEMA = {
  type: "object",
  properties: {
    lines: { type: "array", description: "斷句後的字幕行陣列", items: { type: "string", description: "單行字幕文字" } },
  },
  required: ["lines"],
  additionalProperties: false,
};

/** 後驗證：太長的行用更強的模型再斷一次（和 Python 版 validate_and_fix_lines 相同） */
export async function validateAndFixLines(
  lines: string[],
  maxChars: number,
  originalText: string,
  seg: SegCaller,
  systemPrompt: string,
  log: Logger = () => {},
): Promise<{ lines: string[]; usage: Usage }> {
  const extra: Usage = { input_tokens: 0, output_tokens: 0 };
  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  const threshold = Math.trunc(maxChars * RESEG_TOLERANCE);
  const overlong = nonEmpty.filter((l) => contentLength(l) > threshold).length;
  const ratio = nonEmpty.length ? overlong / nonEmpty.length : 0;
  let fixed: string[];
  if (ratio > RESEG_SKIP_RATIO) {
    log(`太多行超長（${overlong}/${nonEmpty.length}），不做二次斷句`);
    fixed = nonEmpty;
  } else {
    fixed = [];
    let calls = 0;
    for (const line of nonEmpty) {
      if (contentLength(line) <= threshold) {
        fixed.push(line);
        continue;
      }
      if (calls >= RESEG_MAX_CALLS) {
        fixed.push(line);
        continue;
      }
      log(`這行太長（${contentLength(line)} 字），用 ${RESEG_MODEL} 再斷一次：${chars(line).slice(0, 30).join("")}…`);
      calls++;
      try {
        const r = await seg(RESEG_MODEL, systemPrompt, line, RESEG_REASONING_EFFORT);
        extra.input_tokens += r.usage.input_tokens;
        extra.output_tokens += r.usage.output_tokens;
        const still = r.lines.some((l) => contentLength(l) > threshold);
        if (!r.lines.length || still) fixed.push(line);
        else fixed.push(...r.lines);
      } catch (e) {
        if ((e as Error)?.name === "AbortError") throw e;
        log(`二次斷句失敗，保留原句：${String((e as Error)?.message ?? e).slice(0, 80)}`);
        fixed.push(line);
      }
    }
  }
  const a = normalizeText(originalText);
  const b = normalizeText(fixed.join(""));
  if (a !== b) log(`斷句後字數不一致：原本 ${pyLen(a)}，斷句後 ${pyLen(b)}`);
  return { lines: fixed, usage: extra };
}

export async function segmentTextWithLlm(
  fullText: string,
  opts: { maxChars: number; style: SubtitleStyle; extraPrompt: string; model: string; reasoningEffort: string | null; systemPrompt?: string },
  seg: SegCaller,
  cost: CostTracker,
  log: Logger = () => {},
  onBatch?: (done: number, total: number) => void,
): Promise<string> {
  if (!fullText || !fullText.trim()) return "";
  const systemPrompt = opts.systemPrompt ?? buildSegmentationPrompt(opts.maxChars, opts.style, opts.extraPrompt);
  const batches = splitTextIntoBatches(fullText.trim());
  log(`分成 ${batches.length} 批斷句`);
  const total: Usage = { input_tokens: 0, output_tokens: 0 };
  const all: string[] = [];
  for (let i = 0; i < batches.length; i++) {
    onBatch?.(i, batches.length);
    const r = await seg(opts.model, systemPrompt, batches[i], opts.reasoningEffort);
    total.input_tokens += r.usage.input_tokens;
    total.output_tokens += r.usage.output_tokens;
    all.push(...r.lines);
  }
  onBatch?.(batches.length, batches.length);
  const fixed = await validateAndFixLines(all, opts.maxChars, fullText, seg, systemPrompt, log);
  cost.trackOpenAI(opts.model, total);
  if (fixed.usage.input_tokens || fixed.usage.output_tokens) cost.trackOpenAI(RESEG_MODEL, fixed.usage);
  log(`斷句完成：${fixed.lines.length} 行`);
  return fixed.lines.join("\n");
}

/** 校正／翻譯：每批最多 40 行、3000 字，輸出行數不對就保留原文（和 Python 版相同） */
export async function llmTransformLines(
  lines: string[],
  apiKey: string,
  model: string,
  systemPrompt: string,
  temperature: number,
  cost: CostTracker,
  log: Logger = () => {},
  signal?: AbortSignal,
): Promise<string[]> {
  if (!lines.length) return lines;
  const client = openaiClient(apiKey);
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  const out: string[] = [];
  for (const batch of splitLinesIntoBatches(lines)) {
    try {
      const p: Json = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: pyJsonList("data", batch) },
        ],
        response_format: { type: "json_object" },
      };
      // Python 版對 GPT-5 也傳 temperature，會被 API 拒絕而整批保留原文；這裡不傳
      if (!isGpt5(model)) p.temperature = temperature;
      const r = (await client.chat.completions.create(p as never, { signal })) as {
        choices: { message: { content: string | null } }[];
        usage?: { prompt_tokens: number; completion_tokens: number };
      };
      usage.input_tokens += r.usage?.prompt_tokens ?? 0;
      usage.output_tokens += r.usage?.completion_tokens ?? 0;
      const parsed = parseJsonDataList(r.choices[0]?.message.content ?? "");
      if (!parsed || parsed.length !== batch.length) {
        log("模型回傳的行數不對，這一批保留原文");
        out.push(...batch);
        continue;
      }
      out.push(...parsed);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      log(`這一批失敗，保留原文：${String((e as Error)?.message ?? e).slice(0, 120)}`);
      out.push(...batch);
    }
  }
  if (usage.input_tokens || usage.output_tokens) cost.trackOpenAI(model, usage);
  return out;
}

export function setSrtTexts(items: SrtItem[], lines: string[]): { items: SrtItem[]; mismatch: boolean } {
  const n = Math.min(items.length, lines.length);
  const out = items.map((it, i) => (i < n ? { ...it, text: lines[i] } : it));
  return { items: out, mismatch: items.length !== lines.length };
}
