// 第三家：OpenAI GPT Transcribe 只重聽前兩家（主稿和對照）有分歧的片段。
//
// 為什麼只聽片段：GPT Transcribe 沒有逐字時間碼、也不分說話者（官方文件只有 whisper-1 有 timestamp_granularities），
// 不能當字幕主稿；但它可以收一段自由文字背景（prompt）和關鍵詞（keywords），適合拿來仲裁一小段。
// 每段只送 5–12 秒左右的聲音（含前後上下文），帶這段的主題、來賓名和相關名詞的摘要，不送整份腳本，
// 也不送前兩家寫的字，免得它照抄。官方提醒關鍵詞可能讓模型寫出沒人講過的字，所以只放人名和名詞。
// 查證的網址寫在 web/docs/providers.md。
import { TARGET_SAMPLE_RATE } from "./audio";
import { sttCost } from "./cost";
import { cutSegment } from "./relisten";
import { TranscribeError, errorFromResponse, networkErrorMessage, stripSoundTags } from "./transcribe";
import type { TimeRange } from "./ranges";

export const GPT_TRANSCRIBE_MODEL = "gpt-transcribe";
const ENDPOINT = "https://api.openai.com/v1/audio/transcriptions";
const LABEL = "OpenAI GPT Transcribe";

/** 一段要重聽的聲音（start、end 是整集裡的秒數，已含前後上下文） */
export type Clip = { start: number; end: number; wav: Blob; /** 這段的補充說明，例如「在講借錢」 */ note?: string };

export type ClipContext = {
  /** 不是特定節目：不說這是馬來西亞節目，也不指定語言和繁簡 */
  general?: boolean;
  /** 節目名 */
  show?: string;
  /** 這集在講什麼（一句話） */
  topic?: string;
  /** 這集人名 */
  names?: string[];
  /** 相關名詞（名詞表裡和這集有關的） */
  terms?: string[];
  /** 腳本濃縮後的摘要（不要放整份腳本） */
  summary?: string;
  /** 可能講的語言（ISO-639-1），預設華語、馬來文、英文 */
  languages?: string[];
  model?: string;
};

export type ClipOptions = {
  /** 同時送幾段，預設 2 */
  concurrency?: number;
  /** 額度不足、伺服器暫時出錯或連不上時重試幾次，預設 1 */
  retries?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** 測試用 */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export type ClipResult = {
  /** clips 裡的位置 */
  index: number;
  start: number;
  end: number;
  /** 這整段聽到的文字（沒有逐字時間碼） */
  text: string;
  /** 服務偵測到的語言代碼 */
  languages: string[];
};

export type ClipErrorKind = "auth" | "quota" | "too_large" | "format" | "network" | "server" | "other";
export type ClipFailure = { index: number; start: number; end: number; kind: ClipErrorKind; message: string };

export type ClipsOutcome = {
  results: ClipResult[];
  failures: ClipFailure[];
  /** 實際送出的聲音秒數 */
  seconds: number;
  /** 依送出的秒數和官方每分鐘價格算的費用；價格沒查到時是 null */
  costUsd: number | null;
};

/** 官方：單檔最大 25MB（16kHz WAV 約 13 分鐘，片段遠低於這個上限） */
export const MAX_CLIP_BYTES = 25 * 1024 * 1024;
/** 提示詞的上限官方沒寫數字（只說太長會被拒絕），這裡保守抓 600 字 */
export const MAX_PROMPT_CHARS = 600;
/** 關鍵詞的數量上限官方沒寫，這裡保守抓 50 個，人名排最前面 */
export const MAX_KEYWORDS = 50;

const DEFAULT_BACKGROUND = "馬來西亞的華語節目，華語為主，常夾雜馬來文和英文。";

/** 關鍵詞：官方規定一個一行，不能有 < > 和換行；去掉重複，人名在前 */
export function clipKeywords(ctx: Pick<ClipContext, "names" | "terms">): string[] {
  const out: string[] = [];
  for (const raw of [...(ctx.names ?? []), ...(ctx.terms ?? [])]) {
    const t = raw.replace(/[<>\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 50);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_KEYWORDS);
}

/** 給 GPT Transcribe 的背景：只有摘要，不放整份腳本 */
export function clipPrompt(ctx: ClipContext, clip?: Pick<Clip, "note">): string {
  const parts = [
    ctx.general ? "" : DEFAULT_BACKGROUND,
    ctx.show?.trim() ? `節目：${ctx.show.trim()}。` : "",
    ctx.topic?.trim() ? `這集在講：${ctx.topic.trim()}。` : "",
    clip?.note?.trim() ? `這段在講：${clip.note.trim()}。` : "",
    ctx.names?.length ? `來賓和主持人：${ctx.names.slice(0, 12).join("、")}。` : "",
    ctx.summary?.trim() ? `內容摘要：${ctx.summary.trim()}` : "",
    ctx.general ? "請照實際講的話逐字寫，講什麼語言就寫什麼語言，不要翻譯，不要補沒講的字。" : "請照實際講的話逐字寫，華語用繁體中文，馬來文和英文照原文，不要翻譯，不要補沒講的字。",
  ].filter(Boolean);
  let text = parts.join("");
  if ([...text].length > MAX_PROMPT_CHARS) {
    // 太長時先縮短摘要，最後一句規則一定保留
    const rule = parts[parts.length - 1];
    text = [...parts.slice(0, -1).join("")].slice(0, MAX_PROMPT_CHARS - [...rule].length - 1).join("") + "…" + rule;
  }
  return text;
}

/** 組出一段的請求內容（multipart，欄位名稱照官方 curl 範例：keywords[]、languages[]） */
export function clipForm(clip: Clip, ctx: ClipContext): FormData {
  const form = new FormData();
  form.append("model", ctx.model ?? GPT_TRANSCRIBE_MODEL);
  form.append("file", clip.wav, "clip.wav");
  form.append("response_format", "json");
  form.append("prompt", clipPrompt(ctx, clip));
  for (const k of clipKeywords(ctx)) form.append("keywords[]", k);
  for (const l of ctx.languages?.length ? ctx.languages : ["zh", "ms", "en"]) form.append("languages[]", l);
  return form;
}

function kindOf(e: TranscribeError): ClipErrorKind {
  if (e.status === 401 || e.status === 403) return "auth";
  if (e.status === 429) return "quota";
  if (e.status === 413) return "too_large";
  if (e.status >= 500) return "server";
  if (e.status === 0) return "network";
  if (e.status === 400 || e.status === 422) return "format";
  return "other";
}

/**
 * 把分歧的時間窗切成要送的片段：每段前後各多留 padSec 秒上下文，整段至少 minSec 秒（太短就往兩邊補），
 * 超過 maxSec 的窗切成幾段。碰到影片開頭或結尾會縮短。
 */
export function buildClips(
  samples: Float32Array,
  windows: (TimeRange & { note?: string })[],
  o: { padSec?: number; minSec?: number; maxSec?: number; sampleRate?: number } = {},
): Clip[] {
  const pad = o.padSec ?? 1.5;
  const minSec = o.minSec ?? 5;
  const maxSec = Math.max(minSec, o.maxSec ?? 12);
  const rate = o.sampleRate ?? TARGET_SAMPLE_RATE;
  const core = Math.max(1, maxSec - 2 * pad);
  const out: Clip[] = [];
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const len = Math.max(0, w.end - w.start);
    const n = Math.max(1, Math.ceil(len / core));
    for (let k = 0; k < n; k++) {
      const s = w.start + (len * k) / n;
      const e = w.start + (len * (k + 1)) / n;
      const extra = Math.max(pad, (minSec - (e - s)) / 2);
      const c = cutSegment(samples, s, e, extra, rate);
      out.push({ start: c.start, end: c.end, wav: c.wav, ...(w.note ? { note: w.note } : {}) });
    }
  }
  return out;
}

/** 估算第三家的費用：整集分鐘數 × 有分歧的比例（含上下文）。預設比例 15% 只是假設。 */
export const DEFAULT_DIVERGE_SHARE = 0.15;
export function thirdListenCost(minutes: number, share = DEFAULT_DIVERGE_SHARE, model = GPT_TRANSCRIBE_MODEL): number | null {
  return sttCost("openai", model, minutes * share);
}

/**
 * 小併發地把每段送給 GPT Transcribe，回傳每段聽到的文字。
 * 一段失敗不影響其他段；key 無效時剩下的段不再送（每段都會一樣失敗）。按停止時直接丟出 AbortError。
 */
export async function transcribeClips(apiKey: string, clips: Clip[], ctx: ClipContext = {}, opts: ClipOptions = {}): Promise<ClipsOutcome> {
  const f = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = opts.retries ?? 1;
  const model = ctx.model ?? GPT_TRANSCRIBE_MODEL;
  const results: ClipResult[] = [];
  const failures: ClipFailure[] = [];
  let seconds = 0;
  let stopAll: ClipFailure | null = null;
  let next = 0;
  let done = 0;
  opts.onProgress?.(0, clips.length);

  async function runOne(i: number) {
    const clip = clips[i];
    const fail = (kind: ClipErrorKind, message: string) => failures.push({ index: i, start: clip.start, end: clip.end, kind, message });
    if (stopAll) return fail(stopAll.kind, stopAll.message);
    if (clip.wav.size > MAX_CLIP_BYTES) return fail("too_large", "這段聲音超過 OpenAI 單檔 25MB 的上限，請把片段切短一點。");
    for (let attempt = 0; ; attempt++) {
      let err: TranscribeError;
      try {
        const res = await f(ENDPOINT, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: clipForm(clip, { ...ctx, model }), signal: opts.signal });
        if (res.ok) {
          const j = (await res.json()) as { text?: unknown; languages?: { code?: unknown }[]; usage?: { type?: string; seconds?: number } };
          const text = stripSoundTags(typeof j.text === "string" ? j.text : "");
          const used = j.usage?.type === "duration" && typeof j.usage.seconds === "number" ? j.usage.seconds : clip.end - clip.start;
          seconds += used;
          results.push({ index: i, start: clip.start, end: clip.end, text, languages: (j.languages ?? []).map((l) => String(l?.code ?? "")).filter(Boolean) });
          return;
        }
        err = await errorFromResponse(res, LABEL);
      } catch (e) {
        if (opts.signal?.aborted || (e as { name?: string })?.name === "AbortError") throw e;
        err = new TranscribeError(networkErrorMessage(LABEL), 0, false);
      }
      const kind = kindOf(err);
      if (kind === "auth") {
        const message = `OpenAI 拒絕了這個 API key（${err.status}），請檢查 key 是否正確。第三家這次沒有重聽，這些片段由其他家決定。`;
        stopAll = { index: i, start: clip.start, end: clip.end, kind, message };
        return fail(kind, message);
      }
      const temporary = kind === "quota" || kind === "server" || kind === "network";
      if (temporary && attempt < retries && !opts.signal?.aborted) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      const message =
        kind === "quota"
          ? "OpenAI 回覆請求太多或額度不足，這段沒有重聽。"
          : kind === "server"
            ? "OpenAI 伺服器暫時出錯，重試後還是失敗，這段沒有重聽。"
            : kind === "network"
              ? networkErrorMessage(LABEL)
              : kind === "format"
                ? `OpenAI 不收這段的請求內容（可能是關鍵詞或提示詞的格式），這段沒有重聽。${err.message.split("\n").slice(-1)[0]}`
                : err.message;
      return fail(kind, message);
    }
  }

  async function worker() {
    while (next < clips.length) {
      const k = next++;
      await runOne(k);
      opts.onProgress?.(++done, clips.length);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 2, clips.length)) }, worker));
  results.sort((a, b) => a.index - b.index);
  failures.sort((a, b) => a.index - b.index);
  return { results, failures, seconds, costUsd: sttCost("openai", model, seconds / 60) };
}
