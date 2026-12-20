// 專有名詞表：每個斷句風格各有一份，分組存在瀏覽器裡。
// 一行一個詞；「聽錯的寫法=正確寫法」會在字幕裡直接取代，其他的詞會交給轉錄服務辨認、交給 Claude 校對時照著寫。
import { parseKeywordRules } from "./exactsub";
import type { PresetId } from "./presets";

export type GlossaryGroup = "people" | "brands" | "malaysia" | "other";
export type Glossary = Record<GlossaryGroup, string>;

export const GROUP_LABELS: Record<GlossaryGroup, { title: string; hint: string }> = {
  people: { title: "主持人和固定來賓", hint: "每集都會出現的人名" },
  brands: { title: "公司和品牌", hint: "節目、公司、店名、App" },
  malaysia: { title: "馬來西亞專有名詞", hint: "地名、民族、食物、交通、貨幣" },
  other: { title: "其他", hint: "常被聽錯的詞，可以寫成「聽錯=正確」" },
};
export const GROUPS = Object.keys(GROUP_LABELS) as GlossaryGroup[];

const EMPTY: Glossary = { people: "", brands: "", malaysia: "", other: "" };

// CCY 的預設名單：取自 CCY 定稿字幕裡出現的公開名稱，以及原本 SubtitleX 錯字修正的詞彙表
const CCY: Glossary = {
  people: "",
  brands: ["CCY", "西西歪", "種族奇事", "ZUS", "Grab", "WhatsApp", "LINE"].join("\n"),
  malaysia: [
    "RM", "LRT", "MRT", "馬來西亞", "吉隆坡", "馬來人", "華人", "印度人", "嘛嘛", "椰漿飯", "雙威",
    "東馬", "沙巴", "沙拉越", "Sabah", "Sarawak", "Kuching", "Sibu", "Bintulu", "Niah", "Miri", "Limbang",
    "Long San", "Long Sukang", "Sarikei", "Telok Melano", "Kota Kinabalu", "Kudat", "Sandakan", "Tawau",
    "Semporna", "Kundasang", "Gunung Kinabalu", "Uma Belor", "Bidayuh", "Iban", "Melanau", "Kayan", "Kenyah",
    "Lun Bawang", "Dusun", "Rungus", "Orang Sungai", "Bajau",
  ].join("\n"),
  other: "",
};

export function defaultGlossary(id: PresetId): Glossary {
  return id === "ccy-long" ? { ...CCY } : { ...EMPTY };
}

const key = (id: PresetId) => `atsub.glossary.${id}`;

export function loadGlossary(id: PresetId): Glossary {
  try {
    const v = localStorage.getItem(key(id));
    if (v) return { ...EMPTY, ...(JSON.parse(v) as Partial<Glossary>) };
  } catch {
    // 用預設值
  }
  return defaultGlossary(id);
}

export function saveGlossary(id: PresetId, g: Glossary | null) {
  try {
    if (g) localStorage.setItem(key(id), JSON.stringify(g));
    else localStorage.removeItem(key(id));
  } catch {
    // 存不了就算了
  }
}

/** 這一集的人名：逗號、頓號或換行分隔 */
export function episodeNames(raw: string): string[] {
  return raw
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 合併成一份規則：取代表 + 要保留的詞 */
export function glossaryRules(g: Glossary, extraNames: string[] = []) {
  const text = [...GROUPS.map((k) => g[k]), extraNames.join("\n")].join("\n");
  const rules = parseKeywordRules(text);
  const terms = [...new Set([...rules.keepTerms, ...rules.replacements.map(([, to]) => to)])];
  return { ...rules, terms };
}

export function countTerms(g: Glossary): number {
  return glossaryRules(g).terms.length;
}
