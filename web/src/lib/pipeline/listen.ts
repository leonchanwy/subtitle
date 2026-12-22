// 重聽（第四個候選）：請能直接聽聲音的模型（GPT-6.3 Astra 或 Gemini 3.8 Flash）重聽「各家不一致、或有人名數字」的句子。
// 和三家轉錄不同：它看得到各家的寫法、前後文、這集人名，一句一句用編號回答，所以不是獨立的一票，
// 而是「聽著聲音比對各家」。結果當候選 D 交給 Opus 判斷，不直接改字幕。聲音切段、提示、錯誤處理都用 relisten.ts 現成的。
import type { TimeRange } from "../ranges";
import { DEFAULT_RELISTEN_MODEL, type RelistenProvider, type RelistenSegment, groupLines, relisten, relistenCost, segmentsSeconds } from "../relisten";
import type { Lang, LineRecord } from "./types";

/** 每段前後多留幾秒給模型聽上下文 */
const PAD_SEC = 2;

export type ListenRequest = {
  /** 不是特定節目（見 RelistenContext.general） */
  general?: boolean;
  pcm: Float32Array;
  sampleRate: number;
  lines: LineRecord[];
  /** 要重聽的句子 */
  ids: string[];
  names: string[];
  terms: string[];
  show?: string;
  topic?: string;
  /** 腳本摘要（不是實際講的話） */
  summary?: string;
};

export type Heard = { id: string; text: string; lang: Lang; confident: boolean };
export type ListenOutcome = {
  results: Heard[];
  /** 聽不清楚的句子 */
  unclear: string[];
  failures: { ids: string[]; message: string }[];
  windows: (TimeRange & { ids: string[] })[];
  seconds: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
};

/** 要重聽的句子合成一段一段（相隔 4 秒內合在一起，一段最長 60 秒：上下文多一點，也少送幾次一樣的提示） */
export function listenSegments(lines: LineRecord[], ids: string[]): RelistenSegment[] {
  const want = new Set(ids);
  return groupLines(
    lines.map((l) => ({ start: l.start, end: l.end, text: l.source })),
    lines.flatMap((l, i) => (want.has(l.id) && l.end > l.start ? [i] : [])),
    { mergeGapSec: 4, maxSegmentSec: 60 },
  );
}

/** 送出前的估算（美元） */
export function listenEstimate(lines: LineRecord[], ids: string[], model = DEFAULT_RELISTEN_MODEL): number | null {
  const segs = listenSegments(lines, ids);
  return segs.length ? relistenCost(segmentsSeconds(segs, PAD_SEC), ids.length, { model, segments: segs.length, brief: true }) : 0;
}

/** 重聽的服務 */
export type PipelineListener = {
  provider: string;
  model: string;
  label?: string;
  /** 送出前的估算（美元） */
  estimate(lines: LineRecord[], ids: string[]): number | null;
  listen(q: ListenRequest, hooks: { signal?: AbortSignal; onProgress?: (fraction: number) => void }): Promise<ListenOutcome>;
};

/** 能直接聽聲音的模型：Gemini 3.8 Flash（便宜），或 OpenAI 的 GPT-6.3 Astra（比較準，貴） */
export const LISTEN_MODELS = { gemini: DEFAULT_RELISTEN_MODEL, openai: "gpt-6.3-astra" } as const;

/** 重聽用哪一家：指定的那家有 key 就用，沒指定就 OpenAI 優先（比較準），再來 Gemini；都沒有 key 回傳 null */
export function listenerFor(keys: { openai?: string; google?: string }, prefer?: RelistenProvider | null): RelistenProvider | null {
  return (["openai", "gemini"] as const).find((p) => (!prefer || prefer === p) && !!keys[p === "openai" ? "openai" : "google"]) ?? null;
}

/** 請模型直接聽聲音、比對各家寫法 */
export function audioListener(provider: RelistenProvider, apiKey: string, x: { model?: string; thinkingLevel?: "low" | "medium" | "high"; concurrency?: number; sleep?: (ms: number) => Promise<void> } = {}): PipelineListener {
  const model = x.model ?? LISTEN_MODELS[provider];
  return {
    provider,
    model,
    label: provider === "openai" ? "GPT-6.3 Astra" : "Gemini Flash",
    estimate: (lines, ids) => listenEstimate(lines, ids, model),
    async listen(q, hooks) {
      const segs = listenSegments(q.lines, q.ids);
      const background = [
        q.show?.trim() ? `節目：${q.show.trim()}。` : "",
        q.topic?.trim() ? `這集在講：${q.topic.trim()}。` : "",
        q.summary?.trim() ? `\n拍攝前的腳本摘要（不是實際講的話，只用來認主題和名詞）：${q.summary.trim()}` : "",
      ].join("");
      const by = (s: "second" | "third") => q.lines.map((l) => l.candidates.find((c) => c.source === s)?.text ?? "");
      const out = await relisten(
        apiKey,
        segs,
        {
          cues: q.lines.map((l) => ({ start: l.start, end: l.end, text: l.source })),
          alts: by("second"),
          thirds: by("third"),
          samples: q.pcm,
          sampleRate: q.sampleRate,
          terms: [...new Set([...q.names, ...q.terms])],
          background,
          general: q.general,
        },
        { provider, model, brief: true, timeoutMs: provider === "openai" ? 240_000 : 90_000, padSec: PAD_SEC, thinkingLevel: x.thinkingLevel ?? "low", concurrency: x.concurrency ?? 4, retries: 2, signal: hooks.signal, ...(x.sleep ? { sleep: x.sleep } : {}), onProgress: (d, t) => hooks.onProgress?.(t ? d / t : 1) },
      );
      const idOf = (i: number) => q.lines[i].id;
      return {
        results: out.results.filter((r) => r.heard && !r.unclear).map((r) => ({ id: idOf(r.cue), text: r.heard, lang: r.lang, confident: r.confident })),
        unclear: out.results.filter((r) => r.unclear).map((r) => idOf(r.cue)),
        failures: out.failures.map((f) => ({ ids: f.cues.map(idOf), message: f.message })),
        windows: segs.map((s) => ({ start: s.start, end: s.end, ids: s.cues.map(idOf) })),
        seconds: out.audioSec,
        inputTokens: out.usage.input,
        outputTokens: out.usage.output,
        costUsd: out.costUsd,
      };
    },
  };
}
