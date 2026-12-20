// 華馬混講：每句字幕標出實際講的是華文還是馬來文。
import { type PunctMode, cleanText } from "./presets";
import type { Subtitle, Translation } from "./srt";

export type SpokenLang = "zh" | "ms";
export const MIXED = "zh+ms";
/** 混講時把馬來文翻成中文的風格 */
export const MIXED_ZH_STYLE = "自然的繁體中文口語，照馬來西亞華人的說法，不要逐字翻";
export const LANG_LABEL: Record<SpokenLang, string> = { zh: "華", ms: "馬" };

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
  if (ratio <= 0.2) return { lang: "ms", unsure: latinWords < 2 && cjk === 0 && text.trim().length < 6 };
  return { lang: ratio >= 0.45 ? "zh" : "ms", unsure: true };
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

/** 馬來文的行用半形標點，不要套中文字幕的全形問號規則。 */
export function cleanForLang(text: string, punct: PunctMode, lang?: SpokenLang): string {
  if (lang !== "ms" || punct === "keep") return cleanText(text, punct);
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

/** 混講的雙語結果：講的那個語言放原話，另一個語言放翻譯。 */
export function mixedPair(original: string, lang: SpokenLang, translated: { zh?: string; ms?: string }): { zh: string; ms: string } {
  return lang === "zh" ? { zh: original, ms: translated.ms ?? "" } : { zh: translated.zh ?? "", ms: original };
}

/** 華馬混講：講的那個語言放原話（不用翻譯結果），另一個語言用翻譯。langs 沒給就從字面判斷。 */
export function keepSpokenLines(subs: Subtitle[], trans: Translation[], langs?: ("zh" | "ms")[]): Translation[] {
  return subs.map((s, i) => {
    const t = trans[i] ?? ({ original: s.text } as Translation);
    const lang = langs?.[i] ?? detectLang(s.text).lang;
    const failed = (v?: string) => !v || v.startsWith("[翻譯失敗]") || v === "[System Error]";
    const out: Translation = { ...t };
    if (lang === "zh") out["繁體中文"] = s.text;
    else out["馬來語"] = s.text;
    // 另一個語言如果翻譯失敗，留著失敗標記讓人看到
    if (lang === "zh" && failed(t["馬來語"])) out["馬來語"] = t["馬來語"] ?? "[翻譯失敗]";
    if (lang === "ms" && failed(t["繁體中文"])) out["繁體中文"] = t["繁體中文"] ?? "[翻譯失敗]";
    return out;
  });
}
