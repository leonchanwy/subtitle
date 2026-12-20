// 成本估算：價格是 2026-12-20 從各家官方定價頁查的，只是估算，實際以各家帳單為準。
import type { ProviderId } from "./transcribe";

export const PRICES_CHECKED = "2026-12-20";

/** 每小時音訊的轉錄價格（美元）。null = 官方頁面沒查到 */
const STT_PER_HOUR: Record<string, number | null> = {
  "elevenlabs:scribe_v3": 0.2,
  "elevenlabs:scribe_v2": 0.2,
  "groq:whisper-large-v3": 0.111,
  "groq:whisper-large-v3-turbo": 0.04,
  "xai:grok-voice-transcribe-2.0": 0.1,
  "azure:MAI-Transcribe-2.5": 0.1,
  "azure:MAI-Transcribe-2": 0.1,
  "openai:whisper-1": 0.36,
  "gemini:gemini-transcribe-1": null,
};

export const PRICE_NOTES: Partial<Record<ProviderId, string>> = {
  gemini: "Gemini Transcribe 1 的價格我還沒在 Google 官方頁確認，沒算進去；AI Studio 有免費額度。",
  azure: "Microsoft 的 US$0.10／小時是限時價格。",
  groq: "Groq 每次請求最少算 10 秒。",
};

/** Claude Opus 5.5：每百萬 token 的價格 */
const OPUS_IN = 4;
const OPUS_OUT = 20;

export function sttCost(provider: ProviderId, model: string, minutes: number): number | null {
  const p = STT_PER_HOUR[`${provider}:${model}`];
  return p == null ? null : (p * minutes) / 60;
}

/**
 * Claude Opus 校對的估算：
 * 中文說話大約每秒 4 個字，每句平均 6 個字；每 1,100 字一段。
 * 送出：提示詞和專有名詞表、編號加字幕（有第二家就多一份參考）。
 * 回傳：只有要改的句子，大約兩成，加上 AI 思考的 token。
 */
export function opusCost(minutes: number, withAlt: boolean): number {
  const chars = minutes * 60 * 4;
  const lines = chars / 6;
  const chunks = Math.max(1, Math.ceil(chars / 1100));
  const tokensPerChar = 1.3;
  const input = chunks * 1400 + chars * tokensPerChar * (withAlt ? 2 : 1) + lines * 3;
  const output = lines * 0.2 * 45 + chunks * 2000;
  return (input * OPUS_IN + output * OPUS_OUT) / 1e6;
}

/** 改成只回傳修改之前（整份重寫）的估算，報告比較用 */
export function opusCostFullRewrite(minutes: number, withAlt: boolean): number {
  const chars = minutes * 60 * 4;
  const chunks = Math.max(1, Math.ceil(chars / 450));
  const perChunkChars = chars / chunks;
  const input = chunks * (1100 + perChunkChars * 1.3 * (withAlt ? 2 : 1));
  const output = chunks * (perChunkChars * 1.3 * 2.2 + 2500);
  return (input * OPUS_IN + output * OPUS_OUT) / 1e6;
}

export function formatUsd(n: number): string {
  if (n < 0.01) return "不到 US$0.01";
  return `US$${n.toFixed(2)}`;
}

export type CostLine = { total: number; parts: { label: string; usd: number | null }[]; unknown: string[] };

export function estimate(o: { minutes: number; main: { id: ProviderId; model: string; label: string }; second?: { id: ProviderId; model: string; label: string } | null; opus: boolean }): CostLine {
  const parts: CostLine["parts"] = [];
  const unknown: string[] = [];
  const add = (label: string, usd: number | null) => {
    parts.push({ label, usd });
    if (usd == null) unknown.push(label);
  };
  add(o.main.label, sttCost(o.main.id, o.main.model, o.minutes));
  if (o.second) add(o.second.label, sttCost(o.second.id, o.second.model, o.minutes));
  if (o.opus) add("Claude Opus", opusCost(o.minutes, !!o.second));
  return { total: parts.reduce((s, p) => s + (p.usd ?? 0), 0), parts, unknown };
}
