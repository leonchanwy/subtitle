// 校對頁和核心資料之間的轉接：LineRecord（每句一筆，存檔和輸出都用它）↔ ProofCue（校對頁一句）。
// 校對頁可以改字、切開、合併、移動時間、標記；每次改動都寫回 LineRecord，SRT 一律從 LineRecord 產生。
import type { LineFlag, LineRecord } from "./pipeline/types";
import { emptyLine, lineId } from "./pipeline/types";
import { candidateOf } from "./pipeline/align";
import { editSource, editZh } from "./pipeline/lock";
import { detectLang } from "./lang";
import type { ReviewFlag } from "./review";
import type { ProofCue } from "./proofread";

/** 校對頁顯示和修改的是哪一行 */
export type CueRow = "source" | "zh";
const shown = (l: LineRecord, row: CueRow = "source") => (row === "zh" ? l.zh?.text?.trim() || l.source : l.source);

/** 要確認的原因：判斷的理由，沒有就用第一個旗標的說明 */
function reasonOf(l: LineRecord): string {
  if (l.decision?.proposed) return `Claude 建議寫成「${l.decision.proposed}」，但用到只出現在提示裡的詞，先保留原本的寫法`;
  if (l.decision?.reason) return l.decision.reason;
  const notes = l.flagNotes ?? {};
  const first = (["diverge", "novel", "hint-only", "name", "number", "brand", "punchline", "lang-unsure"] as LineFlag[]).find((f) => notes[f]);
  return first ? notes[first]! : "請聽一下這句";
}

/**
 * LineRecord 轉成校對頁的句子。
 * - status needs_review：「要確認」，定案已經先套用（Leon：要確認的句子先套用 AI 建議，不擋下一步），可以改回主稿；
 * - Opus 選了主稿以外的寫法、而且有把握：「AI 改過」，可以還原成主稿；
 * - status marked：校對頁的 M 標記；
 * - confidence：AI 對這句的信心（高／中／低）；人改過或確認過的不帶；
 * - 混講時帶語言（校對頁顯示華／馬／英），分不出語言的標成要確認。
 * 原文是空的句子不放（輸出也不會有）。
 * row：校對哪一行。source 是原話（預設）；zh 是全中文版（一次寫定稿的流程），只標要確認的，不列「AI 改過」——每句都是 AI 寫的；
 *   分不出講哪種語言也不用確認，中文行不受影響。
 */
export function linesToCues(lines: LineRecord[], o: { mixed?: boolean; row?: CueRow } = {}): ProofCue[] {
  return lines
    .filter((l) => l.source.trim())
    .map((l) => {
      const main = candidateOf(l, "main")?.text.trim() ?? "";
      const alt = candidateOf(l, "second")?.text.trim() ?? "";
      const text = shown(l, o.row);
      const changed = o.row !== "zh" && l.decision?.by === "opus" && l.decision.picked !== "main" && !!main && main !== l.source;
      let review: ReviewFlag | undefined;
      if (l.status === "needs_review") review = { status: "unsure", suggestion: text, original: changed ? main : text, alt, reason: reasonOf(l) };
      else if (changed) review = { status: "fixed", suggestion: l.source, original: main, alt, reason: l.decision?.reason ?? "", ...(l.status === "reviewed" ? { resolved: "accepted" as const } : {}) };
      const confidence = l.decision && l.decision.by !== "human" && l.status !== "reviewed" ? l.decision.confidence : undefined;
      const lang = o.mixed ? (l.lang ?? detectLang(l.source).lang) : undefined;
      return {
        id: l.id,
        start: l.start,
        end: l.end,
        text,
        ...(lang ? { lang, langUnsure: o.row !== "zh" && l.flags.includes("lang-unsure") } : {}),
        ...(review ? { review } : {}),
        ...(confidence ? { confidence } : {}),
        ...(l.status === "marked" ? { marked: true } : {}),
        ...(l.speaker ? { speaker: l.speaker } : {}),
        ...(l.speakerName ? { speakerName: l.speakerName } : {}),
        ...(l.candidates.length ? { candidates: l.candidates } : {}),
        ...(l.flags.length ? { flags: l.flags } : {}),
        ...(l.flagNotes ? { flagNotes: l.flagNotes } : {}),
      } satisfies ProofCue;
    });
}

const idNumber = (id: string) => {
  const m = id.match(/^l(\d+)$/);
  return m ? +m[1] : 0;
};

/**
 * 校對頁改完的句子寫回 LineRecord。
 * - 有 id 的句子：時間照校對頁（對齊鏡頭會移動時間）；字或語言改了就用 editSource（舊的原文存進 before、記成人改的、鎖定後翻譯標成要更新）；
 * - 同一個 id 出現兩次（切開後兩半都帶著 id）：第一個沿用，之後的當新的一句；
 * - 沒有 id 的句子（合併、切開的後半）：開始時間和某個還沒用到的句子一樣就沿用那句（合併的情況，保留各家候選），不然是新的一句；
 * - 校對頁拿掉的句子（刪掉、被合併掉的）就不在了；
 * - M 標記對到 status marked，拿掉標記變成 reviewed（人看過了）；「要確認」按了沒問題或改回原文也是 reviewed；
 * newBy：新的一句記成誰決定的（校對頁新增的是 human；依停頓斷句、沒有 LineRecord 時用 main）。
 */
export function syncLinesFromCues(lines: LineRecord[], cues: ProofCue[], o: { newBy?: "human" | "main"; row?: CueRow; /** 之前拿掉的句子：按復原回來時，原話、各家候選、翻譯都要跟著回來 */ gone?: ReadonlyMap<string, LineRecord> } = {}): LineRecord[] {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const used = new Set<string>();
  let maxN = [...lines, ...cues, ...(o.gone?.values() ?? [])].reduce((m, l) => Math.max(m, idNumber(l.id ?? "")), 0);
  const newBy = o.newBy ?? "human";
  return cues.map((c, i) => {
    let l = c.id && !used.has(c.id) ? byId.get(c.id) : undefined;
    // 刪掉、合併之後按復原：句子帶著舊的編號，但那筆已經拿掉了
    if (!l && c.id && !byId.has(c.id) && !used.has(c.id)) l = o.gone?.get(c.id);
    if (!l && !(c.id && byId.has(c.id))) {
      l = lines.find((x) => !used.has(x.id) && Math.abs(x.start - c.start) < 0.0015);
      // 切出來的後半句沒有 id：整份貼齊鏡頭只移了時間，照位置和字認，翻譯才不會掉
      const same = lines[i];
      if (!l && same && lines.length === cues.length && !used.has(same.id) && shown(same, o.row) === c.text) l = same;
    }
    if (l) used.add(l.id);
    else {
      const lang = c.lang ?? detectLang(c.text).lang;
      // 原本的編號沒人用就沿用，不要每次同步都換一個新的
      const newId = c.id && !byId.has(c.id) && !used.has(c.id) ? c.id : lineId(++maxN);
      used.add(newId);
      return {
        ...emptyLine(newId, c.start, c.end),
        source: c.text,
        lang,
        ...(o.row === "zh" ? { locked: true, zh: { text: c.text } } : {}),
        ...(c.speaker ? { speaker: c.speaker } : {}),
        ...(c.speakerName ? { speakerName: c.speakerName } : {}),
        decision: newBy === "human" ? { by: "human", confidence: "high" } : { by: "main", picked: "main", confidence: "high" },
        status: c.marked ? "marked" : newBy === "human" ? "reviewed" : c.review?.status === "unsure" && !c.review.resolved ? "needs_review" : "auto",
        ...(c.langUnsure ? { flags: ["lang-unsure"] } : {}),
      } satisfies LineRecord;
    }
    let out: LineRecord = l.start === c.start && l.end === c.end ? l : { ...l, start: c.start, end: c.end };
    const lang = c.lang ?? out.lang;
    if (c.text !== shown(out, o.row) || lang !== out.lang) out = o.row === "zh" ? editZh(out, c.text, { lang }) : editSource(out, c.text, { lang });
    // 語言確認過（校對頁按了語言標記）：拿掉分不出語言的旗標
    if (o.row !== "zh" && !c.langUnsure && out.flags.includes("lang-unsure") && c.lang) out = { ...out, flags: out.flags.filter((f) => f !== "lang-unsure") };
    const resolved = !!c.review?.resolved;
    let status = out.status;
    if (c.marked) status = "marked";
    else if (status === "marked") status = "reviewed";
    else if (status === "needs_review" && resolved) status = "reviewed";
    if (status !== out.status) out = { ...out, status };
    if ((c.speakerName ?? undefined) !== out.speakerName) {
      out = { ...out };
      if (c.speakerName) out.speakerName = c.speakerName;
      else delete out.speakerName;
    }
    return out;
  });
}
