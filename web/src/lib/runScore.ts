// 結果檔評分：把 Audit 網頁版跑出來的結果檔（RunResult，每句一筆、各家候選都在裡面）和人工定稿比，
// 寫成人看得懂的判斷：原話版聽得準不準、三家各自的表現、分歧抓到多少真正的錯、Opus 選得對不對、
// 還錯在哪幾類、最值得改的是什麼、花了多少錢。
// 只 import 不碰瀏覽器的模組（score.ts、pipeline/normalize.ts），Node 命令列（web/scripts/judge-run.mjs）也能跑。
//
// 定稿是中文在上、馬來文在下的雙語字幕：講華語的句子比定稿中文行；講馬來文的句子，定稿中文行是翻譯，
// 所以改比定稿馬來文行；講英文的句子定稿沒有英文，只列出句數，不算對錯。
import { type BiCue, type NameEntry, type ScoreCue, FORMAT_ZERO_AT, alignByTime, hasName, SCORE_WEIGHTS, TEXT_ZERO_AT, checkNames, clock, editDistance, removeFillers, scoreMalay, scoreSubtitles, zhLength } from "./score";
import { type NormalizeOptions, normalizeTokens } from "./pipeline/normalize";
import type { CandidateSource, Confidence, Lang, LineFlag, LineRecord, RunResult } from "./pipeline/types";

export type RunScoreOptions = {
  /** 人名名單；沒給就用結果檔裡這集的名詞（terms） */
  names?: NameEntry[];
  /** 簡轉繁（命令列用 OpenCC）；沒給就不轉，簡體字會被算成錯字 */
  toTraditional?: (s: string) => string;
  /** 每類舉幾句例子，預設 5 */
  examples?: number;
};

/**
 * 一段和定稿比的結果。一段是時間對得上的一組句子（照評分工具的 alignByTime：時間重疊夠多的句子連在一起），
 * 大多是一句對一句；斷句和定稿不同時，定稿兩句對這次一句、或一句對兩句，會放在同一段一起比。
 */
export type UnitEval = {
  ids: string[];
  start: number;
  end: number;
  lang: Lang;
  /** 比的基準：華語比定稿中文行、馬來語比定稿馬來文行；英文沒有可比的定稿 */
  basis: "zh" | "ms" | null;
  refZh: string;
  refMs: string;
  /** 基準文字的單位數（統一數字、拿掉語助詞後） */
  refTokens: number;
  final: { text: string; dist: number };
  /** 各家在這段的候選（第三家只有每一句都聽過才算） */
  cands: Partial<Record<CandidateSource, { text: string; dist: number }>>;
  flags: LineFlag[];
  /** 有一句要人看就算要人看 */
  needsReview: boolean;
  /** 每一句都是自動定案 */
  auto: boolean;
  /** 有 Opus 定案的句子 */
  opus: boolean;
  /** Opus 定案的每一句選了哪一家（null 是自己合併或改寫） */
  picks: (CandidateSource | null)[];
  /** Opus 定案的句子裡最低的信心 */
  confidence?: Confidence;
  /** Opus 建議、程式沒有直接套用的寫法（hint-only），沒有建議的句子用定案 */
  proposed?: string;
  hintOnly: string[];
  novel: string[];
};

export type Agg = { lines: number; refTokens: number; dist: number; rate: number | null; wrong: number };

export type Example = { time: string; ref: string; hyp: string; note?: string };

export type CategoryKey = "names" | "foreign" | "mixed" | "meaning" | "numbers" | "minor" | "missing" | "segmentation" | "length" | "short";

export type Category = { key: CategoryKey; label: string; lines: number; points: number; examples: Example[] };

export type ProviderRow = { source: CandidateSource; provider: string; model: string; zh: Agg; ms: Agg; all: Agg };

export type Rescue = { mainWrong: number; better: number; right: number };

export type RunScoreReport = {
  meta: { sourceName: string; createdAt: string; appVersion: string; ranges: { start: number; end: number }[] | null; lines: number; refCues: number; services: Record<string, unknown> | null; notes: string[]; stopped: unknown };
  coverage: { refCues: number; uncoveredRefCues: number; uncoveredTokens: number; extraLines: number; enLines: number };
  source: { zh: Agg; zhPure: Agg; ms: Agg; all: Agg; composite: { score: number; components: Record<string, number | null> } };
  fullZh: { lines: number; /** 每一段和定稿中文行比（外語句也算） */ agg: Agg; score: number; components: Record<string, number | null>; cerNoFillers: number } | null;
  malay: { lines: number; wer: number; groupedWer: number; overMax: number; colloquialLines: number; midPunct: number } | null;
  providers: ProviderRow[];
  thirdSubset: { lines: number; rows: { source: CandidateSource | "final"; all: Agg }[] } | null;
  rescue: Partial<Record<"second" | "third" | "fourth", Rescue>>;
  verdict: string;
  diverge: { evaluated: number; flagged: number; mainWrong: number; hit: number; precision: number | null; recall: number | null; judged: { flagged: number; hit: number; precision: number | null; recall: number | null } };
  opus: {
    judged: number;
    picks: Record<"main" | "second" | "third" | "fourth" | "none", number>;
    best: number;
    improved: number;
    same: number;
    worse: number;
    none: { count: number; best: number; beatAll: number; worse: number };
    novel: { lines: number; tokens: number; tokensRight: number; better: number; worse: number };
    hintOnly: { lines: number; hintsRight: number; proposedBetter: number; proposedWorse: number };
    byConfidence: Record<Confidence, { lines: number; wrong: number }>;
  } | null;
  review: { needsReview: number; needsReviewWrong: number; auto: number; autoWrong: number; autoWrongExamples: Example[] };
  categories: Category[];
  segmentation: { splits: number; merges: number };
  priorities: { key: CategoryKey; label: string; points: number; suggestion: string }[];
  usage: { rows: RunResult["usage"]; total: number; unknown: number };
  units: UnitEval[];
};

// ---------- 小工具 ----------

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const rnd = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/** 照字面猜語言（結果檔沒有 lang 時用）：中文字佔一半以上算華語，否則算馬來文 */
export function guessLang(text: string): Lang {
  const cjk = [...text].filter((c) => CJK.test(c)).length;
  const latin = (text.match(/[A-Za-z]+/g) ?? []).length;
  return cjk >= latin * 1.5 || (cjk > 0 && latin === 0) ? "zh" : "ms";
}

/**
 * 比較用的單位：統一全形半形、繁簡、數字、小寫，拿掉語助詞（normalize.ts 的語氣字，加上評分工具的「啊哦嗯對欸咧啦耶」）。
 * 華語句只留中文字和數字：中英夾雜的詞（例如 shopping mall）定稿會翻成中文，不能算聽錯；人名另外用人名名單檢查。
 */
export function compTokens(text: string, basis: "zh" | "ms", norm: NormalizeOptions = {}): string[] {
  const toks = removeFillers(normalizeTokens(text, norm));
  return basis === "zh" ? toks.filter((t) => !/^[a-z']+$/.test(t)) : toks;
}

/**
 * 這句算不算錯：4 個單位以內的短句錯 1 個且佔 25% 以上就算；較長的句子要錯 2 個以上、而且佔 20% 以上。
 * 只錯一個字的長句（多半是同音字、語助詞）不算，讓「錯」指的是看得出來的錯。
 */
export function isWrong(dist: number, refTokens: number): boolean {
  if (refTokens <= 0) return false;
  const rate = dist / refTokens;
  return refTokens <= 4 ? dist >= 1 && rate >= 0.25 : dist >= 2 && rate >= 0.2;
}

const emptyAgg = (): Agg => ({ lines: 0, refTokens: 0, dist: 0, rate: null, wrong: 0 });
function addAgg(a: Agg, dist: number, refTokens: number) {
  a.lines++;
  a.refTokens += refTokens;
  a.dist += dist;
  if (isWrong(dist, refTokens)) a.wrong++;
  a.rate = a.refTokens ? rnd(a.dist / a.refTokens) : null;
}

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

function inScope(t: number, ranges: { start: number; end: number }[] | null): boolean {
  return !ranges?.length || ranges.some((r) => t >= r.start - 0.5 && t <= r.end + 0.5);
}

const SOURCES: CandidateSource[] = ["main", "second", "third", "fourth"];
const SOURCE_LABEL: Record<CandidateSource, string> = { main: "主稿", second: "對照", third: "第三家", fourth: "重聽" };

/**
 * 數字：統一後每個單位裡的數字（rm15 算 15，所以「RM15」和「十五塊」一樣）。
 * 單獨的 1 不算：「一個」「一下」「一起」的「一」統一後也是 1，大多不是在講數字。
 */
function numbersOf(toks: string[]): string[] {
  // 只看出現過哪些數字，不看次數（口語常重複：「八塊到 八塊到九塊」）
  return [...new Set(toks.flatMap((t) => t.match(/\d+(?:\.\d+)?/g) ?? []).filter((n) => n !== "1"))].sort();
}

/** 這次寫了、定稿中文行沒有的英文或馬來文詞（原話版照實保留的外語詞，定稿多半翻成中文） */
function extraLatin(hyp: string, refZh: string): string[] {
  const have = new Set((refZh.toLowerCase().match(/[a-z][a-z']+/g) ?? []));
  return (hyp.toLowerCase().match(/[a-z][a-z']+/g) ?? []).filter((w) => !have.has(w));
}

// ---------- 主程式 ----------

/** 結果檔和定稿（已經用 parseBilingual 讀好的雙語字幕）比 */
export function scoreRun(run: RunResult, refAll: BiCue[], opts: RunScoreOptions = {}): RunScoreReport {
  const nEx = opts.examples ?? 5;
  const norm: NormalizeOptions = opts.toTraditional ? { toTraditional: opts.toTraditional } : {};
  const ranges = run.episode.ranges;
  const settings = (run.settings ?? {}) as Record<string, unknown>;
  const limits = (settings.limits ?? {}) as { maxChars?: number; minDuration?: number; msMaxChars?: number | null };
  const maxChars = limits.maxChars ?? 14;
  const minDuration = limits.minDuration ?? 0.8;
  const msMaxChars = limits.msMaxChars ?? 42;

  const ref = refAll.filter((c) => inScope((c.start + c.end) / 2, ranges));
  const lines = run.episode.lines.filter((l) => inScope((l.start + l.end) / 2, ranges) && (l.source.trim() || l.candidates.some((c) => c.text.trim())));

  // 依時間分段：時間重疊夠多的句子連成一段（和評分工具一樣），一段一段和定稿比
  const refZhCues: ScoreCue[] = ref.map((c) => ({ index: c.index, start: c.start, end: c.end, text: c.zh, lines: 1 }));
  const sourceCues: ScoreCue[] = lines.map((l, i) => ({ index: i + 1, start: l.start, end: l.end, text: l.source, lines: 1 }));
  const groups = alignByTime(refZhCues, sourceCues);
  const uncovered = groups.filter((g) => !g.hyp.length).flatMap((g) => g.ref);
  const extraLines = groups.filter((g) => !g.ref.length).reduce((s, g) => s + g.hyp.length, 0);
  const CONF: Confidence[] = ["low", "medium", "high"];
  const evals: UnitEval[] = groups
    .filter((g) => g.hyp.length && g.ref.length)
    .map((g) => {
      const ls = g.hyp.map((j) => lines[j]);
      const langOf = (l: LineRecord) => l.lang ?? guessLang(l.source || l.candidates[0]?.text || "");
      const dur = new Map<Lang, number>();
      for (const l of ls) dur.set(langOf(l), (dur.get(langOf(l)) ?? 0) + Math.max(0.01, l.end - l.start));
      const lang = [...dur.entries()].sort((x, y) => y[1] - x[1])[0][0];
      const basis: UnitEval["basis"] = lang === "zh" ? "zh" : lang === "ms" ? "ms" : null;
      const refZh = g.ref.map((k) => ref[k].zh).join(" ");
      const refMs = g.ref.map((k) => ref[k].ms).join(" ");
      const rt = basis ? compTokens(basis === "ms" ? refMs : refZh, basis, norm) : [];
      const d = (t: string) => (basis ? editDistance(rt, compTokens(t, basis, norm)) : 0);
      const cands: UnitEval["cands"] = {};
      for (const s of SOURCES) {
        const has = ls.map((l) => l.candidates.find((c) => c.source === s));
        if (s === "third" || s === "fourth" ? has.some((x) => !x) : has.every((x) => !x)) continue;
        const text = has.map((x) => x?.text ?? "").filter((x) => x.trim()).join(" ");
        cands[s] = { text, dist: d(text) };
      }
      const final = ls.map((l) => l.source).join(" ");
      const opusLines = ls.filter((l) => l.decision?.by === "opus");
      const proposedAny = ls.some((l) => l.decision?.proposed);
      return {
        ids: ls.map((l) => l.id),
        start: Math.min(...ls.map((l) => l.start)),
        end: Math.max(...ls.map((l) => l.end)),
        lang,
        basis,
        refZh,
        refMs,
        refTokens: rt.length,
        final: { text: final, dist: d(final) },
        cands,
        flags: [...new Set(ls.flatMap((l) => l.flags))],
        needsReview: ls.some((l) => l.status === "needs_review"),
        auto: ls.every((l) => l.status === "auto"),
        opus: opusLines.length > 0,
        picks: opusLines.map((l) => l.decision?.picked ?? null),
        ...(opusLines.length ? { confidence: CONF[Math.min(...opusLines.map((l) => CONF.indexOf(l.decision!.confidence)))] } : {}),
        ...(proposedAny ? { proposed: ls.map((l) => l.decision?.proposed ?? l.source).join(" ") } : {}),
        hintOnly: [...new Set(ls.flatMap((l) => l.candidates.flatMap((c) => c.hintOnly ?? [])))],
        novel: ls.flatMap((l) => (l.flagNotes?.novel ? l.flagNotes.novel.replace(/^.*?：/, "").split(/[、,，\s]+/).filter(Boolean) : [])),
      };
    });
  const scored = evals.filter((e) => e.basis && e.refTokens > 0);
  const t = (e: UnitEval) => clock(e.start);
  const refOf = (e: UnitEval) => (e.basis === "ms" ? e.refMs : e.refZh);

  // ---- 原話版 ----
  const src = { zh: emptyAgg(), zhPure: emptyAgg(), ms: emptyAgg(), all: emptyAgg() };
  for (const e of scored) {
    addAgg(src[e.basis!], e.final.dist, e.refTokens);
    addAgg(src.all, e.final.dist, e.refTokens);
    if (e.basis === "zh" && !extraLatin(e.final.text, e.refZh).length) addAgg(src.zhPure, e.final.dist, e.refTokens);
  }
  const names = opts.names ?? run.episode.terms.map((x) => ({ forms: [x] }));
  const composite = scoreSubtitles(sourceCues, refZhCues, { names, worst: 0 });
  const uncoveredTokens = uncovered.reduce((s, k) => s + compTokens(ref[k].zh, "zh", norm).length, 0);

  // ---- 全中文版、馬來文 ----
  // 有模型寫過的中文行（外語句的中文意思，或華文句把夾雜的外語詞寫成中文）才算有全中文版
  const zhWritten = (l: LineRecord) => !!l.zh?.text?.trim() && ((l.lang ?? "zh") !== "zh" || !!l.zh.model);
  const zhText = (l: LineRecord) => (l.zh?.text?.trim() && !l.zh.stale ? l.zh.text : l.source);
  const hasZhRow = lines.some(zhWritten);
  let fullZh: RunScoreReport["fullZh"] = null;
  if (hasZhRow) {
    const zhCues: ScoreCue[] = lines.map((l, i) => ({ index: i + 1, start: l.start, end: l.end, text: zhText(l), lines: 1 }));
    const r = scoreSubtitles(zhCues, refZhCues, { names, worst: 0 });
    // 用和原話版一樣的分段，每段都和定稿中文行比（外語句也算）
    const agg = emptyAgg();
    for (const g of groups) {
      if (!g.hyp.length || !g.ref.length) continue;
      const want = compTokens(g.ref.map((k) => ref[k].zh).join(" "), "zh", norm);
      if (want.length) addAgg(agg, editDistance(want, compTokens(g.hyp.map((j) => zhText(lines[j])).join(" "), "zh", norm)), want.length);
    }
    fullZh = { lines: lines.filter(zhWritten).length, agg, score: r.score, components: r.components, cerNoFillers: rnd(r.text.cerNoFillers) };
  }
  const hypBi: BiCue[] = lines.map((l, i) => ({ index: i + 1, start: l.start, end: l.end, zh: l.zh?.text ?? l.source, ms: l.lang === "ms" ? l.source : (l.ms?.text ?? "") }));
  let malay: RunScoreReport["malay"] = null;
  if (hypBi.filter((c) => c.ms.trim()).length > hypBi.length / 2) {
    const m = scoreMalay(hypBi, ref);
    malay = { lines: m.hyp.lines, wer: rnd(m.wer), groupedWer: rnd(m.groupedWer), overMax: m.hyp.overMax, colloquialLines: m.hyp.colloquialLines, midPunct: m.hyp.midPunct };
  }

  // ---- 三家各自 ----
  const providers: ProviderRow[] = [];
  for (const s of SOURCES) {
    const withS = scored.filter((e) => e.cands[s]);
    if (!withS.length) continue;
    const first = run.episode.lines.flatMap((l) => l.candidates).find((c) => c.source === s);
    const row: ProviderRow = { source: s, provider: first?.provider ?? "", model: first?.model ?? "", zh: emptyAgg(), ms: emptyAgg(), all: emptyAgg() };
    for (const e of withS) {
      addAgg(row[e.basis!], e.cands[s]!.dist, e.refTokens);
      addAgg(row.all, e.cands[s]!.dist, e.refTokens);
    }
    providers.push(row);
  }
  const thirdLines = scored.filter((e) => e.cands.third);
  let thirdSubset: RunScoreReport["thirdSubset"] = null;
  if (thirdLines.length) {
    const rows: { source: CandidateSource | "final"; all: Agg }[] = [];
    for (const s of [...SOURCES, "final"] as const) {
      const a = emptyAgg();
      for (const e of thirdLines) {
        const c = s === "final" ? e.final : e.cands[s];
        if (c) addAgg(a, c.dist, e.refTokens);
      }
      if (a.lines) rows.push({ source: s, all: a });
    }
    thirdSubset = { lines: thirdLines.length, rows };
  }
  const rescue: RunScoreReport["rescue"] = {};
  for (const s of ["second", "third", "fourth"] as const) {
    const base = scored.filter((e) => e.cands.main && e.cands[s] && isWrong(e.cands.main.dist, e.refTokens));
    if (!scored.some((e) => e.cands[s])) continue;
    rescue[s] = { mainWrong: base.length, better: base.filter((e) => e.cands[s]!.dist < e.cands.main!.dist).length, right: base.filter((e) => !isWrong(e.cands[s]!.dist, e.refTokens)).length };
  }
  const verdict = secondVerdict(providers, thirdSubset, rescue);

  // ---- 分歧抓到多少真正的錯 ----
  const pairLines = scored.filter((e) => e.cands.main && e.cands.second);
  const mainWrong = (e: UnitEval) => isWrong(e.cands.main!.dist, e.refTokens);
  const flagged = pairLines.filter((e) => e.flags.includes("diverge"));
  const wrongs = pairLines.filter(mainWrong);
  const hit = flagged.filter(mainWrong).length;
  const judgedLines = pairLines.filter((e) => e.opus);
  const judgedHit = judgedLines.filter(mainWrong).length;
  const ratio = (a: number, b: number) => (b ? rnd(a / b) : null);
  const diverge: RunScoreReport["diverge"] = {
    evaluated: pairLines.length,
    flagged: flagged.length,
    mainWrong: wrongs.length,
    hit,
    precision: ratio(hit, flagged.length),
    recall: ratio(hit, wrongs.length),
    judged: { flagged: judgedLines.length, hit: judgedHit, precision: ratio(judgedHit, judgedLines.length), recall: ratio(judgedHit, wrongs.length) },
  };

  // ---- Opus ----
  const opusUnits = scored.filter((e) => e.opus);
  let opus: RunScoreReport["opus"] = null;
  if (opusUnits.length) {
    const o: NonNullable<RunScoreReport["opus"]> = {
      judged: opusUnits.length,
      picks: { main: 0, second: 0, third: 0, fourth: 0, none: 0 },
      best: 0,
      improved: 0,
      same: 0,
      worse: 0,
      none: { count: 0, best: 0, beatAll: 0, worse: 0 },
      novel: { lines: 0, tokens: 0, tokensRight: 0, better: 0, worse: 0 },
      hintOnly: { lines: 0, hintsRight: 0, proposedBetter: 0, proposedWorse: 0 },
      byConfidence: { high: { lines: 0, wrong: 0 }, medium: { lines: 0, wrong: 0 }, low: { lines: 0, wrong: 0 } },
    };
    // 選了哪一家照句子算（不用定稿也知道）
    for (const l of lines) if (l.decision?.by === "opus") o.picks[l.decision.picked ?? "none"]++;
    for (const e of opusUnits) {
      const candDists = Object.values(e.cands).map((c) => c!.dist);
      const minCand = candDists.length ? Math.min(...candDists) : e.final.dist;
      if (e.final.dist <= minCand) o.best++;
      const md = e.cands.main?.dist;
      if (md !== undefined) {
        if (e.final.dist < md) o.improved++;
        else if (e.final.dist > md) o.worse++;
        else o.same++;
      }
      if (e.picks.includes(null)) {
        o.none.count++;
        if (e.final.dist <= minCand) o.none.best++;
        if (e.final.dist < minCand) o.none.beatAll++;
        if (md !== undefined && e.final.dist > md) o.none.worse++;
      }
      const conf = e.confidence ?? "medium";
      o.byConfidence[conf].lines++;
      if (isWrong(e.final.dist, e.refTokens)) o.byConfidence[conf].wrong++;
    }
    // novel、hint-only 的句子不一定是 Opus 直接定案的（hint-only 沒有套用），照旗標另外算
    for (const e of scored.filter((x) => x.flags.includes("novel"))) {
      o.novel.lines++;
      // 新字可能是夾在華語句裡的英文名字，所以這裡用完整的單位（英文也留著）比
      const rt = new Set(compTokens(refOf(e), "ms", norm));
      for (const tok of e.novel) {
        o.novel.tokens++;
        const tt = compTokens(tok, "ms", norm);
        if (tt.length && tt.every((x) => rt.has(x))) o.novel.tokensRight++;
      }
      const others = Object.values(e.cands).map((c) => c!.dist);
      const minC = others.length ? Math.min(...others) : e.final.dist;
      if (e.final.dist < minC) o.novel.better++;
      else if (e.final.dist > minC) o.novel.worse++;
    }
    for (const e of scored.filter((x) => x.flags.includes("hint-only"))) {
      o.hintOnly.lines++;
      const refToks = ` ${compTokens(refOf(e), "ms", norm).join(" ")} `;
      if (
        e.hintOnly.some((h) => {
          const ht = compTokens(h, "ms", norm).join(" ");
          return !!ht && refToks.includes(` ${ht} `);
        })
      )
        o.hintOnly.hintsRight++;
      if (e.proposed) {
        const pd = editDistance(compTokens(refOf(e), e.basis!, norm), compTokens(e.proposed, e.basis!, norm));
        if (pd < e.final.dist) o.hintOnly.proposedBetter++;
        else if (pd > e.final.dist) o.hintOnly.proposedWorse++;
      }
    }
    opus = o;
  }

  // ---- 要人看的句子準不準 ----
  const nr = scored.filter((e) => e.needsReview);
  const auto = scored.filter((e) => e.auto);
  const autoWrongList = auto.filter((e) => isWrong(e.final.dist, e.refTokens));
  const review: RunScoreReport["review"] = {
    needsReview: nr.length,
    needsReviewWrong: nr.filter((e) => isWrong(e.final.dist, e.refTokens)).length,
    auto: auto.length,
    autoWrong: autoWrongList.length,
    autoWrongExamples: [...autoWrongList].sort((a, b) => b.final.dist - a.final.dist).slice(0, nEx).map((e) => ({ time: t(e), ref: refOf(e), hyp: e.final.text })),
  };

  // ---- 錯在哪幾類 ----
  const nameRes = checkNames(refZhCues, sourceCues, names);
  const nameUnits = new Set<UnitEval>();
  for (const m of nameRes.misses) {
    const near = evals.filter((x) => m.time >= x.start - 0.5 && m.time <= x.end + 0.5);
    const e = near.find((x) => hasName(x.refZh, m.name)) ?? near[0];
    if (e) nameUnits.add(e);
  }
  const catOf = (e: UnitEval): CategoryKey | null => {
    if (nameUnits.has(e)) return "names";
    const rn = numbersOf(compTokens(refOf(e), e.basis!, norm));
    const hn = numbersOf(compTokens(e.final.text, e.basis!, norm));
    if ((rn.length || hn.length) && rn.join(",") !== hn.join(",") && e.final.dist > 0) return "numbers";
    if (!isWrong(e.final.dist, e.refTokens)) return null;
    if (e.basis === "ms") return "foreign";
    if (extraLatin(e.final.text, e.refZh).length) return "mixed";
    if (e.final.dist / e.refTokens >= 0.5 && e.final.dist >= 3) return "meaning";
    return "minor";
  };
  const textCats: Record<string, { lines: UnitEval[]; dist: number }> = { names: { lines: [], dist: 0 }, numbers: { lines: [], dist: 0 }, foreign: { lines: [], dist: 0 }, mixed: { lines: [], dist: 0 }, meaning: { lines: [], dist: 0 }, minor: { lines: [], dist: 0 } };
  for (const e of scored) {
    const k = catOf(e);
    if (!k) continue;
    textCats[k].lines.push(e);
    textCats[k].dist += e.final.dist;
  }
  const totalRef = src.all.refTokens + uncoveredTokens;
  const textPoints = (dist: number) => (totalRef ? (SCORE_WEIGHTS.text * (dist / totalRef)) / TEXT_ZERO_AT : 0);
  const formatPoints = (n: number) => (lines.length ? (SCORE_WEIGHTS.format * (n / lines.length)) / FORMAT_ZERO_AT : 0);
  const exOf = (list: UnitEval[], note?: (e: UnitEval) => string | undefined): Example[] =>
    [...list].sort((a, b) => b.final.dist - a.final.dist).slice(0, nEx).map((e) => ({ time: t(e), ref: refOf(e), hyp: e.final.text, ...(note?.(e) ? { note: note(e) } : {}) }));
  const categories: Category[] = [];
  const nameMissTally = new Map<string, Map<string, number>>();
  for (const m of nameRes.misses) {
    const mm = nameMissTally.get(m.name) ?? new Map<string, number>();
    mm.set(m.wroteAs, (mm.get(m.wroteAs) ?? 0) + 1);
    nameMissTally.set(m.name, mm);
  }
  categories.push({
    key: "names",
    label: "人名",
    lines: nameRes.misses.length,
    points: rnd(textPoints(textCats.names.dist) + (nameRes.checked ? (SCORE_WEIGHTS.names * nameRes.misses.length) / nameRes.checked : 0), 2),
    examples: nameRes.misses.slice(0, nEx).map((m) => ({ time: clock(m.time), ref: m.refText, hyp: m.hypText, note: m.wroteAs.startsWith("（") ? `沒有寫出 ${m.name}` : `${m.name} 寫成 ${m.wroteAs}` })),
  });
  categories.push({ key: "foreign", label: "外語句子", lines: textCats.foreign.lines.length, points: rnd(textPoints(textCats.foreign.dist), 2), examples: exOf(textCats.foreign.lines) });
  categories.push({
    key: "mixed",
    label: "夾雜外語詞（定稿翻成中文）",
    lines: textCats.mixed.lines.length,
    points: rnd(textPoints(textCats.mixed.dist), 2),
    examples: exOf(textCats.mixed.lines, (e) => `外語詞：${extraLatin(e.final.text, e.refZh).slice(0, 4).join(" ")}`),
  });
  categories.push({ key: "meaning", label: "意思差很多", lines: textCats.meaning.lines.length, points: rnd(textPoints(textCats.meaning.dist), 2), examples: exOf(textCats.meaning.lines, (e) => `差 ${e.final.dist}／${e.refTokens} 個字`) });
  categories.push({ key: "numbers", label: "數字", lines: textCats.numbers.lines.length, points: rnd(textPoints(textCats.numbers.dist), 2), examples: exOf(textCats.numbers.lines) });
  categories.push({ key: "minor", label: "其他小錯（用字、漏字、多字）", lines: textCats.minor.lines.length, points: rnd(textPoints(textCats.minor.dist), 2), examples: exOf(textCats.minor.lines, (e) => `差 ${e.final.dist}／${e.refTokens} 個字`) });
  categories.push({
    key: "missing",
    label: "漏聽（定稿有、這次沒有句子）",
    lines: uncovered.length,
    points: rnd(textPoints(uncoveredTokens), 2),
    examples: uncovered.slice(0, nEx).map((k) => ({ time: clock(ref[k].start), ref: ref[k].zh, hyp: "（沒有句子）" })),
  });

  // 斷句：定稿一句被切成兩句以上、或定稿兩句以上被合成一句
  const splitEx: Example[] = [];
  const mergeEx: Example[] = [];
  let splits = 0;
  let merges = 0;
  for (const c of ref) {
    const dur = Math.max(0.05, c.end - c.start);
    const hits = lines.filter((l) => overlap(l, c) >= 0.3 * dur && overlap(l, c) >= 0.3 * Math.max(0.05, l.end - l.start));
    if (hits.length >= 2) {
      splits++;
      if (splitEx.length < nEx) splitEx.push({ time: clock(c.start), ref: c.zh, hyp: hits.map((l) => l.source).join(" ／ "), note: `定稿一句，這次切成 ${hits.length} 句` });
    }
  }
  for (const l of lines) {
    const hits = ref.filter((c) => overlap(l, c) >= 0.5 * Math.max(0.05, c.end - c.start));
    if (hits.length >= 2) {
      merges++;
      if (mergeEx.length < nEx) mergeEx.push({ time: clock(l.start), ref: hits.map((c) => c.zh).join(" ／ "), hyp: l.source, note: `定稿 ${hits.length} 句，這次合成一句` });
    }
  }
  categories.push({ key: "segmentation", label: "斷句和定稿不同", lines: splits + merges, points: rnd(formatPoints(splits + merges) * 0.5, 2), examples: [...splitEx, ...mergeEx].slice(0, nEx) });

  // 太長、太短：定稿本身也有，只把「比定稿多出來的比例」算成扣分
  const refPer = (n: number) => (ref.length ? (n / ref.length) * lines.length : 0);
  const tooLong = lines.filter((l) => ((l.lang ?? guessLang(l.source)) === "zh" ? zhLength(l.source) > maxChars : [...l.source].length > msMaxChars));
  const refLong = ref.filter((c) => zhLength(c.zh) > maxChars).length;
  categories.push({
    key: "length",
    label: `太長（中文超過 ${maxChars} 字、外語超過 ${msMaxChars} 個字元；定稿 ${refLong} 句）`,
    lines: tooLong.length,
    points: rnd(formatPoints(Math.max(0, tooLong.length - refPer(refLong))), 2),
    examples: tooLong.slice(0, nEx).map((l) => ({ time: clock(l.start), ref: "", hyp: l.source, note: (l.lang ?? "zh") === "zh" ? `${zhLength(l.source)} 字` : `${[...l.source].length} 個字元` })),
  });
  const tooShort = lines.filter((l) => l.end - l.start < minDuration - 0.001);
  const refShort = ref.filter((c) => c.end - c.start < minDuration - 0.001).length;
  categories.push({
    key: "short",
    label: `太短（不到 ${minDuration} 秒；定稿 ${refShort} 句）`,
    lines: tooShort.length,
    points: rnd(formatPoints(Math.max(0, tooShort.length - refPer(refShort))), 2),
    examples: tooShort.slice(0, nEx).map((l) => ({ time: clock(l.start), ref: "", hyp: l.source, note: `${(l.end - l.start).toFixed(2)} 秒` })),
  });

  // 夾雜外語詞是原話版照實保留的寫法，不是聽錯，不列進最值得改的項目
  const priorities = categories
    .filter((c) => c.points > 0.05 && c.key !== "mixed")
    .sort((a, b) => b.points - a.points)
    .slice(0, 5)
    .map((c) => ({ key: c.key, label: c.label, points: c.points, suggestion: suggestionFor(c, { nameMissTally, diverge }) }));

  // ---- 用量 ----
  const usageRows = run.usage ?? [];
  const usage = { rows: usageRows, total: rnd(usageRows.reduce((s, u) => s + (u.costUsd ?? 0), 0)), unknown: usageRows.filter((u) => u.costUsd == null).length };

  return {
    meta: {
      sourceName: run.sourceName,
      createdAt: run.createdAt,
      appVersion: run.appVersion,
      ranges,
      lines: lines.length,
      refCues: ref.length,
      services: (settings.services as Record<string, unknown>) ?? null,
      // 命令列的缺 key 說明（notes）和流程的警告（warnings，網站的 runPipeline 寫的）都列出來
      notes: [...(Array.isArray(settings.notes) ? (settings.notes as unknown[]) : []), ...(Array.isArray(settings.warnings) ? (settings.warnings as unknown[]) : [])].map(String),
      stopped: settings.stopped ?? null,
    },
    coverage: { refCues: ref.length, uncoveredRefCues: uncovered.length, uncoveredTokens, extraLines, enLines: evals.filter((e) => e.lang === "en").length },
    source: { zh: src.zh, zhPure: src.zhPure, ms: src.ms, all: src.all, composite: { score: composite.score, components: composite.components } },
    fullZh,
    malay,
    providers,
    thirdSubset,
    rescue,
    verdict,
    diverge,
    opus,
    review,
    categories,
    segmentation: { splits, merges },
    priorities,
    usage,
    units: evals,
  };
}


/** 第二家用 Gemini 還是 GPT：看第三家聽過的那些句子上誰比較準、主稿錯的時候誰比較常寫對 */
function secondVerdict(providers: ProviderRow[], third: RunScoreReport["thirdSubset"], rescue: RunScoreReport["rescue"]): string {
  const second = providers.find((p) => p.source === "second");
  if (!second) return "這次沒有對照，沒辦法比較第二家。";
  if (!third) return `這次沒有第三家，只能看對照本身：對照（${second.provider}）整體差異率 ${pct(second.all.rate)}，主稿錯的段落裡對照寫對 ${rescue.second?.right ?? 0}／${rescue.second?.mainWrong ?? 0} 段。`;
  const r2 = third.rows.find((r) => r.source === "second")?.all;
  const r3 = third.rows.find((r) => r.source === "third")?.all;
  if (!r2 || !r3) return "第三家聽過的段落裡缺少對照的候選，沒辦法比較。";
  const few = third.lines < 20 ? `第三家只聽了 ${third.lines} 段，樣本太少，下面只是傾向，不能當結論。` : "";
  const better = (r3.rate ?? 1) < (r2.rate ?? 1) ? "third" : (r3.rate ?? 1) > (r2.rate ?? 1) ? "second" : "tie";
  const s = rescue.second;
  const th = rescue.third;
  const head =
    better === "tie"
      ? `在第三家聽過的 ${third.lines} 段上，對照和第三家一樣準（差異率都是 ${pct(r2.rate)}）。`
      : `在第三家聽過的 ${third.lines} 段上，${better === "third" ? "第三家" : "對照"}比較準（對照 ${pct(r2.rate)}、第三家 ${pct(r3.rate)}，越低越好）。`;
  const res = s && th ? `主稿錯的段落裡，對照寫對 ${s.right}／${s.mainWrong} 段，第三家寫對 ${th.right}／${th.mainWrong} 段（第三家只聽分歧片段，還拿到人名和名詞提示）。` : "";
  return `${few}${head}${res}`;
}

const pct = (x: number | null | undefined) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);

function suggestionFor(c: Category, ctx: { nameMissTally: Map<string, Map<string, number>>; diverge: RunScoreReport["diverge"] }): string {
  switch (c.key) {
    case "names": {
      const top = [...ctx.nameMissTally.entries()]
        .map(([name, m]) => ({ name, n: [...m.values()].reduce((a, b) => a + b, 0), as: [...m.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w).filter((w) => !w.startsWith("（")).slice(0, 2) }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 3);
      const list = top.map((x) => (x.as.length ? `${x.as.join("／")}=${x.name}` : x.name)).join("、");
      return `把常寫錯的人名加進名詞表的「聽錯=正確」${list ? `（例如 ${list}）` : ""}，並放進這集人名，讓主稿的名詞清單和 Opus 都拿得到。`;
    }
    case "foreign":
      return "外語句子錯最多：確認混講設定（ElevenLabs 第二語言 ms、Gemini 列華語和馬來文），讓第三家也重聽外語句子，Opus 判斷時要求外語照原話寫。";
    case "mixed":
      return "原話版照實保留外語詞，定稿翻成中文；這是全中文版翻譯要處理的，不是聽錯。";
    case "meaning":
      return ctx.diverge.recall != null && ctx.diverge.recall < 0.5
        ? `意思差很多的句子不少，分歧只抓到主稿錯句的 ${pct(ctx.diverge.recall)}：可以把分歧門檻（DIVERGE_AT）調低，或讓有旗標的句子也送第三家。`
        : "意思差很多的句子：多半是整段聽錯，先看是哪一家錯、第三家有沒有聽到，再決定要不要換主稿或加強提示。";
    case "numbers":
      return "數字寫法和定稿不同：看是聽錯還是寫法（中文數字、阿拉伯數字、金額）不同，寫法問題可以加進統一規則。";
    case "minor":
      return "小錯多半是用字和多字漏字：看例子決定要不要加進用字表，或請 Opus 判斷時對照名詞表。";
    case "missing":
      return "有定稿的句子這次整段沒有：檢查時間範圍的邊界、主稿有沒有漏掉小聲或重疊的講話。";
    case "segmentation":
      return "斷句和定稿不同：調整斷句風格的停頓、字數和換人說話時切開的規則（不一定是錯，定稿的斷法只是一種）。";
    case "length":
      return "太長的句子：斷句時切短，或把字數上限的規則加進判斷。";
    case "short":
      return "太短的句子：調整最短停留時間，或把很短的回應併進前後句。";
  }
}

// ---------- 中文報告 ----------

const num = (x: number) => x.toLocaleString("en-US");
const usd = (x: number | null | undefined) => (x == null ? "價格未知" : x < 0.01 ? "不到 US$0.01" : `US$${x.toFixed(2)}`);
const cell = (s: string) => s.replace(/\|/g, "｜").replace(/\n/g, " ");

function aggCells(a: Agg | undefined): string {
  if (!a || !a.lines) return "— | — | —";
  return `${num(a.lines)} | ${pct(a.rate)} | ${num(a.wrong)}（${pct(a.lines ? a.wrong / a.lines : null)}）`;
}

/** 報告寫成 Markdown。examples 設 false 時不寫例句（例句可能是客戶內容，不要放進 repo） */
export function runReportMarkdown(r: RunScoreReport, o: { title?: string; examples?: boolean; refName?: string } = {}): string {
  const out: string[] = [];
  const ex = o.examples !== false;
  const m = r.meta;
  out.push(`# ${o.title ?? "測試結果判斷"}`);
  out.push("");
  out.push(`- 結果檔：${m.sourceName}（${m.createdAt}，Audit 網頁版 ${m.appVersion}）`);
  if (o.refName) out.push(`- 定稿：${o.refName}`);
  out.push(`- 範圍：${m.ranges?.length ? m.ranges.map((x) => `${clock(x.start)}–${clock(x.end)}`).join("、") : "整集"}；這次 ${num(m.lines)} 句，定稿同一範圍 ${num(m.refCues)} 句`);
  if (m.services) {
    const s = m.services as Record<string, unknown>;
    // 舊的結果檔寫成「elevenlabs:scribe_v3」，網站的 runPipeline 寫成 { provider, model }
    const name = (x: unknown, none: string) => {
      if (x == null) return none;
      if (typeof x === "string") return x;
      const o = x as { provider?: string; model?: string };
      return [o.provider, o.model].filter(Boolean).join(":") || none;
    };
    out.push(`- 服務：主稿 ${name(s.main, "—")}、對照 ${name(s.second, "沒有")}、第三家 ${name(s.third, "沒有")}、判斷 ${name(s.judge, "沒有")}`);
  }
  if (m.stopped) {
    const st = m.stopped as { reason?: string; message?: string };
    out.push(`- **這次中途停了**：${st.message ?? st.reason ?? ""}`);
  }
  for (const n of m.notes) out.push(`- 說明：${n}`);
  out.push("");

  out.push("## 重點");
  out.push("");
  out.push(`- 原話版和定稿比，差異率 ${pct(r.source.all.rate)}（華語 ${pct(r.source.zh.rate)}、馬來語 ${pct(r.source.ms.rate)}），${num(r.source.all.wrong)}／${num(r.source.all.lines)} 段算錯。`);
  if (r.priorities.length) out.push(`- 最值得改：${r.priorities.slice(0, 3).map((p) => `${p.label}（約 ${p.points.toFixed(1)} 分）`).join("、")}。`);
  if (r.diverge.evaluated) out.push(`- 分歧旗標：標出來的段落裡 ${pct(r.diverge.precision)} 主稿真的錯；主稿錯的段落有 ${pct(r.diverge.recall)} 被標出來。`);
  if (r.opus) out.push(`- Opus 定案的 ${num(r.opus.judged)} 段：${pct(r.opus.best / r.opus.judged)} 選到幾家裡最接近定稿的寫法，比主稿好 ${num(r.opus.improved)} 段、變差 ${num(r.opus.worse)} 段。`);
  out.push(`- 第二家：${r.verdict}`);
  if (r.usage.rows.length) out.push(`- 花費：${usd(r.usage.total)}${r.usage.unknown ? `（另有 ${r.usage.unknown} 項價格未知）` : ""}。`);
  out.push("");

  out.push("## 原話版聽得準不準");
  out.push("");
  out.push("先依時間把這次的句子和定稿分段（大多是一句對一句；斷句不同時，定稿兩句對這次一句也放在同一段），再一段一段比。講華語的段落比定稿中文行（只比中文字和數字，夾雜的英文、馬來文詞不算，人名另外算）；講馬來文的段落比定稿馬來文行（定稿馬來文是正式寫法，口語說法也會算差異，所以這個數字偏高）；講英文的段落定稿沒有英文，不算。語言照結果檔每句的 lang。");
  out.push("");
  out.push("| | 段數 | 差異率 | 算錯的段數 |");
  out.push("| --- | --- | --- | --- |");
  out.push(`| 華語 | ${aggCells(r.source.zh)} |`);
  out.push(`| 　其中沒有夾雜外語詞的段落 | ${aggCells(r.source.zhPure)} |`);
  out.push(`| 馬來語 | ${aggCells(r.source.ms)} |`);
  out.push(`| 合計 | ${aggCells(r.source.all)} |`);
  out.push("");
  out.push(`- 講英文的 ${num(r.coverage.enLines)} 段（不算）；定稿有、這次整句沒有 ${num(r.coverage.uncoveredRefCues)} 句（${num(r.coverage.uncoveredTokens)} 個字）；這次多出來、定稿沒有 ${num(r.coverage.extraLines)} 句。`);
  out.push("- 夾雜外語詞的段落：原話版照實寫英文、馬來文詞，定稿翻成中文，這些中文字會算成漏掉，所以「沒有夾雜外語詞的段落」比較能看出聽得準不準。");
  out.push(`- 把原話版直接當中文字幕、用評分工具算的綜合分數：${r.source.composite.score} / 100（外語句沒翻成中文會被扣分，只用來和舊的基準比）。`);
  out.push("");

  if (r.fullZh) {
    out.push("## 全中文版和定稿中文行");
    out.push("");
    out.push(`每一段（外語句也算）和定稿中文行比：差異率 ${pct(r.fullZh.agg.rate)}，${num(r.fullZh.agg.wrong)}／${num(r.fullZh.agg.lines)} 段算錯。`);
    out.push(`模型寫過中文的 ${num(r.fullZh.lines)} 句。綜合分數 ${r.fullZh.score} / 100，去掉語助詞後的字差異率 ${pct(r.fullZh.cerNoFillers)}。`);
    out.push("");
  }
  if (r.malay) {
    out.push("## 馬來文");
    out.push("");
    out.push(`有馬來文的句子 ${num(r.malay.lines)} 句；詞差異率 ${pct(r.malay.wer)}（逐段 ${pct(r.malay.groupedWer)}）；超過 42 個字元 ${num(r.malay.overMax)} 句；很口語的人稱 ${num(r.malay.colloquialLines)} 句；句子中間有逗號、句號 ${num(r.malay.midPunct)} 句。翻譯本來就有很多種寫法，只拿來比較改版前後。`);
    out.push("");
  }

  out.push("## 三家各自的表現");
  out.push("");
  out.push("每一家只算它有聽到的段落；差異率越低越好。第三家只聽分歧片段，這些段落本來就比較難，不能直接和整集的數字比，看下面同一批段落的比較。");
  out.push("");
  out.push("| 角色 | 服務 | 段數 | 差異率 | 算錯的段數 |");
  out.push("| --- | --- | --- | --- | --- |");
  for (const p of r.providers) out.push(`| ${SOURCE_LABEL[p.source]} | ${p.provider} ${p.model} | ${aggCells(p.all)} |`);
  out.push(`| 定案（原話版） | | ${aggCells(r.source.all)} |`);
  out.push("");
  if (r.thirdSubset) {
    out.push(`第三家聽過的 ${num(r.thirdSubset.lines)} 段，各家在同一批段落上：`);
    out.push("");
    out.push("| | 段數 | 差異率 | 算錯的段數 |");
    out.push("| --- | --- | --- | --- |");
    for (const row of r.thirdSubset.rows) out.push(`| ${row.source === "final" ? "定案" : SOURCE_LABEL[row.source]} | ${aggCells(row.all)} |`);
    out.push("");
  }
  for (const [s, v] of Object.entries(r.rescue)) out.push(`- 主稿錯的 ${num(v.mainWrong)} 段裡，${SOURCE_LABEL[s as CandidateSource]}比主稿接近定稿 ${num(v.better)} 段、寫對 ${num(v.right)} 段。`);
  out.push(`- 結論：${r.verdict}`);
  out.push("");

  out.push("## 分歧抓到多少真正的錯");
  out.push("");
  if (r.diverge.evaluated) {
    out.push(`主稿和對照都有聽到、定稿也有的 ${num(r.diverge.evaluated)} 段裡，主稿算錯的有 ${num(r.diverge.mainWrong)} 段。一段裡有一句有旗標就算標出來。`);
    out.push("");
    out.push("| | 標出的段數 | 其中主稿真的錯（準確率） | 主稿錯的段落被標出的比例（抓到率） |");
    out.push("| --- | --- | --- | --- |");
    out.push(`| 分歧旗標 | ${num(r.diverge.flagged)} | ${num(r.diverge.hit)}（${pct(r.diverge.precision)}） | ${pct(r.diverge.recall)} |`);
    out.push(`| Opus 定案的段落 | ${num(r.diverge.judged.flagged)} | ${num(r.diverge.judged.hit)}（${pct(r.diverge.judged.precision)}） | ${pct(r.diverge.judged.recall)} |`);
  } else out.push("這次沒有對照，沒有分歧可以算。");
  out.push("");

  out.push("## Opus 判斷");
  out.push("");
  if (r.opus) {
    const o = r.opus;
    out.push(`有 Opus 定案的句子、而且定稿也有的 ${num(o.judged)} 段。Opus 選的（照句子算）：主稿 ${num(o.picks.main)} 句、對照 ${num(o.picks.second)} 句、第三家 ${num(o.picks.third)} 句、${o.picks.fourth ? `重聽 ${num(o.picks.fourth)} 句、` : ""}自己合併或改寫 ${num(o.picks.none)} 句。`);
    out.push("");
    out.push(`- 選到幾家裡最接近定稿的寫法（或一樣接近）：${num(o.best)} 段（${pct(o.best / o.judged)}）`);
    out.push(`- 和主稿比：變好 ${num(o.improved)}、一樣 ${num(o.same)}、變差 ${num(o.worse)}`);
    out.push(`- 有自己寫的句子的 ${num(o.none.count)} 段：比每一家都好 ${num(o.none.beatAll)}、至少和最好的一樣 ${num(o.none.best)}、比主稿差 ${num(o.none.worse)}`);
    out.push(`- 標了「候選裡沒有的字」（novel）的 ${num(o.novel.lines)} 段：新字 ${num(o.novel.tokens)} 個，其中 ${num(o.novel.tokensRight)} 個定稿也有；定案比每一家都好 ${num(o.novel.better)} 段、比較差 ${num(o.novel.worse)} 段`);
    out.push(`- 標了「只出現在提示裡」（hint-only）的 ${num(o.hintOnly.lines)} 段：提示的詞定稿真的有 ${num(o.hintOnly.hintsRight)} 段；Opus 的建議比定案好 ${num(o.hintOnly.proposedBetter)}、比較差 ${num(o.hintOnly.proposedWorse)}`);
    out.push(`- 信心和實際對錯（一段取最低的信心）：高 ${o.byConfidence.high.wrong}／${o.byConfidence.high.lines} 段錯、中 ${o.byConfidence.medium.wrong}／${o.byConfidence.medium.lines}、低 ${o.byConfidence.low.wrong}／${o.byConfidence.low.lines}`);
  } else out.push("這次沒有 Opus 判斷。");
  out.push("");

  out.push("## 要人看的句子準不準");
  out.push("");
  out.push(`- 有句子標成需要人看的 ${num(r.review.needsReview)} 段，其中 ${num(r.review.needsReviewWrong)} 段真的錯（${pct(r.review.needsReview ? r.review.needsReviewWrong / r.review.needsReview : null)}）。`);
  out.push(`- 全部自動定案的 ${num(r.review.auto)} 段，其中 ${num(r.review.autoWrong)} 段其實錯了（${pct(r.review.auto ? r.review.autoWrong / r.review.auto : null)}），這些是校對時最容易漏看的。`);
  if (ex && r.review.autoWrongExamples.length) {
    out.push("");
    out.push("| 時間 | 定稿 | 自動定案 |");
    out.push("| --- | --- | --- |");
    for (const e of r.review.autoWrongExamples) out.push(`| ${e.time} | ${cell(e.ref)} | ${cell(e.hyp)} |`);
  }
  out.push("");

  out.push("## 還錯在哪幾類");
  out.push("");
  out.push("扣分是照評分工具的權重估的（文字 40、人名 20、格式 15），代表修好這一類大約能多幾分，只用來排優先順序。文字類一段只算進一類（人名 > 數字 > 外語 > 夾雜外語詞 > 意思 > 小錯）；「夾雜外語詞」是原話版照實保留、定稿翻成中文的詞，不是聽錯，所以不列進最值得改的項目；人名是寫錯的次數；斷句、太長、太短是句數。");
  out.push("");
  out.push("| 類別 | 數量 | 估計扣分 |");
  out.push("| --- | --- | --- |");
  for (const c of r.categories) out.push(`| ${c.label} | ${num(c.lines)} | ${c.points.toFixed(1)} |`);
  out.push("");
  if (ex) {
    for (const c of r.categories.filter((x) => x.examples.length)) {
      out.push(`### ${c.label}`);
      out.push("");
      out.push("| 時間 | 定稿 | 這次 | 說明 |");
      out.push("| --- | --- | --- | --- |");
      for (const e of c.examples) out.push(`| ${e.time} | ${cell(e.ref) || "—"} | ${cell(e.hyp)} | ${cell(e.note ?? "")} |`);
      out.push("");
    }
  }

  out.push("## 最值得改的前幾項");
  out.push("");
  if (r.priorities.length) r.priorities.forEach((p, i) => out.push(`${i + 1}. **${p.label}**（約 ${p.points.toFixed(1)} 分）：${p.suggestion}`));
  else out.push("沒有明顯的扣分項目。");
  out.push("");

  out.push("## 用量和費用");
  out.push("");
  if (r.usage.rows.length) {
    out.push("| 步驟 | 服務 | 聲音秒數 | 輸入／輸出 token | 費用 |");
    out.push("| --- | --- | --- | --- | --- |");
    for (const u of r.usage.rows) out.push(`| ${u.stage} | ${u.provider} ${u.model} | ${u.seconds != null ? Math.round(u.seconds) : "—"} | ${u.inputTokens != null ? `${num(u.inputTokens)}／${num(u.outputTokens ?? 0)}` : "—"} | ${usd(u.costUsd)} |`);
    out.push(`| 合計 | | | | ${usd(r.usage.total)} |`);
    out.push("");
    out.push("費用是照官方價格估的，實際以各家帳單為準。");
  } else out.push("結果檔裡沒有用量紀錄。");
  out.push("");

  out.push("## 怎麼算的");
  out.push("");
  out.push("- 依時間分段（兩句時間重疊佔較短那句 30% 以上就放在同一段），一段一段比。比之前統一全形半形、繁簡、數字寫法和大小寫，拿掉語助詞。");
  out.push("- 「算錯」：4 個字以內的短段錯 1 個字以上且佔 25%；較長的段落錯 2 個字以上且佔 20%。只錯一個字的長句不算錯。");
  out.push("- 三家和定案用同一套分段比，彼此之間的比較是公平的。各家的候選照句子的時間放進來，時間沒對準時，邊緣的字可能跑到隔壁段。");
  return out.join("\n");
}
