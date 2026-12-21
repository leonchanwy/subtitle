// 對齊：用主稿的逐字時間斷句，產生每句一筆的 LineRecord；再把第二家、第三家聽到的內容，
// 按時間（不按文字）放進每句的 candidates。同一句馬來話，一家寫馬來文、另一家可能寫成諧音中文，
// 按文字對不起來，按時間才放得對。
import type { CandidateSource, Candidate, ClipTranscript, LineRecord, SourceTranscript, TimedWord } from "./types";
import { lineId } from "./types";
import { type SegmentOptions, cleanText, displayLength, finishTimes, joinWords, lockedBoundaries, segmentWords, wordsFromSegments } from "../presets";
import { detectLang } from "../lang";
import { type NormalizeOptions, normalizeTokens } from "./normalize";
import { assignWords } from "./textAlign";

export type AlignOptions = {
  /** 斷句參數（optionsFromPreset 的結果） */
  segment: SegmentOptions;
  /** 不要從中間切開的詞（名詞表、這集人名） */
  protect?: string[];
  /** 句子中間換人說話時建議切開，預設 true */
  splitOnSpeaker?: boolean;
  /** 第一句的編號（從 1 開始），預設 1 */
  firstId?: number;
};

type Tok = TimedWord;

/** 和 presets.ts 斷句時一樣：停頓 0.3 秒以上補一個空格（CCY 用空格代替逗號） */
function spoken(toks: Tok[], punct: SegmentOptions["punct"]): string {
  let out = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].text.trim();
    if (!t) continue;
    if (punct === "ccy" && i > 0 && toks[i].start - toks[i - 1].end >= 0.3 && !/[\s\p{P}]$/u.test(out) && !/^[\p{P}]/u.test(t)) out += " ";
    out = out.endsWith(" ") ? out + t : joinWords(out, t);
  }
  return cleanText(out, punct);
}

/** 一串字裡講最多的說話者 */
function majoritySpeaker(toks: { speaker?: string; start: number; end: number }[]): string | undefined {
  const dur = new Map<string, number>();
  for (const t of toks) if (t.speaker) dur.set(t.speaker, (dur.get(t.speaker) ?? 0) + Math.max(0.01, t.end - t.start));
  let best: string | undefined;
  let bestDur = -1;
  for (const [s, d] of dur) if (d > bestDur) [best, bestDur] = [s, d];
  return best;
}

/** 主稿的逐字時間：有 words 用 words；沒有就把 segments 依字數平均分給每個字（說話者沿用片段的） */
export function wordsOf(t: Pick<SourceTranscript, "words" | "segments">): Tok[] {
  if (t.words.length) return t.words.map((w) => ({ ...w, end: Math.max(w.end, w.start) })).filter((w) => w.text.trim());
  return t.segments.flatMap((s) => wordsFromSegments([s]).map((w) => ({ ...w, speaker: s.speaker })));
}

/**
 * 換人說話的地方要不要切開。和停頓、文字衝突時不硬切：
 * - 切開後任一邊不到 2 個字、而且不到 0.5 秒（例如「對」被算成另一個人）不切；
 * - 切點在英文、馬來文片語或專有名詞中間（lockedBoundaries 不是 0）不切；
 * 不切的句子之後會加 speaker-change 旗標給人看。
 */
function speakerCuts(toks: Tok[], protect: string[]): number[] {
  const lock = lockedBoundaries(toks, protect);
  const cuts: number[] = [];
  let from = 0;
  for (let k = 1; k < toks.length; k++) {
    const a = toks[k - 1].speaker;
    const b = toks[k].speaker;
    if (!a || !b || a === b) continue;
    const left = toks.slice(from, k);
    const right = toks.slice(k);
    const ok = (part: Tok[]) => displayLength(part.map((t) => t.text).join("")) >= 2 || part[part.length - 1].end - part[0].start >= 0.5;
    if (lock[k] === 0 && ok(left) && ok(right)) {
      cuts.push(k);
      from = k;
    }
  }
  return cuts;
}

/**
 * 用主稿斷句，產生 LineRecord。
 * 斷句沿用 presets.ts 的 segmentWords（停頓、標點、字數、不切開名詞）；有說話者時，句中換人的地方另外切開（規則見 speakerCuts），
 * 切開後再跑一次 finishTimes（最短時間、補空檔、不重疊）。
 * 每句的 candidates 先放主稿（source main，timing word 或 segment），source 等於主稿的文字，lang 照字面猜。
 * 時間只看主稿；之後的步驟（判斷、改字）都不會改時間碼。
 */
export function buildLines(main: SourceTranscript, o: AlignOptions): LineRecord[] {
  const toks = wordsOf(main);
  if (!toks.length) return [];
  const protect = o.protect ?? [];
  const cues = segmentWords(toks, o.segment, protect);
  // 每句的字：segmentWords 的句子依時間排好、每句的開始等於第一個字的開始
  const groups: Tok[][] = cues.map(() => []);
  let j = 0;
  for (let i = 0; i < cues.length; i++) {
    const until = i + 1 < cues.length ? cues[i + 1].start - 0.0005 : Infinity;
    while (j < toks.length && toks[j].start < until) groups[i].push(toks[j++]);
  }
  if (j < toks.length) groups[groups.length - 1].push(...toks.slice(j));
  const pieces: { toks: Tok[]; text: string; mixedSpeaker: boolean }[] = [];
  cues.forEach((c, i) => {
    const g = groups[i].length ? groups[i] : [];
    const cuts = o.splitOnSpeaker === false ? [] : speakerCuts(g, protect);
    if (!cuts.length) {
      const speakers = new Set(g.map((t) => t.speaker).filter(Boolean));
      pieces.push({ toks: g, text: c.text, mixedSpeaker: speakers.size > 1 });
      return;
    }
    const bounds = [0, ...cuts, g.length];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const part = g.slice(bounds[k], bounds[k + 1]);
      const speakers = new Set(part.map((t) => t.speaker).filter(Boolean));
      pieces.push({ toks: part, text: spoken(part, o.segment.punct), mixedSpeaker: speakers.size > 1 });
    }
  });
  const kept = pieces.filter((p) => p.toks.length && p.text);
  const timed = finishTimes(
    kept.map((p) => ({ start: p.toks[0].start, end: p.toks[p.toks.length - 1].end, text: p.text })),
    o.segment,
  );
  const timing: Candidate["timing"] = main.words.length ? "word" : "segment";
  const first = o.firstId ?? 1;
  return timed.map((c, i) => {
    const p = kept[i];
    const speaker = majoritySpeaker(p.toks);
    const cand: Candidate = { source: main.source, provider: main.provider, model: main.model, text: c.text, timing, ...(speaker ? { speaker } : {}) };
    const lang = detectLang(c.text).lang;
    return {
      id: lineId(first + i),
      start: c.start,
      end: c.end,
      ...(speaker ? { speaker } : {}),
      candidates: [cand],
      source: c.text,
      lang,
      flags: p.mixedSpeaker ? ["speaker-change"] : [],
      status: "auto",
    } satisfies LineRecord;
  });
}

/** 換掉（或加上）某一家的候選 */
function putCandidate(l: LineRecord, c: Candidate): LineRecord {
  return { ...l, candidates: [...l.candidates.filter((x) => x.source !== c.source), c] };
}

function candidateFrom(t: { source: CandidateSource; provider: string; model: string }, text: string, timing: Candidate["timing"], speaker?: string): Candidate {
  return { source: t.source, provider: t.provider, model: t.model, text: text.trim(), timing, ...(speaker ? { speaker } : {}) };
}

/**
 * 按時間把一串字分給每句：字的中點落在「這句開始」到「下一句開始」之間就算這句的
 * （句和句之間的字算給前一句；和 review.ts 的 altTextForCues 一樣）。
 * 只處理 range 內的句子時，範圍外的句子不動。
 */
function wordsByTime(lines: LineRecord[], words: Tok[], range?: { start: number; end: number }): Map<number, Tok[]> {
  const out = new Map<number, Tok[]>();
  const idx = lines.map((_, i) => i).filter((i) => !range || (lines[i].end > range.start && lines[i].start < range.end));
  let w = 0;
  const sorted = [...words].sort((a, b) => a.start - b.start);
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    // 第一句之前、最後一句之後的字，只收一秒內的（再遠就是主稿沒有字的地方，不算進任何一句）
    const lo = k === 0 ? lines[i].start - 1 : lines[i].start;
    const hi = k + 1 < idx.length ? lines[idx[k + 1]].start : lines[i].end + 1;
    const got: Tok[] = [];
    while (w < sorted.length && (sorted[w].start + sorted[w].end) / 2 < hi) {
      if ((sorted[w].start + sorted[w].end) / 2 >= lo) got.push(sorted[w]);
      w++;
    }
    out.set(i, got);
  }
  return out;
}

const joinAll = (toks: Tok[]) => toks.reduce((s, t) => joinWords(s, t.text.trim()), "");

/**
 * 把第二家（或任何有時間的轉錄）放進每句的 candidates。
 * - 有逐字時間：照字的時間分（timing word）；有給 main（斷句用的主稿）時，改成文字和時間一起對齊（見 textAlign.ts），
 *   兩家的時間差一點點也不會把字放到隔壁句。
 * - 只有片段時間：片段文字依字數平均分配時間，再照時間分（timing segment）。
 * - 只有整段文字：當成一個涵蓋全片的片段，用文字比對分配（見 distributeClipText，timing text-match 或 proportional）。
 * 某句一個字都沒分到，候選文字是空字串（代表這家在這段時間沒聽到東西）。
 */
export function attachTranscript(lines: LineRecord[], t: SourceTranscript, norm: NormalizeOptions = {}, main?: Pick<SourceTranscript, "words" | "segments">): LineRecord[] {
  if (!lines.length) return lines;
  if (!t.words.length && !t.segments.length) {
    if (!t.text.trim()) return lines.map((l) => putCandidate(l, candidateFrom(t, "", "text-match")));
    return attachClip(lines, t, { start: lines[0].start, end: lines[lines.length - 1].end, text: t.text }, norm);
  }
  const words = wordsOf(t);
  const timing: Candidate["timing"] = t.words.length ? "word" : "segment";
  if (main?.words.length && t.words.length) {
    const got = assignWords(lines, wordsOf(main), words, norm);
    return lines.map((l, i) => putCandidate(l, candidateFrom(t, joinAll(got[i]), timing, majoritySpeaker(got[i]))));
  }
  const by = wordsByTime(lines, words);
  return lines.map((l, i) => {
    const got = by.get(i) ?? [];
    return putCandidate(l, candidateFrom(t, joinAll(got), timing, majoritySpeaker(got)));
  });
}

/** 一個片段涵蓋哪些句子：句子和片段重疊超過這句長度的一半，或句子的中點在片段裡 */
export function linesInClip(lines: LineRecord[], clip: { start: number; end: number }): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    const overlap = Math.min(l.end, clip.end) - Math.max(l.start, clip.start);
    const mid = (l.start + l.end) / 2;
    if (overlap > (l.end - l.start) / 2 || (mid >= clip.start && mid < clip.end)) out.push(i);
  });
  return out;
}

/**
 * 把一段只有文字（沒有逐字時間）的結果分回片段裡的每一句。做法：
 * 1. 文字比對：把這幾句目前的原文（source）接起來，和片段文字都切成比對單位（統一繁簡、數字後），
 *    用編輯距離對齊；片段的每個單位跟著它對到的原文單位歸到那一句，多出來的單位歸給前一個對到的單位所在的句子。
 *    片段文字照原本的寫法切回去（不用統一後的字）。
 * 2. 對得上的單位不到片段的三成（例如一家寫馬來文、另一家寫諧音中文），文字比對不可靠，
 *    改成照時間比例分：每句分到的單位數和它在片段裡的長度成正比（timing proportional，最不可靠，Opus 會被告知）。
 */
export function distributeClipText(lineTexts: string[], lineSpans: { start: number; end: number }[], clipText: string, norm: NormalizeOptions = {}): { texts: string[]; timing: "text-match" | "proportional" } {
  const n = lineTexts.length;
  if (!n) return { texts: [], timing: "text-match" };
  // 片段原本的單位（保留原寫法），和每個單位統一後的樣子
  const rawUnits = clipText.match(/[A-Za-z0-9'’.\-%]+|[^\s\p{P}\p{S}]|[\p{P}\p{S}]/gu) ?? [];
  const units: { raw: string; norm: string }[] = [];
  for (const u of rawUnits) {
    const nt = normalizeTokens(u, { ...norm, dropFillers: false });
    if (!nt.length) {
      // 標點：接在前一個單位後面
      if (units.length) units[units.length - 1].raw += u;
      continue;
    }
    units.push({ raw: u, norm: nt.join("") });
  }
  const ref: { tok: string; line: number }[] = [];
  lineTexts.forEach((t, li) => normalizeTokens(t, { ...norm, dropFillers: false }).forEach((tok) => ref.push({ tok, line: li })));
  const a = units.map((u) => u.norm);
  const b = ref.map((r) => r.tok);
  // 編輯距離對齊，記下片段每個單位對到的原文位置（-1 是多出來的）
  const m = a.length;
  const k = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) for (let j = 1; j <= k; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  const map = new Array<number>(m).fill(-1);
  let matched = 0;
  for (let i = m, j = k; i > 0 || j > 0; ) {
    if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      map[i - 1] = j - 1;
      if (a[i - 1] === b[j - 1]) matched++;
      i--;
      j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      i--;
    } else j--;
  }
  const texts = new Array<string>(n).fill("");
  if (m && matched / m >= 0.3) {
    let last = 0;
    // 開頭多出來的單位先歸給第一個對到的單位所在的句子
    const firstMapped = map.find((x) => x >= 0);
    if (firstMapped !== undefined) last = ref[firstMapped].line;
    units.forEach((u, i) => {
      if (map[i] >= 0) last = ref[map[i]].line;
      texts[last] = joinWords(texts[last], u.raw);
    });
    return { texts: texts.map((t) => t.trim()), timing: "text-match" };
  }
  // 照時間比例
  const durs = lineSpans.map((s) => Math.max(0.01, s.end - s.start));
  const total = durs.reduce((x, y) => x + y, 0);
  let acc = 0;
  let u = 0;
  durs.forEach((d, li) => {
    acc += d;
    const until = li === n - 1 ? units.length : Math.round((acc / total) * units.length);
    while (u < until) texts[li] = joinWords(texts[li], units[u++].raw);
  });
  return { texts: texts.map((t) => t.trim()), timing: "proportional" };
}

/**
 * 把第三家的一個片段結果放進片段涵蓋的句子（linesInClip）。
 * 片段有逐字時間就照時間分；只有文字就用 distributeClipText（文字比對，對不起來才照時間比例）。
 * 片段外的句子不動。clip.hints 不在這裡用（見 judge.ts 的 markHintOnly）。
 */
export function attachClip(lines: LineRecord[], t: Pick<SourceTranscript, "source" | "provider" | "model">, clip: ClipTranscript, norm: NormalizeOptions = {}, ids?: string[]): LineRecord[] {
  // ids：這段聲音就是照這幾句切的（整段都聽時），不用再照時間猜
  const only = ids ? new Set(ids) : null;
  const inside = only ? lines.flatMap((l, i) => (only.has(l.id) ? [i] : [])) : linesInClip(lines, clip);
  if (!inside.length) return lines;
  const out = lines.slice();
  if (clip.words?.length) {
    const by = wordsByTime(lines, clip.words, clip);
    for (const i of inside) {
      const got = by.get(i) ?? [];
      out[i] = putCandidate(out[i], candidateFrom(t, joinAll(got), "word", majoritySpeaker(got)));
    }
    return out;
  }
  const r = distributeClipText(
    inside.map((i) => lines[i].source),
    inside.map((i) => ({ start: Math.max(lines[i].start, clip.start), end: Math.min(lines[i].end, clip.end) })),
    clip.text,
    norm,
  );
  inside.forEach((i, k) => (out[i] = putCandidate(out[i], { ...candidateFrom(t, r.texts[k] ?? "", r.timing), ...(only ? { full: true } : {}) })));
  return out;
}

/** 把一句一句回答的結果（listen.ts）放進那幾句的候選 */
export function attachHeard(lines: LineRecord[], t: Pick<SourceTranscript, "source" | "provider" | "model">, heard: { id: string; text: string; lang?: Candidate["lang"] }[]): LineRecord[] {
  const by = new Map(heard.map((h) => [h.id, h]));
  return lines.map((l) => {
    const h = by.get(l.id);
    return h ? putCandidate(l, { ...candidateFrom(t, h.text, "line"), ...(h.lang ? { lang: h.lang } : {}) }) : l;
  });
}

/** 取某一家的候選 */
export const candidateOf = (l: LineRecord, s: CandidateSource) => l.candidates.find((c) => c.source === s);
