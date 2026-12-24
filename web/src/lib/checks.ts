// 交片前檢查：照長影片字幕標準把可以自動檢查的項目列出來；要人來做的列成提醒，不假裝檢查過。
import { loadTranscriptTraditional } from "./zhConvert";
import { type Preset, displayLength, variantPairs, HABIT_VARIANTS } from "./presets";
import { introPairs } from "./similar";

/**
 * 審片的人常要求改、但不能自動改的寫法：只列出來給人看（2026-12-23，從 44 頁剪輯檢討整理的）。
 * 「中文歌、中文版、寫中文」照舊，只有講、聽、學的那個語言才寫「華語」；4K、8K 是畫質，10k 路跑是距離。
 */
const CCY_ASK: [RegExp, string][] = [
  [/[講說會懂聽學]\S?中文(?![歌版字名書報])|[講說聽]\S?華文(?![歌版字名書報])/u, "講的語言寫「華語」，不寫「中文」「華文」"],
  [/[是信]伊斯蘭教(?![的徒裡規法文堂女婚義有不])/u, "「伊斯蘭教」是宗教；講人的話寫「穆斯林」"],
  [/(?<![\d.])(?![48]\s?k)\d+(?:\.\d+)?\s?k(?![a-z])(?!\s*(?:路跑|跑|公里|畫質|影片))/iu, "數字寫「萬」，不寫「k」（10k 寫 1 萬）"],
];
/** 《SRT SOP》（2026-12-22 版）寫明不上字幕的。「本集是由」審片的人說要上、SOP 說不上，兩邊不一樣，不提醒 */
const CCY_NO_SUB: [RegExp, string, boolean][] = [
  [/歡迎(?:大家)?回到/u, "開場「歡迎回到種族奇事」不上字幕", true],
  [/冠名|贊助播出/u, "開頭的業配台詞不上字幕", true],
  [/^[哈呵嘿嘻\s]{2,}$/u, "只有笑聲，不用上字幕", false],
];
/** 開場、開頭的業配只看前幾分鐘（前面有片頭預告） */
const OPENING = 180;

export type CheckCue = {
  start: number;
  end: number;
  text: string;
  lang?: "zh" | "ms" | "en";
  /** 雙語時下面那行馬來文 */
  ms?: string;
  /** 馬來文接著上一句（一句話被切開的後半段），開頭可以小寫 */
  cont?: boolean;
};

export type Issue = { i: number; kind: IssueKind; msg: string };
export type IssueKind =
  | "confirm"
  | "stuck"
  | "zhLong"
  | "short"
  | "overlap"
  | "simplified"
  | "variant"
  | "halfQ"
  | "space"
  | "filler"
  | "noSub"
  | "money"
  | "glossary"
  | "lines"
  | "msLong"
  | "msFast"
  | "msQ"
  | "msPunct"
  | "msCase"
  | "msWord"
  | "intro";

export const KIND_LABEL: Record<IssueKind, string> = {
  confirm: "翻譯要確認",
  stuck: "同一句一直重複",
  zhLong: "中文太長",
  short: "停留太短",
  overlap: "時間重疊",
  simplified: "簡體字",
  variant: "用字",
  halfQ: "半形問號",
  space: "多餘空格",
  filler: "只有語助詞",
  noSub: "照規定不上字幕",
  money: "金額寫法",
  glossary: "對照表",
  lines: "行數",
  msLong: "馬來文太長",
  msFast: "馬來文太快",
  msQ: "問號不一致",
  msPunct: "馬來文標點",
  msCase: "句首大寫",
  msWord: "馬來文用詞",
  intro: "片頭預告和正片不一樣",
};

/** 要人來做的項目：列成提醒 */
export const MANUAL_CHECKS = ["兩行意思相同，數字、地點和時間一致", "片頭預告和正片的字幕一樣", "馬來文由母語同事看過", "匯入影片後從頭看一遍，時間對得上聲音"];

const isMsText = (c: CheckCue) => c.lang === "ms";
// 講英文的句子（還沒翻譯）不套中文規則，也不套馬來文規則
const isEnText = (c: CheckCue) => c.lang === "en";

/**
 * toTraditional：把文字轉成繁體的函式（OpenCC），轉完不一樣就代表有簡體字；沒給就不檢查這項。
 * pairs：中馬對照表，雙語時檢查馬來文有沒有照表寫。
 */
export function runChecks(cues: CheckCue[], p: Preset, opts: { pairs?: [string, string][]; toTraditional?: (s: string) => string } = {}): Issue[] {
  const out: Issue[] = [];
  const add = (i: number, kind: IssueKind, msg: string) => out.push({ i, kind, msg });
  const variants = variantPairs(p.variants);
  const fillers = new Set(p.fillers ?? []);
  const m = p.malay;
  cues.forEach((c, i) => {
    const dur = c.end - c.start;
    const zhLine = isMsText(c) || isEnText(c) ? null : c.text;
    const msLine = isMsText(c) ? c.text : c.ms;
    if (dur < p.minDuration - 0.001) add(i, "short", `只停 ${dur.toFixed(2)} 秒，最短要 ${p.minDuration} 秒`);
    if (i > 0 && c.start < cues[i - 1].end - 0.001) add(i, "overlap", `和上一句重疊 ${(cues[i - 1].end - c.start).toFixed(2)} 秒`);
    for (const t of [c.text, c.ms ?? ""]) {
      if (/\s{2,}/.test(t) || t !== t.trim()) {
        add(i, "space", "有多餘的空格");
        break;
      }
    }
    if (c.text.includes("\n") || (c.ms ?? "").includes("\n")) add(i, "lines", "多了一行");
    if (zhLine != null) {
      const len = displayLength(zhLine);
      if (len > p.maxChars) add(i, "zhLong", `${len} 字，最多 ${p.maxChars} 字`);
      if (/\?/.test(zhLine)) add(i, "halfQ", "中文要用全形？");
      for (const [from, to] of variants) if (!HABIT_VARIANTS.has(from) && zhLine.includes(from)) add(i, "variant", `「${from}」要寫「${to}」`);
      if (opts.toTraditional) {
        const t = opts.toTraditional(zhLine);
        if (t !== zhLine) add(i, "simplified", `有簡體字，繁體是「${t}」`);
      }
      const bare = zhLine.replace(/[\s\p{P}]/gu, "");
      if (bare && [...bare].every((ch) => fillers.has(ch))) add(i, "filler", "只有語助詞，沒有反應作用就刪掉");
      if (p.writing === "ccy") for (const [re, msg] of CCY_ASK) if (re.test(zhLine)) add(i, "variant", msg);
      if (p.writing === "ccy") for (const [re, msg, opening] of CCY_NO_SUB) if ((!opening || c.start < OPENING) && re.test(zhLine.trim())) add(i, "noSub", msg);
      if (/RM\s+\d/.test(zhLine)) add(i, "money", "RM 和數字之間不加空格");
    }
    if (msLine != null && msLine !== "" && m) {
      const n = [...msLine].length;
      if (n > m.maxChars) add(i, "msLong", `馬來文 ${n} 個字元，最多 ${m.maxChars}`);
      const cps = n / Math.max(0.1, dur);
      const most = malayBudget(dur, m).max;
      if (cps > m.cpsMax && n > most) add(i, "msFast", `每秒 ${cps.toFixed(0)} 個字元，上限 ${m.cpsMax}（這句 ${dur.toFixed(1)} 秒最多 ${most} 個）`);
      if (/[.。]\s*$/.test(msLine)) add(i, "msPunct", "句尾不加句號");
      if (/？/.test(msLine)) add(i, "msPunct", "馬來文用半形 ?");
      if (/,(?!\d)|(?<!\d),|[，;；]|[^\d.]\.\s+\S|(?<!\d):|:(?!\d)/.test(msLine)) add(i, "msPunct", "句子中間不用逗號、句號，停頓用空格");
      if (/^[a-z]/.test(msLine.trim()) && !c.cont) add(i, "msCase", "句首要大寫");
      if (/\b(sahaja|saje)\b/i.test(msLine)) add(i, "msWord", "統一用 saja");
      if (/RM\s+\d/.test(msLine)) add(i, "money", "RM 和數字之間不加空格");
      if (zhLine != null && c.ms != null) {
        const zq = /[？?]\s*$/.test(zhLine);
        const mq = /\?\s*$/.test(msLine);
        if (zq !== mq) add(i, "msQ", zq ? "中文是問句，馬來文也要加 ?" : "中文不是問句，馬來文不要加 ?");
        for (const [zh, ms] of opts.pairs ?? []) {
          if (zh !== ms && zhLine.includes(zh) && !msLine.toLowerCase().includes(ms.toLowerCase())) add(i, "glossary", `「${zh}」的馬來文要寫「${ms}」`);
        }
      }
    }
  });
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  for (const r of stuckRuns(cues)) add(r.i, "stuck", `同一句連續 ${r.n} 條（到 ${mmss(r.end)}），多半是機器聽壞了，這一段要重聽`);
  // 片頭預告重播正片的句子：很像但不完全一樣，就列出來（長影片字幕標準要求兩處一樣）
  if (p.malay) {
    for (const pr of introPairs(cues)) {
      if (pr.diff > 0 || cues[pr.intro].text.trim() !== cues[pr.main].text.trim()) add(pr.intro, "intro", `正片 ${mmss(cues[pr.main].start)} 那句寫成「${cues[pr.main].text}」，兩處要一樣`);
    }
  }
  return out;
}

/**
 * 同一句一直重複：機器聽壞了（唱歌、雜音最常見），那一段真的講了什麼都沒寫到，要重聽。
 * 連續四條以上、加起來四秒以上才算。量過 69 集定稿 47,205 句：這樣只報 3 處，3 處都是真的壞掉；
 * 連續兩三條一樣的有兩百多處，多半是剪輯把一條切開（觀眾看不出來）或真的講了幾次，不報（sweetice-research 040）。
 * 只報在第一條。
 */
export function stuckRuns(cues: Pick<CheckCue, "start" | "end" | "text">[]): { i: number; n: number; end: number }[] {
  const same = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  const out: { i: number; n: number; end: number }[] = [];
  for (let i = 0; i < cues.length; ) {
    const key = same(cues[i].text);
    let j = i + 1;
    while (j < cues.length && same(cues[j].text) === key && cues[j].start - cues[j - 1].end < 2) j++;
    if ([...key].length >= 3 && j - i >= 4 && cues[j - 1].end - cues[i].start >= 4) out.push({ i, n: j - i, end: cues[j - 1].end });
    i = j;
  }
  return out;
}

/** 一句馬來文最多可以幾個字元：照停留時間的閱讀速度（每秒上限），不超過最多字元數 */
export function malayBudget(dur: number, m: NonNullable<Preset["malay"]>): { target: number; max: number } {
  const least = m.minChars ?? 10;
  return { target: Math.min(m.maxChars, Math.max(m.minChars ?? 8, Math.round(dur * m.cpsTarget))), max: Math.min(m.maxChars, Math.max(least, Math.floor(dur * m.cpsMax))) };
}

/**
 * OpenCC 會把一些繁體也常用的字改掉（台→臺、周末→週末、了解→瞭解），這些字不算簡體字。
 * 只有轉換後不一樣、而且原本那個字不在這張表裡，才算有簡體字。
 */
export const ALSO_TRADITIONAL = new Set([..."台干里后准几余范丑斗冲采咸征划伙朴仆扑涂叶郁岳占周了板松卷向回借胡沈症致注曲折舍克困千秋价"]);

/** 把 OpenCC 的轉換包成檢查用的函式：只套用真正是簡體字的地方，其他維持原樣 */
export function simplifiedFixer(convert: (s: string) => string): (s: string) => string {
  // 改一句字，其他一千多句都沒變：轉過的記起來
  const known = new Map<string, string>();
  return (s: string) => {
    const hit = known.get(s);
    if (hit !== undefined) return hit;
    const t = convert(s);
    const a = [...s];
    const b = [...t];
    const r = t === s ? s : a.length !== b.length ? t : a.map((ch, i) => (ch !== b[i] && !ALSO_TRADITIONAL.has(ch) ? b[i] : ch)).join("");
    if (known.size > 20000) known.clear();
    known.set(s, r);
    return r;
  };
}

let toTraditional: ((s: string) => string) | null = null;
/** 載入簡體轉繁體（台灣用字）的轉換器，載入一次後可以同步呼叫 */
export async function loadToTraditional(): Promise<(s: string) => string> {
  if (!toTraditional) {
    // 看前後文轉（zhConvert.ts）：直接用 OpenCC 會說「就是只有」有簡體字，要改成「就是隻有」
    toTraditional = simplifiedFixer(await loadTranscriptTraditional());
  }
  return toTraditional;
}

/** 依種類分組，照種類在 KIND_LABEL 的順序排 */
export function groupIssues(issues: Issue[]): { kind: IssueKind; items: Issue[] }[] {
  const order = Object.keys(KIND_LABEL) as IssueKind[];
  const map = new Map<IssueKind, Issue[]>();
  for (const it of issues) map.set(it.kind, [...(map.get(it.kind) ?? []), it]);
  return order.filter((k) => map.has(k)).map((kind) => ({ kind, items: map.get(kind)! }));
}

/** 一行摘要，例如「3 句中文太長、5 句停留太短」；同一句同一種問題只算一次 */
export function issueSummary(issues: Issue[]): string {
  return groupIssues(issues)
    .map((g) => `${new Set(g.items.map((x) => x.i)).size} 句${KIND_LABEL[g.kind]}`)
    .join("、");
}
