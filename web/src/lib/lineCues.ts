// 校對頁和核心資料之間的轉接：LineRecord（每句一筆，存檔和輸出都用它）↔ ProofCue（校對頁一句）。
// 校對頁可以改字、切開、合併、移動時間、標記；每次改動都寫回 LineRecord，SRT 一律從 LineRecord 產生。
import type { LineFlag, LineRecord } from "./pipeline/types";
import { emptyLine, lineId } from "./pipeline/types";
import { candidateOf } from "./pipeline/align";
import { editSource } from "./pipeline/lock";
import { HIGH_RISK_FLAGS } from "./pipeline/flags";
import { detectLang } from "./lang";
import type { ReviewFlag } from "./review";
import type { ProofCue } from "./proofread";

/** 高風險旗標在畫面上的名字 */
export const RISK_LABEL: Partial<Record<LineFlag, string>> = { name: "人名", number: "數字", brand: "品牌", punchline: "笑點" };

/** 這句的高風險旗標（人名、數字、品牌、笑點） */
export const riskFlags = (c: { flags?: LineFlag[] }) => (c.flags ?? []).filter((f) => HIGH_RISK_FLAGS.includes(f));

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
 * - 混講時帶語言（校對頁顯示華／馬／英），分不出語言的標成要確認。
 * 原文是空的句子不放（輸出也不會有）。
 */
export function linesToCues(lines: LineRecord[], o: { mixed?: boolean } = {}): ProofCue[] {
  return lines
    .filter((l) => l.source.trim())
    .map((l) => {
      const main = candidateOf(l, "main")?.text.trim() ?? "";
      const alt = candidateOf(l, "second")?.text.trim() ?? "";
      const changed = l.decision?.by === "opus" && l.decision.picked !== "main" && !!main && main !== l.source;
      let review: ReviewFlag | undefined;
      if (l.status === "needs_review") review = { status: "unsure", suggestion: l.source, original: changed ? main : l.source, alt, reason: reasonOf(l) };
      else if (changed) review = { status: "fixed", suggestion: l.source, original: main, alt, reason: l.decision?.reason ?? "", ...(l.status === "reviewed" ? { resolved: "accepted" as const } : {}) };
      const lang = o.mixed ? (l.lang ?? detectLang(l.source).lang) : undefined;
      return {
        id: l.id,
        start: l.start,
        end: l.end,
        text: l.source,
        ...(lang ? { lang, langUnsure: l.flags.includes("lang-unsure") } : {}),
        ...(review ? { review } : {}),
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
 * - 說話者名字照校對頁（同一個編號一起改）。
 * newBy：新的一句記成誰決定的（校對頁新增的是 human；依停頓斷句、沒有 LineRecord 時用 main）。
 */
export function syncLinesFromCues(lines: LineRecord[], cues: ProofCue[], o: { newBy?: "human" | "main" } = {}): LineRecord[] {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const used = new Set<string>();
  let maxN = lines.reduce((m, l) => Math.max(m, idNumber(l.id)), 0);
  const newBy = o.newBy ?? "human";
  return cues.map((c) => {
    let l = c.id && !used.has(c.id) ? byId.get(c.id) : undefined;
    if (!l && !c.id) l = lines.find((x) => !used.has(x.id) && Math.abs(x.start - c.start) < 0.0015);
    if (l) used.add(l.id);
    else {
      const lang = c.lang ?? detectLang(c.text).lang;
      return {
        ...emptyLine(lineId(++maxN), c.start, c.end),
        source: c.text,
        lang,
        ...(c.speaker ? { speaker: c.speaker } : {}),
        ...(c.speakerName ? { speakerName: c.speakerName } : {}),
        decision: newBy === "human" ? { by: "human", confidence: "high" } : { by: "main", picked: "main", confidence: "high" },
        status: c.marked ? "marked" : newBy === "human" ? "reviewed" : c.review?.status === "unsure" && !c.review.resolved ? "needs_review" : "auto",
        ...(c.langUnsure ? { flags: ["lang-unsure"] } : {}),
      } satisfies LineRecord;
    }
    let out: LineRecord = l.start === c.start && l.end === c.end ? l : { ...l, start: c.start, end: c.end };
    const lang = c.lang ?? out.lang;
    if (c.text !== out.source || lang !== out.lang) out = editSource(out, c.text, { lang });
    // 語言確認過（校對頁按了語言標記）：拿掉分不出語言的旗標
    if (!c.langUnsure && out.flags.includes("lang-unsure") && c.lang) out = { ...out, flags: out.flags.filter((f) => f !== "lang-unsure") };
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

/** 說話者編號的顯示：speaker_0 → 說話者 1；切段時的「2/speaker_1」→ 說話者 2（第 2 段）；其他照原樣 */
export function speakerLabel(id: string): string {
  const m = id.match(/^(?:(\d+)\/)?(?:speaker[_ ]?|spk[_ ]?)(\d+)$/i);
  if (!m) return id;
  return `說話者 ${+m[2] + 1}${m[1] ? `（第 ${m[1]} 段）` : ""}`;
}

/** 指定某個說話者編號是誰：同編號的句子一起套用；name 空白就拿掉 */
export function assignSpeaker(cues: ProofCue[], speaker: string, name: string): ProofCue[] {
  const n = name.trim();
  return cues.map((c) => {
    if (c.speaker !== speaker) return c;
    if (n) return c.speakerName === n ? c : { ...c, speakerName: n };
    if (!c.speakerName) return c;
    const { speakerName: _drop, ...rest } = c;
    return rest;
  });
}
