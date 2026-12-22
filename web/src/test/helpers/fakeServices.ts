// 測試用的假服務：照網址回傳編好的轉錄和判斷結果，不打真的 API。句子和名字都是編的。
// 記下每一次請求的網址和標頭，測試可以檢查 key 只送到該送的地方。

export type Call = { url: string; headers: Record<string, string>; body: unknown };

/** 主稿、對照各自聽到的話（秒、文字、說話者） */
export type Said = { start: number; end: number; text: string; speaker?: string }[];

function toks(text: string): string[] {
  return text.match(/[A-Za-z0-9']+|\S/g) ?? [];
}

function spread(said: Said) {
  return said.flatMap((s) => {
    const t = toks(s.text);
    const per = (s.end - s.start) / t.length;
    return t.map((x, i) => ({ text: x, start: s.start + i * per, end: s.start + (i + 1) * per, speaker: s.speaker }));
  });
}

export type FakeOptions = {
  main: Said;
  second?: Said;
  /** 第三家每段回什麼（拿到片段的開始、結束秒數） */
  third?: (start: number, end: number) => string;
  /** 判斷：每句回哪一家（A／B／C）或 null 加自己寫的字 */
  judge?: (id: string) => { pick: "A" | "B" | "C" | null; text?: string; confidence?: "high" | "medium" | "low" };
  /** 整集通讀：拿到送出的原文，回要改的字；沒給就不改 */
  read?: (prompt: string) => { id: string; from: string; to: string; reason: string }[];
  /** AI 整理腳本（Claude Haiku）回什麼；沒給就回空的名詞和摘要 */
  scriptAi?: () => { terms: { text: string; group: string; sure: boolean; note: string }[]; summary: string };
  /** 重聽（OpenAI 的 /v1/responses）：第幾句（從 1 開始）聽到什麼；沒給或回 null 就當聽不清楚 */
  listen?: (n: number) => { text: string; lang?: "zh" | "ms" | "en" } | null;
  /** 一次寫定稿（compose.ts）：第幾行、各家聽到的（原樣）、有沒有附聲音，回「字幕」或「?字幕」；沒給就照 A 寫 */
  compose?: (n: number, heard: string, audio: boolean) => string;
  /** 讓某個服務回錯誤 */
  fail?: Partial<Record<"elevenlabs" | "gemini" | "openai" | "anthropic", { status: number; body: string }>>;
  /** ElevenLabs 回傳的時間要不要加上片段起點（真的服務回的是片段內的時間）；預設 true */
  chunkLocal?: boolean;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function headersOf(init?: RequestInit): Record<string, string> {
  const h = init?.headers;
  if (!h) return {};
  if (h instanceof Headers) return Object.fromEntries(h.entries());
  if (Array.isArray(h)) return Object.fromEntries(h);
  return Object.fromEntries(Object.entries(h as Record<string, string>).map(([k, v]) => [k.toLowerCase(), String(v)]));
}

/**
 * 做一個假的 fetch。真的服務只收到一段聲音、回片段內的時間；這裡不讀聲音，
 * 所以每次呼叫依序回傳整集的內容（時間照整集），chunkLocal 時減掉片段起點——
 * 測試只送一段，起點用 offsets 依序給。
 */
export function fakeFetch(o: FakeOptions, offsets: { elevenlabs?: number; gemini?: number } = {}) {
  const calls: Call[] = [];
  const f = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = headersOf(init);
    let body: unknown = init?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // 留原樣
      }
    }
    calls.push({ url, headers, body });
    const which = url.includes("elevenlabs") ? "elevenlabs" : url.includes("googleapis") ? "gemini" : url.includes("openai") ? "openai" : url.includes("anthropic") ? "anthropic" : null;
    if (which && o.fail?.[which]) return new Response(o.fail[which]!.body, { status: o.fail[which]!.status });
    if (which === "elevenlabs") {
      const off = offsets.elevenlabs ?? 0;
      const words = spread(o.main).map((w) => ({ type: "word", text: w.text, start: w.start - off, end: w.end - off, speaker_id: w.speaker }));
      return json({ words, text: o.main.map((s) => s.text).join(" ") });
    }
    const written = which === "openai" || which === "gemini" ? composeReply(body, o.compose) : null;
    if (written) return json(written);
    if (which === "gemini") {
      const off = offsets.gemini ?? 0;
      const words = spread(o.second ?? []).map((w) => ({ type: "word_info", text: w.text, start_offset: `${(w.start - off).toFixed(3)}s`, end_offset: `${(w.end - off).toFixed(3)}s` }));
      return json({ outputs: [{ type: "transcription", words }] });
    }
    if (which === "openai" && url.endsWith("/v1/responses")) return json(listenReply(body, o.listen));
    if (which === "openai") {
      return json({ text: o.third ? o.third(0, 0) : "", usage: { type: "duration", seconds: 6 } });
    }
    if (which === "anthropic" && (body as { output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } })?.output_config?.format?.schema?.properties?.terms) {
      // 整理腳本的請求（schema 有 terms）
      const out = o.scriptAi?.() ?? { terms: [], summary: "" };
      return json({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", usage: { input_tokens: 2000, output_tokens: 600 } });
    }
    if (which === "anthropic" && (body as { output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } })?.output_config?.format?.schema?.properties?.fixes) {
      // 整集通讀（schema 有 fixes）
      return json({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ fixes: o.read?.(String((body as { messages: { content: string }[] }).messages[0].content)) ?? [] }) }], stop_reason: "end_turn", usage: { input_tokens: 300, output_tokens: 50 } });
    }
    if (which === "anthropic") {
      const b = body as { output_config: { format: { schema: { properties: { lines: { items: { properties: { id: { enum: string[] } } } } } } } } };
      const ids = b.output_config.format.schema.properties.lines.items.properties.id.enum;
      const lines = ids.map((id) => {
        const r = o.judge?.(id) ?? { pick: "A" as const };
        return { id, pick: r.pick ?? "none", text: r.text ?? "", lang: "zh", confidence: r.confidence ?? "high", reason: "測試" };
      });
      return json({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 200 } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: f as typeof fetch, calls };
}

/** 一次寫定稿的回覆（OpenAI、Gemini 兩種格式）；不是這種請求就回 null */
export function composeReply(body: unknown, write: FakeOptions["compose"] = (_n, heard) => heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0]) {
  type Part = { text?: string; type?: string; inlineData?: unknown };
  const b = body as { instructions?: string; input?: { content: Part[] }[]; systemInstruction?: { parts: Part[] }; contents?: { parts: Part[] }[] } | null;
  const developer = (b?.input as { role?: string; content: Part[] }[] | undefined)?.find((m) => m.role === "developer")?.content[0]?.text;
  const system = developer ?? b?.systemInstruction?.parts[0]?.text ?? "";
  if (!system.includes("字幕定稿員")) return null;
  const parts = (b!.input as { role?: string; content: Part[] }[] | undefined)?.find((m) => m.role === "user")?.content ?? b!.contents![0].parts;
  const user = parts.find((p) => p.text)!.text!;
  const audio = parts.some((p) => p.type === "input_audio" || p.inlineData);
  // 「要寫的 N 行」是每行都寫，「要看的 N 行」是只寫要改的（compose.ts 的 lean）
  const asked = user.slice(Math.max(user.search(/要[寫看]的 \d+ 行/), 0)).split("\n").slice(1);
  const rows = asked
    .flatMap((r) => {
      const m = r.match(/^(\d+) (.*)$/);
      if (!m) return [];
      const t = write(+m[1], m[2], audio);
      return [t.startsWith("?") ? `${m[1]}?|${t.slice(1)}` : `${m[1]}|${t}`];
    })
    .join("\n");
  const text = user.includes("（只寫要改的）") ? `${rows}\n完` : rows;
  return b!.input
    ? { output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 4000, output_tokens: 100, input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 } } }
    : { candidates: [{ content: { parts: [{ text: "想一下", thought: true }, { text }] } }], usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 80, thoughtsTokenCount: 20 } };
}

/** 照題目裡「要重新聽寫的句子」的編號回答（Responses API 的格式） */
export function listenReply(body: unknown, hear?: FakeOptions["listen"]) {
  const b = body as { input: { content: { type: string; text?: string }[] }[] };
  const user = b.input[0].content.find((c) => c.type === "input_text")!.text!;
  const asked = user.slice(user.indexOf("要重新聽寫的句子："));
  const ids = [...asked.matchAll(/^\[(\d+)\] 約在/gm)].map((m) => Number(m[1]));
  const lines = ids.map((id) => {
    const h = hear?.(id) ?? null;
    return { id, heard: h?.text ?? "", lang: h?.lang ?? "zh", confident: !!h, unclear: !h };
  });
  return { output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ lines }) }] }], usage: { input_tokens: 500, output_tokens: 100 } };
}

export const noSleep = async () => {};
