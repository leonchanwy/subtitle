// 每個階段的輸入雜湊：記下每一步用了什麼輸入，改了名詞表或設定時，只重跑受影響的階段。
// 雜湊只用來判斷「有沒有變」，不是安全用途，所以用簡單、同步、Node 和瀏覽器都能跑的算法。
import type { Episode, StageName } from "./types";

/** 階段的順序（上游在前） */
export const STAGE_ORDER: StageName[] = ["transcribe-main", "transcribe-second", "align", "glossary", "relisten", "judge", "lock", "translate-zh", "translate-ms", "qc"];

/** 每個階段直接用到的設定 */
export type StageInputs = {
  /** 聲音檔的識別（例如檔名、大小、修改時間，或內容雜湊） */
  audio?: unknown;
  /** 主稿的服務、模型、語言、送出的名詞（轉錄當下的名詞快照） */
  main?: unknown;
  /** 對照的服務、模型、語言 */
  second?: unknown;
  /** 斷句參數（SegmentOptions）和說話者切句設定 */
  segment?: unknown;
  /** 名詞表的「聽錯=正確」規則 */
  replacements?: [string, string][];
  /** 第三家的服務、模型、挑片段的參數、送出的提示 */
  third?: unknown;
  /** 這集名詞（Episode.terms）和腳本摘要：判斷時用 */
  terms?: string[];
  scriptSummary?: string;
  /** Opus 判斷的設定（模型、批次、思考程度、背景） */
  judge?: unknown;
  /** 人工改過的句子（鎖定前的定案，例如每句 id 和原文） */
  edits?: unknown;
  /** 翻譯的設定（模型、語體、規則、中馬對照表） */
  translateZh?: unknown;
  translateMs?: unknown;
  /** 交片前檢查的設定（斷句風格的上限） */
  qc?: unknown;
};

/**
 * 每個階段看哪些輸入、接在哪些上游後面。
 * 刻意的取捨（Leon：改了名詞表不用整集重跑）：
 * - 轉錄不看名詞表：轉錄當下送出的名詞記在 main／third 的設定裡，之後改名詞表不會重新轉錄；
 * - 斷句（align）不看名詞表：新的名詞不會改斷點，要改斷點請重新斷句；
 * - 名詞表規則只影響 glossary 階段；judge 接在 glossary 後面，但改了名詞表只要重判受影響的句子
 *   （planRerun 會給 judgeOnly，見 glossaryLayer.ts 的 linesAffectedByGlossary）。
 */
export const STAGE_DEPS: Record<StageName, { inputs: (keyof StageInputs)[]; upstream: StageName[] }> = {
  "transcribe-main": { inputs: ["audio", "main"], upstream: [] },
  "transcribe-second": { inputs: ["audio", "second"], upstream: [] },
  align: { inputs: ["segment"], upstream: ["transcribe-main", "transcribe-second"] },
  glossary: { inputs: ["replacements"], upstream: ["align"] },
  relisten: { inputs: ["audio", "third"], upstream: ["align"] },
  judge: { inputs: ["terms", "scriptSummary", "judge"], upstream: ["align", "relisten"] },
  lock: { inputs: ["edits"], upstream: ["glossary", "judge"] },
  "translate-zh": { inputs: ["translateZh"], upstream: ["lock"] },
  "translate-ms": { inputs: ["translateMs"], upstream: ["lock"] },
  qc: { inputs: ["qc"], upstream: ["translate-zh", "translate-ms"] },
};

/** 物件轉成固定順序的 JSON（key 排序），同樣的內容得到同樣的字串 */
export function stableStringify(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(",")}}`;
}

/** cyrb53：53 位元的字串雜湊，回傳 14 位十六進位 */
export function hashString(s: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** 算出每個階段的雜湊：自己的輸入加上游的雜湊，所以上游一變，下游跟著變 */
export function computeStageHashes(inputs: StageInputs): Record<StageName, string> {
  const out = {} as Record<StageName, string>;
  for (const s of STAGE_ORDER) {
    const d = STAGE_DEPS[s];
    const own = Object.fromEntries(d.inputs.map((k) => [k, inputs[k]]));
    out[s] = hashString(stableStringify({ stage: s, own, up: d.upstream.map((u) => out[u]) }));
  }
  return out;
}

/** 在 Episode 記下某個階段跑完了 */
export function markStage(ep: Episode, stage: StageName, hash: string, at = Date.now()): Episode {
  return { ...ep, stages: { ...ep.stages, [stage]: { hash, at } } };
}

export type RerunPlan = {
  /** 要重跑的階段（依順序） */
  stages: StageName[];
  /** judge 只要重判這些句子（只因為名詞表改了才重判時）；沒有這欄代表整個 judge 要重跑或不用跑 */
  judgeOnly?: string[];
};

/**
 * 比較記下的雜湊和現在的輸入，列出要重跑的階段。
 * 一個階段沒有記錄、或雜湊不同，就要重跑；它的下游也要重跑。
 * 名詞表規則只影響 glossary 階段（judge 的雜湊不含名詞表），所以名詞表改了、judge 本身沒變時，
 * 把 judge 加進要重跑的階段，但只重判 affectedIds（由呼叫的人用 linesAffectedByGlossary 算好傳進來）；
 * affectedIds 是空的就不用重判。judge 自己的輸入或上游變了，就整個重跑（沒有 judgeOnly）。
 */
export function planRerun(prev: Episode["stages"], inputs: StageInputs, affectedIds?: string[]): RerunPlan {
  const now = computeStageHashes(inputs);
  const changed = new Set<StageName>(STAGE_ORDER.filter((s) => prev?.[s]?.hash !== now[s]));
  let judgeOnly: string[] | undefined;
  if (changed.has("glossary") && !changed.has("judge") && affectedIds?.length) {
    changed.add("judge");
    judgeOnly = affectedIds;
  }
  const stages = STAGE_ORDER.filter((s) => changed.has(s));
  return judgeOnly ? { stages, judgeOnly } : { stages };
}
