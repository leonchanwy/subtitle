// Claude Opus 一次做完斷句和校對；有第二家轉錄時當參考，標出改過和不確定的句子。
import { anthropicClient } from "./llm";
import type { Cue, Word } from "./transcribe";
import { type Preset, type PunctMode, displayLength, joinWords, mergeCues, splitCue, wordsFromSegments } from "./presets";
import { LANG_LABEL, cleanForLang, detectLang, isSpokenLang, mergedLang } from "./lang";
import { diverges, introPairs } from "./similar";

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

/** 給 Claude 的脈絡：節目、這支影片在講什麼、這集出現的人 */
export type ReviewContext = { show?: string; topic?: string; names?: string[] };

export function opusSystemPrompt(p: Preset, maxChars: number, hasAlt: boolean, extra = "", terms: string[] = [], mixed = false, ctx: ReviewContext = {}): string {
  const style = p.aiRules.map((r) => r.replace(/最多 \d+ 個字|不超過 \d+ 個(中文)?字/, (m) => m.replace(/\d+/, String(maxChars))));
  const lines = [
    "你是影片字幕的校對員。輸入是語音辨識後、已經依說話停頓斷好的字幕，每行是「編號|字幕」" +
      (hasAlt ? "；行尾「‖b：」後面是另一家語音辨識服務在同一段時間聽到的內容（只當參考，時間對不太準，可能多或少前後句的幾個字）" : "") +
      "。",
    "請找出需要修改的地方，只回傳要改的行；沒問題的行不要回傳，也不要重寫整份字幕。",
    "可以做四種修改：",
    "1. edit：改這一行的字。text 填改好的整行。用來改正聽錯的字、錯的人名或專有名詞、漏字或多字，以及照下面的字幕風格補問號、調整空格。中文輸出繁體中文。",
    "2. join：這一行和下一行合成一行。text 留空字串。用在斷得不自然、其中一行太短又和另一行是同一個意思，或者一個英文或馬來文片語、人名、地名、金額被切成兩行的時候（例如「where should we」和「go for dinner？」要合起來）。",
    "3. split：這一行從中間切成兩行。text 填切開後的前半段（一字不差照抄這一行的開頭，如果同一行也有 edit，照抄改好後的文字）。只用在太長或一行裡有兩個意思的時候；不要切在英文片語、人名、地名或金額的中間。",
    "4. delete：整行刪掉。text 留空字串。只用在整行只有語助詞（例如「嗯」「哦」「對」）、沒有笑點也沒有反應作用的時候；有把握填 fixed，不確定填 unsure（會留給人決定）。",
    "字幕風格：",
    ...style.map((r, i) => `${i + 1}. ${r}`),
    "規則：",
    "1. 不要改寫語氣、不要把口語改成書面語，也不要加減語氣詞；上面的字幕風格另有規定的，照字幕風格。",
    "2. status：有把握的改法填 fixed；" + (hasAlt ? "和 b 說法不同、你也無法判斷，或者" : "") + "聽起來怪但你不確定，填 unsure（只用在 edit、lang 和 delete），text 填你覺得最可能的寫法。",
    "3. reason 用繁體中文，十五個字以內。",
    "4. 不確定要不要改的斷點，就保持原樣。",
    "5. 讀起來不通順、和上下文接不起來的句子，多半是聽錯了（笑點和關鍵句特別常錯）：照上下文和讀音推想最可能講的話，改了填 unsure，不要放著不管。",
  ];
  if (hasAlt) {
    lines.push(
      "6. 行尾標了「‖兩家差很多」的，是兩家聽到的內容很不一樣的地方，最常是聽錯：請特別仔細判斷。能確定就 edit 填 fixed；不能確定也一定要回傳 edit 填 unsure（text 填你覺得最可能的寫法，可以和原本一樣），不要沒回傳。",
    );
  }
  if (mixed) {
    lines.push(
      "這支影片會混講華文、馬來文和英文。每行的格式改成「編號|語言|字幕」，語言是程式依字面猜的（華＝華文，馬＝馬來文，英＝英文，後面有 ? 代表沒把握）。",
      "1. 每一行只能照實際講的語言校對：整行講馬來文或英文的，照實際聽到的寫原文（校對拼字和人名，口語縮寫照實），不要翻成中文，中文意思之後的翻譯步驟會補；講華文的行寫繁體中文。不要把一行改成另一種語言。",
      "2. lang：如果猜的語言不對，或者後面有 ?，回傳 op 為 lang、text 填 zh、ms 或 en，有把握填 fixed，聽不出來填 unsure。猜對而且沒有 ? 的行不用回傳。",
      "3. 一行裡同時講了兩種語言而且很長時，可以用 split 在換語言的地方切開；華文句子裡夾幾個英文或馬來文詞照常算華文，照上面的字幕風格處理。",
      "4. 馬來文和英文的行不套用上面的中文字幕風格：用半形問號，不加中文標點。",
    );
  }
  const info = [ctx.show?.trim() ? `節目：${ctx.show.trim()}` : "", ctx.topic?.trim() ? `這支影片在講：${ctx.topic.trim()}` : ""].filter(Boolean);
  if (info.length) lines.push(`影片資訊（用來判斷聽錯的字）：${info.join("；")}。`);
  const names = [...new Set((ctx.names ?? []).map((n) => n.trim()).filter(Boolean))];
  if (names.length) {
    lines.push(
      `這集出現的人：${names.join("、")}。字幕裡聽起來像這些名字的地方，包括被聽成發音相近的中文詞、地名或別的英文名，一律改成這裡的寫法；不確定是不是在叫這個人就填 unsure。`,
    );
  }
  if (terms.length) {
    lines.push(`專有名詞表（人名、品牌、地名等，字幕裡聽起來像這些詞時，改成這裡的寫法；不確定是不是同一個詞時填 unsure）：${terms.join("、")}`);
  }
  lines.push("輸入最後如果有「補充」，是程式找到要你特別注意的地方，例如片頭預告和正片重複的句子：兩處要寫成一樣，照比較合理、比較聽得清楚的那個版本改另一處；拿不準哪個對就填 unsure。");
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
          op: { type: "string", enum: ["edit", "join", "split", "lang", "delete"] },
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

export type Change = { id: number; op: "edit" | "join" | "split" | "lang" | "delete"; text: string; status: "fixed" | "unsure"; reason: string };
const OPS: Change["op"][] = ["edit", "join", "split", "lang", "delete"];

export function parseChanges(raw: string): Change[] {
  try {
    const j = JSON.parse(raw) as { changes?: unknown };
    if (!Array.isArray(j.changes)) return [];
    return j.changes.filter(
      (x): x is Change =>
        !!x &&
        typeof x === "object" &&
        Number.isInteger((x as Change).id) &&
        OPS.includes((x as Change).op) &&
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

/** 語助詞：整句只有這些字（加上設定裡的語助詞）才可以直接刪 */
const BASE_FILLERS = [..."嗯哦對喔噢啊呀欸誒唔呃"];

/** 整句只有語助詞（最多四個字，例如「嗯」「對對對」） */
export function fillerOnly(text: string, fillers: string[] = []): boolean {
  const set = new Set([...BASE_FILLERS, ...fillers.flatMap((f) => [...f])]);
  const bare = [...text.replace(/[\s\p{P}]/gu, "")];
  return bare.length > 0 && bare.length <= 4 && bare.every((ch) => set.has(ch));
}

export type ApplyOptions = {
  /** 設定裡的語助詞 */
  fillers?: string[];
  /** 兩家轉錄差很多的行（編號從 1 開始）：Claude 沒改的也標成要確認 */
  diverge?: Set<number>;
};

/** 標成要確認但字沒改：建議和原文一樣，交給人聽一下 */
const flagOnly = (c: ReviewedCue, reason: string): ReviewFlag => ({ status: "unsure", suggestion: c.text, original: c.text, alt: "", reason });

/** 把 Claude 回傳的修改套用到依停頓斷好的字幕上。編號從 1 開始。 */
export function applyChanges(cues: Cue[], changes: Change[], punct: PunctMode, opts: ApplyOptions = {}): ReviewedCue[] {
  const out: (ReviewedCue | null)[] = cues.map((c) => ({ ...c }));
  // 華馬混講：先改語言，後面改字時才知道要用哪種標點
  for (const ch of changes) {
    if (ch.op !== "lang") continue;
    const c = out[ch.id - 1];
    const lang = ch.text.trim().toLowerCase();
    if (!c || !isSpokenLang(lang)) continue;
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
    if (!suggestion) continue;
    if (suggestion === original) {
      // 字沒改但沒把握：Claude 也聽不出來，交給人聽一下
      if (ch.status === "unsure" && !c.review) out[i] = { ...c, review: flagOnly(c, ch.reason.trim().slice(0, 40) || "Claude 也聽不出來") };
      continue;
    }
    // 只差空格或問號這類風格調整，直接套用，不打擾使用者
    if (noSpace(suggestion).replace(/[？?]/g, "") === noSpace(original).replace(/[？?]/g, "")) {
      out[i] = { ...c, text: suggestion };
      continue;
    }
    const review: ReviewFlag = { status: ch.status, suggestion, original, alt: "", reason: ch.reason.trim().slice(0, 40) };
    // 沒把握的也先套用 AI 的寫法，標成要確認，使用者可以一鍵改回原文
    out[i] = { ...c, text: suggestion, review };
  }
  // 刪掉只有語助詞的句子：有把握、而且真的只有語助詞才刪，其他的標成要確認
  for (const ch of changes) {
    if (ch.op !== "delete") continue;
    const i = ch.id - 1;
    const c = out[i];
    if (!c) continue;
    if (ch.status === "fixed" && fillerOnly(c.text, opts.fillers)) out[i] = null;
    else if (!c.review) out[i] = { ...c, review: flagOnly(c, `可以刪掉嗎？${ch.reason.trim()}`.slice(0, 40)) };
  }
  // 兩家差很多、Claude 又沒改的行：不默默選一家，標成要確認
  for (const id of opts.diverge ?? []) {
    const c = out[id - 1];
    if (c && !c.review) out[id - 1] = { ...c, review: flagOnly(c, "兩家聽到的差很多，請聽一下") };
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

/**
 * 片頭預告重播正片的句子：Claude 校對後兩處還是不一樣，兩句都標成要確認，理由裡寫另一處的寫法。
 * 不自動改成同一個：實測正片那句也可能是聽錯的（例如預告和正片把同一個時間聽成不同的數字），讓人聽過再決定。
 */
export function flagIntroMismatch(cues: ReviewedCue[], introSec = 90): ReviewedCue[] {
  const out = cues.slice();
  for (const pr of introPairs(out, introSec)) {
    const a = out[pr.intro];
    const b = out[pr.main];
    if (a.text === b.text) continue;
    if (!a.review) out[pr.intro] = { ...a, review: flagOnly(a, `正片寫成「${b.text}」，兩處要一樣`.slice(0, 40)) };
    if (!b.review) out[pr.main] = { ...b, review: flagOnly(b, `片頭預告寫成「${a.text}」，兩處要一樣`.slice(0, 40)) };
  }
  return out;
}

/**
 * 太短的句子（例如連著兩個「對」）：先跟下一句、上一句借一點時間（各最多 0.3 秒，借了之後對方還要夠長），
 * 還是不到最短時間的一半，就和前後同語言、合起來不超過字數的句子合併。
 */
export function fixShortCues<T extends Cue>(cues: T[], o: { minDuration: number; maxChars: number }): T[] {
  const out = cues.map((c) => ({ ...c }));
  const r = (t: number) => Math.round(t * 1000) / 1000;
  const MAX_SHIFT = 0.3;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    let need = o.minDuration - (c.end - c.start);
    if (need <= 0.001) continue;
    const next = out[i + 1];
    if (next) {
      // 下一句晚一點出現
      const room = next.start - c.end;
      if (room > 0) {
        const t = Math.min(need, room);
        c.end = r(c.end + t);
        need -= t;
      }
      const take = Math.min(need, MAX_SHIFT, next.end - next.start - o.minDuration);
      if (take > 0 && Math.abs(next.start - c.end) < 0.002) {
        next.start = r(next.start + take);
        c.end = next.start;
        need -= take;
      }
    } else if (need > 0) {
      c.end = r(c.end + need);
      need = 0;
    }
    if (need > 0.001) {
      // 早一點出現：先用和上一句之間的空檔，再跟上一句借
      const prev = out[i - 1];
      const gap = prev ? c.start - prev.end : c.start;
      let moved = Math.min(need, Math.max(0, gap), MAX_SHIFT);
      c.start = r(c.start - moved);
      need -= moved;
      if (need > 0.001 && prev && Math.abs(prev.end - c.start) < 0.002) {
        const take = Math.min(need, MAX_SHIFT - moved, prev.end - prev.start - o.minDuration);
        if (take > 0) {
          prev.end = r(prev.end - take);
          c.start = prev.end;
          moved += take;
          need -= take;
        }
      }
    }
    if (c.end - c.start < o.minDuration / 2) {
      const fits = (x?: T) => !!x && (x.lang ?? "zh") === (c.lang ?? "zh") && displayLength(joinWords(x.text, c.text)) <= o.maxChars;
      const prev = out[i - 1];
      const nextGap = next ? next.start - c.end : Infinity;
      const prevGap = prev ? c.start - prev.end : Infinity;
      if (fits(next) && (!fits(prev) || nextGap <= prevGap) && nextGap < 0.5) {
        out.splice(i, 2, { ...next!, ...mergeCues(c, next!), review: (c as ReviewedCue).review ?? (next as ReviewedCue).review } as T);
        i--;
      } else if (fits(prev) && prevGap < 0.5) {
        out.splice(i - 1, 2, { ...prev!, ...mergeCues(prev!, c), review: (prev as ReviewedCue).review ?? (c as ReviewedCue).review } as T);
        i -= 2;
      }
    }
  }
  return out;
}

export class OpusError extends Error {}

/**
 * 需要再聽一次的句子（之後「針對性重聽」會用 Gemini 重聽這些片段）。
 * index 是 opusReview 回傳的 cues 裡的位置；畫面上的字幕之後還會調整最短時間、可能合併太短的句子，
 * 所以接的時候請用 start、end 對回去。
 */
export type RelistenItem = { index: number; start: number; end: number; reason: string };

export type OpusResult = { cues: ReviewedCue[]; edits: number; breaks: number; deletes: number; diverged: number; relisten: RelistenItem[] };

/** 校對後還沒把握的句子，就是要重聽的清單 */
export function relistenList(cues: ReviewedCue[]): RelistenItem[] {
  return cues.flatMap((c, index) => (c.review?.status === "unsure" && !c.review.resolved ? [{ index, start: c.start, end: c.end, reason: c.review.reason }] : []));
}

/** 一段送給 Claude 的內容：編號加字幕、每行第二家聽到的、補充說明 */
export function chunkBody(base: Cue[], c: ReviewChunk, o: { alts?: string[]; diverge?: Set<number>; mixed?: boolean; pairs?: { intro: number; main: number }[] }): string {
  const tag = (cue: Cue) => (o.mixed && cue.lang ? `${LANG_LABEL[cue.lang]}${cue.langUnsure ? "?" : ""}|` : "");
  const rows = c.lines.map((t, k) => {
    const i = c.first + k;
    const b = o.alts ? ` ‖b：${o.alts[i] || "（沒有）"}` : "";
    const far = o.diverge?.has(i + 1) ? " ‖兩家差很多" : "";
    return `${i + 1}|${tag(base[i])}${t}${b}${far}`;
  });
  const lo = c.first;
  const hi = c.first + c.lines.length - 1;
  const notes: string[] = [];
  for (const p of o.pairs ?? []) {
    if (p.intro >= lo && p.intro <= hi) notes.push(`第 ${p.intro + 1} 行是片頭預告，和後面第 ${p.main + 1} 行「${base[p.main].text}」是同一句，兩處要寫成一樣。`);
    if (p.main >= lo && p.main <= hi) notes.push(`第 ${p.main + 1} 行在片頭預告出現過（第 ${p.intro + 1} 行「${base[p.intro].text}」），兩處要寫成一樣。`);
  }
  return rows.join("\n") + (notes.length ? `\n\n補充：\n${notes.join("\n")}` : "");
}

/**
 * 請 Claude Opus 校對依停頓斷好的字幕：只回傳要改的行（改字、合併、切開、刪掉），前端再套用。
 * 改字都先套用（原文留著可以還原）；unsure 另外標成要確認。
 * 有第二家時：每行附上第二家聽到的，差很多的行特別標出來，Claude 沒改也標成要確認。
 * 回傳的 relisten 是還沒把握的句子，之後的「針對性重聽」可以接著處理。
 */
export async function opusReview(
  base: Cue[],
  alt: Transcript | null,
  opts: {
    apiKey: string;
    preset: Preset;
    maxChars: number;
    punct: PunctMode;
    terms?: string[];
    extraPrompt?: string;
    context?: ReviewContext;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    concurrency?: number;
    mixed?: boolean;
  },
): Promise<OpusResult> {
  const client = anthropicClient(opts.apiKey);
  const chunks = chunkCues(base, alt);
  const system = opusSystemPrompt(opts.preset, opts.maxChars, !!alt, opts.extraPrompt, opts.terms ?? [], !!opts.mixed, opts.context);
  const alts = alt ? altTextForCues(base, alt) : undefined;
  const diverge = new Set<number>();
  if (alts) base.forEach((c, i) => diverges(c.text, alts[i]) && diverge.add(i + 1));
  const pairs = introPairs(base);
  const all: Change[] = [];
  let done = 0;
  let next = 0;
  opts.onProgress?.(0, chunks.length);
  async function worker() {
    while (next < chunks.length) {
      const c = chunks[next++];
      const body = chunkBody(base, c, { alts, diverge, mixed: opts.mixed, pairs });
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
  let cues = applyChanges(base, all, opts.punct, { fillers: opts.preset.fillers, diverge });
  if (alt) {
    const finalAlts = altTextForCues(cues, alt);
    cues.forEach((c, i) => c.review && (c.review.alt = finalAlts[i]));
  }
  cues = flagIntroMismatch(cues);
  return {
    cues,
    edits: all.filter((c) => c.op === "edit").length,
    breaks: all.filter((c) => c.op === "join" || c.op === "split").length,
    deletes: all.filter((c) => c.op === "delete" && c.status === "fixed" && fillerOnly(base[c.id - 1]?.text ?? "", opts.preset.fillers)).length,
    diverged: diverge.size,
    relisten: relistenList(cues),
  };
}
