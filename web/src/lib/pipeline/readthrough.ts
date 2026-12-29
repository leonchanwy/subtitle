// 整集通讀：判斷完之後，Opus 把定案的原文從頭到尾讀一遍，抓「幾家都聽成同一個同音字」的錯。
// 這種句子各家寫法一致，judge.ts 不會送判斷；可是和前後文、和同一集別處的寫法對不上（例如前面聽對「攻勢」，後面寫成「公事」）。
// 只能換成聽起來一樣或很像的字，不能潤飾、不能增刪內容；程式再檢查一次長度和出處，直接套用，信心標成中等。
import { anthropicClient } from "../llm";
import { llmCost } from "../cost";
import { applyVariants } from "../presets";
import { DEFAULT_BACKGROUND, type JudgeUsage, JUDGE_MODEL } from "./judge";
import type { LineRecord } from "./types";

export type ReadContext = { terms: string[]; scriptSummary?: string; background?: string; toTraditional?: (s: string) => string };
export type ReadFix = { id: string; from: string; to: string; reason: string };

/** 一次讀這麼多句；下一批往前多看幾句當前文 */
export const READ_BATCH = 350;
const READ_OVERLAP = 25;

export function readSystemPrompt(ctx: ReadContext): string {
  const out = [
    "你是字幕的校對。下面是一集節目聽寫出來的原文，一句一行，前面是編號。幾家語音辨識都可能把一個詞聽成同音字，所以每一家寫得一樣也可能是錯的。你的工作是從頭到尾讀一遍，找出這種聽錯的字。",
    `節目背景：${ctx.background?.trim() || DEFAULT_BACKGROUND}`,
    "",
    "規則：",
    "1. 只改聽錯的字：改成的詞要和原來的字發音一樣或很接近，而且放回去之後，這句話和前後文、和同一集別處的說法才講得通。例如前面講「對方攻勢很強」，後面寫「公事太強」，就是聽錯。",
    "2. 同一個人名、店名、菜名、用語在整集裡要一致；名詞表有的照名詞表寫。",
    "3. 不要潤飾、不要改口語的說法、不要增刪語助詞、不要改標點和空格、不要把英文或馬來文翻成中文、不要改「他／她／它」。",
    "4. 聽起來不像、只是意思更順的寫法不要改。想不出發音相近的正確寫法，就不要回。沒把握也不要回。",
    "5. from 是那一句裡要換掉的字，要和原文一模一樣、越短越好，但要包含整個詞；to 是換成的字。跨兩句的詞（一句的結尾加下一句的開頭）分成兩筆。",
    "6. reason 用繁體中文一句話，二十個字以內。",
    "7. 大部分的句子都是對的。沒有要改的就回空的清單。",
  ];
  if (ctx.terms.length) out.push("", `名詞表（正確寫法）：${[...new Set(ctx.terms)].join("、")}`);
  if (ctx.scriptSummary?.trim()) out.push("", "腳本摘要（拍攝前的腳本濃縮，不是實際講的話，只用來確認名詞和主題）：", ctx.scriptSummary.trim());
  return out.join("\n");
}

export const READ_SCHEMA = {
  type: "object",
  properties: {
    fixes: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, from: { type: "string" }, to: { type: "string" }, reason: { type: "string" } },
        required: ["id", "from", "to", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["fixes"],
  additionalProperties: false,
} as const;

export function parseFixes(raw: string): ReadFix[] {
  try {
    const j = JSON.parse(raw) as { fixes?: unknown };
    if (!Array.isArray(j.fixes)) return [];
    return (j.fixes as Record<string, unknown>[])
      .filter((f) => f && typeof f.id === "string" && typeof f.from === "string" && typeof f.to === "string")
      .map((f) => ({ id: f.id as string, from: (f.from as string).trim(), to: (f.to as string).trim(), reason: typeof f.reason === "string" ? f.reason.trim().slice(0, 60) : "" }));
  } catch {
    return [];
  }
}

/** 聽起來大約幾個音節：中文一字一個，拉丁字母照連在一起的母音數 */
function syllables(t: string): number {
  const cjk = (t.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]+/g) ?? []).reduce((n, w) => n + Math.max(1, (w.match(/[aeiouy]+/gi) ?? []).length), 0);
  return cjk + latin + (t.match(/\d/g) ?? []).length;
}

/**
 * 套用通讀的修改。下面這些不套：人改過或確認過的句子、原文裡找不到 from、音節數差太多（那是改寫，不是聽錯）、只差標點空格、改完整句是空的。
 * 套用的句子信心最高到中等，理由寫明改了什麼，校對頁看得到原本的字。
 */
export function applyFixes(lines: LineRecord[], fixes: ReadFix[], ctx: Pick<ReadContext, "toTraditional"> = {}): { lines: LineRecord[]; applied: ReadFix[] } {
  const by = new Map<string, ReadFix[]>();
  for (const f of fixes) by.set(f.id, [...(by.get(f.id) ?? []), f]);
  const applied: ReadFix[] = [];
  const bare = (s: string) => s.replace(/[\s\p{P}]/gu, "").toLowerCase();
  const out = lines.map((l) => {
    const todo = by.get(l.id);
    if (!todo || l.decision?.by === "human" || l.status === "reviewed") return l;
    let source = l.source;
    const notes: string[] = [];
    for (const f of todo) {
      const to = l.lang === "zh" && ctx.toTraditional ? ctx.toTraditional(f.to) : f.to;
      if (!f.from || !to || bare(f.from) === bare(to) || !source.includes(f.from)) continue;
      if (applyVariants(bare(f.from), PRONOUNS) === applyVariants(bare(to), PRONOUNS)) continue;
      const a = syllables(f.from);
      if (Math.abs(a - syllables(to)) > Math.max(1, Math.floor(a / 4))) continue;
      source = source.replace(f.from, () => to);
      notes.push(`「${f.from}」改成「${to}」${f.reason ? `：${f.reason}` : ""}`);
      applied.push({ ...f, to });
    }
    if (!notes.length || !source.trim()) return l;
    const low = l.decision?.confidence === "low";
    return { ...l, source, decision: { by: "opus" as const, picked: null, confidence: low ? ("low" as const) : ("medium" as const), reason: `通讀：${notes.join("；")}` } };
  });
  return { lines: out, applied };
}
const PRONOUNS: [string, string][] = [["她", "他"], ["它", "他"], ["牠", "他"]];

export type ReadOutcome = { lines: LineRecord[]; applied: ReadFix[]; usage: JudgeUsage; failure?: string };

/** 通讀整集。失敗時原樣回傳句子並寫明原因（這一步沒做，前面判斷的結果照樣能用）；取消才丟出 */
export async function readThrough(input: LineRecord[], o: ReadContext & { apiKey: string; model?: string; effort?: "low" | "medium" | "high"; signal?: AbortSignal }): Promise<ReadOutcome> {
  const usage: JudgeUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
  const model = o.model ?? JUDGE_MODEL;
  const live = input.filter((l) => l.source.trim());
  if (live.length < 2) return { lines: input, applied: [], usage };
  const client = anthropicClient(o.apiKey);
  const system = readSystemPrompt(o);
  const fixes: ReadFix[] = [];
  let failure: string | undefined;
  for (let i = 0; i < live.length && !failure; i += READ_BATCH) {
    const before = live.slice(Math.max(0, i - READ_OVERLAP), i);
    const batch = live.slice(i, i + READ_BATCH);
    const row = (l: LineRecord) => `[${l.id}] ${l.source}`;
    const user = [...(before.length ? ["前文（只供參考，不用改）：", ...before.map(row), ""] : []), "要讀的原文：", ...batch.map(row)].join("\n");
    try {
      const res = await client.beta.messages.create(
        {
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: o.effort ?? "medium", format: { type: "json_schema", schema: READ_SCHEMA as unknown as Record<string, unknown> } },
          system,
          messages: [{ role: "user", content: user }],
        },
        { signal: o.signal },
      );
      const u = res.usage as { input_tokens?: number; output_tokens?: number };
      usage.inputTokens += u.input_tokens ?? 0;
      usage.outputTokens += u.output_tokens ?? 0;
      if (res.stop_reason === "refusal") throw new Error("Claude 拒絕處理這段內容");
      // 寫到一半的 JSON 讀不出來，parseFixes 會回空的：不能當成「沒有要改的」
      if (res.stop_reason === "max_tokens") throw new Error("Claude 的回答太長被截斷了，這一段沒有讀完");
      const ids = new Set(batch.map((l) => l.id));
      fixes.push(...parseFixes(res.content.map((b) => (b.type === "text" ? b.text : "")).join("")).filter((f) => ids.has(f.id)));
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      failure = String((e as Error)?.message ?? e).slice(0, 160);
    }
  }
  usage.costUsd = llmCost(model, usage.inputTokens, usage.outputTokens);
  return { ...applyFixes(input, fixes, o), usage, ...(failure ? { failure } : {}) };
}
