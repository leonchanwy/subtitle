// Opus 判斷：只把需要判斷的句子（各家不一致、或有高風險旗標）送給 Claude Opus 5.5。
// Opus 用句子 id 回覆，只能選候選（A／B／C）或在候選的字裡合併，給信心和一句理由；
// 不能改時間碼、不能增刪句子。寫出所有候選都沒有的字，程式自動加 novel 旗標留給人看。
import type { CandidateSource, Confidence, Decision, Lang, LineRecord } from "./types";
import { addFlag } from "./types";
import { anthropicClient } from "../llm";
import { llmCost } from "../cost";
import { type PunctMode } from "../presets";
import { cleanForLang } from "../lang";
import { type NormalizeOptions, compareTokens, joinTokens, normalizeForCompare, normalizeTokens } from "./normalize";
import { lineDivergence } from "./diverge";
import { HIGH_RISK_FLAGS } from "./flags";

export const JUDGE_MODEL = "claude-opus-5-5";

/** 候選在提示裡的代號：不寫服務名，免得 Opus 偏向某一家 */
export type Label = "A" | "B" | "C" | "D";
export const LABEL: Record<CandidateSource, Label> = { main: "A", second: "B", third: "C", fourth: "D" };
const SOURCE_OF: Record<Label, CandidateSource> = { A: "main", B: "second", C: "third", D: "fourth" };

export const DEFAULT_BACKGROUND = "這是馬來西亞的華語節目，主持人和來賓以華語為主，常夾雜馬來文和英文，偶爾有福建話、廣東話的用語。";
/** 不是特定節目時用的背景：只說可能夾雜哪些語言 */
export const GENERAL_BACKGROUND = "以聽到的語言為準；可能夾雜其他語言（例如中文裡夾英文、馬來文、福建話、廣東話）。";

// ---------- 挑句 ----------

export type NeedOptions = { normalize?: NormalizeOptions };

/**
 * 這句要不要送 Opus：
 * - 人改過、已經判斷過（decision by opus）的不送；
 * - 主稿和對照統一後不一致（minor 或 diverge）要送（第三家不算：它也聽了片段前後當上下文的句子，
 *   邊緣的句子常常只聽到一半，拿來比會把一致的句子誤送）；
 * - 有高風險旗標（人名、數字、品牌、笑點）、hint-only、lang-unsure 要送；
 * - 其他（各家一致、或只有一家而且沒有旗標）不送，直接用主稿定案。
 */
export function needsJudge(l: LineRecord, o: NeedOptions = {}): boolean {
  if (l.decision?.by === "human" || l.decision?.by === "opus" || l.status === "reviewed") return false;
  const { agreement } = lineDivergence(l, { normalize: o.normalize, sources: ["main", "second"] });
  if (agreement === "minor" || agreement === "diverge") return true;
  return l.flags.some((f) => HIGH_RISK_FLAGS.includes(f) || f === "hint-only" || f === "lang-unsure");
}

/**
 * 不用送 Opus 的句子直接定案：原文保留（主稿，或名詞表換過的寫法），decision by main、confidence high、status auto。
 * 已經有 decision 的句子不動。
 */
export function autoDecide(lines: LineRecord[], o: NeedOptions = {}): LineRecord[] {
  return lines.map((l) => {
    if (l.decision || needsJudge(l, o)) return l;
    return { ...l, decision: { by: "main", picked: "main", confidence: "high" }, status: l.status === "needs_review" ? l.status : "auto" };
  });
}

// ---------- 第三家只出現在提示裡的詞 ----------

/**
 * 第三家或重聽（fourth）的結果裡出現其他家都沒有、但給它的提示（名詞、背景）裡有的詞，那份候選記下 hintOnly、句子加 hint-only 旗標。
 * 提示裡的詞用統一後的寫法比對；太短的詞（一個中文字、兩個字母以下的英文）不算，避免誤判。
 */
export function markHintOnly(lines: LineRecord[], hints: string[], o: NormalizeOptions = {}): LineRecord[] {
  const hintToks = hints
    .map((h) => normalizeTokens(h, o))
    .filter((t) => t.length >= 2 || (t.length === 1 && t[0].length >= 3));
  const uniq = [...new Map(hintToks.map((t) => [t.join(" "), t])).values()];
  if (!uniq.length) return lines;
  return lines.map((l) => {
    const toks = new Map(l.candidates.map((c) => [c, normalizeTokens(c.text, o)]));
    const found: string[] = [];
    const notes: string[] = [];
    const candidates = l.candidates.map((c) => {
      if ((c.source !== "third" && c.source !== "fourth") || !c.text.trim()) return c;
      const only = uniq.filter((h) => hasRun(toks.get(c)!, h) && !l.candidates.some((x) => x !== c && hasRun(toks.get(x)!, h))).map((h) => joinTokens(h));
      if (!only.length) return c;
      found.push(...only);
      notes.push(`${LABEL[c.source]} 的「${only.join("、")}」只出現在給它的提示裡`);
      return { ...c, hintOnly: only };
    });
    if (!found.length) return l;
    const out = addFlag({ ...l, candidates }, "hint-only");
    out.flagNotes = { ...out.flagNotes, "hint-only": notes.join("；") };
    return out;
  });
}

/** 一串單位裡有沒有連續出現另一串（整個單位對上，Ali 不會對到 Alibaba） */
export function hasRun(hay: readonly string[], needle: readonly string[]): boolean {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((t, k) => hay[i + k] === t)) return true;
  return false;
}

// ---------- 提示 ----------

export type JudgeContext = {
  /** 這集的名詞（名詞表、這集人名、腳本抽出的）：Episode.terms */
  terms: string[];
  /** 腳本摘要（不是實際講的話） */
  scriptSummary?: string;
  /** 節目背景，沒給就用 DEFAULT_BACKGROUND */
  background?: string;
  /** 名詞表的「聽錯=正確」，提示裡列出來 */
  replacements?: [string, string][];
  /** 斷句風格的寫法規則（Preset.judgeRules），例如連講只寫一次 */
  style?: string[];
  /** 有 D：直接聽聲音、看過其他家和前後文再一句一句重聽的模型（listen.ts） */
  listened?: boolean;
};

/** 系統提示：固定的規則、節目背景、名詞、腳本摘要（整集都一樣，放進 prompt cache） */
export function judgeSystemPrompt(ctx: JudgeContext): string {
  const lines = [
    "你是字幕原文的定稿員。每句話有兩到四家語音辨識服務在同一段時間聽到的內容，標成 A、B、C、D（代號沒有先後或好壞之分）。你的工作是決定這句實際講了什麼。",
    `節目背景：${ctx.background?.trim() || DEFAULT_BACKGROUND}原話照實寫：華語寫繁體中文，馬來文和英文照原話用拉丁字母寫，不要翻譯、不要把馬來文寫成諧音中文，也不要把中文改寫成書面語。`,
    "",
    "規則：",
    "1. 每句回一筆，用輸入給的 id，不能新增、刪除或合併句子，也不能改時間（時間只是讓你知道前後順序）。",
    "2. 有一家的寫法對，pick 填那一家的代號（A、B、C 或 D），text 留空字串。",
    "3. 每家都有一部分對（例如 A 的前半和 B 的後半），或候選前後多了、少了一兩個字（時間沒對準，旁邊句子的字跑進來），pick 填 none，text 寫你定案的整句。text 只能用候選裡出現過的字和詞，加上名詞表的正確寫法；不要補任何一家都沒有的字。",
    "4. lang 填這句主要講的語言：zh 華語、ms 馬來文、en 英文。華語句子裡夾幾個英文或馬來文詞照常算 zh。",
    "5. confidence：high 是聽寫結果和上下文都支持；medium 是比較合理但沒把握；low 是猜的（例如各家都不通、名字對不上）。不確定就填 low，會留給人聽。",
    "6. reason 用繁體中文一句話，二十個字以內，說為什麼選這個。",
    "7. 讀起來不通、和上下文接不起來的寫法多半是聽錯（笑點和關鍵句特別常錯）。人名、品牌、數字、金額要特別小心，對照名詞表。",
    "8. 標了「只出現在提示裡」的詞，是那家服務拿到的提示裡有、其他家都沒聽到的詞：可能是那家照提示猜的，不要只因為它寫了就採用；除非上下文很清楚，否則改用其他家的寫法或 confidence 填 low。",
    "9. 標了「時間比例分的」的候選，是那家只給了整段文字、程式照時間比例分到這句的，字可能屬於前後句，只當參考。",
    "10. 「前後文」是已經定案的句子，只用來理解意思，不用回。",
  ];
  if (ctx.listened)
    lines.push(
      "11. D 是另一個模型直接聽這段聲音、看過其他家的寫法和前後文之後重新聽寫的，不是獨立的一票。其他家不一致時，D 支持哪一個通常就採哪一個；你沒把握（會填 medium 或 low）的時候也採 D。D 聽到名詞表裡的名字，而其他家在同一個位置是發音相近、讀不通的字時，採 D（這時不受第 8 條限制）。D 漏掉半句、把旁邊句子的話寫進來，或只是把話改得比較順時，照其他家。",
    );
  if (ctx.style?.length) lines.push("", "字幕的寫法（在照原話寫的前提下）：", ...ctx.style.map((s) => `- ${s}`), "要照這些寫法刪掉重複的字時，pick 填 none，text 寫刪好的整句。");
  if (ctx.terms.length) lines.push("", `名詞表（人名、品牌、地名等的正確寫法；聽起來像這些詞時照這裡寫）：${[...new Set(ctx.terms)].join("、")}`);
  if (ctx.replacements?.length) lines.push("", `常被聽錯的寫法（聽錯 → 正確）：${ctx.replacements.map(([a, b]) => `${a} → ${b}`).join("、")}`);
  if (ctx.scriptSummary?.trim()) {
    lines.push(
      "",
      "腳本摘要：下面是這集拍攝前的腳本濃縮，不是實際講的話。只能用來確認人名、名詞的寫法和這集的主題；實際講的和腳本不同時，一律以各家聽到的為準，不要照腳本改句子。",
      ctx.scriptSummary.trim(),
    );
  }
  return lines.join("\n");
}

const LANG_LABEL: Record<Lang, string> = { zh: "華", ms: "馬", en: "英" };

/** 秒數寫成 分:秒.十分之一秒 */
export function clock(sec: number): string {
  const t = Math.round(Math.max(0, sec) * 10) / 10;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}

/** 一句要判斷的句子在提示裡的樣子 */
function lineBlock(l: LineRecord): string {
  const head = `[${l.id}] ${clock(l.start)}–${clock(l.end)}${l.speaker ? ` 說話者 ${l.speaker}` : ""}${l.lang ? `｜程式猜的語言：${LANG_LABEL[l.lang]}` : ""}`;
  const order: CandidateSource[] = ["main", "second", "third", "fourth"];
  const rows = order
    .map((s) => l.candidates.find((c) => c.source === s))
    .filter((c): c is NonNullable<typeof c> => !!c)
    .map((c) => {
      const notes: string[] = [];
      if (c.source === "third" && !c.full) notes.push("只重聽了這一小段");
      if (c.timing === "proportional") notes.push("時間比例分的");
      if (c.hintOnly?.length) notes.push(`「${c.hintOnly.join("、")}」只出現在提示裡`);
      return `  ${LABEL[c.source]}：${c.text.trim() || "（沒聽到）"}${notes.length ? `（${notes.join("；")}）` : ""}`;
    });
  const gl = l.flagNotes?.glossary ? [`  名詞表已換：${l.flagNotes.glossary}`] : [];
  return [head, ...rows, ...gl].join("\n");
}

/**
 * 一批的題目：要判斷的句子依時間排，每句前後各兩句不用判斷的句子當前後文（寫目前的定案原文），
 * 相鄰的要判斷句子共用前後文；中間跳過的地方寫「…」。
 */
export function judgeUserPrompt(batch: LineRecord[], all: LineRecord[]): string {
  const pos = new Map(all.map((l, i) => [l.id, i]));
  const targets = new Set(batch.map((l) => l.id));
  const show = new Set<number>();
  for (const l of batch) {
    const i = pos.get(l.id);
    if (i === undefined) continue;
    for (let k = Math.max(0, i - 2); k <= Math.min(all.length - 1, i + 2); k++) show.add(k);
  }
  const idx = [...show].sort((a, b) => a - b);
  const out: string[] = ["要定稿的句子（每句一筆回覆）和前後文："];
  let last = -2;
  for (const i of idx) {
    if (i > last + 1 && last >= 0) out.push("…");
    const l = all[i];
    out.push(targets.has(l.id) ? lineBlock(l) : `（前後文）${l.id} ${clock(l.start)}${l.speaker ? ` ${l.speaker}` : ""}：${l.source || "（空白）"}`);
    last = i;
  }
  return out.join("\n");
}

/** structured output 的格式：pick 沒有選任何一家時填 "none"（程式轉成 null） */
export function judgeSchema(ids: string[], labels: Label[] = ["A", "B", "C"]) {
  return {
    type: "object",
    properties: {
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", enum: ids },
            pick: { type: "string", enum: [...labels, "none"] },
            text: { type: "string" },
            lang: { type: "string", enum: ["zh", "ms", "en"] },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            reason: { type: "string" },
          },
          required: ["id", "pick", "text", "lang", "confidence", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["lines"],
    additionalProperties: false,
  } as const;
}

/** Opus 的一筆回覆 */
export type JudgeReply = { id: string; pick: Label | null; text: string; lang: Lang; confidence: Confidence; reason: string };

/** 讀 Opus 的回覆：只留這批的 id、格式對的、每個 id 第一筆 */
export function parseJudge(raw: string, ids: string[], labels: Label[] = ["A", "B", "C"]): JudgeReply[] {
  let j: { lines?: unknown } | null;
  try {
    j = JSON.parse(raw) as { lines?: unknown } | null;
  } catch {
    return [];
  }
  if (!j || typeof j !== "object" || !Array.isArray(j.lines)) return [];
  const want = new Set(ids);
  const seen = new Set<string>();
  const out: JudgeReply[] = [];
  for (const x of j.lines as Record<string, unknown>[]) {
    if (!x || typeof x !== "object") continue;
    const id = x.id;
    if (typeof id !== "string" || !want.has(id) || seen.has(id)) continue;
    const pick = labels.includes(x.pick as Label) ? (x.pick as Label) : x.pick === "none" || x.pick === null ? null : undefined;
    const lang = x.lang === "zh" || x.lang === "ms" || x.lang === "en" ? x.lang : undefined;
    const conf = x.confidence === "high" || x.confidence === "medium" || x.confidence === "low" ? x.confidence : undefined;
    if (pick === undefined || !lang || !conf || typeof x.text !== "string") continue;
    seen.add(id);
    out.push({ id, pick, text: x.text, lang, confidence: conf, reason: typeof x.reason === "string" ? x.reason.trim().slice(0, 60) : "" });
  }
  return out;
}

// ---------- 套用 ----------

export type ApplyJudgeOptions = {
  normalize?: NormalizeOptions;
  /** 斷句風格的標點規則（CCY 長影片是 ccy），選中的候選照這個清理 */
  punct?: PunctMode;
  /** 名詞和人名：text 裡出現這些詞不算 novel */
  terms?: string[];
};

/** text 裡有、但所有候選都沒有的單位（統一後比對；名詞表和人名裡的字不算） */
export function novelTokens(text: string, candidates: string[], terms: string[] = [], o: NormalizeOptions = {}): string[] {
  let t = normalizeForCompare(text, o);
  // 先把名詞從定案文字裡拿掉（照名詞表寫的人名不算新字）
  const termNorms = [...new Set(terms.map((x) => normalizeForCompare(x, o)).filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const n of termNorms) t = t.split(n).join(" ");
  const have = new Set(candidates.flatMap((c) => normalizeTokens(c, o)));
  return [...new Set(normalizeTokens(t, { dropFillers: true }).filter((tok) => !have.has(tok)))];
}

const CONF_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

/**
 * 把 Opus 的回覆套用到句子上。時間碼、句子數量都不變。
 * - pick 是 A／B／C：定案原文用那一家的原文（簡體先轉繁體，再照標點規則清理）；
 * - pick 是 null：用 text（同樣清理）；text 裡有所有候選都沒有的字，加 novel 旗標、status needs_review；
 * - 選的候選或 text 用了只出現在提示裡的詞（hint-only）：照樣套用，信心改成 low、status needs_review；
 * - confidence low：status needs_review（定案照樣套用）；
 * - 這批該回卻沒回的句子：原文不動，status needs_review，decision 理由寫「Opus 沒有回這句」。
 * 定案後 lang 改成 Opus 給的語言，拿掉 lang-unsure。
 */
export function applyJudgement(lines: LineRecord[], replies: JudgeReply[], askedIds: string[], o: ApplyJudgeOptions = {}): LineRecord[] {
  const by = new Map(replies.map((r) => [r.id, r]));
  const asked = new Set(askedIds);
  const conv = o.normalize?.toTraditional ?? ((s: string) => s);
  return lines.map((l) => {
    if (!asked.has(l.id)) return l;
    const r = by.get(l.id);
    if (!r) {
      return { ...l, status: "needs_review", decision: { by: "main", picked: "main", confidence: "low", reason: "Opus 沒有回這句" } };
    }
    const cand = r.pick ? l.candidates.find((c) => c.source === SOURCE_OF[r.pick!]) : undefined;
    if (r.pick && !cand) return { ...l, status: "needs_review", decision: { by: "main", picked: "main", confidence: "low", reason: `Opus 選了沒有的候選 ${r.pick}` } };
    const rawText = cand ? cand.text : r.text;
    const finish = (t: string) => {
      const x = r.lang === "zh" ? conv(t) : t;
      return o.punct ? cleanForLang(x, o.punct, r.lang) : x.trim();
    };
    // 選主稿時用主稿已經清理好的原文（可能已經照名詞表換過）
    const text = cand?.source === "main" ? l.source : finish(rawText);
    if (!text.trim()) return { ...l, status: "needs_review", decision: { by: "main", picked: "main", confidence: "low", reason: "Opus 回了空白" } };
    let out: LineRecord = { ...l, flags: l.flags.filter((f) => f !== "novel" && f !== "lang-unsure"), lang: r.lang };
    const notes = { ...out.flagNotes };
    delete notes.novel;
    delete notes["lang-unsure"];
    const conf = r.confidence;
    let status: LineRecord["status"] = conf === "low" ? "needs_review" : "auto";
    const decision: Decision = { by: "opus", picked: r.pick ? SOURCE_OF[r.pick] : null, confidence: conf, reason: r.reason };
    const hintOnly = [...new Set(l.candidates.flatMap((c) => c.hintOnly ?? []))];
    const textToks = normalizeTokens(text, o.normalize);
    const usesHint = hintOnly.some((h) => hasRun(textToks, compareTokens(h))) || !!cand?.hintOnly?.length;
    // Opus 的決定一律直接套用（Leon 2026-12-21）；下面兩種情況另外標成要人聽
    out.source = text;
    if (usesHint) {
      decision.confidence = "low";
      decision.reason = `${r.reason}（「${hintOnly.join("、")}」只有看過名單的那家這樣寫，請聽一下）`;
      status = "needs_review";
    }
    if (!r.pick) {
      const novel = novelTokens(text, l.candidates.map((c) => c.text), o.terms, o.normalize);
      if (novel.length) {
        out = addFlag(out, "novel");
        notes.novel = `候選裡沒有：${novel.join("、")}`;
        status = "needs_review";
        if (CONF_RANK[decision.confidence] > CONF_RANK.medium) decision.confidence = "medium";
      }
    }
    out.decision = decision;
    out.status = l.status === "reviewed" || l.status === "marked" ? l.status : status;
    if (Object.keys(notes).length) out.flagNotes = notes;
    else delete out.flagNotes;
    return out;
  });
}

// ---------- 呼叫 Claude ----------

export class JudgeError extends Error {}

export type JudgeOptions = JudgeContext &
  ApplyJudgeOptions & {
    apiKey: string;
    model?: string;
    /** 每批幾句要判斷的句子，預設 40 */
    batchSize?: number;
    /** 同時送幾批，預設 1（一批接一批，後面的批次看得到前面批次的定案當前後文） */
    concurrency?: number;
    /** 思考程度，預設 medium（Opus 5.5 的預設） */
    effort?: "low" | "medium" | "high";
    /** 只判斷這些句子（例如改了名詞表只重判受影響的句子）；沒給就用 needsJudge 挑 */
    onlyIds?: string[];
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  };

export type JudgeUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number | null };
export type JudgeOutcome = { lines: LineRecord[]; asked: number; failures: { ids: string[]; message: string }[]; usage: JudgeUsage; /** 整集通讀（readthrough.ts）：改了幾處；沒做成時的原因 */ read?: { fixed: number; failure?: string } };

/** 把要判斷的句子分批（依時間順序） */
export function judgeBatches(ids: string[], size = 40): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/**
 * 跑完整的 Opus 判斷：先 autoDecide 不用送的句子，再把要送的分批送出、套用回覆。
 * Claude 的呼叫方式和 review.ts 一樣：Opus 5.5、伺服器端備援（server-side-fallback-2026-07-01，fallbacks default）、
 * structured output（json_schema），被拒絕（stop_reason refusal）時丟 JudgeError。
 * 系統提示（規則、名詞表、腳本摘要）整集都一樣，加上 cache_control，第二批起可以讀快取
 * （Opus 5.5 最短可快取長度 512 token；系統提示不夠長時 API 只是不快取，不會出錯）。
 * 某一批失敗（非拒絕、非 key 錯、非中止）：那批的句子照「Opus 沒有回這句」處理，記在 failures，其他批照跑。
 */
export async function judgeLines(input: LineRecord[], o: JudgeOptions): Promise<JudgeOutcome> {
  let lines = autoDecide(input, o);
  const ids = o.onlyIds ? o.onlyIds.filter((id) => lines.some((l) => l.id === id)) : lines.filter((l) => needsJudge(l, o)).map((l) => l.id);
  const batches = judgeBatches(ids, o.batchSize ?? 40);
  const usage: JudgeUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
  const failures: JudgeOutcome["failures"] = [];
  if (!batches.length) return { lines, asked: 0, failures, usage: { ...usage, costUsd: 0 } };
  const client = anthropicClient(o.apiKey);
  const model = o.model ?? JUDGE_MODEL;
  const system = judgeSystemPrompt(o);
  let done = 0;
  let next = 0;
  o.onProgress?.(0, batches.length);
  async function worker() {
    while (next < batches.length) {
      const batchIds = batches[next++];
      const labels: Label[] = o.listened ? ["A", "B", "C", "D"] : ["A", "B", "C"];
      const batch = batchIds.map((id) => lines.find((l) => l.id === id)!).filter(Boolean);
      try {
        const res = await client.beta.messages.create(
          {
            model,
            max_tokens: 16000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: o.effort ?? "medium", format: { type: "json_schema", schema: judgeSchema(batchIds, labels) as unknown as Record<string, unknown> } },
            system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
            messages: [{ role: "user", content: judgeUserPrompt(batch, lines) }],
          },
          { signal: o.signal },
        );
        if (res.stop_reason === "refusal") throw new JudgeError("Claude 拒絕處理其中一批句子，判斷沒有完成。");
        const u = res.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
        usage.inputTokens += u.input_tokens ?? 0;
        usage.outputTokens += u.output_tokens ?? 0;
        usage.cacheReadTokens += u.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
        const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        lines = applyJudgement(lines, parseJudge(text, batchIds, labels), batchIds, o);
      } catch (e) {
        const err = e as Error & { status?: number; name?: string };
        if (err?.name === "AbortError" || e instanceof JudgeError || err?.status === 401 || err?.status === 403) throw e;
        failures.push({ ids: batchIds, message: err?.message ?? String(e) });
        lines = applyJudgement(lines, [], batchIds, o);
      }
      o.onProgress?.(++done, batches.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 1, batches.length) }, worker));
  // 費用：快取讀寫的折扣沒算進去，用一般輸入價格估（偏高）
  const totalIn = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  usage.costUsd = llmCost(model, totalIn, usage.outputTokens);
  return { lines, asked: ids.length, failures, usage };
}

/** 方便組 RunResult.usage 的一筆 */
export function judgeUsageRow(u: JudgeUsage, model = JUDGE_MODEL) {
  return { provider: "anthropic", model, stage: "judge" as const, inputTokens: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens, outputTokens: u.outputTokens, costUsd: u.costUsd };
}

