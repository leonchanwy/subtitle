// 高風險旗標：人名、數字、品牌、笑點最容易錯、錯了也最明顯。這裡只標出來給篩選用，
// 預設仍套用定案，不強制逐句確認（Leon：不要擋下一步）。
// 另外也標外語、太短、太長、句中換人、分不出語言，方便校對頁篩選。
import type { LineFlag, LineRecord } from "./types";
import { addFlag } from "./types";
import { displayLength } from "../presets";
import { detectLang } from "../lang";
import { introPairs } from "../similar";
import { type NormalizeOptions, normalizeForCompare } from "./normalize";

/** 高風險：人名、數字、品牌、笑點 */
export const HIGH_RISK_FLAGS: LineFlag[] = ["name", "number", "brand", "punchline"];

/** 這個模組負責的旗標；重算時先拿掉這些，其他（diverge、novel、glossary、speaker-change…）保留 */
export const MANAGED_FLAGS: LineFlag[] = ["name", "number", "brand", "punchline", "foreign", "short", "long", "lang-unsure"];

export type FlagContext = {
  /** 人名：名詞表「主持人和固定來賓」的中文、馬來文、聽錯寫法，加上這集人名、使用者指定的說話者名字 */
  names?: string[];
  /** 品牌、節目名：名詞表「公司和品牌」 */
  brands?: string[];
  /** 長度和時間的上限：照斷句風格（CCY 長影片：中文 14 字、最短 0.8 秒、馬來文 42 字元） */
  limits: { maxChars: number; minDuration: number; msMaxChars?: number };
  normalize?: NormalizeOptions;
  /** 片頭預告的範圍（秒），預設 90，和 similar.ts 的 introPairs 一樣 */
  introSec?: number;
  /** 猜「沒在名單上的人名」：大寫開頭、不在常見字表的英文字。預設 true */
  guessNames?: boolean;
};

// 不是人名的大寫英文字（句首大寫的常見字、節目常講的詞）
export const COMMON_CAPITALIZED = new Set(
  "i im i'm ok okay yes no oh hi hello bye sorry thank thanks wow what why how when where who the a and but so my you we they he she it is are was not do don't can like just really very yeah ya lah la loh meh leh wah aiyo alamak boleh tak apa saya awak kita kami dia mereka ini itu dan atau ada nak mahu dah sudah jom betul terima kasih selamat pagi malam hari raya cina melayu india jawa iban malaysia malaysian malaysians malay malays chinese indian indians kuala lumpur singapore taiwan"
    .split(" "),
);

const lower = (s: string) => s.toLowerCase();
const isLatin = (s: string) => /^[A-Za-z][A-Za-z'’.\- ]*$/.test(s);

/** 字串裡有沒有這個詞：英文名要整個字對上（Ali 不算 Alibaba 裡的），中文直接找 */
export function containsTerm(text: string, term: string): boolean {
  const t = term.trim();
  if ([...t].length < 2) return false;
  if (isLatin(t)) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(`(^|[^A-Za-z])${esc}($|[^A-Za-z])`, "i").test(text);
  }
  return lower(text).includes(lower(t));
}

/** 一句文字裡出現的詞（照名單的寫法） */
export function termsIn(text: string, terms: string[]): string[] {
  return [...new Set(terms.filter((t) => containsTerm(text, t)))];
}

/**
 * 大寫開頭、不在常見字表、也不在名單裡的英文字（可能是名單上沒有、或被聽錯的人名，例如 Diana）。
 * 為了少標：只看「單獨夾在中文裡」或「接在小寫字後面當結尾」的字；
 * 整句都是拉丁字母時的句首字、後面緊接著另一個英文字的（After that、It's okay，多半是英文句子的開頭），
 * 或前面是另一個大寫字的（Times Square、Pasar Seni，多半是地名、店名）不算。全大寫的縮寫（LRT、CCY）也不算。
 */
export function unknownCapitalized(text: string, known: string[]): string[] {
  const knownSet = new Set(known.flatMap((k) => k.split(/\s+/)).map(lower));
  const words = [...text.matchAll(/[A-Za-z][A-Za-z'’]*/g)].map((m) => ({ w: m[0], at: m.index ?? 0 }));
  const out: string[] = [];
  const latinOnly = !/[\u3400-\u9fff]/u.test(text);
  words.forEach(({ w, at }, i) => {
    if (!/^[A-Z][a-z]/.test(w) || w.length < 3) return;
    // 整句都是拉丁字母時，句首那個字的大寫只是句首（Maybe、Relax）
    if (latinOnly && i === 0) return;
    if (COMMON_CAPITALIZED.has(lower(w).replace(/’/g, "'")) || knownSet.has(lower(w))) return;
    const next = words[i + 1];
    const prev = words[i - 1];
    // 和下一個字之間只有空白：同一個英文片語
    if (next && /^\s+$/.test(text.slice(at + w.length, next.at))) return;
    if (prev && /^\s+$/.test(text.slice(prev.at + prev.w.length, at)) && /^[A-Z]/.test(prev.w)) return;
    out.push(w);
  });
  return out;
}

// 數字：阿拉伯數字、RM、中文數字串（單獨一個「一」不算，例如「一起」「一樣」「一個」太常見）、馬來文和英文的大數字和金額字
const CJK_NUM = /[零〇一二兩三四五六七八九十百千萬億]{2,}|[二兩三四五六七八九十百千萬億]/u;
const CJK_NUM_IDIOMS = /一[起樣直定下點些切般邊半會向共同時樣]|萬一|統一|唯一|第一次|一一|不三不四|亂七八糟|七嘴八舌|十分|三明治|千萬|百貨|萬事|百分百/gu;
const UNIT_AFTER = /[零〇一二兩三四五六七八九十百千萬億\d]\s*(塊|蚊|令吉|馬幣|歲|年|月|號|日|點|分|秒|個小時|小時|天|週|星期|公里|公斤|巴仙|%|倍|次|人|元|千|萬|百)/u;
const LONE_ONE = /(?<![零〇一二兩三四五六七八九十百千萬億\d])一(?![零〇一二兩三四五六七八九十百千萬億\d])/gu;
const LATIN_NUM = /\b(rm|ringgit|sen|ratus|ribu|juta|hundred|thousand|million|percent|peratus|pukul|o'clock)\b/i;

/** 這句有沒有數字、金額、時間；回傳找到的那一段（給 flagNotes 用），沒有回傳 null */
export function numberIn(text: string): string | null {
  const d = text.match(/\d+(?:[.,]\d+)?/);
  if (d) return d[0];
  const l = text.match(LATIN_NUM);
  if (l) return l[0];
  // 單獨一個「一」（一天、一次、一個小時）太常見，不算；一千、十一、一點五這種前後有數字的照算
  const cleaned = text.replace(CJK_NUM_IDIOMS, "　").replace(LONE_ONE, "　");
  const u = cleaned.match(UNIT_AFTER);
  if (u) return u[0];
  const c = cleaned.match(CJK_NUM);
  return c ? c[0] : null;
}

const QUESTION_END = /[？?]\s*$/;
const LAUGH = /\(\s*(笑|laughs?|laughter|笑聲)\s*\)|\[\s*(笑|laughs?|laughter)\s*\]|哈哈哈/i;
const PURE_FILLER = /^[嗯哦對喔噢啊呃欸]+$/u;
/** 接著講下去的開頭（「然後哦」「我跟你講」），不是反應 */
const CONTINUES = /^(然後|所以|因為|可是|但是|就是|其實|另外|我跟你講|他會|那個)/u;

/**
 * 笑點、關鍵句（簡單訊號，寧可少標）：
 * 1. 片頭預告和正片配得上的句子（introPairs，前 introSec 秒；預告挑的通常是笑點或關鍵句），兩處都標。
 * 2. 有一家在下一句聽到笑聲（「(笑)」「(laughs)」「哈哈哈」），這句標。
 * 3. 問句後馬上（0.5 秒內）接一句很短（4 個字以內）、不是單純「嗯哦對」、也不是「然後」「我跟你講」這種接著講下去的開頭，
 *    而且有說話者資訊時是另一個人講的，反應那句標。
 */
export function punchlineReasons(lines: LineRecord[], introSec = 90): Map<number, string> {
  const out = new Map<number, string>();
  for (const p of introPairs(lines.map((l) => ({ start: l.start, text: l.source })), introSec)) {
    out.set(p.intro, "片頭預告重播的句子");
    out.set(p.main, "片頭預告有重播這句");
  }
  lines.forEach((l, i) => {
    if (i > 0 && l.candidates.some((c) => LAUGH.test(c.text)) && !out.has(i - 1)) out.set(i - 1, "下一句有笑聲");
    const prev = lines[i - 1];
    if (!prev || out.has(i)) return;
    const bare = l.source.replace(/[\s\p{P}]/gu, "");
    const quick = l.start - prev.end <= 0.5;
    const otherSpeaker = !l.speaker || !prev.speaker || l.speaker !== prev.speaker;
    if (QUESTION_END.test(prev.source) && quick && otherSpeaker && displayLength(l.source) <= 4 && bare && !PURE_FILLER.test(bare) && !CONTINUES.test(bare)) out.set(i, "問句後的短反應");
  });
  return out;
}

/**
 * 算旗標。只動 MANAGED_FLAGS 裡的旗標（先拿掉再重算），其他旗標保留，所以可以重跑。
 * - name：任一家寫出名單上的名字，但不是每一家都寫了同樣的名字（各家一致的名單人名不標，避免標太多）；
 *   或任一家有大寫開頭、不在名單也不在常見字表的英文字（可能是名單上沒有、或被聽錯的人名）。
 * - brand：任一家寫出品牌或節目名（不管各家一不一致）。
 * - number：任一家有數字、金額、時間（numberIn）。
 * - punchline：見 punchlineReasons。
 * - foreign：語言不是華文。
 * - short：停留不到最短時間。long：中文超過字數上限，或馬來文、英文句超過 msMaxChars 字元。
 * - lang-unsure：照字面分不出語言（detectLang 的 unsure）；Opus 或人已經決定的句子不標。
 */
export function computeFlags(lines: LineRecord[], ctx: FlagContext): LineRecord[] {
  const names = (ctx.names ?? []).map((n) => n.trim()).filter((n) => [...n].length >= 2);
  const brands = (ctx.brands ?? []).map((n) => n.trim()).filter((n) => [...n].length >= 2);
  const punch = punchlineReasons(lines, ctx.introSec ?? 90);
  const norm = (s: string) => normalizeForCompare(s, ctx.normalize);
  return lines.map((l0, i) => {
    const notes = { ...l0.flagNotes };
    for (const f of MANAGED_FLAGS) delete notes[f];
    let l: LineRecord = { ...l0, flags: l0.flags.filter((f) => !MANAGED_FLAGS.includes(f)) };
    const add = (f: LineFlag, note?: string) => {
      l = addFlag(l, f);
      if (note) notes[f] = note;
    };
    const texts = [l.source, ...l.candidates.map((c) => c.text)].filter((t) => t.trim());
    // 比較各家寫的人名前，先轉繁體、套用名詞表的「聽錯=正確」：各家都寫成同一個錯寫的，名詞表層會改好，不用再標
    const voices = l.candidates.filter((c) => c.text.trim()).map((c) => ({ ...c, text: unifyForNames(c.text, ctx.normalize) }));

    // 人名
    const found = new Set(texts.flatMap((t) => termsIn(t, names)));
    if (found.size) {
      const perVoice = voices.map((c) => termsIn(c.text, names).map(norm).sort().join("|"));
      const allSame = voices.length >= 2 && perVoice.every((v) => v === perVoice[0]) && perVoice[0] !== "" && termsIn(l.source, names).map(norm).sort().join("|") === perVoice[0];
      if (!allSame) add("name", voices.length >= 2 ? `${[...found].join("、")}：不是每一家都寫一樣` : `${[...found].join("、")}：只有一家，沒辦法比對`);
    }
    if (ctx.guessNames !== false && !l.flags.includes("name")) {
      const unknown = [...new Set(texts.flatMap((t) => unknownCapitalized(t, [...names, ...brands])))];
      if (unknown.length) add("name", `${unknown.join("、")} 不在名單上，可能是人名`);
    }
    // 品牌
    const brandHits = [...new Set(texts.flatMap((t) => termsIn(t, brands)))];
    if (brandHits.length) add("brand", brandHits.join("、"));
    // 數字
    for (const t of texts) {
      const n = numberIn(t);
      if (n) {
        add("number", n);
        break;
      }
    }
    // 笑點
    const p = punch.get(i);
    if (p) add("punchline", p);
    // 語言
    const lang = l.lang ?? detectLang(l.source).lang;
    if (lang !== "zh") add("foreign");
    const decided = l.decision?.by === "opus" || l.decision?.by === "human";
    if (!decided && detectLang(l.source).unsure) add("lang-unsure");
    // 長短
    const dur = l.end - l.start;
    if (dur < ctx.limits.minDuration - 0.001) add("short", `${dur.toFixed(2)} 秒`);
    if (lang === "zh") {
      const n = displayLength(l.source);
      if (n > ctx.limits.maxChars) add("long", `${n} 字`);
    } else if (ctx.limits.msMaxChars) {
      const n = [...l.source].length;
      if (n > ctx.limits.msMaxChars) add("long", `${n} 個字元`);
    }
    if (Object.keys(notes).length) l.flagNotes = notes;
    else delete l.flagNotes;
    return l;
  });
}

/** 比較人名用：轉繁體、套用名詞表的「聽錯=正確」（英文整個字對上） */
function unifyForNames(text: string, o: NormalizeOptions = {}): string {
  let t = o.toTraditional ? o.toTraditional(text) : text;
  for (const [from, to] of o.replacements ?? []) {
    if (!from || !containsTerm(t, from)) continue;
    if (isLatin(from)) {
      const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      t = t.replace(new RegExp(`(^|[^A-Za-z])${esc}(?=$|[^A-Za-z])`, "gi"), (_m, pre: string) => pre + to);
    } else t = t.split(from).join(to);
  }
  return t;
}

/** 這句有沒有高風險旗標 */
export const isHighRisk = (l: LineRecord) => l.flags.some((f) => HIGH_RISK_FLAGS.includes(f));

/** 篩選：有某個旗標的句子 */
export const linesWithFlag = (lines: LineRecord[], f: LineFlag) => lines.filter((l) => l.flags.includes(f));

/** 每個旗標標了幾句 */
export function flagCounts(lines: LineRecord[]): Partial<Record<LineFlag, number>> {
  const out: Partial<Record<LineFlag, number>> = {};
  for (const l of lines) for (const f of l.flags) out[f] = (out[f] ?? 0) + 1;
  return out;
}
