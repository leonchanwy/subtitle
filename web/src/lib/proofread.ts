// 校對頁的鍵盤校對：播放速度、跳句、「之後回來看」標記、各家版本、人手修正紀錄和名詞表提示。
// 這裡只放不碰畫面的邏輯，校對畫面（pages/SubtitlePreview.tsx）和測試都用這裡的函式。
import type { Candidate, CandidateSource, LineFlag } from "./pipeline/types";
import type { ReviewedCue } from "./review";
import { type Glossary, type GlossaryGroup, entryKey, glossaryEntries } from "./glossary";
import { kvGet, kvList, kvSet } from "./store";

/**
 * 校對頁的一句。除了 ReviewedCue 的欄位，還可以帶：
 * - marked：使用者按 M 標記「之後回來看」（和 AI 的「要確認」是兩回事），跟著自動存檔一起存
 * - speaker：說話者編號（轉錄服務給的，之後才會有）
 * - candidates：各家在這句時間範圍聽到的內容（核心型別 LineRecord.candidates）
 * - id：對應的 LineRecord 編號（新流程才有）；校對頁改字、切開、合併後用它寫回 LineRecord（見 lineCues.ts）
 * - speakerName：使用者指定「這是誰」的名字（同一個說話者編號的句子一起套用）
 * - flags、flagNotes：LineRecord 的旗標和白話原因（校對頁用來篩選高風險句）
 */
export type ProofCue = ReviewedCue & {
  marked?: boolean;
  speaker?: string;
  speakerName?: string;
  candidates?: Candidate[];
  id?: string;
  flags?: LineFlag[];
  flagNotes?: Partial<Record<LineFlag, string>>;
};

// ---------- 播放速度 ----------

export const SPEEDS = [1, 1.25, 1.5, 2] as const;
const SPEED_KEY = "atsub.playbackRate";

export function loadSpeed(): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    if ((SPEEDS as readonly number[]).includes(v)) return v;
  } catch {
    // 用預設值
  }
  return 1;
}
export function saveSpeed(v: number) {
  try {
    localStorage.setItem(SPEED_KEY, String(v));
  } catch {
    // 存不了就算了
  }
}
/** 往上或往下換一檔速度，到頭就停在那裡 */
export function stepSpeed(cur: number, dir: 1 | -1): number {
  const i = SPEEDS.findIndex((s) => s >= cur - 1e-6);
  const at = i < 0 ? SPEEDS.length - 1 : i;
  return SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, at + dir))];
}

// ---------- 跳句 ----------

/** 按「上一句」時，在這句裡播超過這麼多秒，先回到這句開頭；不到就真的跳到上一句 */
export const RESTART_AFTER = 1;

/**
 * 從播放點往前或往後跳一句，回傳要跳到第幾句（沒有就 -1）。
 * 在兩句中間的空白時，下一句是後面第一句，上一句是前面最後一句。
 */
export function stepCue(cues: { start: number; end: number }[], time: number, dir: 1 | -1, restartAfter = RESTART_AFTER): number {
  if (!cues.length) return -1;
  const cur = cues.findIndex((c) => c.start <= time && time < c.end);
  if (dir === 1) {
    if (cur >= 0) return cur + 1 < cues.length ? cur + 1 : -1;
    return cues.findIndex((c) => c.start > time);
  }
  if (cur >= 0) {
    if (time - cues[cur].start > restartAfter) return cur;
    return cur - 1;
  }
  for (let i = cues.length - 1; i >= 0; i--) if (cues[i].end <= time) return i;
  return -1;
}

// ---------- 標記 ----------

export const markedIndexes = (cues: ProofCue[]) => cues.flatMap((c, i) => (c.marked ? [i] : []));

/** 從第 from 句往前或往後找下一個有標記的句子（沒有就 -1） */
export function nextMarked(cues: ProofCue[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < cues.length; i += dir) if (cues[i].marked) return i;
  return -1;
}

/** 切換第 i 句的標記；取消時把欄位拿掉，存檔不會多一個 false */
export function toggleMark(cues: ProofCue[], i: number, on = !cues[i]?.marked): ProofCue[] {
  if (!cues[i]) return cues;
  const next = cues.slice();
  const { marked: _drop, ...rest } = cues[i];
  next[i] = on ? { ...rest, marked: true } : rest;
  return next;
}

// ---------- 各家版本 ----------

export type Version = {
  /** 按哪個數字鍵（1、2、3） */
  n: 1 | 2 | 3;
  kind: CandidateSource | "ai";
  label: string;
  text: string;
};

const SOURCE_LABEL: Record<CandidateSource, string> = { main: "主稿", second: "對照", third: "第三家" };
const SLOT: Record<CandidateSource, 1 | 2 | 3> = { main: 1, second: 2, third: 3 };

/**
 * 這句可以選的各家版本，數字鍵固定對同一家：
 * - 有 candidates（之後的 LineRecord）：1 主稿、2 對照、3 第三家
 * - 只有現在的 AI 校對資料：1 主稿（AI 改之前的原文）、2 對照（第二家聽到的）、3 AI 的建議
 * 沒有的版本不列；文字是空的也不列。
 */
export function versionsOf(c: ProofCue): Version[] {
  if (c.candidates?.length) {
    const out: Version[] = [];
    for (const cand of c.candidates) {
      const n = SLOT[cand.source];
      if (!n || !cand.text.trim() || out.some((v) => v.n === n)) continue;
      out.push({ n, kind: cand.source, label: cand.provider ? `${SOURCE_LABEL[cand.source]}（${cand.provider}）` : SOURCE_LABEL[cand.source], text: cand.text.trim() });
    }
    return out.sort((a, b) => a.n - b.n);
  }
  const r = c.review;
  if (!r) return [];
  const out: Version[] = [];
  if (r.original.trim()) out.push({ n: 1, kind: "main", label: "主稿", text: r.original });
  if (r.alt?.trim()) out.push({ n: 2, kind: "second", label: "對照", text: r.alt.trim() });
  if (r.suggestion.trim()) out.push({ n: 3, kind: "ai", label: "AI 建議", text: r.suggestion });
  return out;
}

/** 用某個版本取代這句文字；AI 校對還沒處理的，選了就算處理過（選 AI 建議算採用，其他算人決定保留） */
export function applyVersion(c: ProofCue, v: Version): ProofCue {
  const next: ProofCue = { ...c, text: v.text };
  if (c.review && !c.review.resolved) next.review = { ...c.review, resolved: v.kind === "ai" ? "accepted" : "kept" };
  return next;
}

// ---------- 人手修正 ----------

export type Correction = {
  /** ISO 時間 */
  at: string;
  /** 哪個檔案 */
  file?: string;
  /** 這句的開始秒數 */
  start: number;
  from: string;
  to: string;
  /** typed 自己打字；picked 選了某一家的版本 */
  how: "typed" | "picked";
  /** 選版本時，選的是哪一家 */
  pick?: CandidateSource | "ai";
};

const CORR_PREFIX = "corrections.";
export const correctionKey = (d = new Date()) =>
  `${CORR_PREFIX}${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

let corrChain: Promise<unknown> = Promise.resolve();

/** 存一筆修正紀錄（照當天日期分開存，排隊寫進去，不會互相蓋掉） */
export function logCorrection(c: Omit<Correction, "at">, now = new Date()): Promise<unknown> {
  const rec: Correction = { at: now.toISOString(), ...c };
  const key = correctionKey(now);
  corrChain = corrChain
    .then(async () => {
      const old = (await kvGet<Correction[]>(key)) ?? [];
      await kvSet(key, [...(Array.isArray(old) ? old : []), rec]);
    })
    .catch(() => {});
  return corrChain;
}

/** 等修正紀錄寫完（測試和匯出前用） */
export const correctionsSaved = () => corrChain;

/** 全部的修正紀錄，舊的在前面 */
export async function loadCorrections(): Promise<Correction[]> {
  await corrChain;
  const rows = await kvList<Correction[]>(CORR_PREFIX);
  return rows
    .flatMap(([, v]) => (Array.isArray(v) ? v : []))
    .filter((r) => r && typeof r.from === "string" && typeof r.to === "string")
    .sort((a, b) => a.at.localeCompare(b.at));
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** 匯出成 CSV（Excel 打得開，開頭加 BOM 免得中文變亂碼） */
export function correctionsCsv(list: Correction[]): string {
  const head = ["時間", "檔案", "開始秒數", "原文", "改成", "怎麼改的"];
  const how = (r: Correction) => (r.how === "picked" ? `選了${r.pick === "ai" ? "AI 建議" : SOURCE_LABEL[r.pick as CandidateSource] ?? "某一家"}` : "自己打字");
  const lines = list.map((r) => [r.at, r.file ?? "", r.start.toFixed(2), r.from, r.to, how(r)].map(csvCell).join(","));
  return "\uFEFF" + [head.join(","), ...lines].join("\r\n") + "\r\n";
}

// ---------- 名詞表提示 ----------

export type GlossarySuggestion = { wrong: string; right: string; group: GlossaryGroup; line: string };

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const LATIN_WORD = /[A-Za-z][A-Za-z'’.-]*/;
const isLatin = (ch: string | undefined) => !!ch && /[A-Za-z'’.-]/.test(ch);

/** 把 [a, b) 往兩邊擴到整串拉丁字（字和字之間一個空白也算同一串，例如「Lim Li」） */
function expandLatin(chars: string[], a: number, b: number): [number, number] {
  const inRun = (i: number) => isLatin(chars[i]) || (chars[i] === " " && isLatin(chars[i - 1]) && isLatin(chars[i + 1]));
  while (a > 0 && inRun(a - 1)) a--;
  while (b < chars.length && inRun(b)) b++;
  return [a, b];
}

/** 兩段文字只差中間一段時，回傳共同的開頭和結尾長度（以字計） */
function diffEdges(from: string[], to: string[]): { p: number; s: number } {
  let p = 0;
  while (p < from.length && p < to.length && from[p] === to[p]) p++;
  let s = 0;
  while (s < from.length - p && s < to.length - p && from[from.length - 1 - s] === to[to.length - 1 - s]) s++;
  return { p, s };
}

/**
 * 看一次修改像不像在改名詞，像的話回傳要加進名詞表的「聽錯=正確」。不像就回傳 null，不打擾使用者。
 * 只有兩種情況算：
 * 1. 改成的字裡有大寫開頭的拉丁字（人名、品牌），例如「Lim Lee」改成「Lim Li」。
 *    整句都是拉丁字（馬來文、英文句）時，句子第一個字不算，免得句首大寫也跳提示。
 * 2. 改完之後多出名詞表裡的詞（例如名詞表有「小胖」，把「小棒」改成「小胖」）。
 * 已經在名詞表裡的「聽錯=正確」不再提示。
 */
export function suggestGlossary(fromText: string, toText: string, glossary?: Glossary | null): GlossarySuggestion | null {
  if (fromText === toText) return null;
  const from = [...fromText];
  const to = [...toText];
  const { p, s } = diffEdges(from, to);
  const entries = glossary ? glossaryEntries(glossary) : [];
  const known = (wrong: string, right: string) =>
    entries.some((e) => entryKey(e.zh) === entryKey(right) && (entryKey(right) === entryKey(wrong) || e.misheard.some((m) => entryKey(m) === entryKey(wrong))));
  const make = (wrong: string, right: string, group: GlossaryGroup): GlossarySuggestion | null => {
    wrong = wrong.trim();
    right = right.trim();
    if (!wrong || !right || wrong === right || known(wrong, right)) return null;
    // 太長的就不是名詞，是改句子
    if ([...right].length > 24 || [...wrong].length > 24) return null;
    return { wrong, right, group, line: `${wrong}=${right}` };
  };

  // 2. 名詞表附近：改完多出名詞表的詞，而且那個詞蓋到改動的地方
  const toEnd = to.length - s;
  for (const e of entries) {
    const zh = [...e.zh];
    if (zh.length < 2) continue;
    for (let a = 0; a + zh.length <= to.length; a++) {
      if (to.slice(a, a + zh.length).join("") !== e.zh) continue;
      const b = a + zh.length;
      // 改動要在這個詞裡面
      if (a > p || b < toEnd) continue;
      const wrong = from.slice(a, b + (from.length - to.length)).join("");
      if (fromText.includes(e.zh) && wrong === e.zh) continue;
      const hit = make(wrong, e.zh, e.group);
      if (hit) return hit;
    }
  }

  // 1. 拉丁字母的人名、品牌
  const [ta, tb] = expandLatin(to, p, Math.max(p, toEnd));
  const right = to.slice(ta, tb).join("");
  if (!LATIN_WORD.test(right)) return null;
  const words = right.match(/[A-Za-z][A-Za-z'’.-]*/g) ?? [];
  const allLatin = !CJK.test(toText);
  const capitalized = words.some((w, k) => /^[A-Z]/.test(w) && !(allLatin && ta === 0 && k === 0));
  if (!capitalized) return null;
  const fa = ta;
  const fb = tb + (from.length - to.length);
  const [wa, wb] = expandLatin(from, fa, Math.max(fa, fb));
  return make(from.slice(wa, wb).join(""), right, "people");
}
