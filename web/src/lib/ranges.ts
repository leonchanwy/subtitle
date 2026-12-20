// 只跑幾段：使用者選一個或幾個時間範圍（例如 9:00–11:00、23:20–26:20），
// 只把這幾段聲音送給各家轉錄，回來的時間碼加回範圍起點，放回整集的時間軸。
import { type AudioChunk, TARGET_SAMPLE_RATE, splitToChunks } from "./audio";

/** 一個時間範圍（秒，整集時間軸） */
export type TimeRange = { start: number; end: number };

/** 「m:ss」或「h:mm:ss」，秒可以有小數；也接受只寫秒數。格式不對回傳 null */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (/^\d+(?:\.\d+)?$/.test(t)) return parseFloat(t);
  let m = t.match(/^(\d+):([0-5]\d)(?:\.(\d+))?$/);
  if (m) return +m[1] * 60 + +m[2] + (m[3] ? parseFloat(`0.${m[3]}`) : 0);
  m = t.match(/^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d+))?$/);
  if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? parseFloat(`0.${m[4]}`) : 0);
  return null;
}

/** 秒數寫成 m:ss，超過一小時寫成 h:mm:ss */
export function formatClock(sec: number): string {
  const t = Math.max(0, Math.round(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export type ParsedRanges = { ranges: TimeRange[]; errors: string[] };

/**
 * 把使用者輸入的時間範圍讀出來：一行一組，或用逗號、分號分開；開始和結束之間用「-」「–」「—」「~」或「到」。
 * duration（秒）有給的話，超出影片長度的範圍會報錯。重疊或相接的範圍會合在一起。
 */
export function parseRanges(text: string, duration?: number | null): ParsedRanges {
  const ranges: TimeRange[] = [];
  const errors: string[] = [];
  const parts = text
    .split(/[\n,，;；、]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^(.+?)\s*(?:-|–|—|~|～|到|至)\s*(.+)$/);
    if (!m) {
      errors.push(`「${part}」看不懂，請寫成「開始–結束」，例如 9:00–11:00。`);
      continue;
    }
    const start = parseClock(m[1]);
    const end = parseClock(m[2]);
    if (start == null || end == null) {
      errors.push(`「${part}」的時間格式不對，請用 m:ss 或 h:mm:ss，例如 9:00 或 1:02:30。`);
      continue;
    }
    if (end <= start) {
      errors.push(`「${part}」的結束時間要比開始晚。`);
      continue;
    }
    if (duration != null && start >= duration) {
      errors.push(`「${part}」超過影片長度（${formatClock(duration)}）。`);
      continue;
    }
    ranges.push({ start, end: duration != null ? Math.min(end, duration) : end });
  }
  return { ranges: mergeRanges(ranges), errors };
}

/** 依開始時間排好，重疊或相接的合成一段 */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out: TimeRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** 這些範圍加起來幾秒 */
export function rangesSeconds(ranges: TimeRange[]): number {
  return mergeRanges(ranges).reduce((s, r) => s + (r.end - r.start), 0);
}

/** 切出來的一段聲音：samples 是這段的取樣，start 是它在整集裡的開始時間（秒） */
export type RangePiece = { start: number; end: number; samples: Float32Array };

/** 把整集的聲音切成這幾個範圍（碰到開頭或結尾會縮短；不複製取樣） */
export function cutRanges(samples: Float32Array, ranges: TimeRange[], sampleRate = TARGET_SAMPLE_RATE): RangePiece[] {
  const total = samples.length;
  const out: RangePiece[] = [];
  for (const r of mergeRanges(ranges)) {
    const a = Math.max(0, Math.min(total, Math.round(r.start * sampleRate)));
    const b = Math.max(a, Math.min(total, Math.round(r.end * sampleRate)));
    if (b > a) out.push({ start: a / sampleRate, end: b / sampleRate, samples: samples.subarray(a, b) });
  }
  return out;
}

/** 每個範圍再照服務的上限切段，offsetSec 用整集的時間，轉錄完直接放回整集時間軸 */
export function rangeChunks(samples: Float32Array, ranges: TimeRange[], chunkSec: number, sampleRate = TARGET_SAMPLE_RATE): AudioChunk[] {
  return cutRanges(samples, ranges, sampleRate).flatMap((p) => splitToChunks(p.samples, chunkSec, sampleRate).map((c) => ({ ...c, offsetSec: c.offsetSec + p.start })));
}

/** 時間點在不在這些範圍裡（容許 tolerance 秒的誤差） */
export function inRanges(t: number, ranges: TimeRange[] | null | undefined, tolerance = 0.05): boolean {
  if (!ranges?.length) return true;
  return ranges.some((r) => t >= r.start - tolerance && t <= r.end + tolerance);
}
