// 鎖定原文和輸出：原文（照實際講的話）鎖定了才翻譯；鎖定後再改原文，中文和馬來文自動標成需要更新。
// 三種 SRT（原話版、全中文版、雙語）都從同一份 LineRecord 產生，不重新呼叫模型。說話者不寫進字幕。
import type { OutLang } from "../output";
import { noBlankRows } from "../twoRows";
import type { LineRecord, TranslatedLine } from "./types";

/**
 * 鎖定原文。沒給 ids 就鎖全部有原文的句子。
 * 鎖定時，講的語言那一行直接等於原文：講華文的句子 zh 等於原文，講馬來文的句子 ms 等於原文（不用翻譯）。
 */
export function lockLines(lines: LineRecord[], ids?: string[]): LineRecord[] {
  const want = ids ? new Set(ids) : null;
  return lines.map((l) => {
    if ((want && !want.has(l.id)) || !l.source.trim()) return l;
    return syncSpokenRow({ ...l, locked: true });
  });
}

/** 只鎖還沒鎖的句子；已經鎖好、翻好的原樣留著（lockLines 會把講的語言那一行重設成原文） */
export const lockNew = (lines: LineRecord[]): LineRecord[] => lockLines(lines, lines.filter((l) => !l.locked).map((l) => l.id));

/** 解除鎖定（翻譯結果保留，但之後改原文會標成要更新） */
export function unlockLines(lines: LineRecord[], ids?: string[]): LineRecord[] {
  const want = ids ? new Set(ids) : null;
  return lines.map((l) => (want && !want.has(l.id) ? l : { ...l, locked: false }));
}

/**
 * 講的語言那一行等於原文（華文句的 zh、馬來文句的 ms）。
 * keepStale：那一行原本是模型寫的（例如全中文版把華文句裡夾雜的外語詞寫成中文），改原文後標成要更新。
 */
function syncSpokenRow(l: LineRecord, keepStale = false): LineRecord {
  const lang = l.lang ?? "zh";
  if (lang === "zh") return { ...l, zh: { text: l.source, ...(keepStale && l.zh?.model ? { stale: true } : {}) } };
  if (lang === "ms") return { ...l, ms: { text: l.source, ...(keepStale && l.ms?.model ? { stale: true } : {}) } };
  return l;
}

/** 原文鎖定了才能翻譯 */
export const canTranslate = (l: LineRecord) => !!l.locked && !!l.source.trim();

/**
 * 改原文（人在校對頁改字，或重新判斷後改了定案）。舊的原文存進 before（只存第一次改之前的，方便復原），
 * decision 改成 by human，status reviewed。
 * 已經鎖定的句子：講的語言那一行跟著改，另一個語言的翻譯標成 stale（需要更新）；改了語言也一樣處理。
 * 時間碼不變。
 */
export function editSource(l: LineRecord, text: string, o: { lang?: LineRecord["lang"]; by?: "human" | "opus" | "glossary" } = {}): LineRecord {
  const lang = o.lang ?? l.lang;
  if (text === l.source && lang === l.lang) return l;
  const by = o.by ?? "human";
  let out: LineRecord = {
    ...l,
    source: text,
    lang,
    before: l.before ?? l.source,
    ...(by === "human" ? { decision: { by: "human", confidence: "high" }, status: "reviewed" } : {}),
  };
  if (!l.locked) return out;
  const stale = (t: TranslatedLine | null | undefined): TranslatedLine | null | undefined => (t ? { ...t, stale: true } : t);
  out = { ...out, zh: stale(out.zh), ms: stale(out.ms) };
  return syncSpokenRow(out, true);
}

/**
 * 改中文行（一次寫定稿的流程，校對頁改的是全中文版）。中文行變成人改的；馬來文行標成要更新。
 * 原話本來就和中文行一樣（整句華語）時跟著改，不一樣（外語句、夾雜外語）時留著聽到的原話。
 */
export function editZh(l: LineRecord, text: string, o: { lang?: LineRecord["lang"] } = {}): LineRecord {
  const now = l.zh?.text ?? l.source;
  const lang = o.lang ?? l.lang;
  if (text === now && lang === l.lang) return l;
  return {
    ...l,
    ...(l.source === now ? { source: text } : {}),
    lang,
    before: l.before ?? now,
    zh: { text },
    ...(l.ms ? { ms: { ...l.ms, stale: true } } : {}),
    decision: { by: "human", confidence: "high" },
    status: "reviewed",
  };
}

/** 一批句子裡有哪些翻譯要更新（id 和哪一行） */
export function staleRows(lines: LineRecord[]): { id: string; row: "zh" | "ms" }[] {
  return lines.flatMap((l) => [...(l.zh?.stale ? [{ id: l.id, row: "zh" as const }] : []), ...(l.ms?.stale ? [{ id: l.id, row: "ms" as const }] : [])]);
}

/**
 * 寫入翻譯。原文沒鎖定的句子不收（回傳原本的句子），講的語言那一行也不收（那一行等於原文）。
 * o.spoken：講的語言那一行也收，只給翻譯階段用：全中文版把華文句裡夾雜的外語詞寫成中文、
 * 馬來文句的原話整理標點和大小寫。原話版一律照 source，不受影響。
 */
export function setTranslation(l: LineRecord, row: "zh" | "ms", t: TranslatedLine, o: { spoken?: boolean } = {}): LineRecord {
  if (!canTranslate(l) || ((l.lang ?? "zh") === row && !o.spoken)) return l;
  return { ...l, [row]: { ...t, stale: false } };
}

// ---------- SRT ----------

export type SrtMode =
  /** 原話版：照實際講的話（華、馬、英混著） */
  | "source"
  /** 全中文版：講華文的照原文，外語句用中文翻譯 */
  | "zh"
  /** 雙語：中文在上、馬來文在下 */
  | "bilingual";

/** 還沒有翻譯時寫什麼 */
export const MISSING = "〔待翻譯〕";

function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

/** 使用者自己排每一行放什麼時的一行：中文、馬來文或原話 */
export type SrtRow = "zh" | "ms" | "source";

/** 照每行放的東西推出是哪一種版本：有馬來文行算雙語，只有中文行算全中文，只有原話算原話版 */
export const rowsMode = (rows: SrtRow[]): SrtMode => (rows.includes("ms") ? "bilingual" : rows.includes("zh") ? "zh" : "source");

export type SrtOptions = {
  /** 第二行是哪種語言（Episode.to）；沒給就是馬來文 */
  to?: OutLang;
  /** 每一行放什麼，第一項是第一行；沒給就照 mode（雙語是上中文、下馬來文） */
  rows?: SrtRow[];
  /**
   * 雙語的中文行用哪一版：zh 全中文（預設，華文句裡夾雜的外語詞也寫成中文，CCY 長影片的定稿就是這樣）、
   * source 原話（華文句照實際講的話，外語句才用中文意思）。全中文版（mode zh）一律用全中文。
   */
  zhRow?: "zh" | "source";
  /** 每一行字幕包一層字色，例如 CCY 定稿的深藍字 #32347CFF（Premiere 讀 SRT 時會讀） */
  color?: string;
};

/** 講的語言那一行：有整理過、沒過期的版本就用，不然用原文 */
const spoken = (t: TranslatedLine | null | undefined, source: string) => (t?.text?.trim() && !t.stale ? t.text : source);

/** 一句在某種輸出裡的文字（一行或兩行） */
export function lineText(l: LineRecord, mode: SrtMode, o: SrtOptions = {}): string[] {
  if (o.rows?.length) {
    // 中文行：有馬來文行時照雙語選的中文行版本，沒有馬來文行就和全中文版一樣
    const zh = lineText(l, rowsMode(o.rows) === "bilingual" ? "bilingual" : "zh", { zhRow: o.zhRow, to: o.to })[0];
    const ms = lineText(l, "bilingual", { zhRow: o.zhRow, to: o.to })[1];
    return o.rows.map((r) => (r === "source" ? l.source : r === "zh" ? zh : ms));
  }
  const lang = l.lang ?? "zh";
  if (mode === "source") return [l.source];
  const zhRow = mode === "zh" ? "zh" : (o.zhRow ?? "zh");
  const zh = lang === "zh" ? (zhRow === "source" ? l.source : spoken(l.zh, l.source)) : l.zh?.text?.trim() ? l.zh.text : `${MISSING}${l.source}`;
  if (mode === "zh") return [zh];
  // 第二行是馬來文時，講馬來文的句子還沒寫就先用原話；翻成別的語言時不行
  const ms = lang === "ms" && (o.to ?? "ms") === "ms" ? spoken(l.ms, l.source) : l.ms?.text?.trim() ? l.ms.text : MISSING;
  return [zh, ms];
}

/** 產生 SRT。原文是空的句子不輸出；說話者不寫進字幕；時間照 LineRecord，不另外調整。 */
export function linesToSrt(lines: LineRecord[], mode: SrtMode, o: SrtOptions = {}): string {
  const out: string[] = [];
  let n = 0;
  for (const l of lines) {
    if (!l.source.trim()) continue;
    n++;
    const rows = lineText(l, mode, o).map(noBlankRows).filter(Boolean).map((r) => (o.color ? `<font color=${o.color}>${r.trim()}</font>` : r));
    out.push(`${n}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${rows.join("\n")}\n`);
  }
  return out.join("\n");
}

/** 輸出前的提醒：還沒鎖定、還沒翻譯、翻譯要更新、還有人該看的句子各幾句 */
export function exportIssues(lines: LineRecord[], mode: SrtMode): { unlocked: number; missing: number; stale: number; needsReview: number } {
  const live = lines.filter((l) => l.source.trim());
  const needsRow = (l: LineRecord, row: "zh" | "ms") => (l.lang ?? "zh") !== row && (mode === "bilingual" || (mode === "zh" && row === "zh"));
  return {
    unlocked: live.filter((l) => !l.locked).length,
    missing: mode === "source" ? 0 : live.filter((l) => (["zh", "ms"] as const).some((r) => needsRow(l, r) && !l[r]?.text?.trim())).length,
    // 講的語言那一行原本是模型寫的（全中文版的華文句）、改原文後也算要更新
    stale: mode === "source" ? 0 : live.filter((l) => (["zh", "ms"] as const).some((r) => (mode === "bilingual" || r === "zh") && l[r]?.stale)).length,
    needsReview: live.filter((l) => l.status === "needs_review").length,
  };
}
