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
    ["#/exactsub", "ElevenLabs 抓出每個字的時間"],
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

describe("ExactSub 介面", () => {
  it("上傳、轉錄、斷句、對齊、轉繁體到下載", async () => {
    const text = "今天我们去吉隆坡吃饭然后回家";
    const words = [{ text, start: 0, end: 7, type: "word", characters: Array.from(text).map((c, i) => ({ text: c, start: i * 0.5, end: i * 0.5 + 0.5 })) }];
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      return new Response(JSON.stringify({ text, audio_duration: 7, words }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        seen.push(url);
        const out = JSON.stringify({ lines: ["今天我们去吉隆坡", "吃饭然后回家"] });
        return new Response(
          JSON.stringify({ id: "r", object: "response", created_at: 0, status: "completed", model: "gpt-4.1", output: [{ type: "message", id: "m", role: "assistant", status: "completed", content: [{ type: "output_text", text: out, annotations: [] }] }], usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      setKey("openai", "sk-test");
      setKey("elevenlabs", "el-test");
      await go("#/exactsub");
      await wait(() => !!container.querySelector("input[type=file]"));
      const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
      await act(async () => {
        Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp3", { type: "audio/mpeg" })], configurable: true });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const start = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "開始產生字幕")!;
      await wait(() => !!start() && !start().disabled);
      await act(async () => start().click());
      await wait(() => container.textContent!.includes("字幕做好了"), 15000);
      const rows = Array.from(container.querySelectorAll("table.cues tbody tr")).map((r) => Array.from(r.querySelectorAll("td")).map((td) => td.textContent));
      expect(rows).toEqual([
        ["1", "00:00:00,000", "00:00:04,000", "今天我們去吉隆坡"],
        ["2", "00:00:04,000", "00:00:07,000", "吃飯然後回家"],
      ]);
      expect(container.textContent).toContain("對齊匹配率 100.0%");
      expect(seen[0]).toBe("https://api.elevenlabs.io/v1/speech-to-text");
      expect(seen.some((u) => u.endsWith("/v1/responses"))).toBe(true);
      expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "只重新斷句")).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);
});

describe("API key 面板", () => {
  it("輸入後自動檢查，顯示有效或無效", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return new Response("{}", { status: url.includes("groq") ? 401 : 200 });
    }) as typeof fetch;
    try {
      await go("#/translate");
      const btn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("API Key"))!;
      await act(async () => btn.click());
      await wait(() => !!document.querySelector(".drawer"));
      const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(".drawer input[type=password]"));
      const setVal = async (el: HTMLInputElement, v: string) => {
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
          setter.call(el, v);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });
      };
      await setVal(inputs[0], "sk-good"); // OpenAI
      await setVal(inputs[3], "gsk-bad"); // Groq
      await wait(() => document.querySelectorAll(".key-status.valid").length === 1 && document.querySelectorAll(".key-status.invalid").length === 1, 4000);
      expect(document.querySelector(".key-msg.invalid")?.textContent).toContain("Groq 說這把 key 無效");
    } finally {
      globalThis.fetch = realFetch;
      document.querySelector<HTMLButtonElement>(".drawer .icon-btn")?.click();
    }
  }, 10000);
});
