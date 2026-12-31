// 在 jsdom 裡開每一頁，並從介面跑一次完整的雙語翻譯（假的 API）
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setKey, clearKeys } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { clearHistory, listHistory } from "../lib/history";
import { clearPending, loadPendings } from "../lib/pending";
import { clearWork } from "../lib/work";

// jsdom 沒有 Web Audio：解碼改成直接給 7 秒的靜音
vi.mock("../lib/audio", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/audio")>();
  return { ...real, decodeToMono16k: async () => new Float32Array(16000 * 7) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // 走「整份清單」和打開的設定；預設的「看一遍」在 watch-ui.test.tsx
  localStorage.setItem("atsub.setupOpen", "on");
  localStorage.setItem("atsub.proofView", "list");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  act(() => root.unmount());
  for (const p of await loadPendings()) await clearPending(p.key);
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  window.location.hash = "";
  clearWork();
  void clearHistory();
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
    ["#/", "Audit 網頁版"],
    ["#/translate", "雙語字幕翻譯"],
    ["#/sync", "時間軸同步"],
    ["#/resize", "雙語字幕大小"],
    ["#/correct", "錯字修正"],
    ["#/clips", "不用重新轉錄"],
    ["#/exactsub", "開始做字幕"],
    ["#/transcribe", "影音轉字幕"],
    ["#/whisper", "開始做字幕"],
  ])("%s", async (hash, text) => {
    await go(hash);
    await wait(() => container.textContent!.includes(text));
  });
});

describe("雙語字幕翻譯介面", () => {
  it("上傳、翻譯（預設 Claude Opus 5.5）、切換格式到下載", async () => {
    const claudeModels: string[] = [];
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
        if (url.endsWith("/v1/messages")) {
          claudeModels.push(body.model);
          return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ id: "c", object: "chat.completion", created: 0, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(out) } }] }), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    setKey("anthropic", "sk-ant-test");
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
    expect(claudeModels.length).toBeGreaterThan(0);
    expect(new Set(claudeModels)).toEqual(new Set(["claude-opus-5-5"]));
    const preview = container.querySelector<HTMLTextAreaElement>("textarea.preview")!;
    expect(preview.value.split("\n").slice(0, 4)).toEqual(["1", preview.value.split("\n")[1], expect.stringContaining("第1句"), expect.stringContaining("粵:第1句")]);
    // 自己選第一行、第二行放什麼
    const row = (n: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${n}"]`)!;
    const pick = async (n: string, v: string) =>
      act(async () => {
        row(n).value = v;
        row(n).dispatchEvent(new Event("change", { bubbles: true }));
      });
    const lines = () => container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value.split("\n");
    expect(Array.from(row("第一行").options).map((o) => o.value)).toEqual(["原文", "廣東話口語", "英文"]);
    expect(Array.from(row("第二行").options).map((o) => o.textContent)).toEqual(["原文（上傳的字幕）", "廣東話口語", "英文", "不要第二行"]);
    // 第一行選了第二行的語言：兩行對調
    await pick("第一行", "廣東話口語");
    expect(lines()[2]).toContain("粵:");
    expect(lines()[3]).not.toContain("粵:");
    expect(lines()[3]).toContain("第1句");
    await pick("第二行", "英文");
    expect(lines()[2]).toContain("粵:");
    expect(lines()[3]).toContain("EN:");
    // 不要第二行：每句只剩一行
    await pick("第二行", "");
    expect(lines().slice(0, 5)).toEqual(["1", lines()[1], expect.stringContaining("粵:第1句"), "", "2"]);
    // 沒有馬來文就不給選 CCY 深藍字
    expect(container.textContent).not.toContain("深藍字（CCY 定稿）");
    // 翻好就存進「紀錄」
    let saved: Awaited<ReturnType<typeof listHistory>> = [];
    await wait(() => (void listHistory().then((l) => (saved = l)), saved.some((e) => e.tool === "translate")));
    expect(saved.find((e) => e.tool === "translate")).toMatchObject({ sourceName: "sample.srt", lines: 45, service: "Claude claude-opus-5-5" });
  }, 20000);
});

function elevenWords(text: string, gapAfter: number[] = []) {
  // 每個字 0.25 秒；gapAfter 裡的位置後面多停 0.8 秒
  let t = 0;
  return Array.from(text).map((c, i) => {
    const w = { text: c, start: t, end: t + 0.25, type: "word" };
    t += 0.25 + (gapAfter.includes(i) ? 0.8 : 0);
    return w;
  });
}

const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
const clickText = async (label: string) => {
  await wait(() => !!button(label) && !button(label)!.disabled);
  await act(async () => button(label)!.click());
};
const pickProvider = async (name: string, group = "轉錄服務") => {
  const list = container.querySelector(`[aria-label="${group}"]`)!;
  const b = Array.from(list.querySelectorAll<HTMLButtonElement>("button.provider")).find((x) => x.textContent!.includes(name))!;
  await act(async () => b.click());
};

/** 準備（放影片、選轉錄服務和做法）→ 開始 → 校對 */
async function uploadAndRun(hash: string, opts: { opus?: boolean; dualWith?: string } = {}) {
  await go(hash);
  await wait(() => !!container.querySelector("input[type=file]"));
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  // 選好檔案自動到第二步
  await wait(() => !!container.querySelector(".drop.has-file"));
  await pickProvider("ElevenLabs");
  if (opts.opus) {
    const card = Array.from(container.querySelectorAll<HTMLButtonElement>("button.mode-card")).find((b) => b.textContent!.includes("Claude Opus"))!;
    await act(async () => card.click());
  }
  if (opts.dualWith) {
    // 第二家比對預設就是開的
    expect(container.querySelector<HTMLInputElement>('input[aria-label="再請一家轉錄當參考"]')!.checked).toBe(true);
    await pickProvider(opts.dualWith, "第二家轉錄服務");
  }
  await clickText("開始做字幕");
  await wait(() => !!container.querySelector(".cue-list"), 15000);
}

async function toDownload() {
  await clickText("去下載");
  await wait(() => !!container.querySelector('section[aria-label="下載"]'));
}

const cueTexts = () => Array.from(container.querySelectorAll<HTMLInputElement>(".cue-text")).map((i) => i.value);
const srtText = () => container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value;

describe("影音轉字幕（合併 ExactSub）", () => {
  it("預設最準確；缺 key 時停在選的做法、說清楚缺哪把，不會卡住；只有 Claude 的 key 就走分步", async () => {
    setKey("elevenlabs", "el-test");
    await go("#/transcribe");
    await wait(() => !!container.querySelector("input[type=file]"));
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => !!container.querySelector(".drop.has-file"));
    const picked = () => container.querySelector('.mode-card[aria-checked="true"]')!.textContent;
    expect(picked()).toContain("最準確");
    expect(container.querySelector(".need-key")!.textContent).toContain("還需要 OpenAI 的 API Key");
    expect(container.textContent).toContain("先不填也可以開始：這次只轉錄、依停頓斷句");
    const start = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "開始做字幕")!;
    expect(start.disabled).toBe(false);
    await act(async () => setKey("anthropic", "sk-ant-test"));
    expect(picked()).toContain("Claude Opus");
    expect(container.textContent).toContain("還沒有第二家轉錄服務的 key，這次只用一家");
    await act(async () => setKey("groq", "gq-test"));
    expect(container.textContent).toContain("Gemini 還沒填 key，這次改用 Groq Whisper 當第二家");
    clearKeys();
  });

  it("三家分工：預設主稿 ElevenLabs、對照 Gemini、第三家 GPT Transcribe；缺 OpenAI key 退回兩家並說明；時間範圍格式不對不能開始", async () => {
    localStorage.removeItem("atsub.transcribeProvider");
    localStorage.removeItem("atsub.thirdListen");
    localStorage.setItem("atsub.plan", "steps");
    setKey("elevenlabs", "el-test");
    setKey("google", "g-test");
    setKey("anthropic", "sk-ant-test");
    await go("#/transcribe");
    await wait(() => !!container.querySelector("input[type=file]"));
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => !!container.querySelector(".drop.has-file"));
    const main = container.querySelector('[aria-label="轉錄服務"] button[aria-checked="true"]')!;
    expect(main.textContent).toContain("ElevenLabs");
    const second = container.querySelector('[aria-label="第二家轉錄服務"] button[aria-checked="true"]')!;
    expect(second.textContent).toContain("Gemini");
    const thirdSwitch = container.querySelector<HTMLInputElement>('input[aria-label="再請 GPT Transcribe 聽一次"]')!;
    expect(thirdSwitch.checked).toBe(true);
    expect(container.textContent).toContain("還沒填 OpenAI 的 key，這次用兩家加 Claude Opus");
    const roles = () => container.querySelector('[aria-label="這次的分工"]')!.textContent!;
    expect(roles()).toContain("主稿：ElevenLabs（文字、逐字時間、說話者）");
    expect(roles()).not.toContain("第三家");
    await act(async () => setKey("openai", "sk-test"));
    expect(container.textContent).not.toContain("還沒填 OpenAI 的 key");
    expect(roles()).toContain("第三家：GPT Transcribe（也獨立聽一次，交叉比對）");
    expect(roles()).toContain("重聽：");
    expect(roles()).toContain("直接套用；沒把握的才請你聽");
    // 關掉第三家：記在瀏覽器
    await act(async () => thirdSwitch.click());
    expect(roles()).not.toContain("第三家");
    expect(localStorage.getItem("atsub.thirdListen")).toBe("off");
    // 進階：時間範圍
    const ranges = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="只跑這幾段的時間範圍"]')!;
    const setVal = async (el: HTMLTextAreaElement, v: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const start = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "開始做字幕")!;
    await setVal(ranges, "11:00-9:00");
    expect(container.textContent).toContain("結束時間要比開始晚");
    expect(start().disabled).toBe(true);
    await setVal(ranges, "9:00–11:00\n23:20–26:20");
    expect(container.textContent).toContain("只送 9:00–11:00、23:20–26:20，共 5:00");
    // 填了範圍就是測試模式：按一次就跑完整條流程
    expect(container.textContent).toContain("這是測試模式");
    const testStart = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "開始測試這幾段")!;
    expect(testStart.disabled).toBe(false);
    clearKeys();
    localStorage.removeItem("atsub.thirdListen");
  });

  it("沒有寫字幕的 key，只依停頓斷句：連講兩三次的字也只留一次，和有 key 的流程一樣", async () => {
    const text = "一個被被被看到。你等住你等住我来";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ text, words: elevenWords(text, [7]) }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await uploadAndRun("#/transcribe");
      expect(cueTexts()).toEqual(["一個被看到", "你等住我來"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("CCY 長影片：依停頓斷句、轉繁體、不加標點、句句相接，預覽可以合併", async () => {
    const text = "對，今天我们去吉隆坡吃饭。然后回家";
    const words = elevenWords(text, [0, 12]);
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seen.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ text, words }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await uploadAndRun("#/transcribe");
      expect(seen[0]).toContain("api.elevenlabs.io");
      expect(container.textContent).toContain("CCY 長影片");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯", "然後回家"]);
      // 合併第 2、3 句
      const mergeBtn = container.querySelectorAll<HTMLButtonElement>('button[aria-label="和下一句合併"]')[1];
      await act(async () => mergeBtn.click());
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯然後回家"]);
      expect(container.textContent).toContain("有修改");
      // 預覽上有字幕層：跳到第 2 句
      await act(async () => container.querySelectorAll<HTMLElement>(".cue-row")[1].click());
      expect(container.querySelector('[data-testid="sub-overlay"]')!.textContent).toBe("今天我們去吉隆坡吃飯然後回家");
      await toDownload();
      const srt = srtText();
      expect(srt).not.toMatch(/[，。]/);
      // 「對」每句最短 0.8 秒，延長後和下一句只差 0.5 秒（不到 0.6 秒），就接到下一句。逗號的時間是停頓，不算進下一句
      expect(srt.split("\n").slice(0, 3)).toEqual(["1", "00:00:00,000 --> 00:00:01,300", "對"]);
      expect(srt).toContain("今天我們去吉隆坡吃飯然後回家");
      // 下載後存進「紀錄」，內容是下載的那份
      const realUrl = URL.createObjectURL;
      const realClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = () => "blob:test";
      HTMLAnchorElement.prototype.click = () => {};
      await clickText("下載 SRT");
      URL.createObjectURL = realUrl;
      HTMLAnchorElement.prototype.click = realClick;
      let saved: Awaited<ReturnType<typeof listHistory>> = [];
      await wait(() => (void listHistory().then((l) => (saved = l)), saved.some((e) => e.tool === "transcribe")), 4000);
      const rec = saved.find((e) => e.tool === "transcribe")!;
      expect(rec).toMatchObject({ sourceName: "clip.mp4", lines: 2, preset: "ccy-long" });
      expect(rec.service).toContain("ElevenLabs");
      expect(rec.files[0].content).toBe(srt);
      // 回到校對，改過的字幕還在
      await clickText("回去看字幕");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯然後回家"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);

  it("像文字編輯器一樣改斷點：Enter 從游標切開、開頭按刪除併到上一句、輸入法選字時不動", async () => {
    const text = "對，今天我们去吉隆坡吃饭。然后回家";
    const words = elevenWords(text, [0, 12]);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ text, words }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const line = (i: number) => container.querySelectorAll<HTMLInputElement>(".cue-text")[i];
    const key = async (el: HTMLInputElement, k: string, extra: KeyboardEventInit = {}) => {
      await act(async () => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }));
      });
    };
    try {
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await uploadAndRun("#/transcribe");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯", "然後回家"]);
      // 第 2 句「吉隆坡」後面按 Enter：切成兩句，游標跑到新的一句開頭
      let el = line(1);
      await act(async () => el.focus());
      expect(container.textContent).toContain("改字中");
      el.setSelectionRange(8, 8);
      await key(el, "Enter");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡", "吃飯", "然後回家"]);
      expect(document.activeElement).toBe(line(2));
      expect(line(2).selectionStart).toBe(0);
      // 輸入法選字中按 Enter 不切
      await key(line(2), "Enter", { isComposing: true } as KeyboardEventInit);
      expect(cueTexts()).toHaveLength(4);
      // 「吃飯」開頭按刪除：併回上一句，游標停在接縫
      await key(line(2), "Backspace");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯", "然後回家"]);
      expect(document.activeElement).toBe(line(1));
      expect(line(1).selectionStart).toBe(8);
      // 句尾按 Delete：把下一句併進來
      el = line(1);
      el.setSelectionRange(el.value.length, el.value.length);
      await key(el, "Delete");
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡吃飯然後回家"]);
      // 復原兩次回到原本
      await key(line(1), "z", { ctrlKey: true });
      await key(line(1), "z", { ctrlKey: true });
      expect(cueTexts()).toEqual(["對", "今天我們去吉隆坡", "吃飯", "然後回家"]);
      // 行首按 ← 到上一句的行尾；行尾按 → 到下一句的行首；中間按 ← 不跳行
      el = line(2);
      await act(async () => el.focus());
      el.setSelectionRange(0, 0);
      await key(el, "ArrowLeft");
      expect(document.activeElement).toBe(line(1));
      expect(line(1).selectionStart).toBe(line(1).value.length);
      await key(line(1), "ArrowRight");
      expect(document.activeElement).toBe(line(2));
      expect(line(2).selectionStart).toBe(0);
      line(2).setSelectionRange(1, 1);
      await key(line(2), "ArrowLeft");
      expect(document.activeElement).toBe(line(2));
      // 輸入法選字中不跳行
      line(2).setSelectionRange(0, 0);
      await key(line(2), "ArrowLeft", { isComposing: true } as KeyboardEventInit);
      expect(document.activeElement).toBe(line(2));
      // ↓ 到下一句，Esc 回到播放鍵
      await act(async () => line(1).focus());
      await key(line(1), "ArrowDown");
      expect(document.activeElement).toBe(line(2));
      await key(line(2), "Escape");
      expect(container.textContent).not.toContain("改字中");
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);

  it("舊的 #/exactsub 網址：直接用 Claude 模式；只有一家時只把有數字、人名的句子交給 Claude 判斷，帶名詞表", async () => {
    const text = "今天我们花了五十块去吉隆坡";
    const words = elevenWords(text);
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seen.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ text, words }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    let sent = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (input, init) => {
        seen.push(String(input instanceof Request ? input.url : input));
        const raw = String(init?.body ?? "");
        // 整集通讀：沒有要改的；sent 只記判斷的請求
        if (JSON.parse(raw).output_config.format.schema.properties.fixes) return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ fixes: [] }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
        sent = raw;
        const ids: string[] = JSON.parse(sent).output_config.format.schema.properties.lines.items.properties.id.enum;
        const lines = ids.map((id) => ({ id, pick: "none", text: "今天我們花了五十塊去吉隆坡？", lang: "zh", confidence: "high", reason: "問句" }));
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      setKey("anthropic", "sk-ant-test");
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await uploadAndRun("#/exactsub");
      expect(seen.some((u) => u.endsWith("/v1/messages"))).toBe(true);
      expect(sent).toContain("要定稿的句子");
      expect(JSON.parse(sent).messages[0].content).toContain("A：今天我們花了五十塊去吉隆坡");
      expect(sent).not.toContain("B：");
      expect(sent).toContain("種族奇事"); // CCY 預設的專有名詞表
      expect(cueTexts()[0].endsWith("？")).toBe(true);
      expect(container.textContent).toContain("AI 已經處理好");
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);

  it("Claude Opus 加第二家參考：全部先套用，只列要確認的；鍵盤操作；顯示費用", async () => {
    const text = "今天我们去吉隆波吃饭然后回家";
    const words = elevenWords(text, [7]);
    const gWords = Array.from("今天我们去吉隆坡吃饭然后回去").map((c, i) => ({ type: "word_info", text: c, start_offset: i * 0.25 + (i > 7 ? 0.8 : 0), end_offset: i * 0.25 + 0.25 + (i > 7 ? 0.8 : 0) }));
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      const json = url.includes("googleapis") ? { outputs: [{ type: "transcription", content: gWords }] } : { text, words };
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    let sent = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        const raw = String(init?.body ?? "");
        if (JSON.parse(raw).output_config.format.schema.properties.fixes) return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ fixes: [] }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
        sent = raw;
        // Opus 只能選 A（主稿）、B（對照）或在候選的字裡合併
        const lines = [
          { id: "l0001", pick: "B", text: "", lang: "zh", confidence: "high", reason: "地名" },
          { id: "l0002", pick: "B", text: "", lang: "zh", confidence: "low", reason: "兩家聽到的不同" },
        ];
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      setKey("elevenlabs", "el-test");
      setKey("google", "g-test");
      setKey("anthropic", "sk-ant-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      localStorage.removeItem("atsub.shortcuts");
      await uploadAndRun("#/transcribe", { opus: true, dualWith: "Gemini" });
      expect(seen.some((u) => u.includes("api.elevenlabs.io"))).toBe(true);
      expect(seen.some((u) => u.includes("googleapis"))).toBe(true);
      expect(JSON.parse(sent).messages[0].content).toContain("B：今天我們去吉隆坡"); // 第二家的字有送給 Claude（已轉繁體）
      // AI 的寫法都已經套用；一打開只列沒把握的那一句
      expect(container.textContent).toContain("AI 已經處理好 2 句，剩 1 句沒把握，請你聽一下");
      expect(cueTexts()).toEqual(["吃飯然後回去"]);
      expect(container.querySelector(".level-chip")!.textContent).toBe("信心低");
      expect(container.querySelector(".heard")!.textContent).toContain("「吃飯然後回家」");
      expect(button("做雙語")).toBeTruthy();
      await clickText("沒問題");
      expect(container.textContent).toContain("AI 已經處理好 2 句，沒有要看的句子");
      expect(cueTexts()).toEqual(["今天我們去吉隆坡", "吃飯然後回去"]);
      // 復原：那一句又變成要確認
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyZ", key: "z", ctrlKey: true, bubbles: true })));
      expect(container.textContent).toContain("剩 1 句沒把握");
      await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".view-tab")).find((b) => b.textContent!.startsWith("全部"))!.click());
      // 鍵盤：↑↓ 選句；選到 AI 改過的句子才說原本聽成什麼
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowUp", key: "ArrowUp", bubbles: true })));
      expect(container.querySelector(".ai-note")!.textContent).toContain("今天我們去吉隆波");
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowDown", key: "ArrowDown", bubbles: true })));
      expect(container.querySelectorAll(".cue-row")[1].className).toContain("selected");
      // 影片播不了：說明原因，改播解出的聲音
      await act(async () => container.querySelector("video")!.dispatchEvent(new Event("error")));
      expect(container.textContent).toContain("瀏覽器播不了這支影片的畫面");
      expect(container.querySelector("video")).toBeNull();
      expect(container.querySelector("audio")).not.toBeNull();
      // 回到準備：顯示費用估算（7 秒的檔案）
      await clickText("回到準備");
      await wait(() => container.textContent!.includes("這次大概"));
      expect(container.textContent).toContain("ElevenLabs");
      expect(container.textContent).toContain("價格查於 2026-12-20");
      expect(container.textContent).toContain("Gemini Transcribe 1 照 Google 官方的估算");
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
      const btn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("自己的 AI key"))!;
      await act(async () => btn.click());
      await wait(() => !!document.querySelector(".drawer"));
      expect(document.querySelectorAll(".drawer input[type=password]")).toHaveLength(0); // 預設關著
      await act(async () => document.querySelector<HTMLInputElement>('.drawer [role="switch"]')!.click());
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

describe("CCY 長影片字幕標準", () => {
  it("影音轉字幕：自動套用用字表，交片前檢查列出問題，點一下跳到那一句", async () => {
    const text = "你在說什麽嗯";
    const words = elevenWords(text, [4]);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ text, words }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await uploadAndRun("#/transcribe");
      expect(cueTexts()).toEqual(["你在說什麼", "嗯"]);
      const panel = () => container.querySelector<HTMLDetailsElement>("[data-testid=check-panel]")!;
      await wait(() => !!panel() && panel().textContent!.includes("1 句只有語助詞"));
      expect(panel().querySelector("summary")!.textContent).toContain("自動檢查：");
      // 預設收起來
      expect(panel().open).toBe(false);
      expect(panel().textContent).toContain("第二行由母語同事看過");
      const item = Array.from(panel().querySelectorAll<HTMLButtonElement>("button.check-item")).find((b) => b.textContent!.includes("第 2 句"))!;
      await act(async () => item.click());
      expect(container.querySelectorAll(".cue-row")[1].className).toContain("selected");
      // 下載步驟也有；點問題回到校對
      await toDownload();
      expect(panel().textContent).toContain("1 句只有語助詞");
      await act(async () => panel().querySelector<HTMLButtonElement>("button.check-item")!.click());
      await wait(() => !!container.querySelector(".cue-list"));
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);

  it("斷句規則面板可以改馬來文規則、用字表、語助詞，恢復預設全部還原", async () => {
    const { getPreset, basePreset } = await import("../lib/presets");
    localStorage.setItem("atsub.preset", "ccy-long");
    await go("#/transcribe");
    await wait(() => !!container.querySelector("input[type=file]"));
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => !!container.querySelector(".drop.has-file"));
    const field = (label: string) => container.querySelector<HTMLInputElement & HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      await act(async () => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    expect(field("規則：第二行最多字元").value).toBe("50");
    await setVal(field("規則：第二行最多字元"), "36");
    await setVal(field("規則：用字表"), "什麽=什麼\n部份=部分");
    await setVal(field("規則：語助詞"), "嗯, 啊，喔");
    await setVal(field("規則：第二行規則"), "句尾不加句號\n統一用 saja");
    const p = getPreset("ccy-long");
    expect(p.malay).toEqual({ ...basePreset("ccy-long").malay, maxChars: 36, rules: ["句尾不加句號", "統一用 saja"] });
    expect(p.variants).toBe("什麽=什麼\n部份=部分");
    expect(p.fillers).toEqual(["嗯", "啊", "喔"]);
    expect(container.textContent).toContain("第二行最多 36 個字元");
    await clickText("恢復 CCY 長影片 的預設規則");
    expect(getPreset("ccy-long")).toEqual(basePreset("ccy-long"));
    expect(field("規則：第二行最多字元").value).toBe("50");
    expect(field("規則：語助詞").value).toBe("嗯, 哦, 對, 喔, 噢");
  });

  it("雙語翻譯：從 CCY 長影片接過來預設套用標準，中文行照原樣保留、只翻馬來文，太長和沒照對照表的再修一次，翻完列出交片前檢查", async () => {
    const { handOff } = await import("../lib/srt");
    const srt =
      "1\n00:00:01,000 --> 00:00:02,000\n小胖要去嗎？\n\n2\n00:00:02,000 --> 00:00:04,000\n我們走吧\n\n3\n00:00:05,000 --> 00:00:06,500\n香蕉飛去開會了\n";
    handOff("clip.srt", srt, "ccy-long");
    const bodies: Record<string, any>[] = [];
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init!.body));
        bodies.push(body);
        const user = body.messages.at(-1).content as string;
        let out: unknown;
        if (user.startsWith("修正以下字幕")) {
          out = { items: [{ id: "1", ms: "Lim Li nak pergi?" }] };
        } else {
          // 故意把中文也改掉，程式要忽略
          out = {
            items: [
              { id: "1", ms: "Xiao Pang nak pergi?", zh: "小胖，要去嗎？", cont: false, unclear: "" },
              { id: "2", ms: "jom pergi.", zh: "我們走吧。", cont: false, unclear: "" },
              { id: "3", ms: "", zh: "", cont: false, unclear: "香蕉不會開會，可能聽錯" },
            ],
          };
        }
        return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    setKey("anthropic", "sk-ant-test");
    await go("#/translate");
    const std = () => Array.from(container.querySelectorAll<HTMLLabelElement>("label.check")).find((l) => l.textContent!.includes("套用 CCY 長影片標準"))?.querySelector("input");
    await wait(() => !!std());
    expect(std()!.checked).toBe(true);
    // 語體預設正式
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="第二行的人稱和語體"]')!.value).toBe("formal");
    const start = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "開始翻譯")!;
    await wait(() => !start().disabled);
    await act(async () => start().click());
    await wait(() => container.textContent!.includes("完成，共 3 條"), 15000);
    expect(bodies[0].system).toContain("馬來文的寫法：");
    expect(bodies[0].system).toContain("awak");
    const first = bodies[0].messages.at(-1).content as string;
    expect(first).toContain("小胖 → Lim Li");
    const sent = JSON.parse(first.split("(JSON):\n")[1].split("\n\n請直接")[0]);
    expect(sent.map((d: { max: number }) => d.max)).toEqual([35, 50, 50]);
    expect(sent.map((d: { sec: number }) => d.sec)).toEqual([1, 2, 1.5]);
    // 第二次是修正請求：只送沒照對照表的第 1 句
    expect(bodies).toHaveLength(2);
    const fix = JSON.parse((bodies[1].messages.at(-1).content as string).split("(JSON):\n")[1].split("\n\n請直接")[0]);
    expect(fix.map((d: { id: string }) => d.id)).toEqual(["1"]);
    const preview = container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value;
    expect(preview).toContain("小胖要去嗎？</font>\n<font color=#32347CFF>Lim Li nak pergi?");
    expect(preview).toContain("我們走吧</font>\n<font color=#32347CFF>Jom pergi</font>");
    expect(preview).toContain("香蕉飛去開會了</font>\n<font color=#32347CFF>[要確認]</font>");
    // 預設上中文、下馬來文、深藍字；取消深藍字就是純文字
    expect([...container.querySelectorAll<HTMLSelectElement>('select[aria-label="第一行"], select[aria-label="第二行"]')].map((x) => x.value)).toEqual(["繁體中文", "馬來語"]);
    const blue = Array.from(container.querySelectorAll<HTMLLabelElement>("label.check")).find((l) => l.textContent!.includes("深藍字（CCY 定稿）"))!.querySelector("input")!;
    expect(blue.checked).toBe(true);
    await act(async () => blue.click());
    expect(container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value).toContain("我們走吧\nJom pergi");
    const panel = container.querySelector<HTMLDetailsElement>("[data-testid=check-panel]")!;
    await wait(() => panel.textContent!.includes("翻譯要確認"));
    expect(panel.textContent).toContain("香蕉不會開會");
    // 只列出來，不能點；下載不受影響
    expect(panel.querySelector("button.check-item")).toBeNull();
    expect(Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "下載 SRT")!.disabled).toBe(false);
  }, 20000);
});

describe("轉錄品質：人名、影片資訊、混講", () => {
  it("沒填這集人名時提醒一次但不擋；填了人名、節目和內容會送給轉錄服務和 Claude", async () => {
    const text = "今天我们和Amira去吃饭";
    const words = elevenWords(text);
    const realFetch = globalThis.fetch;
    let form: FormData | null = null;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      form = init?.body as FormData;
      return new Response(JSON.stringify({ text, words }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    let system = "";
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        system = (body.system ?? []).map((b: { text: string }) => b.text).join("\n");
        const ids: string[] = body.output_config.format.schema.properties.lines.items.properties.id.enum;
        const lines = ids.map((id) => ({ id, pick: "A", text: "", lang: "zh", confidence: "high", reason: "名字對" }));
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      setKey("anthropic", "sk-ant-test");
      setKey("elevenlabs", "el-test");
      localStorage.setItem("atsub.preset", "ccy-long");
      await go("#/transcribe");
      await wait(() => !!container.querySelector("input[type=file]"));
      const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
      await act(async () => {
        Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await wait(() => !!container.querySelector(".drop.has-file"));
      await pickProvider("ElevenLabs");
      // CCY 長影片預設用混講
      expect(container.querySelector<HTMLSelectElement>('select[aria-label="語言"]')!.value).toBe("zh+ms");
      expect(container.querySelector('input[aria-label="這一集的人名"]')!.getAttribute("placeholder")).toContain("最常被聽錯");
      // 不擋：開始按鈕還是可以按
      expect(button("開始做字幕")!.disabled).toBe(false);
      const type = async (label: string, value: string) => {
        const el = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
          setter.call(el, value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });
      };
      await type("這一集的人名", "Amira, Kenji");
      await type("節目名", "示範節目");
      await type("這支影片在講什麼", "大家聊約會遲到");
      await clickText("開始做字幕");
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      // 人名排在專有名詞最前面
      expect(form!.getAll("keyterms").slice(0, 2)).toEqual(["Amira", "Kenji"]);
      // 有人名的句子交給 Claude 判斷：節目、內容放在節目背景，這集人名排在名詞表最前面，原話照實寫（混講）
      expect(system).toContain("節目：示範節目");
      expect(system).toContain("這集在講：大家聊約會遲到");
      expect(system).toContain("：Amira、Kenji");
      expect(system).toContain("原話照實寫");
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 20000);
});
