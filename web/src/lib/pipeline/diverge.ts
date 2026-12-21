// 找分歧：每句比較各家統一後的寫法，給 diverge 旗標和分數；挑出要送第三家重聽的片段。
import type { Candidate, CandidateSource, LineRecord } from "./types";
import { addFlag } from "./types";
import { type NormalizeOptions, normalizeForCompare, normalizeTokens, tokenDiff } from "./normalize";

/** 差到這個程度（0–1）就加 diverge 旗標：和 relisten.ts 挑句時的「兩家差很多」一樣是 0.4 */
export const DIVERGE_AT = 0.4;

export type Agreement =
  /** 只有一家，沒得比 */
  | "single"
  /** 統一後一模一樣 */
  | "same"
  /** 有差，但沒到 diverge 的程度 */
  | "minor"
  /** 差很多 */
  | "diverge";

export type DivergeOptions = {
  normalize?: NormalizeOptions;
  /** 差到多少算 diverge，預設 DIVERGE_AT */
  threshold?: number;
  /** 某家完全沒聽到時，另一家至少要有幾個單位才算 diverge（一兩個字的語氣詞常被漏掉），預設 3 */
  missingMin?: number;
  /** 比哪幾家，預設 main 和 second（第三家只聽分歧片段，不拿來決定要不要送第三家） */
  sources?: CandidateSource[];
};

/** 候選的 norm 欄位補上（已經有就不重算，除非 force） */
export function withNorms(l: LineRecord, o: NormalizeOptions = {}, force = false): LineRecord {
  let changed = false;
  const candidates = l.candidates.map((c) => {
    if (c.norm !== undefined && !force) return c;
    changed = true;
    return { ...c, norm: normalizeForCompare(c.text, o) };
  });
  return changed ? { ...l, candidates } : l;
}

/** 兩份候選差多少（統一後，以單位計）；某家沒聽到而另一家夠長時算 1 */
export function candidateDiff(a: Candidate, b: Candidate, o: DivergeOptions = {}): number {
  const x = normalizeTokens(a.text, o.normalize);
  const y = normalizeTokens(b.text, o.normalize);
  if (!x.length || !y.length) return Math.max(x.length, y.length) >= (o.missingMin ?? 3) ? 1 : 0;
  return tokenDiff(x, y);
}

/** 一句的分歧：比較 sources 裡有的候選，取兩兩之間最大的差 */
export function lineDivergence(l: LineRecord, o: DivergeOptions = {}): { score: number | undefined; agreement: Agreement } {
  const srcs = o.sources ?? ["main", "second"];
  const cands = l.candidates.filter((c) => srcs.includes(c.source));
  if (cands.length < 2) return { score: undefined, agreement: "single" };
  let score = 0;
  let exact = true;
  for (let i = 0; i < cands.length; i++)
    for (let j = i + 1; j < cands.length; j++) {
      const d = candidateDiff(cands[i], cands[j], o);
      score = Math.max(score, d);
      const x = normalizeForCompare(cands[i].text, o.normalize);
      const y = normalizeForCompare(cands[j].text, o.normalize);
      // 一家沒聽到、另一家又很短（例如只漏了一個「對」）：當成一樣
      const shortMiss = (!x || !y) && d === 0;
      if (x !== y && !shortMiss) exact = false;
    }
  const agreement: Agreement = exact ? "same" : score >= (o.threshold ?? DIVERGE_AT) ? "diverge" : "minor";
  return { score: Math.round(score * 1000) / 1000, agreement };
}

/**
 * 每句算分歧：補上候選的 norm、填 diverge 分數，差很多的加 diverge 旗標（flagNotes 寫差多少）。
 * 已經有的 diverge 旗標先拿掉再重算，所以改了名詞表或統一規則可以重跑。
 */
export function markDivergence(lines: LineRecord[], o: DivergeOptions = {}): LineRecord[] {
  return lines.map((l0) => {
    const l = withNorms(l0, o.normalize, true);
    const { score, agreement } = lineDivergence(l, o);
    const notes = { ...l.flagNotes };
    delete notes.diverge;
    let out: LineRecord = { ...l, flags: l.flags.filter((f) => f !== "diverge"), flagNotes: notes };
    if (score === undefined) delete out.diverge;
    else out.diverge = score;
    if (agreement === "diverge") {
      out = addFlag(out, "diverge");
      out.flagNotes = { ...out.flagNotes, diverge: `各家寫法差 ${Math.round((score ?? 0) * 100)}%` };
    }
    if (!Object.keys(out.flagNotes ?? {}).length) delete out.flagNotes;
    return out;
  });
}

// ---------- 第三家整段都聽 ----------

/**
 * 第三家整段都聽時的切法：句子依序合成最長 maxSec 秒的窗，切在句子和句子之間（放不下時往回找停頓最久的地方切）。
 * 停頓超過 5 秒一定切開（中間沒有人講話，或是另一個時間範圍）。長一點的片段有上下文，聽得比零碎片段準。
 */
export function coverWindows(lines: LineRecord[], maxSec = 25): ThirdClip[] {
  const out: ThirdClip[] = [];
  const push = (a: number, b: number) => {
    const ids = lines.slice(a, b).map((l) => l.id);
    out.push({ start: lines[a].start, end: Math.max(...lines.slice(a, b).map((l) => l.end)), targetIds: ids, lineIds: ids });
  };
  let a = 0;
  while (a < lines.length) {
    let b = a + 1;
    while (b < lines.length && lines[b].start - lines[b - 1].end <= 5 && lines[b].end - lines[a].start <= maxSec) b++;
    if (b < lines.length && lines[b].start - lines[b - 1].end <= 5) {
      // 在後半段找停頓最久的地方切
      let best = b;
      let gap = lines[b].start - lines[b - 1].end;
      for (let i = b - 1; i > a && lines[i].start - lines[a].start >= maxSec / 2; i--) {
        const g = lines[i].start - lines[i - 1].end;
        if (g > gap + 0.05) [best, gap] = [i, g];
      }
      b = best;
    }
    push(a, b);
    a = b;
  }
  return out;
}

// ---------- 挑送第三家的片段 ----------

export type ClipOptions = {
  /** 最多幾句要重聽（不含上下文），預設 60 */
  maxLines?: number;
  /** 送出的聲音總秒數上限（含上下文），預設 600 */
  maxTotalSec?: number;
  /** 兩句要重聽的句子隔不到幾秒就合成同一段，預設 1.5 */
  mergeGapSec?: number;
  /** 一段最短幾秒（不夠就往前後補），預設 5；GPT Transcribe 這類服務太短的聲音容易聽錯 */
  minClipSec?: number;
  /** 一段最長幾秒（含上下文），預設 10 */
  maxClipSec?: number;
  /** 每段前後各帶幾句上下文（放得下才帶），預設 1 */
  contextLines?: number;
  /** 這集的總長度（秒），片段不超過結尾；沒給就用最後一句的結束 */
  duration?: number;
  /** 除了 diverge，也送這些句子（例如有 name 旗標又只有一家寫出名字的），預設只送 diverge */
  extra?: (l: LineRecord) => boolean;
};

/** 一段要送第三家的聲音 */
export type ThirdClip = {
  /** 聲音的範圍（秒），已經含上下文 */
  start: number;
  end: number;
  /** 要重聽的句子 */
  targetIds: string[];
  /** 這段聲音涵蓋的全部句子（含上下文），依時間排 */
  lineIds: string[];
};

/**
 * 挑要送第三家的片段。
 * 1. 分數：diverge 分數加上 0.5（extra 挑中的句子分數 0.5）；分數高的先挑，直到 maxLines 或 maxTotalSec 用完。
 * 2. 相鄰合併：兩句要重聽的句子隔不到 mergeGapSec、合起來又不超過 maxClipSec，就合成一段。
 * 3. 上下文：前後各帶 contextLines 句（帶了會超過 maxClipSec 就不帶），還不到 minClipSec 就前後平均補到 minClipSec。
 * 片段只看時間，不會切開句子；句子本身超過 maxClipSec 時自己一段。
 */
export function pickThirdClips(lines: LineRecord[], o: ClipOptions = {}): ThirdClip[] {
  const maxLines = o.maxLines ?? 60;
  const maxTotal = o.maxTotalSec ?? 600;
  const gap = o.mergeGapSec ?? 1.5;
  const minSec = o.minClipSec ?? 5;
  const maxSec = o.maxClipSec ?? 10;
  const ctxN = o.contextLines ?? 1;
  const total = o.duration ?? (lines.length ? lines[lines.length - 1].end : 0);
  const scored = lines
    .map((l, i) => {
      const div = l.flags.includes("diverge");
      const ex = !div && !!o.extra?.(l);
      if (!div && !ex) return null;
      return { i, score: div ? (l.diverge ?? 0.5) + 0.5 : 0.5 };
    })
    .filter((x): x is { i: number; score: number } => x !== null)
    .sort((a, b) => b.score - a.score || a.i - b.i);

  const build = (picked: number[]): ThirdClip[] => {
    const sorted = [...picked].sort((a, b) => a - b);
    const groups: number[][] = [];
    for (const i of sorted) {
      const g = groups[groups.length - 1];
      if (g) {
        const last = lines[g[g.length - 1]];
        const first = lines[g[0]];
        if (lines[i].start - last.end <= gap && lines[i].end - first.start <= maxSec) {
          g.push(i);
          continue;
        }
      }
      groups.push([i]);
    }
    return groups.map((g) => {
      let lo = g[0];
      let hi = g[g.length - 1];
      for (let k = 0; k < ctxN; k++) {
        if (lo > 0 && lines[hi].end - lines[lo - 1].start <= maxSec) lo--;
        if (hi + 1 < lines.length && lines[hi + 1].end - lines[lo].start <= maxSec) hi++;
      }
      let start = lines[lo].start;
      let end = lines[hi].end;
      if (end - start < minSec) {
        // 以這段的中點往前後平均補，碰到開頭或結尾就往另一邊補
        const mid = (start + end) / 2;
        const cap = Math.max(total, end);
        start = Math.max(0, mid - minSec / 2);
        end = start + minSec;
        if (end > cap) {
          end = cap;
          start = Math.max(0, end - minSec);
        }
      }
      const r = (t: number) => Math.round(t * 1000) / 1000;
      const lineIds = lines.filter((l) => l.end > start && l.start < end && (l.start + l.end) / 2 >= start && (l.start + l.end) / 2 <= end).map((l) => l.id);
      return { start: r(start), end: r(end), targetIds: g.map((i) => lines[i].id), lineIds };
    });
  };
  const seconds = (clips: ThirdClip[]) => clips.reduce((s, c) => s + (c.end - c.start), 0);
  const picked: number[] = [];
  for (const s of scored) {
    if (picked.length >= maxLines) break;
    const next = [...picked, s.i];
    if (seconds(build(next)) > maxTotal) continue;
    picked.push(s.i);
  }
  return build(picked);
}
