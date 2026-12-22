// 下載步驟的馬來文：自動開始只有一次、AI 看不懂的一句一句問、沒填完不能下載。句子都是編的。
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGlossary } from "../lib/glossary";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { editZh, linesToSrt, lockNew } from "../lib/pipeline/lock";
import { translateLines } from "../lib/pipeline/translate";
import { translateOther } from "../lib/pipeline/translateOther";
import { type LineRecord, emptyLine } from "../lib/pipeline/types";
import MalayPanel, { MALAY_MODEL, linesFor, malayStatus } from "../pages/MalayPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let now: LineRecord[];
let left: number;
let sent: { model: string; effort?: string; ids: string[] }[];
const reply: Record<string, { ms: string; unclear?: string }> = {
  l0001: { ms: "Kami pergi ke pantai" },
  l0002: { ms: "", unclear: "不知道在講什麼" },
  l0003: { ms: "Angin kuat" },
};
const line = (n: number, zh: string, o: Partial<LineRecord> = {}): LineRecord => ({ ...emptyLine(`l000${n}`, n * 2, n * 2 + 2), source: zh, zh: { text: zh, model: "composer" }, lang: "zh", ...o }) as LineRecord;
const start = () => lockNew([line(1, "我們去海邊"), line(2, "嘰哩咕嚕"), line(3, "風很大", { source: "angin kuat", lang: "ms" })]);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  sent = [];
  setKey("openai", "sk-test");
  setKey("anthropic", "sk-ant-test");
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (_u, init) => {
      const body = JSON.parse(String(init!.body));
      const user = body.messages[1].content as string;
      const items = JSON.parse(user.slice(user.indexOf("(JSON):\n") + 8).split("\n\n")[0]) as { id: string }[];
      sent.push({ model: body.model, effort: body.reasoning_effort, ids: items.map((i) => i.id) });
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({ items: items.map((i) => ({ id: i.id, ...reply[i.id] })) }) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  vi.restoreAllMocks();
});

function Host({ auto, lines: init = start(), general = false }: { auto: () => boolean; lines?: LineRecord[]; general?: boolean }) {
  const [lines, setLines] = useState(init);
  now = lines;
  return <MalayPanel lines={lines} onLines={setLines} presetId={general ? "long" : "ccy-long"} glossary={defaultGlossary("ccy-long")} people={[]} fromZh={!general} takeAuto={auto} onLeft={(n) => (left = n)} />;
}
const tick = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => container.textContent!;

describe("馬來文面板", () => {
  it("剛按過「寫馬來文」就自動寫，用便宜的模型、不思考；看不懂的一句留著問人，填好才算寫完", async () => {
    let token = true;
    await act(async () => root.render(<Host auto={() => token && !(token = false)} />));
    await tick(200);
    expect(sent[0]).toEqual({ model: MALAY_MODEL, effort: "none", ids: ["l0001", "l0002", "l0003"] });
    expect(now[2].ms!.text).toBe("Angin kuat");
    expect(malayStatus(now, true)).toEqual({ missing: 1, stale: 0 });
    expect(text()).toContain("剩 1 句 AI 寫不出來，請你填");
    expect(text()).not.toContain("補寫");
    expect(left).toBe(1);
    const box = container.querySelector<HTMLTextAreaElement>(".malay-ask textarea")!;
    expect(container.querySelector<HTMLButtonElement>(".malay-ask .btn.primary")!.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Entahlah");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(now[1].ms).toMatchObject({ text: "Entahlah", stale: false });
    expect(now[1].ms!.unsure).toBeUndefined();
    expect(malayStatus(now, true)).toEqual({ missing: 0, stale: 0 });
    expect(text()).toContain("馬來文寫好了");
    expect(left).toBe(0);
  });

  it("寫馬來文前後，校對過的中文行一字不差（不會換回轉錄的原話）", async () => {
    const lines = start();
    // 原話夾英文，AI 寫成全中文，人又改過
    lines[0] = editZh({ ...lines[0], source: "我們 confirm 去 beach", zh: { text: "我們確定去海邊", model: "composer" } }, "我們一定去海邊");
    lines[1] = { ...lines[1], source: "嘰哩 咕嚕" };
    const before = lines.map((l) => l.zh!.text);
    await act(async () => root.render(<Host auto={() => true} lines={lines} />));
    await tick(200);
    expect(now.map((l) => l.zh!.text)).toEqual(before);
    expect(now[0].source).toBe("我們 confirm 去 beach");
    expect(now[0].ms!.text).toBe("Kami pergi ke pantai");
  });

  it("只是點步驟過來不會自己花錢；改過中文的只更新那一句", async () => {
    await act(async () => root.render(<Host auto={() => false} />));
    await tick();
    expect(sent).toEqual([]);
    expect(text()).toContain("從校對好的中文寫成馬來文");
    const done: LineRecord[] = start().map((l) => ({ ...l, ms: { text: "Sudah", model: "m" } }));
    done[0] = editZh(done[0], "我們去河邊");
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<Host auto={() => true} lines={done} />));
    await tick(200);
    expect(sent.map((s) => s.ids)).toEqual([["l0001"]]);
    expect(now[0].zh!.text).toBe("我們去河邊");
    expect(now[0].ms!.text).toBe("Kami pergi ke pantai");
  });

  const typeIn = async (v: string) => {
    const box = container.querySelector<HTMLTextAreaElement>(".malay-ask textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, v);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  };

  it("更新一句時，其他句的馬來文（連講馬來文的、人自己填的）都不動，也不重送", async () => {
    const lines = start().map((l) => ({ ...l, ms: { text: `Ayat ${l.id}`, model: l.id === "l0003" ? "human" : "m" } }) as LineRecord);
    lines[0] = editZh(lines[0], "我們去河邊");
    await act(async () => root.render(<Host auto={() => true} lines={lines} />));
    await tick(200);
    expect(sent.map((x) => x.ids)).toEqual([["l0001"]]);
    expect(now.map((l) => l.ms!.text)).toEqual(["Kami pergi ke pantai", "Ayat l0002", "Ayat l0003"]);
  });

  it("沒寫成的英文、馬來文句：照剪輯看到的原話填中文行，不會寫成「待翻譯」，也不會一直重送", async () => {
    const lines = lockNew([line(1, "我們去海邊"), { ...line(3, "", { source: "the wind is so strong", lang: "en" }), zh: undefined }]);
    await act(async () => root.render(<Host auto={() => true} lines={lines} />));
    await tick(200);
    expect(now[1].zh!.text).toBe("the wind is so strong");
    expect(now[1].ms!.text).toBe("Angin kuat");
    expect(malayStatus(now, true)).toEqual({ missing: 0, stale: 0 });
    expect(linesToSrt(now, "bilingual")).not.toContain("待翻譯");
  });

  it("模型回空白又沒說原因：給人填，不是一直按補寫付錢", async () => {
    const old = reply.l0002;
    reply.l0002 = { ms: "" };
    try {
      await act(async () => root.render(<Host auto={() => true} />));
      await tick(200);
      const calls = sent.length;
      expect(text()).toContain("AI 沒有寫出這句");
      expect(text()).not.toContain("補寫");
      await typeIn("Haha");
      expect(malayStatus(now, true)).toEqual({ missing: 0, stale: 0 });
      expect(sent).toHaveLength(calls);
    } finally {
      reply.l0002 = old;
    }
  });

  it("講馬來文、中文行是問句：馬來文寫對了就不問", async () => {
    const old = reply.l0003;
    reply.l0003 = { ms: "Awak nak makan apa?" };
    try {
      await act(async () => root.render(<Host auto={() => true} lines={lockNew([line(3, "你要吃什麼？", { source: "awak nak makan apa", lang: "ms" })])} />));
      await tick(200);
      expect(text()).toContain("馬來文寫好了");
      expect(left).toBe(0);
    } finally {
      reply.l0003 = old;
    }
  });

  it("一般長片：AI 寫的中文意思沒把握也要問，可以直接改中文", async () => {
    const lines = lockNew([line(1, "我們去海邊", { ms: { text: "Kami pergi ke pantai", model: "m" } }), line(3, "他去了香港", { source: "dia pergi dulu", lang: "ms", zh: { text: "他去了香港", model: "m", unsure: "像是人名聽錯" } })]);
    await act(async () => root.render(<Host general auto={() => false} lines={lines} />));
    await tick();
    expect(text()).toContain("像是人名聽錯");
    expect(container.querySelector(".malay-zh")!.textContent).toBe("dia pergi dulu");
    await typeIn("他先走了");
    expect(now[1].zh).toMatchObject({ text: "他先走了" });
    expect(left).toBe(0);
  });

  it("沒開 keepBlank 的地方（翻譯頁）照舊：空白的不記，下次再送", async () => {
    const setup = { rules: [], register: "formal" as const, contLower: false, pairs: [], misheard: [], variants: [], people: [] };
    const r = await translateLines(lockNew([line(1, "哈哈哈")]), { apiKey: "k", provider: "OpenAI", model: "m", target: "bilingual", setup: setup as never, ask: async () => ({ text: '{"items":[{"id":"l0001","ms":""}]}' }) });
    expect(r.lines[0].ms).toBeUndefined();
  });

  it("翻成別的語言：用自己的提示；第二行存的是馬來文時當成還沒翻，不會混在一起", async () => {
    const lines = start().map((l) => ({ ...l, ms: { text: `Ayat ${l.id}`, model: "m" } }) as LineRecord);
    expect(linesFor(lines, undefined, "ms")).toBe(lines);
    expect(malayStatus(linesFor(lines, undefined, "en"), true).missing).toBe(3);
    const asks: string[] = [];
    const r = await translateOther(linesFor(lines, undefined, "en"), {
      to: "en",
      apiKey: "k",
      provider: "OpenAI",
      model: "gpt-6-luna",
      fromZh: true,
      names: ["Aina"],
      ask: async ({ system, user }) => {
        asks.push(system);
        const items = JSON.parse(user.slice(user.indexOf("(JSON):\n") + 8).split("\n\n")[0]) as { id: string; text: string }[];
        // 第一次只回一句，第三句回空白
        const back = asks.length === 1 ? items.slice(0, 1) : items;
        return { text: JSON.stringify({ items: back.map((x) => ({ id: x.id, t: x.id === "l0003" ? "" : `EN ${x.text}` })) }) };
      },
    });
    expect(asks).toHaveLength(2);
    expect(asks[0]).toContain("把每一句翻成英文");
    expect(asks[0]).toContain("Aina");
    expect(r.failures).toEqual([]);
    expect(r.lines.map((l) => [l.zh!.text, l.ms!.unsure])).toEqual([["我們去海邊", "英文裡還有中文字"], ["嘰哩咕嚕", "英文裡還有中文字"], ["風很大", "AI 沒有寫出這句"]]);
  });

  it("本來就講那種語言的句子照原話寫", async () => {
    const lines = lockNew([line(1, "我們走吧", { source: "ok lets just go already", lang: "en" })]);
    const r = await translateOther(lines, { to: "en", apiKey: "k", provider: "OpenAI", model: "m", fromZh: true, ask: async () => ({ text: '{"items":[{"id":"l0001","t":"Shall we depart now"}]}' }) });
    expect(r.lines[0].ms!.text).toBe("ok lets just go already");
  });
});
