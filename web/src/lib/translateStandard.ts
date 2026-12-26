import { malayBudget } from "./checks";
import { glossaryEntries, glossaryPairs, loadGlossary } from "./glossary";
import type { SpokenLang } from "./lang";
import { getPreset, parseSrtTime, registerOf, variantPairs } from "./presets";
import type { Subtitle } from "./srt";
import type { ZhMsSetup } from "./zhms";

/** 一句 SRT 的停留時間（秒） */
function duration(s: Subtitle): number {
  const [a, b] = s.timestamp.split("-->");
  return Math.max(0, parseSrtTime(b ?? "") - parseSrtTime(a ?? ""));
}

/**
 * 套用 CCY 長影片標準時的翻譯設定：中文行原樣保留、只翻馬來文；
 * 帶馬來文規則、人稱語體、中馬對照表、這集人名、每句的字元上限。
 */
export function standardOptions(subs: Subtitle[], langs: SpokenLang[] | undefined, style: string): ZhMsSetup {
  const preset = getPreset("ccy-long");
  const malay = preset.malay!;
  const glossary = loadGlossary("ccy-long");
  const entries = glossaryEntries(glossary);
  const budgets: Record<string, number> = {};
  subs.forEach((s) => (budgets[s.id] = malayBudget(duration(s), malay).max));
  const setup: ZhMsSetup = {
    rules: malay.rules,
    register: registerOf(malay),
    contLower: malay.contLower === true,
    pairs: glossaryPairs(glossary),
    misheard: entries.flatMap((e) => e.misheard.map((m) => [m, e.zh] as [string, string])),
    budgets,
    langs,
    variants: variantPairs(preset.variants),
    style,
    people: entries.filter((e) => e.group === "people").map((e) => (e.ms && e.ms !== e.zh ? `${e.zh} → ${e.ms}` : e.zh)),
  };
  return setup;
}
