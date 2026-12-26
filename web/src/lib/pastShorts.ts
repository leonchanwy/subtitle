// 「頻道成績」：以前短片的標題和成績，列出類似的給人參考。只存在這個瀏覽器，不進 repo、不上傳到我們的伺服器。
import { useEffect, useSyncExternalStore } from "react";
import { FORECAST_MODEL, type Embed, type PastShorts } from "./pipeline/forecast";
import { llmCost } from "./cost";
import { openaiClient } from "./llm";
import { kvDelete, kvGet, kvSet } from "./store";

const KEY = "past-shorts";
let now: PastShorts | null = null;
let loaded = false;
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((f) => f());

/** 只收 http/https 網址，避免檔案裡混進 javascript: 等不安全連結 */
export function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const bytes = (b64: string) => new Int8Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);

/** 讀成績檔；不對就丟出看得懂的原因 */
export function parsePastShorts(text: string): PastShorts {
  const bad = new Error("這個檔案不是頻道成績檔。");
  const broken = new Error("頻道成績檔不完整，請重新下載一次。");
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(text);
  } catch {
    throw bad;
  }
  if (!v || typeof v !== "object" || v.format !== "atsub-past-shorts" || !Array.isArray(v.rows) || typeof v.vectors !== "string" || typeof v.dims !== "number") throw bad;
  if (!Number.isInteger(v.dims) || v.dims <= 0 || v.dims > 16384) throw broken;
  const list = v.rows.map((row) => {
    if (!Array.isArray(row)) throw bad;
    const [title, date, score, url] = row;
    const safeUrl = safeHttpUrl(url);
    return { title: String(title ?? ""), date: String(date ?? ""), score: Number(score), ...(safeUrl ? { url: safeUrl } : {}) };
  });
  let vectors: Int8Array;
  try {
    vectors = bytes(v.vectors);
  } catch {
    throw broken;
  }
  if (!list.length || vectors.length !== list.length * v.dims) throw broken;
  return { name: String(v.name ?? ""), until: String(v.until ?? ""), list, vectors, dims: v.dims, model: String(v.model) };
}

export async function savePastShorts(p: PastShorts | null): Promise<void> {
  now = p;
  loaded = true;
  tell();
  if (p) await kvSet(KEY, p);
  else await kvDelete(KEY);
}

/** 這個瀏覽器放過的頻道成績；沒放過是 null */
export function usePastShorts(): PastShorts | null {
  useEffect(() => {
    if (loaded) return;
    loaded = true;
    void kvGet<PastShorts>(KEY)
      .then((p) => {
        if (!p?.list || now) return;
        // 存進 localStorage 的（不能用資料庫的瀏覽器）會變成一般物件
        const list = p.list.map(({ url, ...rest }) => {
          const safeUrl = safeHttpUrl(url);
          return safeUrl ? { ...rest, url: safeUrl } : rest;
        });
        now = { ...p, list, vectors: p.vectors instanceof Int8Array ? p.vectors : Int8Array.from(Object.values(p.vectors as object) as number[]) };
        tell();
      })
      .catch(() => {});
  }, []);
  return useSyncExternalStore(
    (f) => (watchers.add(f), () => watchers.delete(f)),
    () => now,
  );
}

export const embedWith =
  (apiKey: string, p: Pick<PastShorts, "model" | "dims">, signal?: AbortSignal): Embed =>
  async (input) =>
    (await openaiClient(apiKey).embeddings.create({ model: p.model, dimensions: p.dims, input, encoding_format: "float" }, { signal, maxRetries: 2 })).data.map((d) => d.embedding);

/** 猜一次大約多少（美元） */
export const forecastUsd = (clips: number): number => llmCost(FORECAST_MODEL, 200 + clips * 30, 100 + clips * 25) ?? 0;
