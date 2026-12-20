// 一次跑完整條流程：主稿、對照、名詞表、分歧、旗標、第三家重聽、Opus 判斷，回傳結果檔（RunResult）。
// 網站的測試模式和命令列版（web/scripts/run-pipeline.mjs）都用 runPipeline。
//
// 注意：這是命令列版先寫的最小版本，讓命令列能跑起來；網站那邊另外有人在寫同名的 run.ts，
// 整合時以網站那份為準。介面照「runPipeline(input, deps, opts)」：各家轉錄、第三家、判斷都從 deps 注入，
// 預算上限和時間範圍從 input／opts 給，回傳 RunResult（結果檔，已經拿掉任何 key）。
//
// 這個檔案不碰瀏覽器：聲音由呼叫的人先解成 16 kHz 單聲道取樣（網站用 audio.ts，命令列用 ffmpeg）。
import type { AudioChunk } from "../audio";
import { TARGET_SAMPLE_RATE } from "../audio";
import { llmCost, opusCost, sttCost } from "../cost";
import { type PresetId, basePreset, optionsFromPreset } from "../presets";
import { type TimeRange, rangesSeconds } from "../ranges";
import { type Clip, type ClipContext, type ClipsOutcome, GPT_TRANSCRIBE_MODEL, buildClips, clipKeywords, transcribeClips } from "../thirdListen";
import { type ChunkResult, type ProviderId, chunksFor, getProvider, transcribeChunks } from "../transcribe";
import { setClientOverridesForTests } from "../llm";
import { attachClip, attachTranscript, buildLines } from "./align";
import { markDivergence, pickThirdClips } from "./diverge";
import { computeFlags } from "./flags";
import { applyGlossary } from "./glossaryLayer";
import { JUDGE_MODEL, type JudgeOptions, type JudgeOutcome, autoDecide, judgeBatches, judgeLines, judgeUsageRow, markHintOnly, needsJudge } from "./judge";
import type { NormalizeOptions } from "./normalize";
import { buildRunResult } from "./runResult";
import type { Episode, LineRecord, RunResult, SourceTranscript, StageName } from "./types";

export type UsageRow = RunResult["usage"][number];

/** 一集的輸入（不含任何 key） */
export type RunInput = {
  /** 來源檔名（只放檔名，不放完整路徑） */
  sourceName: string;
  /** 整集長度（秒） */
  duration: number;
  /** 16 kHz 單聲道取樣，整集時間軸；只跑幾段時，範圍以外可以是 0 */
  samples: Float32Array;
  /** 只跑這幾段（整集時為 null） */
  ranges: TimeRange[] | null;
  /** 斷句風格，預設 ccy-long */
  presetId?: PresetId;
  /** 轉錄語言：zh+ms 是華馬混講（預設），其他照 transcribe.ts 的 LANGUAGES */
  language?: string;
  /** 這集人名 */
  names: string[];
  /** 這集的名詞（名詞表、人名、腳本抽出的），送給轉錄和 Opus 的就是這份 */
  terms: string[];
  /** 品牌、節目名（旗標用） */
  brands?: string[];
  /** 名詞表的「聽錯=正確」 */
  replacements?: [string, string][];
  /** 腳本濃縮後的摘要（不是整份腳本） */
  scriptSummary?: string;
  /** 節目名、這集主題（給第三家的背景） */
  show?: string;
  topic?: string;
  /** 簡轉繁（網站和命令列用 OpenCC；沒給就不轉） */
  toTraditional?: (s: string) => string;
};

/** 一家轉錄服務：怎麼叫它由 deps 決定（網站、命令列、測試各自注入） */
export type TranscribeService = {
  provider: ProviderId;
  model: string;
  /** 一段最長幾秒 */
  chunkSec: number;
  /** 收不收名詞清單（影響費用） */
  supportsTerms: boolean;
  transcribe: (chunks: AudioChunk[], o: { language: string; terms: string[]; signal?: AbortSignal; onProgress?: (done: number, total: number) => void }) => Promise<ChunkResult>;
};

export type ThirdService = {
  provider: "openai";
  model: string;
  listen: (clips: Clip[], ctx: ClipContext, o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void }) => Promise<ClipsOutcome>;
};

export type JudgeService = {
  model: string;
  run: (lines: LineRecord[], o: Omit<JudgeOptions, "apiKey">) => Promise<JudgeOutcome>;
};

export type RunDeps = {
  main: TranscribeService;
  /** 對照（沒有 key 時是 null，只用主稿） */
  second: TranscribeService | null;
  /** 第三家（沒有 key 時是 null） */
  third: ThirdService | null;
  /** Opus 判斷（沒有 key 時是 null，用主稿定案） */
  judge: JudgeService | null;
  /** 缺 key 退回時的說明，每則一行 */
  notes: string[];
};

export type RunOptions = {
  appVersion: string;
  /** 花費上限（美元）：預估就超過就不跑；執行中累計超過就停，輸出已完成的部分 */
  budgetUsd?: number | null;
  signal?: AbortSignal;
  /** 進度（給命令列印出來、網站顯示） */
  onProgress?: (stage: StageName, message: string) => void;
  /** 測試時固定時間 */
  createdAt?: string;
};

/** 停下來的原因（寫進結果檔的 settings.stopped） */
export type StopInfo = { stage: StageName | "estimate"; reason: string; spentUsd: number; budgetUsd: number };

// ---------- 費用估算 ----------

export type RunEstimate = {
  minutes: number;
  parts: { stage: StageName; label: string; usd: number | null }[];
  total: number;
  /** 價格查不到的項目 */
  unknown: string[];
};

/** Opus 判斷這麼多句大約要多少錢：每句約 300 token 輸入、70 token 輸出，每批另加系統提示 2,500 和思考 1,500 token */
export function judgeEstimate(lines: number, model = JUDGE_MODEL): number | null {
  if (lines <= 0) return 0;
  const batches = judgeBatches(Array.from({ length: lines }, (_, i) => String(i))).length;
  return llmCost(model, batches * 2500 + lines * 300, batches * 1500 + lines * 70);
}

/** 第三家預估要聽的比例（含上下文），和網站的 THIRD_SHARE 一樣是假設 */
const THIRD_SHARE = 0.15;

/** 跑之前的總預估：主稿、對照照送出的分鐘數算；第三家照比例；Opus 照分鐘數估 */
export function estimateRun(input: Pick<RunInput, "duration" | "ranges" | "terms" | "language">, deps: Pick<RunDeps, "main" | "second" | "third" | "judge">): RunEstimate {
  const seconds = input.ranges?.length ? Math.min(input.duration, rangesSeconds(input.ranges)) : input.duration;
  const minutes = seconds / 60;
  const parts: RunEstimate["parts"] = [];
  const terms = input.terms.length > 0;
  parts.push({ stage: "transcribe-main", label: `主稿 ${deps.main.provider} ${deps.main.model}`, usd: sttCost(deps.main.provider, deps.main.model, minutes, { terms: terms && deps.main.supportsTerms }) });
  if (deps.second) parts.push({ stage: "transcribe-second", label: `對照 ${deps.second.provider} ${deps.second.model}`, usd: sttCost(deps.second.provider, deps.second.model, minutes, { terms: terms && deps.second.supportsTerms }) });
  if (deps.third) parts.push({ stage: "relisten", label: `第三家 ${deps.third.model}（假設重聽 ${Math.round(THIRD_SHARE * 100)}%）`, usd: sttCost("openai", deps.third.model, minutes * THIRD_SHARE) });
  if (deps.judge) parts.push({ stage: "judge", label: `判斷 ${deps.judge.model}`, usd: opusCost(minutes, !!deps.second, (input.language ?? "zh+ms") === "zh+ms") });
  return { minutes, parts, total: parts.reduce((s, p) => s + (p.usd ?? 0), 0), unknown: parts.filter((p) => p.usd == null).map((p) => p.label) };
}

// ---------- 流程 ----------

class BudgetStop extends Error {
  info: StopInfo;
  constructor(info: StopInfo) {
    super(info.reason);
    this.info = info;
  }
}

const usd = (n: number) => `US$${n >= 0.01 || n === 0 ? n.toFixed(2) : n.toFixed(4)}`;

/**
 * 跑完整條流程。每一步之前先看「已花費 + 這一步的預估」會不會超過上限，會就停；
 * 每一步之後再看實際累計，超過也停。停下來時回傳已完成的部分（settings.stopped 寫原因），
 * 還沒判斷的句子照「沒有判斷」處理（主稿定案，要判斷的句子標成需要人看）。
 * 某一家失敗（不是 key 錯誤）時：對照、第三家、判斷失敗都不擋下一步，寫進 settings.notes；主稿失敗直接丟出錯誤。
 */
export async function runPipeline(input: RunInput, deps: RunDeps, opts: RunOptions): Promise<RunResult> {
  const budget = opts.budgetUsd ?? null;
  const notes = [...deps.notes];
  const usage: UsageRow[] = [];
  const presetId = input.presetId ?? "ccy-long";
  const preset = basePreset(presetId);
  const language = input.language ?? "zh+ms";
  const norm: NormalizeOptions = { ...(input.toTraditional ? { toTraditional: input.toTraditional } : {}), replacements: input.replacements ?? [] };
  const seconds = input.ranges?.length ? Math.min(input.duration, rangesSeconds(input.ranges)) : input.duration;
  const minutes = seconds / 60;
  const progress = (s: StageName, m: string) => opts.onProgress?.(s, m);
  let spent = 0;
  let stopped: StopInfo | null = null;

  const est = estimateRun(input, deps);
  if (budget != null && est.total > budget) {
    stopped = { stage: "estimate", reason: `預估要 ${usd(est.total)}，超過上限 ${usd(budget)}，這次沒有跑。可以縮短時間範圍，或把上限調高。`, spentUsd: 0, budgetUsd: budget };
  }

  /** 這一步做之前檢查預算 */
  const before = (stage: StageName, cost: number | null, label: string) => {
    if (budget == null) return;
    if (spent + (cost ?? 0) > budget + 1e-9)
      throw new BudgetStop({ stage, reason: `${label}預估要 ${usd(cost ?? 0)}，加上已花的 ${usd(spent)} 會超過上限 ${usd(budget)}，停在這一步之前。`, spentUsd: spent, budgetUsd: budget });
  };
  const after = (stage: StageName, label: string) => {
    if (budget != null && spent > budget + 1e-9) throw new BudgetStop({ stage, reason: `${label}後累計 ${usd(spent)}，超過上限 ${usd(budget)}，後面的步驟沒有跑。`, spentUsd: spent, budgetUsd: budget });
  };
  const addUsage = (row: UsageRow) => {
    usage.push(row);
    spent += row.costUsd ?? 0;
  };

  let lines: LineRecord[] = [];
  const terms = input.terms;
  const transcriptOf = (source: "main" | "second", svc: TranscribeService, r: ChunkResult): SourceTranscript => ({ source, provider: svc.provider, model: svc.model, words: r.words, segments: r.segments, text: r.text });

  try {
    if (stopped) throw new BudgetStop(stopped);
    // 1. 主稿
    const mainCost = sttCost(deps.main.provider, deps.main.model, minutes, { terms: terms.length > 0 && deps.main.supportsTerms });
    before("transcribe-main", mainCost, "主稿");
    progress("transcribe-main", `主稿（${deps.main.provider} ${deps.main.model}）轉錄 ${minutes.toFixed(1)} 分鐘`);
    const mainChunks = chunksFor(input.samples, deps.main.chunkSec, input.ranges, TARGET_SAMPLE_RATE);
    const mainResult = await deps.main.transcribe(mainChunks, { language, terms: deps.main.supportsTerms ? terms : [], signal: opts.signal });
    addUsage({ provider: deps.main.provider, model: deps.main.model, stage: "transcribe-main", seconds, costUsd: mainCost });
    lines = buildLines(transcriptOf("main", deps.main, mainResult), { segment: optionsFromPreset(preset, mainResult.text), protect: terms });
    after("transcribe-main", "主稿");

    // 2. 對照
    if (deps.second) {
      const secondCost = sttCost(deps.second.provider, deps.second.model, minutes, { terms: terms.length > 0 && deps.second.supportsTerms });
      before("transcribe-second", secondCost, "對照");
      progress("transcribe-second", `對照（${deps.second.provider} ${deps.second.model}）轉錄`);
      try {
        const chunks = chunksFor(input.samples, deps.second.chunkSec, input.ranges, TARGET_SAMPLE_RATE);
        const r = await deps.second.transcribe(chunks, { language, terms: deps.second.supportsTerms ? terms : [], signal: opts.signal });
        addUsage({ provider: deps.second.provider, model: deps.second.model, stage: "transcribe-second", seconds, costUsd: secondCost });
        lines = attachTranscript(lines, transcriptOf("second", deps.second, r), norm);
      } catch (e) {
        if (isAbort(e)) throw e;
        notes.push(`對照（${deps.second.provider}）失敗，這次只用主稿：${errText(e)}`);
      }
      after("transcribe-second", "對照");
    }

    // 3. 名詞表、分歧、旗標（純程式）
    progress("align", "對齊、名詞表、找分歧、標旗標");
    lines = applyGlossary(lines, input.replacements ?? [], norm);
    lines = markDivergence(lines, { normalize: norm });
    lines = computeFlags(lines, { names: input.names, brands: input.brands ?? [], limits: { maxChars: preset.maxChars, minDuration: preset.minDuration, msMaxChars: preset.malay?.maxChars }, normalize: norm });

    // 4. 第三家只聽分歧片段
    if (deps.third) {
      const picks = pickThirdClips(lines, { duration: input.duration });
      if (picks.length) {
        const clips = buildClips(input.samples, picks, { padSec: 0, minSec: 0, maxSec: 3600 });
        const clipSec = clips.reduce((s, c) => s + (c.end - c.start), 0);
        const thirdCost = sttCost("openai", deps.third.model, clipSec / 60);
        before("relisten", thirdCost, "第三家");
        progress("relisten", `第三家（${deps.third.model}）重聽 ${clips.length} 段、共 ${Math.round(clipSec)} 秒`);
        const ctx: ClipContext = { names: input.names, terms, summary: input.scriptSummary, show: input.show, topic: input.topic, model: deps.third.model };
        const out = await deps.third.listen(clips, ctx, { signal: opts.signal });
        addUsage({ provider: "openai", model: deps.third.model, stage: "relisten", seconds: out.seconds, costUsd: out.costUsd });
        const hints = clipKeywords(ctx);
        for (const r of out.results) lines = attachClip(lines, { source: "third", provider: "openai", model: deps.third.model }, { start: r.start, end: r.end, text: r.text, hints }, norm);
        lines = markHintOnly(lines, hints, norm);
        if (out.failures.length) notes.push(`第三家有 ${out.failures.length} 段沒有重聽：${out.failures[0].message}`);
        after("relisten", "第三家");
      }
    }

    // 5. Opus 判斷
    if (deps.judge) {
      const n = lines.filter((l) => needsJudge(l, { normalize: norm })).length;
      const judgeCost = judgeEstimate(n, deps.judge.model);
      before("judge", judgeCost, "判斷");
      progress("judge", `${deps.judge.model} 判斷 ${n} 句`);
      try {
        const out = await deps.judge.run(lines, { terms, scriptSummary: input.scriptSummary, replacements: input.replacements, normalize: norm, punct: preset.punct, signal: opts.signal });
        lines = out.lines;
        addUsage(judgeUsageRow(out.usage, deps.judge.model));
        if (out.failures.length) notes.push(`判斷有 ${out.failures.reduce((s, f) => s + f.ids.length, 0)} 句沒有回：${out.failures[0].message}`);
      } catch (e) {
        if (isAbort(e)) throw e;
        notes.push(`判斷失敗，這次用主稿定案：${errText(e)}`);
      }
      after("judge", "判斷");
    }
  } catch (e) {
    if (!(e instanceof BudgetStop)) throw e;
    stopped = e.info;
  }

  lines = finishUndecided(lines, norm, deps.judge ? "判斷沒有跑完" : "沒有 Claude key，沒有判斷");
  const episode: Episode = { v: 1, ranges: input.ranges?.length ? input.ranges : null, lines, terms, ...(input.scriptSummary ? { scriptSummary: input.scriptSummary } : {}) };
  return buildRunResult({
    appVersion: opts.appVersion,
    sourceName: input.sourceName,
    duration: input.duration,
    episode,
    usage,
    createdAt: opts.createdAt,
    settings: {
      presetId,
      language,
      services: {
        main: `${deps.main.provider}:${deps.main.model}`,
        second: deps.second ? `${deps.second.provider}:${deps.second.model}` : null,
        third: deps.third ? `${deps.third.provider}:${deps.third.model}` : null,
        judge: deps.judge ? deps.judge.model : null,
      },
      limits: { maxChars: preset.maxChars, minDuration: preset.minDuration, msMaxChars: preset.malay?.maxChars ?? null },
      names: input.names,
      budgetUsd: budget,
      estimateUsd: Math.round(est.total * 10000) / 10000,
      spentUsd: Math.round(spent * 10000) / 10000,
      notes,
      ...(stopped ? { stopped } : {}),
    },
  });
}

/** 沒判斷到的句子：不用判斷的直接用主稿定案；要判斷卻沒判斷的也用主稿，但標成需要人看 */
function finishUndecided(lines: LineRecord[], norm: NormalizeOptions, reason: string): LineRecord[] {
  return autoDecide(lines, { normalize: norm }).map((l) =>
    l.decision ? l : { ...l, status: "needs_review", decision: { by: "main", picked: "main", confidence: "low", reason } },
  );
}

const isAbort = (e: unknown) => (e as { name?: string })?.name === "AbortError";
const errText = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200);

// ---------- 預設的各家服務（網站、命令列共用；key 只在這裡用，不寫進結果檔） ----------

export type KeySet = Partial<Record<"elevenlabs" | "google" | "openai" | "anthropic", string>>;

export type DepsChoice = {
  /** 主稿：預設 elevenlabs */
  main?: "elevenlabs" | "gemini";
  /** 關掉對照、第三家、判斷 */
  noSecond?: boolean;
  noThird?: boolean;
  noJudge?: boolean;
  /** 自己的 fetch（測試用假的）；沒給用全域 fetch */
  fetch?: typeof fetch;
  /** 重試時等待（測試用不等） */
  sleep?: (ms: number) => Promise<void>;
};

const KEY_OF: Record<"elevenlabs" | "gemini", keyof KeySet> = { elevenlabs: "elevenlabs", gemini: "google" };
const KEY_LABEL: Record<keyof KeySet, string> = { elevenlabs: "ElevenLabs", google: "Gemini", openai: "OpenAI", anthropic: "Claude" };
const MODEL_OF: Record<"elevenlabs" | "gemini", string> = { elevenlabs: "scribe_v3", gemini: "gemini-transcribe-1" };

export class MissingKeyError extends Error {}

function transcribeService(id: "elevenlabs" | "gemini", apiKey: string, c: DepsChoice): TranscribeService {
  const p = getProvider(id);
  return {
    provider: id,
    model: MODEL_OF[id],
    chunkSec: p.chunkSec,
    supportsTerms: p.supportsTerms,
    transcribe: (chunks, o) =>
      transcribeChunks(p, { apiKey, model: MODEL_OF[id], language: o.language, terms: o.terms }, chunks, { signal: o.signal, onProgress: o.onProgress, fetchImpl: c.fetch, sleep: c.sleep }),
  };
}

/**
 * 照有哪些 key 組出各家服務，缺 key 時照網站的規則退回並寫一行說明：
 * - 主稿的 key 沒有：不能跑（丟 MissingKeyError，說明要設哪一個）；
 * - 對照的 key 沒有：換另一家有 key 的；都沒有就只用主稿；
 * - 沒有 OpenAI key：不請第三家重聽，用兩家加 Claude Opus；
 * - 沒有 Claude key：不判斷，用主稿定案，要判斷的句子標成需要人看。
 */
export function createDeps(keys: KeySet, c: DepsChoice = {}): RunDeps {
  const mainId = c.main ?? "elevenlabs";
  const mainKey = keys[KEY_OF[mainId]];
  if (!mainKey) throw new MissingKeyError(`沒有 ${KEY_LABEL[KEY_OF[mainId]]} 的 key，主稿沒辦法跑。`);
  const notes: string[] = [];
  let second: TranscribeService | null = null;
  if (!c.noSecond) {
    const order = (["gemini", "elevenlabs"] as const).filter((id) => id !== mainId);
    const pick = order.find((id) => !!keys[KEY_OF[id]]);
    if (pick) second = transcribeService(pick, keys[KEY_OF[pick]]!, c);
    else notes.push(`還沒有第二家轉錄服務的 key（${order.map((id) => KEY_LABEL[KEY_OF[id]]).join("、")}），這次只用主稿。`);
  }
  let third: ThirdService | null = null;
  if (!c.noThird && second) {
    const k = keys.openai;
    if (k) third = { provider: "openai", model: GPT_TRANSCRIBE_MODEL, listen: (clips, ctx, o) => transcribeClips(k, clips, ctx, { signal: o.signal, onProgress: o.onProgress, fetchImpl: c.fetch, sleep: c.sleep }) };
    else notes.push("還沒有 OpenAI 的 key，這次用兩家加 Claude Opus，不請 GPT Transcribe 重聽分歧片段。");
  }
  let judge: JudgeService | null = null;
  if (!c.noJudge) {
    const k = keys.anthropic;
    if (k)
      judge = {
        model: JUDGE_MODEL,
        run: async (lines, o) => {
          // 判斷用 Anthropic SDK；給了自己的 fetch（測試）時，暫時換掉 SDK 的 fetch，跑完換回來
          if (c.fetch) setClientOverridesForTests({ fetch: c.fetch });
          try {
            return await judgeLines(lines, { ...o, apiKey: k });
          } finally {
            if (c.fetch) setClientOverridesForTests({});
          }
        },
      };
    else notes.push("還沒有 Claude 的 key，這次不判斷：用主稿定案，各家不一致的句子標成需要人看。");
  }
  return { main: transcribeService(mainId, mainKey, c), second, third, judge, notes };
}
