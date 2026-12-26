// SubtitlePreview 共用的型別、純函式與外觀設定存取
import type { ProofCue } from "../lib/proofread";
import type { ReviewedCue } from "../lib/review";
import type { Action } from "../lib/shortcuts";
import { splitPlace, splitSpoken } from "../lib/splitTime";
import type { Word } from "../lib/transcribe";

export type LookId = "outline" | "box" | "yellow";
export type PreviewLook = { size: number; position: number; look: LookId; safeArea: boolean };

export const LOOKS: { value: LookId; label: string }[] = [
  { value: "outline", label: "白字黑邊" },
  { value: "box", label: "白字黑底" },
  { value: "yellow", label: "黃字黑邊" },
];

export function defaultLook(kind: "long" | "short"): PreviewLook {
  return kind === "short" ? { size: 5.5, position: 30, look: "outline", safeArea: true } : { size: 5.5, position: 10, look: "outline", safeArea: false };
}

const LOOK_KEY = "atsub.previewLook";
export function loadLook(kind: "long" | "short"): PreviewLook {
  try {
    const v = JSON.parse(localStorage.getItem(`${LOOK_KEY}.${kind}`) ?? "null");
    if (v && typeof v.size === "number" && typeof v.position === "number") return { ...defaultLook(kind), ...v };
  } catch {
    /* ignore */
  }
  return defaultLook(kind);
}
export function saveLook(kind: "long" | "short", l: PreviewLook) {
  try {
    localStorage.setItem(`${LOOK_KEY}.${kind}`, JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

export const FPS = 30;
export const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, "0")}:${r.toFixed(1).padStart(4, "0")}`;
};

export const isVideoFile = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);

export function findCue(cues: { start: number; end: number }[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= t) lo = mid + 1;
    else if (cues[mid].start > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}

/** 在某個時間點把一句切成兩句：那時候講到哪個字就從哪裡分；沒有每個字的時間就照時間比例 */
export function splitCueAt(c: ReviewedCue, t: number, words: Word[] = []): [ReviewedCue, ReviewedCue] | null {
  if (t <= c.start + 0.05 || t >= c.end - 0.05) return null;
  const chars = [...c.text];
  const at = splitPlace(c, t, words) ?? Math.round(chars.length * ((t - c.start) / (c.end - c.start)));
  const r = splitSpoken(c, Math.min(chars.length - 1, Math.max(1, at)));
  if (!r) return null;
  const mid = Math.round(t * 1000) / 1000;
  return [
    { ...r[0], end: mid },
    { ...r[1], start: mid },
  ];
}

export const CUT_KEY = "atsub.cutAlign";
export type CutOpt = { window: number; maxMove: number };
export function loadCutOpt(): CutOpt {
  try {
    const v = JSON.parse(localStorage.getItem(CUT_KEY) ?? "null") as Partial<CutOpt> | null;
    if (v && typeof v.window === "number" && typeof v.maxMove === "number") return { window: v.window, maxMove: v.maxMove };
  } catch {
    // 用預設值
  }
  return { window: 3, maxMove: 0.5 };
}

/** 播放；瀏覽器擋自動播放或不支援時不出錯 */
export function playMedia(el: HTMLMediaElement) {
  try {
    const p = el.play() as Promise<void> | undefined;
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {
    // 播不了就算了
  }
}

export const speedLabel = (v: number) => `${v}×`;
/** 看一遍時還能用的清單快捷鍵 */
export const WATCH_ACTIONS: ReadonlySet<Action> = new Set<Action>(["undo", "redo", "speedUp", "speedDown"]);

/** 清單看哪些句子：要你確認的、信心中等的、全部 */
export type View = "check" | "medium" | "all";
/** 正在改哪一行：sub 是雙語字幕的第二行 */
export type Row = "text" | "sub";
/** 游標在第幾個字 */
export const caretAt = (el: HTMLInputElement) => [...el.value.slice(0, el.selectionStart ?? 0)].length;

/** 自動對齊鏡頭的結果（一行說明；applied 時可以復原） */
export type AutoAlignState = { phase: "waiting" | "applied" | "note"; text: string; before?: ProofCue[]; after?: ProofCue[]; n?: number } | null;
