// 翻譯階段的設定（規則、對照表、人名、用字表）：網站的翻譯頁和命令列共用同一份，結果才會一樣。
import { type Glossary, glossaryEntries, glossaryPairs } from "../glossary";
import { type PresetId, getPreset, registerOf, variantPairs } from "../presets";
import { CCY_MALAY_STYLE } from "../translator";
import type { ZhMsSetup } from "../zhms";

/** 照 CCY 長影片的規則和給的名詞表組翻譯設定；extraPeople 是只有這集用的人名（中文行照原文寫，不翻） */
export function translationSetup(glossary: Glossary, o: { preset?: PresetId; style?: string; extraPeople?: string[] } = {}): Omit<ZhMsSetup, "budgets" | "langs"> {
  const preset = getPreset(o.preset ?? "ccy-long");
  const malay = (preset.malay ?? getPreset("ccy-long").malay)!;
  const entries = glossaryEntries(glossary);
  const people = entries.filter((e) => e.group === "people").map((e) => (e.ms && e.ms !== e.zh ? `${e.zh} → ${e.ms}` : e.zh));
  return {
    rules: malay.rules,
    register: registerOf(malay),
    contLower: malay.contLower === true,
    pairs: glossaryPairs(glossary),
    misheard: entries.flatMap((e) => e.misheard.map((m) => [m, e.zh] as [string, string])),
    variants: variantPairs(preset.variants),
    style: o.style ?? CCY_MALAY_STYLE,
    people: [...new Set([...people, ...(o.extraPeople ?? [])])],
  };
}
