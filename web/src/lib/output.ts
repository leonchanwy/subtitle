// 字幕要什麼語言（準備頁第一個要選的）：原文、中文、或翻譯成其他語言（可以上面加一行中文）。
// 不碰畫面，之後可以整塊搬進 Premiere 插件。
import type { Preset, PresetId } from "./presets";
import { isCcy, writingOf } from "./presets";

export type OutLang = "ms" | "en" | "id" | "ja" | "ko" | "th" | "vi" | "yue" | "de" | "fr" | "es";
export type Output =
  /** 講什麼寫什麼，幾種語言混著也照寫 */
  | { kind: "source" }
  /** 全部寫成中文 */
  | { kind: "zh" }
  /** 翻譯；withZh 是中文在上、翻譯在下 */
  | { kind: "to"; lang: OutLang; withZh: boolean };

/** cps：每秒最多幾個字，max：一行最多幾個字（日文、韓文、廣東話的字比較寬） */
export const OUT_LANGS: { value: OutLang; label: string; cps: number; max: number }[] = [
  { value: "ms", label: "馬來文", cps: 35, max: 50 },
  { value: "en", label: "英文", cps: 25, max: 50 },
  { value: "id", label: "印尼文", cps: 35, max: 50 },
  { value: "ja", label: "日文", cps: 10, max: 22 },
  { value: "ko", label: "韓文", cps: 14, max: 24 },
  { value: "th", label: "泰文", cps: 25, max: 42 },
  { value: "vi", label: "越南文", cps: 30, max: 50 },
  { value: "yue", label: "廣東話口語", cps: 9, max: 18 },
  { value: "de", label: "德文", cps: 25, max: 50 },
  { value: "fr", label: "法文", cps: 25, max: 50 },
  { value: "es", label: "西班牙文", cps: 25, max: 50 },
];
export const outLang = (v: OutLang) => OUT_LANGS.find((l) => l.value === v) ?? OUT_LANGS[0];

/** 沒選過時：CCY 長影片、節目短片的定稿是中文加馬來文，其他照原文 */
export const defaultOutput = (id: PresetId): Output => (isCcy(id) ? { kind: "to", lang: "ms", withZh: true } : { kind: "source" });

export function isOutput(v: unknown): v is Output {
  const o = v as Output | null;
  return !!o && (o.kind === "source" || o.kind === "zh" || (o.kind === "to" && OUT_LANGS.some((l) => l.value === o.lang) && typeof o.withZh === "boolean"));
}

const KEY = "atsub.output";
/** 每個風格各記一個 */
export function loadOutput(id: PresetId): Output {
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}.${id}`) ?? "null");
    if (isOutput(v)) return v;
  } catch {
    // 用預設值
  }
  return defaultOutput(id);
}
/** 點「翻譯」時用上次選的語言，不要每次都跳回馬來文 */
export function lastTranslation(id: PresetId): Output {
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}.last.${id}`) ?? "null");
    if (isOutput(v) && v.kind === "to") return v;
  } catch {
    // 用預設值
  }
  return { kind: "to", lang: "ms", withZh: true };
}
export function saveOutput(id: PresetId, o: Output) {
  try {
    localStorage.setItem(`${KEY}.${id}`, JSON.stringify(o));
    if (o.kind === "to") localStorage.setItem(`${KEY}.last.${id}`, JSON.stringify(o));
  } catch {
    // 存不了就算了
  }
}

/** AI 要怎麼寫：原文就照講的語言；要中文或翻譯都先寫成中文給人看。CCY 有自己的中文寫法 */
export function writingFor(preset: Preset, o: Output): "ccy" | "zh" | "general" {
  if (o.kind === "source") return "general";
  return preset.writing === "ccy" ? "ccy" : "zh";
}
/** 這次跑用的風格：寫法照輸出語言（和風格原本的一樣就不動，之前存下來的設定才認得出是同一份） */
export function presetFor(preset: Preset, o: Output): Preset {
  const writing = writingFor(preset, o);
  return writing === writingOf(preset) ? preset : { ...preset, writing };
}

/** 畫面上怎麼叫翻譯的那一行：雙語叫「第二行」，只有一行的才寫語言 */
export const rowName = (lang: OutLang, withZh: boolean) => (withZh ? "第二行" : outLang(lang).label);
/** 按鈕、標題上做的事：「做雙語」「寫英文」 */
export const makeName = (lang: OutLang, withZh: boolean) => (withZh ? "做雙語" : `寫${outLang(lang).label}`);

export function outputName(o: Output): string {
  if (o.kind === "source") return "原文";
  if (o.kind === "zh") return "中文";
  if (!o.withZh) return outLang(o.lang).label;
  // 平常就是「雙語」；第二行換成別的語言才寫出是哪一種
  return o.lang === "ms" ? "雙語" : `雙語（${outLang(o.lang).label}）`;
}
