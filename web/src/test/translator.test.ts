// 用真的 OpenAI / Anthropic SDK 配假的 fetch，跑完整翻譯流程，檢查送出的參數和輸出
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import golden from "./fixtures/golden.json";
import { setClientOverridesForTests } from "../lib/llm";
import { cleanText, decodeFile, formatSrt, parseSrt } from "../lib/srt";
import { SubtitleTranslator, downloadFormats } from "../lib/translator";

const raw = new Uint8Array(readFileSync(resolve(process.cwd(), "src/test/fixtures/sample.srt")));
const subs = parseSrt(cleanText(decodeFile(raw)));

type Call = { url: string; body: Record<string, any>; headers: Headers };

function fakeApi(opts: { failFirst?: number; status?: number; dropIds?: string[] } = {}) {
  const calls: Call[] = [];
  let failures = opts.failFirst ?? 0;
  const translate = (userText: string, l1: string, l2: string) => {
    const data = JSON.parse(userText.split("(JSON):\n")[1].split("\n\n請直接")[0]) as { id: string; text: string }[];
    return {
      translations: data
        .filter((d) => !opts.dropIds?.includes(d.id))
        .map((d) => ({ id: d.id, original: d.text, [l1]: "粵:" + d.text, [l2]: "EN:" + d.text })),
    };
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, body, headers: new Headers(init?.headers) });
    if (opts.status) return new Response(JSON.stringify({ error: { message: "Incorrect API key provided", type: "invalid_request_error" } }), { status: opts.status });
    if (failures > 0) {
      failures--;
      return new Response(JSON.stringify({ error: { message: "server error" } }), { status: 500 });
    }
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/chat/completions")) {
      const props = body.response_format.json_schema.schema.properties.translations.items.properties;
      const [l1, l2] = Object.keys(props).filter((k) => k !== "id" && k !== "original");
      const out = translate(body.messages.at(-1).content, l1, l2);
      return json({ id: "c", object: "chat.completion", created: 0, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(out) } }] });
    }
    if (url.endsWith("/messages")) {
      const m = /翻譯成(.+?)和(.+?)。/.exec(body.system)!;
      const out = translate(body.messages.at(-1).content, m[1], m[2]);
      return json({
        id: "msg",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: JSON.stringify(out) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    return new Response("not found", { status: 404 });
  };
  setClientOverridesForTests({ baseURL: "https://fake.test", fetch: fetchImpl });
  return calls;
}

afterEach(() => setClientOverridesForTests({}));

const base = { apiKey: "k", lang1: "廣東話口語", lang2: "英文", prompt1: "口語化帶俚語", prompt2: "都市俚語", sleep: async () => {} };

// Python 版 e2e 測試（假 API 回傳「粵:」「EN:」）的輸出，格式順序相同
const expected = [golden.formats.bilingual_l1, golden.formats.bilingual_l2, golden.formats.dual, golden.formats.single_l1, golden.formats.single_l2];

describe.each([
  ["OpenAI", "gpt-5.2", true],
  ["OpenAI", "gpt-5.2", false],
  ["Claude", "claude-sonnet-5-5", true],
  ["Claude", "claude-sonnet-5-5", false],
] as const)("%s %s 連續上下文=%s", (provider, model, continuous) => {
  it("翻完 45 條，5 種下載格式都和 Python 版相同", async () => {
    const calls = fakeApi();
    const statuses: string[][] = [];
    const t = new SubtitleTranslator({ ...base, provider, model, continuous, reasoningEffort: provider === "OpenAI" ? "none" : null, temperature: 0.1, onStatus: (s) => statuses.push(s.map((x) => x.status)) });
    const { results, fatalError } = await t.translateAll(subs);
    expect(fatalError).toBeNull();
    expect(calls).toHaveLength(2);
    const f = downloadFormats("廣東話口語", "英文");
    f.forEach((fmt, i) => expect(formatSrt(subs, results, fmt.type, fmt.l1, fmt.l2)).toBe(expected[i]));
    expect(statuses.at(-1)).toEqual(["success", "success"]);
    const b = calls[0].body;
    if (provider === "OpenAI") {
      expect(b.model).toBe("gpt-5.2");
      expect(b.temperature).toBe(0.1);
      expect(b.reasoning_effort).toBe("none");
      expect(b.max_completion_tokens).toBe(16000);
      expect(b.response_format.type).toBe("json_schema");
      expect(b.messages[0].role).toBe("system");
    } else {
      expect(b.model).toBe("claude-sonnet-5-5");
      expect(b.temperature).toBeUndefined();
      expect(b.max_tokens).toBe(16000);
      expect(calls[0].headers.get("anthropic-dangerous-direct-browser-access")).toBe("true");
    }
    if (continuous) {
      // 第二批帶著第一批的對話紀錄
      const msgs = calls[1].body.messages.filter((m: { role: string }) => m.role !== "system");
      expect(msgs).toHaveLength(3);
      expect(msgs[1].role).toBe("assistant");
    } else {
      // 並行模式：第二批帶前 3 條當前情提要
      expect(calls.some((c) => c.body.messages.at(-1).content.includes("【前情提要"))).toBe(true);
    }
  });
});

describe("錯誤處理", () => {
  it("暫時錯誤會重試，最後成功", async () => {
    const calls = fakeApi({ failFirst: 1 });
    const t = new SubtitleTranslator({ ...base, provider: "OpenAI", model: "gpt-4.1", continuous: true });
    const { results, fatalError } = await t.translateAll(subs.slice(0, 5));
    expect(fatalError).toBeNull();
    expect(calls).toHaveLength(2);
    expect(results[0]["廣東話口語"]).toBe("粵:" + subs[0].text);
  });
  it("key 無效時不重試，回報錯誤並標示失敗", async () => {
    const calls = fakeApi({ status: 401 });
    const t = new SubtitleTranslator({ ...base, provider: "OpenAI", model: "gpt-4.1", continuous: true });
    const { results, fatalError } = await t.translateAll(subs);
    expect(fatalError).toContain("API key 無效");
    expect(calls).toHaveLength(1);
    expect(results.every((r) => r["廣東話口語"] === "[翻譯失敗]")).toBe(true);
  });
  it("對方一直不行：連續幾批都試完還是不行就停下來說，不會整份試完才說", async () => {
    const calls = fakeApi({ failFirst: 1e9 });
    const many = Array.from({ length: 900 }, (_, i) => ({ ...subs[0], id: String(i + 1) }));
    const t = new SubtitleTranslator({ apiKey: "k", provider: "OpenAI", model: "gpt-6.2-sol", lang1: "廣東話口語", lang2: "英文", sleep: async () => {} } as never);
    const { fatalError, results } = await t.translateAll(many);
    expect(fatalError).toMatch(/連續 5 批都沒做成（對方現在太忙，或連不上）.*過幾分鐘再試/);
    expect(results).toHaveLength(900);
    expect(calls.length).toBeLessThanOrEqual(30); // 30 批全部試完要 90 次
  });

  it("模型漏掉的字幕標示為翻譯失敗", async () => {
    fakeApi({ dropIds: ["3"] });
    const t = new SubtitleTranslator({ ...base, provider: "Claude", model: "claude-haiku-5-5", continuous: false });
    const { results } = await t.translateAll(subs.slice(0, 5));
    expect(results[2]["廣東話口語"]).toBe("[翻譯失敗]");
    expect(results[3]["廣東話口語"]).toBe("粵:" + subs[3].text);
  });
});

describe("CCY 長影片標準：馬來文規則、對照表、字數上限", () => {
  it("extraRules 把規則、對照表和字數上限的說明加在系統提示詞後面", async () => {
    const { extraRules } = await import("../lib/translator");
    const s = extraRules({ langRules: { lang: "馬來語", rules: ["句尾不加句號", "統一用 saja"] }, glossary: { lang: "馬來語", pairs: [["小胖", "Lim Li"]] }, budgets: { lang: "馬來語", max: { "1": 20 } } });
    expect(s).toContain("馬來語的規則：\n1. 句尾不加句號\n2. 統一用 saja");
    expect(s).toContain("小胖 → Lim Li");
    expect(s).toContain("不能超過 max 個字元");
    expect(extraRules({})).toBe("");
  });

  it("有上限的句子在輸入裡加 max，沒有的不加", async () => {
    const { buildUserContent } = await import("../lib/translator");
    const data = JSON.parse(buildUserContent(subs.slice(0, 2), null, { [subs[0].id]: 25 }).split("(JSON):\n")[1]);
    expect(data[0]).toEqual({ id: subs[0].id, text: subs[0].text, max: 25 });
    expect(data[1]).toEqual({ id: subs[1].id, text: subs[1].text });
  });

  it("翻譯時真的送出規則、對照表和每句的 max", async () => {
    const calls = fakeApi();
    const max = Object.fromEntries(subs.map((s) => [s.id, 30]));
    const t = new SubtitleTranslator({
      ...base,
      lang1: "馬來語",
      provider: "Claude",
      model: "claude-opus-5-5",
      continuous: false,
      langRules: { lang: "馬來語", rules: ["句尾不加句號"] },
      glossary: { lang: "馬來語", pairs: [["西西歪", "CCY"]] },
      budgets: { lang: "馬來語", max },
    });
    await t.translateAll(subs);
    const first = calls.find((c) => c.url.endsWith("/messages"))!;
    expect(first.body.system).toContain("馬來語的規則：\n1. 句尾不加句號");
    expect(first.body.system).toContain("西西歪 → CCY");
    const user = first.body.messages.at(-1).content as string;
    expect(JSON.parse(user.split("(JSON):\n")[1].split("\n\n請直接")[0])[0].max).toBe(30);
  });
});
