// 專有名詞表：每個斷句風格各有一份，分組存在瀏覽器裡。
// 一行一個詞；「聽錯的寫法=正確寫法」會在字幕裡直接取代，其他的詞會交給轉錄服務辨認、交給 Claude 校對時照著寫。
import { parseKeywordRules } from "./exactsub";
import type { PresetId } from "./presets";

export type GlossaryGroup = "pairs" | "people" | "brands" | "malaysia" | "other";
export type Glossary = Record<GlossaryGroup, string>;

export const GROUP_LABELS: Record<GlossaryGroup, { title: string; hint: string }> = {
  pairs: { title: "中馬對照表", hint: "一行一組「中文 | 馬來文」，翻譯和交片前檢查會照這張表；來賓照英文名的兩邊寫一樣" },
  people: { title: "主持人和固定來賓", hint: "每集都會出現的人名" },
  brands: { title: "公司和品牌", hint: "節目、公司、店名、App" },
  malaysia: { title: "馬來西亞專有名詞", hint: "地名、民族、食物、交通、貨幣" },
  other: { title: "其他", hint: "常被聽錯的詞，可以寫成「聽錯=正確」" },
};
export const GROUPS = Object.keys(GROUP_LABELS) as GlossaryGroup[];

const EMPTY: Glossary = { pairs: "", people: "", brands: "", malaysia: "", other: "" };

// CCY 的預設名單：取自 CCY 定稿字幕裡出現的公開名稱，以及原本 SubtitleX 錯字修正的詞彙表
// 對照表取自 Leon 的「長影片字幕標準」
const CCY: Glossary = {
  pairs: ["西西歪 | CCY", "小胖 | Lim Li", "種族奇事 | Kisah Pelik Kaum"].join("\n"),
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
    if (v) {
      const saved = JSON.parse(v) as Partial<Glossary>;
      // 舊版存的表沒有對照表，用預設的補上
      return { ...EMPTY, pairs: defaultGlossary(id).pairs, ...saved };
    }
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

/** 一行「中文 | 馬來文」（也接受全形｜和 tab）；只寫一邊就兩邊一樣 */
export function parsePairs(text: string): [string, string][] {
  return text
    .split("\n")
    .map((l) => l.split(/\s*[|｜\t]\s*/).map((x) => x.trim()))
    .filter((p) => p[0])
    .map((p) => [p[0], p[1] || p[0]] as [string, string]);
}

/** 這一集的人名：逗號、頓號或換行分隔；可以寫成「中文名|馬來文名」 */
export function episodeNames(raw: string): string[] {
  return episodePairs(raw).map(([zh]) => zh);
}

export function episodePairs(raw: string): [string, string][] {
  return parsePairs(raw.split(/[,，、\n]/).join("\n"));
}

/** 中馬對照：表上的加上這集的人名 */
export function glossaryPairs(g: Glossary, names = ""): [string, string][] {
  return [...parsePairs(g.pairs ?? ""), ...episodePairs(names)];
}

/** 合併成一份規則：取代表 + 要保留的詞（對照表的中文也算） */
export function glossaryRules(g: Glossary, extraNames: string[] = []) {
  const text = [...GROUPS.filter((k) => k !== "pairs").map((k) => g[k]), parsePairs(g.pairs ?? "").map(([zh]) => zh).join("\n"), extraNames.join("\n")].join("\n");
  const rules = parseKeywordRules(text);
  const terms = [...new Set([...rules.keepTerms, ...rules.replacements.map(([, to]) => to)])];
  return { ...rules, terms };
}

export function countTerms(g: Glossary): number {
  return glossaryRules(g).terms.length;
}
