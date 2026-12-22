// 華馬混講：每句字幕標出實際講的是華文、馬來文還是英文。
import { type PunctMode, cleanText, keepNumberMarks } from "./presets";
import type { Subtitle, Translation } from "./srt";

export type SpokenLang = "zh" | "ms" | "en";
export const SPOKEN_LANGS: SpokenLang[] = ["zh", "ms", "en"];
export const MIXED = "zh+ms";
/** 沒選語言時照風格：一般長片當中文，其他當華馬混講 */
export const defaultLanguage = (preset: string) => (preset === "long" ? "zh" : MIXED);
/** 混講時把馬來文翻成中文的風格 */
export const MIXED_ZH_STYLE = "自然的繁體中文口語，照馬來西亞華人的說法，不要逐字翻";
export const LANG_LABEL: Record<SpokenLang, string> = { zh: "華", ms: "馬", en: "英" };
export const LANG_NAME: Record<SpokenLang, string> = { zh: "華文", ms: "馬來文", en: "英文" };
/** 校對畫面按語言標記時的順序：華 → 馬 → 英 → 華 */
export const nextLang = (l: SpokenLang): SpokenLang => SPOKEN_LANGS[(SPOKEN_LANGS.indexOf(l) + 1) % SPOKEN_LANGS.length];
export const isSpokenLang = (v: unknown): v is SpokenLang => v === "zh" || v === "ms" || v === "en";

// 分辨英文和馬來文用的常見小字（兩邊都會講的 OK、la 之類不算）
const EN_WORDS = new Set(
  "i i'm im you your we they he she it it's is are was were am be the a an and or but so of to for with in on at that this what do does did don't dont can can't cant will would just like know think really very my me oh god yeah yes no not have has had there here all one get go going want right okay sorry because about how why when where maybe same then after next time also everything anything something nothing favorite".split(" "),
);
const MS_WORDS = new Set(
  "saya aku awak kau kamu kita kami dia mereka tak tidak nak mahu mau ada ini itu yang dan ke di dari dengan apa mana boleh sudah dah lah pun juga macam tadi pergi makan orang janji atau untuk sebab kalau jadi bila lagi betul cakap sini sana nanti sangat banyak sikit lepas tu ni ya ke bukan belum masih kena buat tengok jom suka balik dulu esok semalam pukul".split(" "),
);

/** 一句拉丁字母寫的話比較像英文還是馬來文；分不出來就當馬來文、標不確定 */
export function latinLang(text: string): { lang: "ms" | "en"; unsure: boolean; hits: number } {
  const words = (text.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []).map((w) => w.replace(/’/g, "'"));
  let en = 0;
  let ms = 0;
  for (const w of words) {
    if (EN_WORDS.has(w)) en++;
    if (MS_WORDS.has(w)) ms++;
  }
  const hits = en + ms;
  // 只差一個字、兩邊都有，就是沒把握
  if (en > ms) return { lang: "en", unsure: en - ms < 2 && ms > 0, hits };
  if (ms > en) return { lang: "ms", unsure: ms - en < 2 && en > 0, hits };
  return { lang: "ms", unsure: true, hits };
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const LATIN_WORD = /[A-Za-z][A-Za-z'-]*/g;

/**
 * 從字幕文字猜語言：數中文字和拉丁字母單字。
 * 中文佔五成五以上算華文，兩成以下算馬來文，中間的（例如「那個 makan sini atau bungkus」）或太短的標成不確定。
 * 華文句子裡夾幾個英文或馬來文詞很常見，所以中文字只要夠多就算華文。
 */
export function detectLang(text: string): { lang: SpokenLang; unsure: boolean } {
  const cjk = [...text].filter((c) => CJK.test(c)).length;
  const latinWords = (text.match(LATIN_WORD) ?? []).length;
  // 一個馬來文單字大約佔一個半中文字的份量
  const total = cjk + latinWords * 1.5;
  if (!total) return { lang: "zh", unsure: true };
  const ratio = cjk / total;
  if (ratio >= 0.55) return { lang: "zh", unsure: cjk < 2 };
  const latin = latinLang(text);
  if (ratio <= 0.2) {
    const short = latinWords < 2 && cjk === 0 && text.trim().length < 6;
    // 一個常見小字都沒有（例如地名、人名、"car park"）分不出英文還是馬來文：先當馬來文，標不確定讓 Claude 或人確認
    return { lang: latin.lang, unsure: short || latin.unsure };
  }
  return { lang: ratio >= 0.45 ? "zh" : latin.lang, unsure: true };
}

type WithLang = { text: string; lang?: SpokenLang; langUnsure?: boolean };

/** 幫還沒標語言的句子標上。 */
export function labelLangs<T extends WithLang>(cues: T[]): T[] {
  return cues.map((c) => {
    if (c.lang) return c;
    const d = detectLang(c.text);
    return { ...c, lang: d.lang, langUnsure: d.unsure };
  });
}

/** 兩句合成一句時的語言：一樣就沿用，不一樣就重新猜並標成不確定。 */
export function mergedLang(a: WithLang, b: WithLang, text: string): Pick<WithLang, "lang" | "langUnsure"> {
  if (!a.lang && !b.lang) return {};
  if (a.lang === b.lang) return { lang: a.lang, langUnsure: !!(a.langUnsure || b.langUnsure) };
  return { lang: detectLang(text).lang, langUnsure: true };
}

/** 馬來文、英文的行用半形標點，不要套中文字幕的全形問號規則。 */
export function cleanForLang(text: string, punct: PunctMode, lang?: SpokenLang): string {
  if (!lang || lang === "zh" || punct === "keep") return cleanText(text, punct);
  return keepNumberMarks(text, (t) => cleanForeign(t, punct));
}

function cleanForeign(text: string, punct: PunctMode): string {
  let t = text.replace(/\s+/g, " ").trim();
  t = t.replace(/^[—–-]+\s*/, "");
  if (punct === "basic") return t.replace(/[,.;]+$/, "").trim();
  return t
    .replace(/[，、；：,;:]+/g, " ")
    .replace(/[。！!…～~]+/g, " ")
    .replace(/(\D)\.(?=\s|$|[^\d])/g, "$1 ")
    .replace(/\s*[？?]+/g, "?")
    .replace(/\s+/g, " ")
    .trim();
}

/** 混講的雙語結果：講華文或馬來文的放原話，另一個語言放翻譯；講英文的兩行都放翻譯。 */
export function mixedPair(original: string, lang: SpokenLang, translated: { zh?: string; ms?: string }): { zh: string; ms: string } {
  if (lang === "zh") return { zh: original, ms: translated.ms ?? "" };
  if (lang === "ms") return { zh: translated.zh ?? "", ms: original };
  return { zh: translated.zh ?? "", ms: translated.ms ?? "" };
}

/**
 * 華馬混講：講的那個語言放原話（不用翻譯結果），另一個語言用翻譯；講英文的句子兩行都用翻譯。
 * langs 沒給就從字面判斷。
 */
export function keepSpokenLines(subs: Subtitle[], trans: Translation[], langs?: SpokenLang[]): Translation[] {
  return subs.map((s, i) => {
    const t = trans[i] ?? ({ original: s.text } as Translation);
    const lang = langs?.[i] ?? detectLang(s.text).lang;
    const failed = (v?: string) => !v || v.startsWith("[翻譯失敗]") || v === "[System Error]";
    const out: Translation = { ...t };
    if (lang === "zh") out["繁體中文"] = s.text;
    else if (lang === "ms") out["馬來語"] = s.text;
    // 要翻的語言如果翻譯失敗，留著失敗標記讓人看到
    if (lang !== "zh" && failed(t["繁體中文"])) out["繁體中文"] = t["繁體中文"] ?? "[翻譯失敗]";
    if (lang !== "ms" && failed(t["馬來語"])) out["馬來語"] = t["馬來語"] ?? "[翻譯失敗]";
    return out;
  });
}

/** 只有中文的 SRT 裡，講馬來文或英文的句子要怎麼寫 */
export type ForeignMode = "keep" | "mark" | "blank";
export const FOREIGN_MODES: { value: ForeignMode; label: string }[] = [
  { value: "mark", label: "原話前面標「待翻譯」" },
  { value: "keep", label: "只寫原話" },
  { value: "blank", label: "只寫「待翻譯」" },
];
export const TO_TRANSLATE = "〔待翻譯〕";

/**
 * 轉錄步驟下載的「只有中文」字幕：講華文的句子照寫；講馬來文、英文的句子還沒有中文意思，
 * 照選的方式保留原話或標成待翻譯，讓人知道這些句子還要翻。
 */
export function zhOnlyText(c: { text: string; lang?: SpokenLang }, mode: ForeignMode): string {
  if (!c.lang || c.lang === "zh" || mode === "keep") return c.text;
  return mode === "blank" ? TO_TRANSLATE : `${TO_TRANSLATE}${c.text}`;
}
