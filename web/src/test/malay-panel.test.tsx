// 下載步驟的馬來文：自動開始只有一次、AI 看不懂的一句一句問、沒填完不能下載。句子都是編的。
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGlossary } from "../lib/glossary";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { editZh, lockLines } from "../lib/pipeline/lock";
import { type LineRecord, emptyLine } from "../lib/pipeline/types";
import MalayPanel, { MALAY_MODEL, malayStatus } from "../pages/MalayPanel";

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
const start = () => lockLines([line(1, "我們去海邊"), line(2, "嘰哩咕嚕"), line(3, "風很大", { source: "angin kuat", lang: "ms" })]);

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

function Host({ auto, lines: init = start() }: { auto: () => boolean; lines?: LineRecord[] }) {
  const [lines, setLines] = useState(init);
  now = lines;
  return <MalayPanel lines={lines} onLines={setLines} presetId="ccy-long" glossary={defaultGlossary("ccy-long")} people={[]} fromZh takeAuto={auto} onLeft={(n) => (left = n)} />;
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
    expect(text()).toContain("剩 1 句 AI 看不懂，請你填");
    expect(text()).not.toContain("補寫");
    expect(left).toBe(1);
    const box = container.querySelector<HTMLInputElement>(".malay-ask input")!;
    expect(container.querySelector<HTMLButtonElement>(".malay-ask .btn.primary")!.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Entahlah");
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
    expect(text()).toContain("每句中文下面寫一行馬來文");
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
});
