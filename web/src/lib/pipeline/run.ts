// 新框架的編排：主稿、對照各自轉錄 → 按時間對齊 → 名詞表 → 分歧和旗標 → 第三家重聽分歧片段 → Opus 只從候選裡選 → 收尾。
// 程式管時間碼、比對和檢查；模型只做聽寫和判斷；每一步的結果和用量都記進 Episode 和 RunResult。
// 這個檔案不碰畫面：各家轉錄、第三家、判斷都由呼叫的人注入（deps），網站（Transcribe.tsx）和命令列用同一個函式。
// 鎖定原文和翻譯不在這裡：人看過、改完之後才鎖定（lock.ts），鎖定後才翻譯。
import type { CandidateSource, ClipTranscript, Episode, LineRecord, RunResult, SourceTranscript, StageName } from "./types";
import { attachClip, attachHeard, attachTranscript, buildLines } from "./align";
import { type ClipOptions as PickOptions, type ThirdClip, coverWindows, markDivergence, pickThirdClips } from "./diverge";
import { computeFlags, isHighRisk } from "./flags";
import { applyGlossary, replaceTerms, rulesFor } from "./glossaryLayer";
import { DEFAULT_BACKGROUND, GENERAL_BACKGROUND, JUDGE_MODEL, type JudgeOutcome, autoDecide, judgeLines, judgeUsageRow, markHintOnly, needsJudge } from "./judge";
import type { NormalizeOptions } from "./normalize";
import { collapseRepeats, collapseWords, convertWords, tidyWords } from "./words";
import type { PipelineListener } from "./listen";
import { type StageInputs, computeStageHashes, markStage } from "./stages";
import { buildRunResult } from "./runResult";
import { type SegmentOptions, applyVariants, cleanText } from "../presets";
import { cleanForLang } from "../lang";
import { type TimeRange, rangesSeconds } from "../ranges";
import { type ChunkResult, type ProviderDef, type ProviderId, type SoundEvent, type TranscribeOptions, canTraditional, chunksFor, transcribeChunks } from "../transcribe";
import { type Clip, type ClipContext, type ClipsOutcome, GPT_TRANSCRIBE_MODEL, buildClips, clipKeywords, transcribeClips } from "../thirdListen";
import { judgeCostFor, llmCost, readCostFor, sttCost } from "../cost";
import { type PipelineBreaker, asksBreaks } from "./breaks";
import { readThrough } from "./readthrough";
import type { PipelineComposer, Writing } from "./compose";
import { TARGET_SAMPLE_RATE } from "../audio";

// ---------- 注入的服務 ----------

type Hooks = { signal?: AbortSignal; onProgress?: (fraction: number) => void };

/** 一家整段轉錄服務（主稿或對照）。回傳的時間要是整集的時間軸（只跑幾段時已經加回範圍的位置）。 */
export type PipelineTranscriber = {
  /** 服務代號，例如 elevenlabs、gemini（費用照 cost.ts 的價格表算） */
  provider: string;
  model: string;
  /** 畫面上的名字，例如 ElevenLabs */
  label?: string;
  /** 有送專有名詞（ElevenLabs 會加價） */
  sendsTerms?: boolean;
  run(pcm: Float32Array, ranges: TimeRange[] | null, hooks: Hooks): Promise<ChunkResult>;
};

/** 第三家：只聽分歧片段（沒有逐字時間也可以） */
export type PipelineThird = {
  provider: string;
  model: string;
  label?: string;
  run(clips: Clip[], ctx: ClipContext, hooks: Hooks): Promise<ClipsOutcome>;
  /** all：整段都聽（當獨立的第三家交叉比對）；沒給就只聽有分歧的片段 */
  coverage?: "all" | "diverge";
};

/** Opus 判斷 */
export type PipelineJudge = {
  model: string;
  run(
    lines: LineRecord[],
    o: { terms: string[]; scriptSummary?: string; background: string; style?: string[]; listened?: boolean; replacements: [string, string][]; punct: SegmentOptions["punct"]; normalize: NormalizeOptions; signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
  ): Promise<JudgeOutcome>;
};

export type PipelineDeps = {
  main: PipelineTranscriber;
  /** 對照；沒有就只用主稿（judge 只標高風險、找候選以外的字） */
  second?: PipelineTranscriber | null;
  /** 已經聽好的其他耳朵（免費的，freeCompose.ts）：照文字和時間對齊放進每句，只給 composer 看 */
  more?: { source: "third" | "fourth"; provider: string; model: string; heard: ChunkResult }[];
  /** 第三家；沒有就跳過重聽 */
  third?: PipelineThird | null;
  /** 重聽：看過各家寫法再聽一次（第四個候選）；沒有就跳過 */
  listener?: PipelineListener | null;
  /** Opus 判斷；沒有就全部用主稿，要判斷的句子標成要確認 */
  judge?: PipelineJudge | null;
  /** 一次寫定稿（compose.ts）：邊聽聲音邊看各家轉錄，直接寫出全中文版。有給就取代重聽和 Opus 判斷 */
  composer?: PipelineComposer | null;
  /** 建議在哪裡換行（breaks.ts）；沒有、或問不到就照停頓和字數斷句 */
  breaker?: PipelineBreaker | null;
  /** 簡體轉繁體（瀏覽器用 checks.ts 的 loadToTraditional，Node 可以用 normalize.ts 的 simpleToTraditional） */
  toTraditional?: (s: string) => string;
  /** 轉錄結果專用的簡轉繁（看整句上下文，zhConvert.ts 的 loadTranscriptTraditional）；沒給就用 toTraditional */
  transcriptTraditional?: (s: string) => string;
  /** 切第三家的片段，預設 thirdListen.ts 的 buildClips（測試可以換掉） */
  cutClips?: (pcm: Float32Array, windows: TimeRange[], sampleRate: number) => Clip[];
};

// ---------- 輸入和選項 ----------

export type PipelineInput = {
  /** 來源檔名（寫進結果檔） */
  sourceName: string;
  /** 16kHz 單聲道取樣 */
  pcm: Float32Array;
  sampleRate?: number;
  /**
   * 斷句參數（optionsFromPreset 的結果）。也可以給函式：拿到主稿的文字後才決定
   * （optionsFromPreset 遇到不是中文的影片會把字數上限放寬）。
   */
  segment: SegmentOptions | ((sampleText: string) => SegmentOptions);
  /** 這集的名詞（Episode.terms：這集人名在前、名詞表、腳本確認的詞） */
  terms: string[];
  /** 人名（名詞表的主持人和來賓、這集人名），給旗標和第三家用 */
  names?: string[];
  /** 品牌、節目名，給旗標用 */
  brands?: string[];
  /** 名詞表的「聽錯=正確」 */
  replacements?: [string, string][];
  /** 用字表（什麽=什麼），收尾時套用，馬來文句不套 */
  variants?: [string, string][];
  /** 給 Opus 的字幕寫法規則（Preset.judgeRules） */
  style?: string[];
  /** 這個風格要不要 AI 斷句（Preset.aiBreaks）；沒給就看有沒有 breaker */
  aiBreaks?: boolean;
  /** 照哪一套寫法（Preset.writing）；沒給就是 CCY */
  writing?: Writing;
  /** 收尾時把連講兩三次的詞留一次（Preset.collapseRepeats） */
  collapseRepeats?: boolean;
  /** 腳本摘要（只放摘要，不放整份腳本） */
  scriptSummary?: string;
  /** 這集的剪輯腳本或現場文字稿，整份：只給一次寫定稿的模型猜聽錯的字（compose.ts 的 episodeNotes）。不寫進結果檔（裡面有沒剪進去的話） */
  episodeNotes?: string;
  show?: string;
  topic?: string;
  /** 使用者給 Claude 的額外說明，接在節目背景後面 */
  extraPrompt?: string;
  /** 長度和時間上限（照斷句風格）；沒給的照斷句參數的 maxChars、minDuration */
  limits?: { maxChars?: number; minDuration?: number; msMaxChars?: number };
  /** 華馬英混講：收尾時照每句的語言清理標點 */
  mixed?: boolean;
  /** 中文轉繁體（主稿和對照的字） */
  toTraditional?: boolean;
  /** 網站版本 */
  appVersion: string;
  /** 聲音的識別（檔名、大小、修改時間），算階段雜湊用 */
  audioId?: unknown;
  /** 其他要記進結果檔的設定（不要放 key；放了也會被拿掉） */
  settings?: Record<string, unknown>;
};

export type PipelineProgress = {
  stage: StageName | "prepare";
  /** 白話的說明，例如「ElevenLabs 和 Gemini 同時轉錄中…」 */
  label: string;
  /** 這一步做了多少（0–1） */
  fraction: number;
};

export type PipelineOptions = {
  /** 只跑這幾段（整集時間軸）；null 是整集 */
  ranges?: TimeRange[] | null;
  /** 預算上限（美元）：下一步估計會超過就停，回傳已完成的部分 */
  budgetUsd?: number | null;
  onProgress?: (p: PipelineProgress) => void;
  signal?: AbortSignal;
  /** 重用已經轉錄好的結果（例如改了斷句設定重新判斷），就不再呼叫那一家 */
  reuse?: {
    main?: ChunkResult | null;
    second?: ChunkResult | null;
    /** 上次跑完的句子：斷句完全一樣時，沿用裡面第三家和重聽的候選，只重新判斷 */
    heard?: LineRecord[] | null;
    thirdDone?: boolean;
  };
  /** 花錢轉錄好一家就回報一次：之後失敗或按停止，下次可以放進 reuse 接著做，不用再付轉錄費 */
  onCheckpoint?: (c: PipelineCheckpoint) => void;
  /** 挑第三家片段的參數（diverge.ts 的 pickThirdClips） */
  clipOptions?: PickOptions;
  /** 開始前估算的費用（記進結果檔對照實際用量） */
  estimate?: unknown;
  /** 開始前已經花的（例如命令列先用 AI 整理腳本）：記進用量清單，也算進預算和 costUsd */
  priorUsage?: RunResult["usage"];
};

/** 已經付過錢的結果（main、second 是轉繁體前的原始結果，直接放進 reuse 就好） */
export type PipelineCheckpoint = { main?: ChunkResult; second?: ChunkResult; heard?: LineRecord[]; /** 第三家已經聽過（就算有幾段失敗也不再聽，字一變就接不上送出去的工作） */ thirdDone?: boolean };

export type PipelineRun = {
  /** 結果檔（不含任何 key） */
  result: RunResult;
  /** 主稿和對照的原始結果（已轉繁體），存檔和改斷句設定時重用 */
  main: ChunkResult | null;
  second: ChunkResult | null;
  /** 沒有擋住流程、但要讓人知道的事（例如對照失敗、第三家有幾段沒聽） */
  warnings: string[];
  /** 因為預算停下來：停在哪一步、為什麼 */
  stopped?: { stage: StageName; message: string };
};

/** 預算停下時的錯誤代號（給畫面判斷） */
export class PipelineError extends Error {}

const abortError = () => new DOMException("已停止", "AbortError");

/** 結果檔裡的轉錄原始結果：逐字壓成 [字, 開始, 結束, 說話者] */
function compactTranscript(t: ChunkResult | null, p?: { provider: string; model: string }) {
  if (!t) return null;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return {
    ...(p ? { provider: p.provider, model: p.model } : {}),
    text: t.text,
    words: t.words.map((w) => (w.speaker ? [w.text, r(w.start), r(w.end), w.speaker] : [w.text, r(w.start), r(w.end)])),
    ...(t.words.some((w) => w.lineStart) ? { lineStarts: t.words.flatMap((w, i) => (w.lineStart ? [i] : [])) } : {}),
    ...(t.segments.length ? { segments: t.segments.map((s) => [s.text, r(s.start), r(s.end)]) } : {}),
    ...(t.events?.length ? { events: t.events.map((e) => [e.type, r(e.start), r(e.end)]) } : {}),
    ...(t.breaks ? { breaks: { max: t.breaks.max, at: t.breaks.at.map(r), ...(t.breaks.skip ? { skip: t.breaks.skip } : {}), ...(t.breaks.off ? { off: true } : {}) } } : {}),
  };
}

/** 讀回 compactTranscript 存的轉錄結果（結果檔的 settings.transcripts），格式不對回傳 null */
export function expandTranscript(x: unknown): (ChunkResult & { provider?: string; model?: string }) | null {
  const t = x as { provider?: unknown; model?: unknown; text?: unknown; words?: unknown; segments?: unknown; events?: unknown } | null;
  if (!t || typeof t !== "object" || !Array.isArray(t.words)) return null;
  const rows = (v: unknown) => (Array.isArray(v) ? (v as unknown[][]).filter((r) => Array.isArray(r) && typeof r[0] === "string" && Number.isFinite(r[1]) && Number.isFinite(r[2])) : []);
  const ls = (x as { lineStarts?: unknown }).lineStarts;
  const lineStarts = new Set(Array.isArray(ls) ? ls : []);
  const words = rows(t.words).map((r, i) => ({ text: r[0] as string, start: r[1] as number, end: r[2] as number, ...(typeof r[3] === "string" ? { speaker: r[3] } : {}), ...(lineStarts.has(i) ? { lineStart: true as const } : {}) }));
  const segments = rows(t.segments).map((r) => ({ text: r[0] as string, start: r[1] as number, end: r[2] as number }));
  if (!words.length && !segments.length) return null;
  const b = (x as { breaks?: { max?: unknown; at?: unknown } }).breaks as { max?: unknown; at?: unknown; skip?: unknown; off?: unknown } | undefined;
  const skip = (Array.isArray(b?.skip) ? b.skip : []).filter((r): r is [number, number] => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]));
  const breaks = b && typeof b.max === "number" && Array.isArray(b.at) ? { max: b.max, at: b.at.filter((n): n is number => Number.isFinite(n)), ...(skip.length ? { skip } : {}), ...(b.off === true ? { off: true as const } : {}) } : null;
  const events = rows(t.events).map((r) => ({ type: r[0] as string, text: "", start: r[1] as number, end: r[2] as number }) as SoundEvent);
  return {
    words,
    segments,
    text: typeof t.text === "string" ? t.text : "",
    ...(events.length ? { events } : {}),
    ...(breaks ? { breaks } : {}),
    ...(typeof t.provider === "string" ? { provider: t.provider } : {}),
    ...(typeof t.model === "string" ? { model: t.model } : {}),
  };
}

function toSource(t: ChunkResult, source: CandidateSource, spec: { provider: string; model: string }): SourceTranscript {
  return {
    source,
    provider: spec.provider,
    model: spec.model,
    words: t.words.map((w) => ({ text: w.text, start: w.start, end: w.end, ...(w.speaker ? { speaker: w.speaker } : {}), ...(w.lineStart ? { lineStart: w.lineStart } : {}) })),
    segments: t.segments.map((s) => ({ text: s.text, start: s.start, end: s.end, ...(s.speaker ? { speaker: s.speaker } : {}) })),
    text: t.text,
  };
}

/** 轉錄結果的中文轉繁體（逐字、片段、全文） */
function traditional(t: ChunkResult, conv: (s: string) => string): ChunkResult {
  return { ...t, words: convertWords(t.words, conv), segments: t.segments.map((s) => ({ ...s, text: conv(s.text) })), text: conv(t.text) };
}

/** 拆開黏在一起的字（見 words.ts 的 tidyWords） */
const tidy = (t: ChunkResult): ChunkResult => ({ ...t, words: tidyWords(t.words) });
/** 連講兩三次的詞先留一次（CCY），斷句和比對都用收過的；結果檔照樣存原本的 */
const once = (t: ChunkResult): ChunkResult => ({ ...t, words: collapseWords(t.words) });

/** 一次寫定稿的模型偶爾照聲音寫回名詞表裡的錯寫法（Diana），寫完再套一次名詞表 */
export function fixTerms(lines: LineRecord[], replacements: [string, string][], punct: SegmentOptions["punct"]): LineRecord[] {
  if (!replacements.length) return lines;
  return lines.map((l) => {
    if (l.decision?.by === "human") return l;
    // 換過的字再清一次，中文和英文之間的空格才會對
    const fix = (t: string, rules: [string, string][], clean: (x: string) => string) => {
      const r = replaceTerms(t, rules);
      return r.used.length ? clean(r.text) : t;
    };
    const zh = l.zh ? fix(l.zh.text, replacements, (x) => cleanText(x, punct)) : null;
    const source = fix(l.source, rulesFor(l.lang, replacements), (x) => cleanForLang(x, punct, l.lang));
    return zh === (l.zh?.text ?? null) && source === l.source ? l : { ...l, source, ...(l.zh ? { zh: { ...l.zh, text: zh! } } : {}) };
  });
}

/** 節目背景：預設背景加上節目名、這集在講什麼、使用者的額外說明 */
export function judgeBackground(i: Pick<PipelineInput, "show" | "topic" | "extraPrompt" | "writing">): string {
  return [i.writing && i.writing !== "ccy" ? GENERAL_BACKGROUND : DEFAULT_BACKGROUND, i.show?.trim() ? `節目：${i.show.trim()}。` : "", i.topic?.trim() ? `這集在講：${i.topic.trim()}。` : "", i.extraPrompt?.trim() ? `使用者補充：${i.extraPrompt.trim()}` : ""]
    .filter(Boolean)
    .join("");
}

/**
 * 收尾（純程式）：混講時照每句的語言清理標點（馬來文、英文句用半形），連講的詞留一次（collapse），再套用字表（馬來文句不套）。
 * 人改過的句子不動；只改原文，不改判斷紀錄。
 */
export function finishLines(lines: LineRecord[], o: { punct: SegmentOptions["punct"]; mixed?: boolean; collapse?: boolean; variants?: [string, string][] }): LineRecord[] {
  return lines.map((l) => {
    if (l.decision?.by === "human") return l;
    let t = l.source;
    if (o.mixed) t = cleanForLang(t, o.punct, l.lang);
    if (o.collapse) t = collapseRepeats(t);
    if (o.variants?.length && l.lang !== "ms") t = applyVariants(t, o.variants);
    return t === l.source ? l : { ...l, source: t };
  });
}

/**
 * 沒有 Opus 判斷時：要判斷的句子用主稿，標成要確認；其他直接用主稿定案。
 */
export function decideWithoutJudge(lines: LineRecord[], normalize: NormalizeOptions): LineRecord[] {
  return autoDecide(lines, { normalize }).map((l) =>
    l.decision ? l : { ...l, status: l.status === "reviewed" || l.status === "marked" ? l.status : "needs_review", decision: { by: "main", picked: "main", confidence: "low", reason: "沒有交給 Claude 判斷" } },
  );
}

/**
 * 跑完整條流程，回傳結果檔和原始結果。
 * 1. 主稿、對照同時轉錄（只送 ranges 的幾段；reuse 有的就不再轉錄）。主稿失敗就丟錯；對照失敗記一行警告，只用主稿繼續。
 * 2. 用主稿斷句（buildLines），對照按時間放進每句（attachTranscript），套用名詞表（applyGlossary），算分歧（markDivergence）和旗標（computeFlags）。
 * 3. 第三家：挑片段（pickThirdClips；有對照時挑分歧加有人名旗標的句子，只有一家時挑人名、數字、品牌、笑點），
 *    切出聲音送出，結果放回句子（attachClip），標出只出現在提示裡的詞（markHintOnly），再算一次旗標。沒有第三家就跳過。
 * 4. Opus 判斷（只送要判斷的句子）；失敗記一行警告，全部用主稿、要判斷的句子標成要確認。
 * 5. 收尾（finishLines）。
 * 有給 composer 時，3 之後直接一次寫定稿（compose.ts），不重聽、不判斷：全中文版寫進每句的 zh，沒把握的句子標成要確認。
 * 每一步跑完記下階段雜湊（stages.ts）和用量；預算上限：下一步估計會超過就停，後面花錢的步驟都不跑，回傳已完成的部分。
 */
/**
 * 匯出時序列沒收尾，最後常常留好幾分鐘靜音（第二集多了 5 分鐘）：轉錄照長度收錢，靜音不送。
 * 最後有聲音的地方再留 2 秒；靜音不到 10 秒就不用切。
 */
export function trimTail(pcm: Float32Array, rate: number): Float32Array {
  let end = pcm.length;
  while (end > 0 && Math.abs(pcm[end - 1]) < 0.003) end--;
  const keep = Math.min(pcm.length, end + rate * 2);
  return end > 0 && pcm.length - keep > rate * 10 ? pcm.subarray(0, keep) : pcm;
}

export async function runPipeline(input: PipelineInput, deps: PipelineDeps, opts: PipelineOptions = {}): Promise<PipelineRun> {
  const rate = input.sampleRate ?? TARGET_SAMPLE_RATE;
  const heardPcm = trimTail(input.pcm, rate);
  const ranges = opts.ranges?.length ? opts.ranges : null;
  const seconds = ranges ? rangesSeconds(ranges) : heardPcm.length / rate;
  const minutes = seconds / 60;
  const warnings: string[] = [];
  const usage: RunResult["usage"] = [...(opts.priorUsage ?? [])];
  let stopped: PipelineRun["stopped"];
  const signal = opts.signal;
  const check = () => {
    if (signal?.aborted) throw abortError();
  };
  const progress = (stage: PipelineProgress["stage"], label: string, fraction: number) => opts.onProgress?.({ stage, label, fraction });
  const spent = () => usage.reduce((s, u) => s + (u.costUsd ?? 0), 0);
  const fits = (next: number | null) => opts.budgetUsd == null || spent() + (next ?? 0) <= opts.budgetUsd + 1e-9;
  const stop = (stage: StageName, what: string, est: number | null) => {
    stopped = { stage, message: `${what}估計要 US$${(est ?? 0).toFixed(2)}，加上已經花的 US$${spent().toFixed(2)} 會超過預算 US$${(opts.budgetUsd ?? 0).toFixed(2)}，所以停在這裡。前面做完的部分照樣保留。` };
  };
  const replacements = input.replacements ?? [];
  /** 給各家當提示的人名：不要放「聽錯的寫法」，等於教它寫錯。旗標要認得錯的寫法，照用全部 */
  const wrong = new Set(replacements.map(([from]) => from));
  const rightNames = (input.names ?? []).filter((n) => !wrong.has(n));
  const norm: NormalizeOptions = { toTraditional: deps.toTraditional, replacements };
  const conv = input.toTraditional ? (deps.transcriptTraditional ?? deps.toTraditional ?? null) : null;
  const limits = () => ({ maxChars: input.limits?.maxChars ?? segment.maxChars, minDuration: input.limits?.minDuration ?? segment.minDuration, msMaxChars: input.limits?.msMaxChars });
  const flagCtx = () => ({ names: input.names ?? [], brands: input.brands ?? [], limits: limits(), normalize: norm });
  const clipCtx: ClipContext = { general: !!input.writing && input.writing !== "ccy", show: input.show, topic: input.topic, names: rightNames, terms: input.terms, summary: input.scriptSummary, model: deps.third?.model };
  const hints = clipKeywords(clipCtx);
  const background = judgeBackground(input);

  // 斷句參數拿到主稿的文字才決定（見 PipelineInput.segment）；預算停在轉錄前時用空字串算
  let segment: SegmentOptions = typeof input.segment === "function" ? input.segment("") : input.segment;
  // 階段雜湊：記下每一步用了什麼輸入
  const stageInputs = (): StageInputs => ({
    audio: { id: input.audioId ?? input.sourceName, ranges },
    main: { provider: deps.main.provider, model: deps.main.model, terms: deps.main.sendsTerms ? input.terms : [] },
    second: deps.second ? { provider: deps.second.provider, model: deps.second.model } : null,
    segment,
    replacements,
    third: deps.third ? { provider: deps.third.provider, model: deps.third.model, clip: opts.clipOptions ?? null, hints, ...(deps.third.coverage === "all" ? { all: true } : {}) } : null,
    ...(deps.listener ? { listener: { provider: deps.listener.provider, model: deps.listener.model } } : {}),
    terms: input.terms,
    scriptSummary: input.scriptSummary ?? "",
    judge: deps.composer ? { composer: deps.composer.model, sources: deps.composer.sources, background, ...(input.episodeNotes ? { notes: input.episodeNotes } : {}) } : deps.judge ? { model: deps.judge.model, background, ...(input.style?.length ? { style: input.style } : {}) } : null,
  });
  let hashes: Record<StageName, string> | null = null;
  let episode: Episode = { v: 1, ranges, lines: [], terms: input.terms, ...(input.scriptSummary?.trim() ? { scriptSummary: input.scriptSummary.trim() } : {}) };
  const done = (stage: StageName) => {
    hashes ??= computeStageHashes(stageInputs());
    episode = markStage(episode, stage, hashes[stage]);
  };

  // ---------- 1. 轉錄 ----------
  check();
  const sttEst = (t: PipelineTranscriber) => sttCost(t.provider as ProviderId, t.model, minutes, { terms: t.sendsTerms });
  const reuseMain = opts.reuse?.main ?? null;
  const reuseSecond = opts.reuse?.second ?? null;
  let secondSpec = deps.second ?? null;
  if (!reuseMain && !fits(sttEst(deps.main))) {
    stop("transcribe-main", `主稿（${deps.main.label ?? deps.main.provider}）`, sttEst(deps.main));
    return finish(null, null, []);
  }
  if (secondSpec && !reuseSecond && !fits((reuseMain ? 0 : (sttEst(deps.main) ?? 0)) + (sttEst(secondSpec) ?? 0))) {
    warnings.push(`對照（${secondSpec.label ?? secondSpec.provider}）會超過預算，這次只用主稿。`);
    secondSpec = null;
  }
  const names = [deps.main.label ?? deps.main.provider, ...(secondSpec && !reuseSecond ? [secondSpec.label ?? secondSpec.provider] : [])];
  const prog = [reuseMain ? 1 : 0, reuseSecond || !secondSpec ? 1 : 0];
  const report = () => progress("transcribe-main", names.length > 1 ? `${names.join(" 和 ")} 同時轉錄中…` : `${names[0]} 轉錄中…`, secondSpec ? (prog[0] + prog[1]) / 2 : prog[0]);
  if (!reuseMain || (secondSpec && !reuseSecond)) report();
  const [mainRaw0, secondRaw0] = await Promise.all([
    reuseMain
      ? Promise.resolve(reuseMain)
      : deps.main.run(heardPcm, ranges, { signal, onProgress: (f) => ((prog[0] = f), report()) }).then((r) => {
          if (r.words.length || r.segments.length) opts.onCheckpoint?.({ main: r });
          return r;
        }),
    reuseSecond
      ? Promise.resolve(reuseSecond)
      : secondSpec
        ? secondSpec.run(heardPcm, ranges, { signal, onProgress: (f) => ((prog[1] = f), report()) }).then((r) => {
            opts.onCheckpoint?.({ second: r });
            return r;
          }).catch((e: unknown) => {
            if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e;
            warnings.push(`對照（${secondSpec!.label ?? secondSpec!.provider}）沒有完成，這次只用主稿：${String((e as Error)?.message ?? e).slice(0, 200)}`);
            return null;
          })
        : Promise.resolve(null),
  ]);
  check();
  if (!mainRaw0.words.length && !mainRaw0.segments.length) throw new PipelineError(`${deps.main.label ?? deps.main.provider} 轉錄完成，但沒有拿到任何有時間的句子。檔案可能沒有人聲。`);
  const sample = mainRaw0.text || mainRaw0.words.map((w) => w.text).join("");
  if (typeof input.segment === "function") segment = input.segment(sample);
  // 整份大半是英文、馬來文時，夾的簡體句子一樣要轉
  const toTrad = conv && (input.mixed || canTraditional(sample));
  const mainRaw = toTrad ? traditional(tidy(mainRaw0), conv) : tidy(mainRaw0);
  const secondRaw = secondRaw0 && (toTrad ? traditional(tidy(secondRaw0), conv) : tidy(secondRaw0));
  if (!reuseMain) usage.push({ provider: deps.main.provider, model: deps.main.model, stage: "transcribe-main", seconds: Math.round(seconds * 10) / 10, costUsd: sttEst(deps.main) });
  done("transcribe-main");
  const secondUsed = secondRaw ? (reuseSecond ? (deps.second ?? secondSpec) : secondSpec) : null;
  if (secondRaw && secondUsed) {
    if (!reuseSecond) usage.push({ provider: secondUsed.provider, model: secondUsed.model, stage: "transcribe-second", seconds: Math.round(seconds * 10) / 10, costUsd: sttEst(secondUsed) });
    done("transcribe-second");
  }

  // ---------- 2. 對齊、名詞表、分歧、旗標 ----------
  progress("align", "按時間對齊各家、找分歧…", 0);
  const mainCut = input.collapseRepeats ? once(mainRaw) : mainRaw;
  const secondCut = secondRaw && input.collapseRepeats ? once(secondRaw) : secondRaw;
  // 風格不用 AI 斷句（CCY）的話，之前別的風格問到的也不用
  const wantBreaks = (input.aiBreaks ?? !!deps.breaker) && asksBreaks(mainRaw0);
  let breaks = wantBreaks && mainRaw0.breaks?.max === segment.maxChars ? mainRaw0.breaks : null;
  if (!breaks && wantBreaks && deps.breaker && fits(deps.breaker.estimate(minutes))) {
    try {
      const b = await deps.breaker.run(mainCut.words, { maxChars: segment.maxChars, idealChars: segment.idealChars, signal });
      breaks = { max: segment.maxChars, at: b.at, ...(b.skip ? { skip: b.skip } : {}) };
      usage.push({ provider: deps.breaker.provider, model: deps.breaker.model, stage: "breaks", inputTokens: b.inputTokens, outputTokens: b.outputTokens, costUsd: llmCost(deps.breaker.model, b.inputTokens, b.outputTokens) ?? 0 });
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e;
      breaks = { max: segment.maxChars, at: [], off: true };
      warnings.push(`AI 斷句沒有完成，這次照停頓和字數斷句：${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
    // 存起來（沒問成也要）：等一下接回來、重寫的時候句子要切得一模一樣，已經付過錢的才對得上
    opts.onCheckpoint?.({ main: { ...mainRaw0, breaks } });
    check();
  }
  const mainKept = breaks ? { ...mainRaw, breaks } : mainRaw;
  // 存檔時時間取到千分之一秒，比對也照這樣取
  const cutAt = breaks && !breaks.off ? new Set(breaks.at.map((t) => Math.round(t * 1000))) : null;
  const aiBreaks = cutAt ? new Set(mainCut.words.map((w) => w.start).filter((t) => cutAt.has(Math.round(t * 1000)))) : undefined;
  let lines = buildLines(toSource(mainCut, "main", deps.main), { segment: aiBreaks ? { ...segment, aiBreaks, ...(breaks!.skip ? { aiSkip: breaks!.skip } : {}) } : segment, protect: input.terms });
  if (secondCut && secondUsed) lines = attachTranscript(lines, toSource(secondCut, "second", secondUsed), norm, toSource(mainCut, "main", deps.main));
  for (const { source, heard, ...who } of deps.more ?? []) {
    const kept = toTrad ? traditional(tidy(heard), conv) : tidy(heard);
    lines = attachTranscript(lines, toSource(input.collapseRepeats ? once(kept) : kept, source, who), norm, toSource(mainCut, "main", deps.main));
  }
  done("align");
  lines = applyGlossary(lines, replacements, { toTraditional: deps.toTraditional });
  done("glossary");
  lines = markDivergence(lines, { normalize: norm });
  lines = computeFlags(lines, flagCtx());
  progress("align", "按時間對齊各家、找分歧…", 1);

  // 沿用上次第三家和重聽的候選（每句主稿的字要一樣才行；時間存檔時取過整數，邊界差一點沒關係）
  const heard = opts.reuse?.heard ?? null;
  const mainText = (l: LineRecord) => l.candidates.find((c) => c.source === "main")?.text ?? "";
  // 逐句用編號對：人在看一遍刪過、切過幾句是正常的，只有那幾句少一家參考，不要整集重新付錢聽。大半對不上才是真的改了斷句
  const heardAt = new Map((heard ?? []).map((h) => [h.id, h]));
  const match = lines.map((l) => {
    const h = heardAt.get(l.id);
    return h && (Math.abs(h.start - l.start) < 0.01 || mainText(h) === mainText(l)) ? h : null;
  });
  const sameCut = !!heard && lines.length > 0 && match.filter(Boolean).length >= lines.length * 0.7;
  if (heard && !sameCut) warnings.push("斷句和上次不一樣，沒辦法沿用第三家和重聽的結果，重新聽一次。");
  let listened = false;
  if (heard && sameCut) {
    lines = lines.map((l, i) => ({ ...l, candidates: [...l.candidates, ...(match[i]?.candidates ?? []).filter((c) => c.source === "third" || c.source === "fourth").map(({ hintOnly: _h, norm: _n, ...c }) => c)] }));
    listened = lines.some((l) => l.candidates.some((c) => c.source === "fourth"));
    lines = markHintOnly(lines, hints, norm);
    lines = computeFlags(lines, flagCtx());
  }

  // ---------- 3. 第三家 ----------
  const thirdClips: { start: number; end: number; targetIds: string[]; text?: string; error?: string }[] = [];
  const hadThird = sameCut && (!!opts.reuse?.thirdDone || lines.some((l) => l.candidates.some((c) => c.source === "third")));
  if (deps.third && !hadThird) {
    check();
    const single = !secondRaw;
    const all = deps.third.coverage === "all";
    const clips: ThirdClip[] = all ? coverWindows(lines) : pickThirdClips(lines, {
      duration: input.pcm.length / rate,
      // 有對照：分歧之外，也重聽有人名旗標的句子（各家寫的名字不一樣）；只有一家：重聽人名、數字、品牌、笑點
      extra: single ? isHighRisk : (l) => l.flags.includes("name"),
      ...opts.clipOptions,
    });
    if (clips.length) {
      const clipSec = clips.reduce((s, c) => s + (c.end - c.start), 0);
      const est = sttCost(deps.third.provider as ProviderId, deps.third.model, clipSec / 60);
      if (!fits(est)) stop("relisten", `第三家重聽 ${clips.length} 段`, est);
      else {
        const label = deps.third.label ?? deps.third.provider;
        const what = all ? `${label} 整段再聽一次（${clips.length} 段）…` : `${label} 重聽 ${clips.length} 段${single ? "要看的" : "有分歧的"}片段…`;
        progress("relisten", what, 0);
        const cut = deps.cutClips ?? ((pcm: Float32Array, w: TimeRange[], sr: number) => buildClips(pcm, w, all ? { padSec: 0.25, minSec: 2, maxSec: 60, sampleRate: sr } : { padSec: 0.25, minSec: 5, maxSec: 12, sampleRate: sr }));
        // 一個時間窗可能被切成幾段（太長時）；記下每段屬於哪個窗
        const pieces: { clip: Clip; from: number }[] = clips.flatMap((c, k) => cut(input.pcm, [{ start: c.start, end: c.end }], rate).map((clip) => ({ clip, from: k })));
        const out = await deps.third.run(
          pieces.map((p) => p.clip),
          clipCtx,
          { signal, onProgress: (f) => progress("relisten", what, f) },
        );
        check();
        const byClip = new Map<number, string[]>();
        for (const r of out.results) {
          const k = pieces[r.index]?.from;
          if (k === undefined) continue;
          const piece = pieces[r.index].clip;
          const heardText = toTrad ? conv!(r.text) : r.text;
          const ct: ClipTranscript = { start: piece.start, end: piece.end, text: input.collapseRepeats ? collapseRepeats(heardText) : heardText, hints };
          lines = attachClip(lines, { source: "third", provider: deps.third.provider, model: deps.third.model }, ct, norm, all ? clips[k].targetIds : undefined);
          byClip.set(k, [...(byClip.get(k) ?? []), r.text]);
        }
        const failedBy = new Map<number, string>();
        for (const f of out.failures) {
          const k = pieces[f.index]?.from;
          if (k !== undefined) failedBy.set(k, f.message);
        }
        clips.forEach((c, k) => thirdClips.push({ start: c.start, end: c.end, targetIds: c.targetIds, ...(byClip.has(k) ? { text: byClip.get(k)!.join(" ") } : {}), ...(failedBy.has(k) ? { error: failedBy.get(k) } : {}) }));
        if (out.failures.length) {
          const first = out.failures[0].message;
          warnings.push(`第三家有 ${out.failures.length} 段沒有重聽，那幾句由前${single ? "一" : "兩"}家和 Claude 決定：${first}`);
        }
        lines = markHintOnly(lines, hints, norm);
        lines = computeFlags(lines, flagCtx());
        usage.push({ provider: deps.third.provider, model: deps.third.model, stage: "relisten", seconds: Math.round(out.seconds * 10) / 10, costUsd: out.costUsd });
        // 有幾段沒聽到也留：整段重聽要再付一次，而且字一變，送去給 AI 寫的那幾批就接不上、也要重付
        opts.onCheckpoint?.({ heard: lines, thirdDone: true });
        done("relisten");
      }
    }
  }

  // ---------- 重聽：看過各家寫法再聽一次 ----------
  if (deps.listener && !deps.composer && !stopped && !listened) {
    check();
    const listener = deps.listener;
    const ids = lines.filter((l) => needsJudge(l, { normalize: norm })).map((l) => l.id);
    const est = listener.estimate(lines, ids);
    if (ids.length && !fits(est)) stop("relisten", `重聽 ${ids.length} 句`, est);
    else if (ids.length) {
      const label = `${listener.label ?? listener.provider} 聽著聲音比對 ${ids.length} 句有疑問的句子…`;
      progress("relisten", label, 0);
      try {
        const out = await listener.listen(
          { pcm: input.pcm, sampleRate: rate, lines, ids, names: rightNames, terms: input.terms, show: input.show, topic: input.topic, summary: input.scriptSummary, general: input.writing === "general" },
          { signal, onProgress: (f) => progress("relisten", label, f) },
        );
        check();
        lines = attachHeard(lines, { source: "fourth", provider: listener.provider, model: listener.model }, toTrad ? out.results.map((r) => (r.lang === "zh" ? { ...r, text: conv!(r.text) } : r)) : out.results);
        listened = out.results.length > 0;
        const failed = out.failures.reduce((n, f) => n + f.ids.length, 0);
        if (failed) warnings.push(`有 ${failed} 句沒有重聽，那幾句由其他家和 Claude 決定：${out.failures[0].message}`);
        lines = markHintOnly(lines, hints, norm);
        lines = computeFlags(lines, flagCtx());
        usage.push({ provider: listener.provider, model: listener.model, stage: "relisten", seconds: Math.round(out.seconds * 10) / 10, inputTokens: out.inputTokens, outputTokens: out.outputTokens, costUsd: out.costUsd });
        done("relisten");
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e;
        warnings.push(`重聽沒有完成，由其他家和 Claude 決定：${String((e as Error)?.message ?? e).slice(0, 200)}`);
      }
    }
  }

  // ---------- 一次寫定稿：取代重聽和判斷 ----------
  if (deps.composer && !stopped) {
    check();
    const c = deps.composer;
    const est = c.estimate(lines.length, minutes, false, input.episodeNotes?.length);
    if (!fits(est)) stop("judge", `${c.label} 寫 ${lines.length} 句字幕`, est);
    else {
      const label = `${c.label} 聽著聲音寫字幕（${lines.length} 句）…`;
      progress("judge", label, 0);
      const out = await c.run(lines, {
        pcm: input.pcm,
        sampleRate: rate,
        terms: input.terms,
        scriptSummary: input.scriptSummary,
        ...(input.episodeNotes ? { notes: input.episodeNotes } : {}),
        background,
        // CCY 的中文行一律轉繁體，和全中文版翻譯一樣；一般寫法照「轉成繁體」的設定
        toTraditional: !input.writing || input.writing === "ccy" || toTrad ? deps.toTraditional : undefined,
        ...(input.writing && input.writing !== "ccy" ? { writing: input.writing, punct: segment.punct, style: input.style } : {}),
        variants: input.variants,
        fullPriceOk: fits(c.estimate(lines.length, minutes, true, input.episodeNotes?.length)),
        signal,
        onProgress: (d, t) => progress("judge", label, t ? d / t : 1),
      });
      lines = fixTerms(out.lines, replacements, segment.punct);
      usage.push({ provider: c.provider, model: c.model, stage: "judge", inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, costUsd: out.usage.costUsd });
      if (out.fullPrice) warnings.push(`打折的通道這次不能用，有 ${out.fullPrice} 批照原價請 AI 寫。`);
      const lost = out.failures.reduce((s, f) => s + f.ids.length, 0);
      if (lost) warnings.push(`有 ${lost} 句沒有寫成，先用主稿的寫法並標成要確認：${out.failures.find((f) => f.ids.length)!.message}`);
      for (const f of out.failures) if (!f.ids.length) warnings.push(f.message);
      if (out.missing.length) warnings.push(`有 ${out.missing.length} 句 ${c.label} 漏寫，先用主稿的寫法並標成要確認。`);
      // 一句都沒寫成就不算做過這一步
      if (lost < lines.length) done("judge");
    }
  }

  // ---------- 4. Opus 判斷 ----------
  if (deps.judge && !deps.composer && !stopped) {
    check();
    const asked = lines.filter((l) => needsJudge(l, { normalize: norm })).length;
    const perLine = 1 + (secondRaw ? 1 : 0) + (thirdClips.length ? (deps.third?.coverage === "all" ? 1 : 0.4) : 0) + (listened ? 1 : 0);
    const est = judgeCostFor(asked, perLine, deps.judge.model) + readCostFor(lines.length, deps.judge.model);
    if (!fits(est)) stop("judge", `Claude Opus 判斷 ${asked} 句`, est);
    else {
      progress("judge", asked ? `Claude Opus 判斷 ${asked} 句有疑問的句子…` : "各家寫法一致，不用交給 Claude 判斷…", 0);
      try {
        const out = await deps.judge.run(lines, {
          terms: input.terms,
          scriptSummary: input.scriptSummary,
          background,
          ...(input.style?.length ? { style: input.style } : {}),
          ...(listened ? { listened: true } : {}),
          replacements,
          punct: segment.punct,
          normalize: norm,
          signal,
          onProgress: (d, t) => progress("judge", `Claude Opus 判斷 ${asked} 句有疑問的句子…`, t ? d / t : 1),
        });
        lines = out.lines;
        usage.push(judgeUsageRow(out.usage, deps.judge.model));
        if (out.failures.length) warnings.push(`Claude 有 ${out.failures.reduce((s, f) => s + f.ids.length, 0)} 句沒有判斷完，先用主稿的寫法並標成要確認：${out.failures[0].message.slice(0, 160)}`);
        if (out.read?.failure) warnings.push(`整集通讀沒有完成，其他步驟的結果照用：${out.read.failure}`);
        done("judge");
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e;
        warnings.push(`Claude 判斷沒有完成，先用主稿的寫法，要判斷的句子標成要確認：${String((e as Error)?.message ?? e).slice(0, 200)}`);
      }
    }
  }
  if (!lines.every((l) => l.decision)) lines = decideWithoutJudge(lines, norm);

  // ---------- 5. 收尾 ----------
  lines = finishLines(lines, { punct: segment.punct, mixed: input.mixed, collapse: input.collapseRepeats, variants: input.variants });
  return finish(mainKept, secondRaw, lines, thirdClips, secondUsed);

  function finish(m: ChunkResult | null, s: ChunkResult | null, ls: LineRecord[], clips: typeof thirdClips = [], secondUsed: PipelineTranscriber | null = null): PipelineRun {
    // CCY 一次寫定稿：人校對的是中文行，之後的馬來文要從中文行翻
    episode = { ...episode, lines: ls, ...(deps.composer ? { zhMain: input.writing !== "general" } : {}) };
    const result = buildRunResult({
      appVersion: input.appVersion,
      sourceName: input.sourceName,
      duration: Math.round((input.pcm.length / rate) * 1000) / 1000,
      episode,
      usage,
      settings: {
        ...input.settings,
        ranges,
        seconds: Math.round(seconds * 10) / 10,
        services: {
          main: { provider: deps.main.provider, model: deps.main.model },
          second: secondUsed ? { provider: secondUsed.provider, model: secondUsed.model } : null,
          third: deps.third ? { provider: deps.third.provider, model: deps.third.model } : null,
          ...(deps.listener && !deps.composer ? { listener: { provider: deps.listener.provider, model: deps.listener.model } } : {}),
          judge: deps.judge && !deps.composer ? { model: deps.judge.model } : null,
          ...(deps.composer ? { composer: { provider: deps.composer.provider, model: deps.composer.model } } : {}),
        },
        segment,
        limits: limits(),
        replacements,
        background,
        thirdHints: deps.third ? hints : [],
        thirdClips: clips,
        transcripts: { main: compactTranscript(m, deps.main), second: compactTranscript(s, secondUsed ?? undefined) },
        ...(opts.estimate !== undefined ? { estimate: opts.estimate } : {}),
        ...(opts.budgetUsd != null ? { budgetUsd: opts.budgetUsd } : {}),
        costUsd: Math.round(spent() * 10000) / 10000,
        warnings,
        ...(stopped ? { stopped } : {}),
      },
    });
    return { result, main: m, second: s, warnings, ...(stopped ? { stopped } : {}) };
  }
}

// ---------- 預設的服務（網站和命令列都可以用） ----------

/** 用 transcribe.ts 的服務定義包成主稿或對照：照 ranges 切段送出，時間加回整集 */
export function providerTranscriber(def: ProviderDef, o: TranscribeOptions, x: { fetchImpl?: typeof fetch; sampleRate?: number; sleep?: (ms: number) => Promise<void> } = {}): PipelineTranscriber {
  return {
    provider: def.id,
    model: o.model,
    label: def.short,
    sendsTerms: def.supportsTerms && !!o.terms?.length,
    run: (pcm, ranges, hooks) =>
      transcribeChunks(def, o, chunksFor(pcm, def.chunkSec, ranges, x.sampleRate ?? TARGET_SAMPLE_RATE), {
        signal: hooks.signal,
        fetchImpl: x.fetchImpl,
        ...(x.sleep ? { sleep: x.sleep } : {}),
        onProgress: (d, t) => hooks.onProgress?.(t ? d / t : 0),
      }),
  };
}

/** OpenAI GPT Transcribe 當第三家 */
export function gptThird(apiKey: string, x: { model?: string; coverage?: "all" | "diverge"; fetchImpl?: typeof fetch; concurrency?: number; sleep?: (ms: number) => Promise<void> } = {}): PipelineThird {
  const model = x.model ?? GPT_TRANSCRIBE_MODEL;
  return {
    provider: "openai",
    model,
    label: "GPT Transcribe",
    ...(x.coverage ? { coverage: x.coverage } : {}),
    run: (clips, ctx, hooks) => transcribeClips(apiKey, clips, { ...ctx, model }, { signal: hooks.signal, fetchImpl: x.fetchImpl, concurrency: x.concurrency, ...(x.sleep ? { sleep: x.sleep } : {}), onProgress: (d, t) => hooks.onProgress?.(t ? d / t : 1) }),
  };
}

/** Claude Opus 判斷（judge.ts 的 judgeLines），接著把整集通讀一遍（readthrough.ts） */
export function claudeJudge(apiKey: string, x: { model?: string; effort?: "low" | "medium" | "high"; batchSize?: number; readThrough?: boolean } = {}): PipelineJudge {
  const model = x.model ?? JUDGE_MODEL;
  return {
    model,
    run: async (lines, o) => {
      const out = await judgeLines(lines, { ...o, apiKey, model, effort: x.effort, batchSize: x.batchSize });
      if (x.readThrough === false) return out;
      const r = await readThrough(out.lines, { terms: o.terms, scriptSummary: o.scriptSummary, background: o.background, toTraditional: o.normalize.toTraditional, apiKey, model, effort: x.effort, signal: o.signal });
      const u = out.usage;
      const add = (a: number | null, b: number | null) => (a == null || b == null ? null : a + b);
      return {
        ...out,
        lines: r.lines,
        read: { fixed: r.applied.length, ...(r.failure ? { failure: r.failure } : {}) },
        usage: { ...u, inputTokens: u.inputTokens + r.usage.inputTokens, outputTokens: u.outputTokens + r.usage.outputTokens, costUsd: add(u.costUsd, r.usage.costUsd) },
      };
    },
  };
}
