// 從長片挑短片：AI 看整集字幕，列出適合單獨剪成短片的片段、標題和理由。只給建議，剪輯自己決定；不碰畫面。
// 2026-12-22 拿 10 集長片考過：剪輯實際剪的 75 支短片，AI 建議的（只佔片長 26%）找得到 65–71%；一樣多、一樣長的片段亂選是 36%。
import { llmCost } from "../cost";
import type { ApiProvider } from "../llm";
import { formatClock } from "../ranges";
import { type AskFn, askWithRetry, defaultAsk } from "./translate";

export type Highlight = { start: number; end: number; title: string; why: string };
type Cue = { start: number; end: number; text: string };

/** 便宜十倍的 Luna 找得一樣準，但要等四倍久；一集才兩分美金，用快的 */
export const HIGHLIGHTS_MODEL: Record<"openai" | "google", string> = { openai: "gpt-6.2-sol", google: "gemini-3.8-flash" };
/** 幾分鐘挑一段；剪輯平均兩分半鐘剪一支 */
const MINUTES_PER = 2.5;
/** 太短、太長的不要（秒）：剪輯剪的成品大多 20–60 秒，挑的範圍會寬一點 */
const MIN_SEC = 8;
const MAX_SEC = 180;
/** 影片短於這麼久就不用挑（秒） */
export const HIGHLIGHTS_FROM = 240;

export const highlightCount = (seconds: number): number => Math.min(24, Math.max(4, Math.round(seconds / 60 / MINUTES_PER)));

export function highlightsPrompt(n: number, ccy: boolean): string {
  return `你是${ccy ? "馬來西亞種族題材節目" : "影片"}的短片企劃。下面是一集長片剪好的字幕，每行前面是編號，每隔幾行有時間。
找出最適合單獨剪成直式短片（Reels、Shorts、TikTok）的片段，照吸引力排名，給 ${n} 段。

什麼樣的片段會紅：
- 一開口就有事發生或有懸念的個人故事（「有一次我…」「我女朋友…」），講到結果為止。
- 有衝突、尷尬、被誤會、意外、好笑的反應；${ccy ? "不同種族、家庭、男女的想法不一樣" : "兩種想法不一樣"}。
- 觀眾會想留言說「我也是」或「才不是」的問題和觀點。
- 一般人不知道的事實或內幕，用一兩句就講得清楚。
不要選：業配、贊助、主持人介紹流程、自我介紹、結尾道謝、要看前面才懂的。

怎麼切：
- 每段 20 到 75 秒。從最抓人的那一句開始（問題、故事的第一句、最驚訝的反應），前面的鋪陳不要；講到笑點、結論或反應就停。
- 沒看過整集也聽得懂。兩段不要重疊。

輸出 JSON：{"clips":[{"from":開始編號,"to":結束編號,"title":"短片標題，繁體中文 8 到 18 個字，像會讓人點進去的標題，但不能寫內容沒有的事","why":"為什麼會紅，12 個字以內"}]}`;
}

const SCHEMA = {
  type: "json_schema",
  json_schema: {
    name: "highlights",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["clips"],
      properties: {
        clips: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["from", "to", "title", "why"],
            properties: { from: { type: "integer" }, to: { type: "integer" }, title: { type: "string" }, why: { type: "string" } },
          },
        },
      },
    },
  },
};

export const highlightsInput = (cues: Cue[]): string => cues.map((c, i) => `${i}|${i % 5 === 0 ? `${formatClock(c.start)}|` : ""}${c.text.replace(/\s*\n\s*/g, " ")}`).join("\n");

/** 模型回的片段：編號要對得上、長度合理、和排在前面的不重疊；看不懂的丟掉 */
export function parseHighlights(text: string, cues: Cue[]): Highlight[] {
  let rows: unknown;
  try {
    rows = (JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { clips?: unknown }).clips;
  } catch {
    return [];
  }
  const out: Highlight[] = [];
  for (const r of Array.isArray(rows) ? (rows as (Record<string, unknown> | null)[]) : []) {
    const [a, b] = [r?.from, r?.to].map((v) => (typeof v === "number" || (typeof v === "string" && v.trim()) ? cues[Number(v)] : undefined));
    const title = typeof r?.title === "string" ? r.title.replace(/\s+/g, " ").trim() : "";
    if (!a || !b || !title) continue;
    const [start, end] = [a.start, b.end];
    if (end - start < MIN_SEC || end - start > MAX_SEC) continue;
    if (out.some((x) => Math.min(x.end, end) - Math.max(x.start, start) > 0.3 * Math.min(x.end - x.start, end - start))) continue;
    out.push({ start, end, title, why: typeof r?.why === "string" ? r.why.trim() : "" });
  }
  return out;
}

export async function findHighlights(all: Cue[], o: { ask: AskFn; ccy?: boolean; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> }): Promise<Highlight[]> {
  const cues = all.filter((c) => c.text.trim());
  if (!cues.length) return [];
  const n = highlightCount(cues[cues.length - 1].end - cues[0].start);
  const res = await askWithRetry(o.ask, { system: highlightsPrompt(n, !!o.ccy), user: highlightsInput(cues), schema: SCHEMA, kind: "translate" }, o).catch((e: unknown) => {
    // 回的不是 JSON：和沒挑到一樣，請人再按一次；沒額度、網路斷了照原本的說明
    if (/JSON/.test((e as Error)?.message ?? "")) return { text: "" };
    throw e;
  });
  const found = parseHighlights(res.text, cues);
  if (!found.length) throw new Error("AI 沒有回傳看得懂的片段，請再按一次。");
  return found;
}

/** 有哪把 key 就用哪家（OpenAI 優先）；都沒有回傳 null */
export function highlighterFor(keys: { openai?: string; google?: string }): { model: string; ask: (signal?: AbortSignal) => AskFn; estimate: (cues: Cue[]) => number } | null {
  const by = keys.openai ? "openai" : keys.google ? "google" : null;
  if (!by) return null;
  const model = HIGHLIGHTS_MODEL[by];
  const provider: ApiProvider = by === "openai" ? "OpenAI" : "Gemini";
  return {
    model,
    ask: (signal) => defaultAsk({ apiKey: keys[by]!, provider, model, reasoningEffort: by === "openai" ? "low" : undefined, signal }),
    estimate: (cues) => llmCost(model, 700 + cues.length * 9, 300 + highlightCount(cues.length ? cues[cues.length - 1].end - cues[0].start : 0) * 60) ?? 0,
  };
}

/** 0.001：79.9999 這種算出來的整秒不要變成 79 */
const wholeSec = (sec: number) => Math.max(0, Math.floor(sec + 0.001));
/**
 * 只拿這一段的句子，時間從 0 開始（從 timecode 給的整秒算起，照清單的時間剪就對得上）。一句有一半以上在裡面就算，超出去的剪齊：
 * 挑完之後字幕還會動（自動貼齊鏡頭、合併、重寫），差零點幾秒不能就少了頭一句。
 */
export const linesIn = <T extends { start: number; end: number }>(lines: T[], h: Pick<Highlight, "start" | "end">): T[] =>
  lines
    .filter((l) => (Math.min(l.end, h.end) - Math.max(l.start, h.start)) * 2 >= l.end - l.start && l.end > l.start)
    .map((l) => ({ ...l, start: Math.max(0, l.start - wholeSec(h.start)), end: Math.min(l.end, h.end) - wholeSec(h.start) }));

/**
 * Premiere 的時間碼（時:分:秒:格）：點時間軸左上角的時間、貼上，就會跳到那裡。往前取整秒，不會切掉第一個字。
 * CCY 長片是 50 fps，和實際秒數一樣；23.976、29.97 fps 每 20 分鐘差一秒多，找得到那一段就好。
 */
export const timecode = (sec: number): string => {
  const t = wholeSec(sec);
  return `${[t / 3600, (t / 60) % 60, t % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":")}:00`;
};

/** 貼給剪輯的清單：照時間排，時間可以直接貼進 Premiere */
export const highlightsText = (hs: Highlight[]): string =>
  [...hs].sort((a, b) => a.start - b.start).map((h) => `${timecode(h.start)} – ${timecode(Math.ceil(h.end))}（${Math.round(h.end - h.start)} 秒）${h.title}${h.why ? `｜${h.why}` : ""}`).join("\n");
