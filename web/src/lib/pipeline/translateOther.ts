// 翻成馬來文以外的語言（馬來文有 CCY 的規則，走 translate.ts）：一批 30 句，寫進每句的第二行（LineRecord.ms，哪種語言看 Episode.to）。
import { malayBudget } from "../checks";
import { llmCost } from "../cost";
import { Stuck } from "../deadline";
import { AuthenticationError, type ApiProvider, ClaudeRefusalError, QuotaExceededError } from "../llm";
import { type OutLang, outLang } from "../output";
import { setTranslation } from "./lock";
import { type AskFn, askWithRetry, defaultAsk, msWritten } from "./translate";
import type { LineRecord } from "./types";

const BATCH = 30;
const CONTEXT = 3;
const schemaFor = (zh: boolean) => {
  const properties = { id: { type: "string" }, t: { type: "string" }, ...(zh ? { zh: { type: "string" } } : {}) };
  return {
    type: "json_schema",
    json_schema: {
      name: "subtitle_translation",
      strict: true,
      schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } } }, required: ["items"], additionalProperties: false },
    },
  };
};

/** 外語句還沒有中文意思（中文在上的那行會空著），或原話改過、中文意思是舊的 */
export const lacksZh = (l: LineRecord) => (l.lang ?? "zh") !== "zh" && (!l.zh?.text?.trim() || !!l.zh.stale);

export function otherSystemPrompt(to: OutLang, names: string[] = []): string {
  const { label } = outLang(to);
  return `你是影視字幕翻譯。輸入是人已經校對好的字幕，把每一句翻成${label}。

每句輸入有：
- id：編號
- text：字幕
- heard：有給的話，這句本來就是講${label}（可能夾別的語言），這是機器轉錄的原話，可能有聽錯的字
- needZh：true 的話，另外在 zh 寫這句的中文意思；沒有就把 zh 留空字串
- max：最多幾個字元

怎麼寫：
- 寫意思，用當地人平常講話的自然說法，不要逐字翻；一句話被切成好幾行時，前後要接得起來。
- 有 heard 的句子忠實照抄他講的話，只改聽錯、拼錯的字，不換說法、不縮短；裡面夾的別種語言照樣翻成${label}。
- 人名、店名、品牌${names.length ? `照這份名單：${names.join("、")}；名單沒有的` : ""}用原本的拼法或當地通用的寫法，整集一致。
- 不超過 max 個字元；寫不下就先刪不影響意思的字。
- 行尾不要加句號。

只輸出 JSON：{"items":[{"id":"編號","t":"${label}"}]}。每一句都要回傳，id 和輸入一樣。`;
}

export type OtherOptions = {
  to: OutLang;
  apiKey: string;
  provider: ApiProvider;
  model: string;
  reasoningEffort?: string | null;
  /** 從中文行翻（人校對過的），不然從原文翻 */
  fromZh?: boolean;
  /** 上面那行要中文：外語句沒有中文意思的一起寫 */
  needZh?: boolean;
  names?: string[];
  onlyStale?: boolean;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  ask?: AskFn;
  sleep?: (ms: number) => Promise<void>;
};
export type OtherResult = { lines: LineRecord[]; asked: number; failures: { ids: string[]; message: string }[]; fatalError: string | null; costUsd: number | null };

/** 哪幾句要送：還沒翻的，和文字改過的 */
export const otherTodo = (lines: LineRecord[], onlyStale = false, needZh = false) => lines.filter((l) => l.source.trim() && (onlyStale ? !!l.ms?.stale || (needZh && lacksZh(l) && !!l.zh?.stale) : !msWritten(l) || !!l.ms?.stale || (needZh && lacksZh(l))));

export async function translateOther(input: LineRecord[], o: OtherOptions): Promise<OtherResult> {
  const { label, cps, max } = outLang(o.to);
  const textOf = (l: LineRecord) => (o.fromZh ? l.zh?.text?.trim() || l.source : l.source);
  const live = input.filter((l) => l.source.trim());
  const at = new Map(live.map((l, i) => [l.id, i]));
  const todo = otherTodo(live, o.onlyStale, o.needZh);
  const batches: LineRecord[][] = [];
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
  const heardOf = (l: LineRecord) => (l.lang === o.to && !/\p{Script=Han}/u.test(l.source) ? l.source : undefined);
  const budget = (l: LineRecord) => malayBudget(l.end - l.start, { maxChars: max, cpsTarget: cps, cpsMax: cps, minChars: Math.round(max / 2), rules: [] }).max;
  const system = otherSystemPrompt(o.to, o.names);
  const ask = o.ask ?? defaultAsk(o);
  const got = new Map<string, string>();
  const zhGot = new Map<string, string>();
  const wantZh = (l: LineRecord) => !!o.needZh && lacksZh(l);
  const failures: OtherResult["failures"] = [];
  let fatal: unknown = null; const stuck = new Stuck();
  let inTok = 0;
  let outTok = 0;
  let done = 0;
  let next = 0;
  o.onProgress?.(0, batches.length);
  const worker = async () => {
    while (next < batches.length) {
      let left = batches[next++];
      if (fatal) {
        failures.push({ ids: left.map((l) => l.id), message: "已停止" });
        continue;
      }
      try {
        // 模型有時只回前幾句就停：沒回的再問，最多三次
        for (let round = 0; left.length && round < 3; round++) {
          const first = at.get(left[0].id)!;
          const before = live.slice(Math.max(0, first - CONTEXT), first).map(textOf);
          const items = left.map((l) => ({ id: l.id, text: textOf(l), ...(heardOf(l) ? { heard: heardOf(l) } : {}), max: budget(l), ...(wantZh(l) ? { needZh: true } : {}) }));
          const user = `${before.length ? `【前情提要，只供參考，不用翻】\n${before.join("\n")}\n\n` : ""}翻譯以下字幕 (JSON):\n${JSON.stringify(items)}`;
          const r = await askWithRetry(ask, { system, user, schema: schemaFor(left.some(wantZh)), kind: "translate" }, o);
          inTok += r.inputTokens;
          outTok += r.outputTokens;
          const parsed = JSON.parse(r.text) as { items?: unknown } | null;
          const rows = parsed && typeof parsed === "object" && Array.isArray(parsed.items) ? parsed.items : [];
          for (const rawItem of rows) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const x = rawItem as { id?: unknown; t?: unknown; zh?: unknown };
            if (typeof x.t !== "string") continue;
            got.set(String(x.id), x.t.replace(/\s+/g, " ").trim());
            if (typeof x.zh === "string" && x.zh.trim()) zhGot.set(String(x.id), x.zh.trim());
          }
          left = left.filter((l) => !got.has(l.id));
          stuck.ok();
        }
        if (left.length) failures.push({ ids: left.map((l) => l.id), message: "模型沒有回傳這幾句" });
      } catch (e) {
        if (e instanceof AuthenticationError || e instanceof QuotaExceededError) fatal = e;
        fatal ??= (e as Error)?.name === "AbortError" || o.signal?.aborted ? new Error("已取消") : e instanceof ClaudeRefusalError ? null : stuck.failed(e);
        failures.push({ ids: left.filter((l) => !got.has(l.id)).map((l) => l.id), message: String((e as Error)?.message ?? e).slice(0, 200) });
      }
      o.onProgress?.(++done, batches.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 3, batches.length) }, worker));
  const sent = new Set(todo.map((l) => l.id));
  // 日文、廣東話本來就有漢字，其他語言還留著中文字就是沒翻完
  const hanOk = o.to === "ja" || o.to === "yue";
  const lines = input.map((l) => {
    const raw = sent.has(l.id) ? got.get(l.id) : undefined;
    if (raw === undefined) return l;
    const text = raw;
    const unsure = !text ? "AI 沒有寫出這句" : !hanOk && /\p{Script=Han}/u.test(text) ? `${label}裡還有中文字` : undefined;
    // 只是來補中文的句子，寫好的翻譯（可能人改過）不動
    const needMs = !msWritten(l) || !!l.ms?.stale;
    let out = needMs ? setTranslation(l, "ms", { text, model: o.model, ...(unsure ? { unsure } : {}) }, { spoken: true }) : l;
    // 中文行：從定稿翻的時候沒寫成的句子照看一遍顯示的字；不是的話用 AI 寫的中文意思
    if (o.fromZh && !l.zh?.text?.trim()) out = setTranslation(out, "zh", { text: l.source }, { spoken: true });
    else if (wantZh(l)) out = setTranslation(out, "zh", { text: zhGot.get(l.id) ?? "", model: o.model, ...(zhGot.has(l.id) ? {} : { unsure: "AI 沒有寫出中文意思" }) });
    return out;
  });
  return { lines, asked: got.size, failures, fatalError: fatal ? String((fatal as Error).message ?? fatal) : null, costUsd: llmCost(o.model, inTok, outTok) };
}
