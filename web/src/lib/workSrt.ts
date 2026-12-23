// 自動存檔、紀錄裡那份工作的 SRT：和下載頁大按鈕給的一樣。馬來文寫好了就是雙語，不能悄悄變成只有中文。
import { defaultOutput, isOutput } from "./output";
import { exportIssues, linesToSrt, lockNew } from "./pipeline/lock";
import { linesFor } from "./pipeline/otherLang";
import { isCcy, normalizePresetId } from "./presets";
import { cuesToSrt } from "./transcribe";
import { CCY_COLOR } from "./translator";
import type { SavedWork } from "./work";

export function savedSrt(w: Pick<SavedWork, "cues" | "episode" | "output" | "presetId">): string {
  const preset = normalizePresetId(w.presetId);
  const out = isOutput(w.output) ? w.output : preset ? defaultOutput(preset) : null;
  if (!w.episode || out?.kind !== "to") return cuesToSrt(w.cues);
  const lines = linesFor({ ...w.episode, lines: lockNew(w.episode.lines) }, out.lang);
  // 還沒翻完：給校對好的那一行，不要夾著「還沒翻」
  if (exportIssues(lines, "bilingual").missing || !lines.some((l) => l.ms?.text?.trim())) return cuesToSrt(w.cues);
  const zhRow = w.episode.zhMain || (preset && isCcy(preset)) ? "zh" : "source";
  return linesToSrt(lines, "bilingual", { to: out.lang, zhRow, ...(out.withZh ? {} : { rows: ["ms" as const] }), ...(preset === "ccy-long" ? { color: CCY_COLOR } : {}) });
}
