// 自動存檔、紀錄裡那份工作的 SRT：和下載頁大按鈕給的一樣。馬來文寫好了就是雙語，不能悄悄變成只有中文。
import { defaultOutput, isOutput } from "./output";
import { exportIssues, linesToSrt, lockNew } from "./pipeline/lock";
import { linesFor } from "./pipeline/otherLang";
import { isCcy, normalizePresetId } from "./presets";
import { cuesToSrt } from "./transcribe";
import { CCY_COLOR } from "./translator";
import { isBlank, rowsText } from "./twoRows";
import type { SavedWork } from "./work";

/** 這份字幕寫了什麼（時間、字、翻譯）。只是打開看過、看到哪裡不一樣不算 */
export const textOf = (w: Pick<SavedWork, "cues" | "episode">): string =>
  JSON.stringify([w.cues.map((c) => [c.start, c.end, rowsText(c)]), w.episode?.lines.map((l) => [l.start, l.end, l.source, l.zh?.text, l.ms?.text])]);

export function savedSrt(work: Pick<SavedWork, "cues" | "episode" | "output" | "presetId">): string {
  // 清單裡刪光字的那幾句就是不要的，不要拿最早聽到的原話補回來
  const gone = new Set(work.cues.filter(isBlank).map((c) => c.id));
  const w = { ...work, cues: work.cues.filter((c) => !isBlank(c)), ...(work.episode ? { episode: { ...work.episode, lines: work.episode.lines.filter((l) => !gone.has(l.id)) } } : {}) };
  const preset = normalizePresetId(w.presetId);
  const out = isOutput(w.output) ? w.output : preset ? defaultOutput(preset) : null;
  if (!w.episode || out?.kind !== "to") return cuesToSrt(w.cues);
  const lines = linesFor({ ...w.episode, lines: lockNew(w.episode.lines) }, out.lang);
  // 還沒翻完：給校對好的那一行，不要夾著「還沒翻」
  if (exportIssues(lines, "bilingual").missing || !lines.some((l) => l.ms?.text?.trim())) return cuesToSrt(w.cues);
  const zhRow = w.episode.zhMain || (preset && isCcy(preset)) ? "zh" : "source";
  return linesToSrt(lines, "bilingual", { to: out.lang, zhRow, ...(out.withZh ? {} : { rows: ["ms" as const] }), ...(preset === "ccy-long" ? { color: CCY_COLOR } : {}) });
}
