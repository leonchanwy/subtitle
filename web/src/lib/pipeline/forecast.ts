// 猜哪支短片會紅：先找頻道以前最像的幾支、各自成績怎樣，再讓模型看著猜。
// 研究紀錄（方法、每次實驗的分數）在 Leon 的文件「短片會不會紅」。2026-12-22 拿 671 支考過：
// 看過最像的八支 0.29，沒看過 0.18（順序相關，0 是亂猜）；兩支猜哪支比較紅，猜對 64%。只能當參考。
import type { AskFn } from "./translate";
import { askWithRetry } from "./translate";

/** score：贏過同期幾成的片（0–100，50 是平常） */
export type PastShort = { title: string; date: string; score: number; url?: string };
export type PastShorts = { name: string; until: string; list: PastShort[]; /** 每支 dims 個 int8，照 list 的順序 */ vectors: Int8Array; dims: number; model: string };
export type Like = Pick<PastShort, "title" | "score" | "url">;
export type Guess = { score: number; like: Like[] };
export type Embed = (texts: string[]) => Promise<number[][]>;

/** 便宜的模型看了也學不會（0.15） */
export const FORECAST_MODEL = "gpt-6.3-astra";
const NEAR = 8;
const TEXT = 900;

/** 最像的幾支 */
export function nearest(v: number[], past: PastShorts, n = NEAR): PastShort[] {
  const { vectors, dims } = past;
  const top: [number, number][] = [];
  for (let i = 0; i < past.list.length; i++) {
    let dot = 0;
    let len = 0;
    for (let d = 0, k = i * dims; d < dims; d++, k++) {
      dot += v[d] * vectors[k];
      len += vectors[k] * vectors[k];
    }
    const s = len ? dot / Math.sqrt(len) : -1;
    if (top.length < n || s > top[top.length - 1][0]) {
      top.push([s, i]);
      top.sort((a, b) => b[0] - a[0]);
      if (top.length > n) top.pop();
    }
  }
  return top.map(([, i]) => past.list[i]);
}

const SCHEMA = {
  type: "json_schema",
  json_schema: {
    name: "forecast",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["scores"],
      properties: { scores: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "score"], properties: { id: { type: "integer" }, score: { type: "integer" } } } } },
    },
  },
};
const one = (s: string) => s.replace(/\s+/g, " ").trim();

export const forecastPrompt = (name: string) =>
  `你要猜「${name}」這個頻道的短片哪些會紅。

下面是同一集剪出來的幾支短片，每支是「【編號】標題｜片裡講的話」，後面是這個頻道以前最像的短片標題和成績（0–100，贏過同期幾成的片；50 是平常）。成績只當參考，內容不一樣的不要硬套。
給每一支 0 到 100 分（50 是這個頻道的平常水準，分數要拉開）。輸出 JSON：{"scores":[{"id":編號,"score":分數}]}`;

/** clips 照順序回傳猜測；模型漏掉的是 null */
export async function forecast(clips: { title: string; text: string }[], past: PastShorts, o: { embed: Embed; ask: AskFn; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> }): Promise<(Guess | null)[]> {
  if (!clips.length || !past.list.length) return clips.map(() => null);
  const vs = await o.embed(clips.map((c) => `${one(c.title)}\n${one(c.text).slice(0, 1500)}`));
  const like = vs.map((v) => nearest(v, past));
  const user = clips.map((c, i) => `【${i}】${one(c.title)}｜${one(c.text).slice(0, TEXT)}\n${like[i].map((p) => `    ${Math.round(p.score)}｜${one(p.title)}`).join("\n")}`).join("\n\n");
  const res = await askWithRetry(o.ask, { system: forecastPrompt(past.name), user, schema: SCHEMA, kind: "translate" }, o);
  const rows = (JSON.parse(res.text.slice(res.text.indexOf("{"), res.text.lastIndexOf("}") + 1)) as { scores?: { id?: unknown; score?: unknown }[] }).scores ?? [];
  const by = new Map(rows.map((r) => [Number(r?.id), Number(r?.score)]));
  return clips.map((_, i) => {
    const s = by.get(i);
    return s === undefined || !Number.isFinite(s) ? null : { score: Math.min(100, Math.max(0, Math.round(s))), like: like[i].slice(0, 3).map(({ title, score, url }) => ({ title, score, ...(url ? { url } : {}) })) };
  });
}
