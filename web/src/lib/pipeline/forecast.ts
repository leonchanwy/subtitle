// 猜哪支短片會紅：讓較強的模型只看標題打分數。另外找頻道以前類似的短片，只給人看，不影響分數。
// 2026-12-22 拿西西歪 671 支考過（順序相關，0 是亂猜）：強模型只看標題 0.29；附以前類似的片和成績 0.29，一樣；
// 附憑經驗寫的「什麼會紅」清單反而變差 0.24；便宜一級的模型 0.22。隨便兩支比，猜對大約六成，只能當參考。
import type { AskFn } from "./translate";
import { askWithRetry } from "./translate";

/** score：贏過同期幾成的片（0–100，50 是平常） */
export type PastShort = { title: string; date: string; score: number; url?: string };
export type PastShorts = { name: string; until: string; list: PastShort[]; /** 每支 dims 個 int8，照 list 的順序 */ vectors: Int8Array; dims: number; model: string };
export type Like = Pick<PastShort, "title" | "score" | "url">;
export type Guess = { score: number; like: Like[] };
export type Embed = (texts: string[]) => Promise<number[][]>;

export const FORECAST_MODEL = "gpt-6.3-astra";
const NEAR = 3;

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

export const FORECAST_PROMPT = `你要猜馬來西亞種族題材頻道（西西歪 CCY）的短片哪些會紅。

下面每行是「編號|標題」。給每一支 0 到 100 分（50 是平常水準，分數要拉開），照內容猜觀看數比同期高還是低。輸出 JSON：{"scores":[{"id":編號,"score":分數}]}`;

type Opts = { ask: AskFn; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> };
/** 照順序回傳猜測；模型漏掉的是 null */
export async function forecast(titles: string[], o: Opts): Promise<(number | null)[]> {
  if (!titles.length) return [];
  const res = await askWithRetry(o.ask, { system: FORECAST_PROMPT, user: titles.map((t, i) => `${i}|${one(t)}`).join("\n"), schema: SCHEMA, kind: "translate" }, o);
  const rows = (JSON.parse(res.text.slice(res.text.indexOf("{"), res.text.lastIndexOf("}") + 1)) as { scores?: { id?: unknown; score?: unknown }[] }).scores ?? [];
  const by = new Map(rows.map((r) => [Number(r?.id), Number(r?.score)]));
  return titles.map((_, i) => {
    const s = by.get(i);
    return s === undefined || !Number.isFinite(s) ? null : Math.min(100, Math.max(0, Math.round(s)));
  });
}

/** 每一支以前類似的短片 */
export async function similar(clips: { title: string; text: string }[], past: PastShorts, embed: Embed): Promise<Like[][]> {
  const vs = await embed(clips.map((c) => `${one(c.title)}\n${one(c.text).slice(0, 1500)}`));
  return vs.map((v) => nearest(v, past).map(({ title, score, url }) => ({ title, score, ...(url ? { url } : {}) })));
}
