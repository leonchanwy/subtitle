// 在 jsdom 裡開每一頁，並從介面跑一次完整的雙語翻譯（假的 API）
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { setKey, clearKeys } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  window.location.hash = "";
});

async function go(hash: string) {
  window.location.hash = hash;
  await act(async () => {
    root.render(<App />);
  });
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await new Promise((r) => setTimeout(r, 50));
  });
}

const wait = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 300));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
};

describe("每一頁都能打開", () => {
  it.each([
    ["#/", "AT字幕神器"],
    ["#/translate", "雙語字幕翻譯"],
    ["#/sync", "時間軸同步"],
    ["#/resize", "雙語字幕大小"],
    ["#/correct", "錯字修正"],
    ["#/exactsub", "subtitlex.streamlit.app"],
    ["#/transcribe", "影音轉字幕"],
    ["#/whisper", "Gemini Transcribe 1"],
  ])("%s", async (hash, text) => {
    await go(hash);
    await wait(() => container.textContent!.includes(text));
  });
});

describe("雙語字幕翻譯介面", () => {
  it("上傳、翻譯、切換格式到下載", async () => {
    const raw = readFileSync(resolve(process.cwd(), "src/test/fixtures/sample.srt"));
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/models")) {
          return new Response(JSON.stringify({ object: "list", data: [{ id: "gpt-5.2", object: "model", created: 0, owned_by: "x" }, { id: "whisper-1", object: "model", created: 0, owned_by: "x" }] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        const body = JSON.parse(String(init!.body));
        const data = JSON.parse(body.messages.at(-1).content.split("(JSON):\n")[1].split("\n\n請直接")[0]);
        const out = { translations: data.map((d: { id: string; text: string }) => ({ id: d.id, original: d.text, 廣東話口語: "粵:" + d.text, 英文: "EN:" + d.text })) };
        return new Response(JSON.stringify({ id: "c", object: "chat.completion", created: 0, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(out) } }] }), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    setKey("openai", "sk-test");
    await go("#/translate");
    await wait(() => !!container.querySelector("input[type=file]"));
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    const file = new File([raw], "sample.srt", { type: "application/x-subrip" });
    await act(async () => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const start = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "開始翻譯")!;
    await wait(() => !start().disabled);
    await act(async () => start().click());
    await wait(() => container.textContent!.includes("完成，共 45 條"), 15000);
    const preview = container.querySelector<HTMLTextAreaElement>("textarea.preview")!;
    expect(preview.value.split("\n").slice(0, 4)).toEqual(["1", preview.value.split("\n")[1], expect.stringContaining("第1句"), expect.stringContaining("粵:第1句")]);
    const select = Array.from(container.querySelectorAll("select")).at(-1)!;
    await act(async () => {
      select.value = "2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value.split("\n")[2]).toContain("粵:");
    expect(container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value.split("\n")[3]).toContain("EN:");
  }, 20000);
});
