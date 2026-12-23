// 鏡頭自動貼齊走整頁：人調過的時間不動、復原、切過的句子、先下載後貼齊、重新斷句、從紀錄打開。切點表是假的，句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { clearKeys, setKey } from "../lib/keys";
import { getClientOverrides, setClientOverridesForTests } from "../lib/llm";
import { clearPending, loadPendings } from "../lib/pending";
import { clearWork, keepFile, loadWork, workSaved } from "../lib/work";
import { clearHistory, listHistory } from "../lib/history";
import { openEntry } from "../pages/History";
import { composeReply, listenReply } from "./helpers/fakeServices";

// jsdom 沒有 Web Audio：解碼改成直接給 12 秒的靜音
vi.mock("../lib/audio", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/audio")>();
  return { ...real, decodeToMono16k: async () => new Float32Array(16000 * 12) };
});

import { CUT_TABLE_VERSION, type CutTable, type ScanState } from "../lib/cutscan";
import { useEffect, useState } from "react";
const scan: { now: Partial<ScanState>; tell: Set<() => void> } = { now: { status: "scanning", progress: 0.3, table: null }, tell: new Set() };
vi.mock("../lib/useCutScan", () => ({
  useCutScan: () => {
    const [, bump] = useState(0);
    useEffect(() => {
      const f = () => bump((n) => n + 1);
      scan.tell.add(f);
      return () => void scan.tell.delete(f);
    }, []);
    return { status: "scanning", progress: 0, etaSec: 0, table: null, pause: () => {}, resume: () => {}, ...scan.now };
  },
}));
const table = (cuts: number[]): CutTable => ({ fileKey: "k", duration: 12, cuts, scanned: [[0, 12]], scannedUntil: 12, version: CUT_TABLE_VERSION });
const scanDone = (cuts: number[]) => act(async () => { scan.now = { status: "done", progress: 1, table: table(cuts) }; scan.tell.forEach((f) => f()); });
const scanBusy = () => { scan.now = { status: "scanning", progress: 0.3, table: null }; };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

let container: HTMLDivElement;
let root: Root;
const realFetch = globalThis.fetch;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
let blobs: Blob[] = [];

beforeEach(() => {
  // 走「整份清單」和打開的設定；預設的「看一遍」在 watch-ui.test.tsx
  localStorage.setItem("atsub.setupOpen", "on");
  localStorage.setItem("atsub.proofView", "list");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  blobs = [];
  URL.createObjectURL = ((b: Blob) => {
    blobs.push(b);
    return "blob:test";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  localStorage.setItem("atsub.preset", "ccy-long");
  localStorage.setItem("atsub.wait", "now");
  localStorage.removeItem("atsub.transcribeProvider");
  localStorage.removeItem("atsub.thirdListen");
  localStorage.removeItem("atsub.plan");
  localStorage.removeItem("atsub.flex");
  localStorage.removeItem("atsub.output.ccy-long");
  localStorage.removeItem("atsub.output.long");
});
afterEach(async () => {
  act(() => root.unmount());
  for (const p of await loadPendings()) await clearPending(p.key);
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  window.location.hash = "";
  clearWork();
  await workSaved();
  // 做過的影片會先問要不要接著：每個測試都從沒做過開始
  await clearHistory();
  keepFile(null);
  vi.restoreAllMocks();
});

const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 400));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
};
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
const clickText = async (label: string) => {
  await wait(() => !!button(label) && !button(label)!.disabled);
  await act(async () => button(label)!.click());
};
async function setValue(el: HTMLInputElement | HTMLTextAreaElement, v: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** ElevenLabs 的逐字結果（時間從這段聲音的開頭算） */
function eleven(parts: [string, number, number, string][]) {
  return parts.flatMap(([text, start, end, sp]) => {
    const toks = text.match(/[A-Za-z']+|\S/g)!;
    const per = (end - start) / toks.length;
    return toks.map((t, i) => ({ text: t, start: start + i * per, end: start + (i + 1) * per, type: "word", speaker_id: sp }));
  });
}
function gemini(parts: [string, number, number][]) {
  return parts.flatMap(([text, start, end]) => {
    const toks = text.match(/[A-Za-z']+|\S/g)!;
    const per = (end - start) / toks.length;
    return toks.map((t, i) => ({ type: "word_info", text: t, start_offset: start + i * per, end_offset: start + (i + 1) * per }));
  });
}

type Calls = { eleven: FormData[]; gemini: number; openai: FormData[]; listen: unknown[]; compose: string[]; judge: { system: string; user: string }[]; translate: string[][] };

/** 攔截三家轉錄和 Claude：第二句主稿寫馬來文、對照寫諧音中文（分歧），第三家和重聽都聽到馬來文，Opus 選 C */
function mockApis(): Calls {
  const calls: Calls = { eleven: [], gemini: 0, openai: [], listen: [], compose: [], judge: [], translate: [] };
  // 一次寫定稿：第二句講馬來文，寫成中文意思、沒把握；其他照主稿
  const write = (n: number, heard: string) => (n === 2 ? "?你要吃什麼？" : heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0]);
  const elWords = eleven([
    ["大家好我是Amira", 0, 1.5, "speaker_0"],
    ["kau nak makan apa", 2.5, 4, "speaker_1"],
    ["今天我们去夜市", 5, 9, "speaker_0"],
  ]);
  const gWords = gemini([
    ["大家好我是Amira", 0, 1.5],
    ["高那嗎看阿爸", 2.5, 4],
    ["今天我们去夜市", 5, 9],
  ]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("elevenlabs")) {
      calls.eleven.push(init!.body as FormData);
      return json({ text: "", words: elWords });
    }
    if (url.includes("googleapis")) {
      const written = typeof init?.body === "string" ? composeReply(JSON.parse(init.body), write) : null;
      if (written) {
        calls.compose.push(url);
        return json(written);
      }
      calls.gemini++;
      return json({ outputs: [{ type: "transcription", content: gWords }] });
    }
    if (url.endsWith("api.openai.com/v1/responses")) {
      const body = JSON.parse(String(init!.body));
      const written = composeReply(body, write);
      if (written) {
        calls.compose.push(url);
        return json(written);
      }
      calls.listen.push(body);
      return json(listenReply(body, (n) => (n === 2 ? { text: "kau nak makan apa", lang: "ms" } : null)));
    }
    if (url.includes("api.openai.com")) {
      calls.openai.push(init!.body as FormData);
      return json({ text: "kau nak makan apa", usage: { type: "duration", seconds: 6 } });
    }
    throw new Error(`沒有攔截到的網址：${url}`);
  }) as typeof fetch;
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (input, init) => {
      // 重聽、一次寫定稿（OpenAI、Gemini）也走這個注入的 fetch，轉給上面的假服務
      if (/api\.openai\.com|googleapis/.test(String(input instanceof Request ? input.url : input))) return globalThis.fetch(input, init);
      const body = JSON.parse(String(init?.body ?? "{}"));
      const claude = (text: string) =>
        new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      // 馬來文行預設用 OpenAI：system 在第一則，題目在第二則
      const gpt = /\/chat\/completions/.test(String(input instanceof Request ? input.url : input));
      const content = body.messages?.[gpt ? 1 : 0]?.content;
      const user = typeof content === "string" ? content : Array.isArray(content) ? content.map((b: { text?: string }) => b.text ?? "").join("") : "";
      // 交片步驟寫馬來文行：照每句要的寫（馬來文寫 Terjemahan、外語句的中文寫中文意思）
      const at = user.indexOf("翻譯以下字幕 (JSON):\n");
      if (at >= 0) {
        const items = JSON.parse(user.slice(at + "翻譯以下字幕 (JSON):\n".length).split("\n\n")[0]) as { id: string; need?: string[] }[];
        calls.translate.push(items.map((it) => it.id));
        const reply = (text: string) =>
          gpt
            ? new Response(JSON.stringify({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } })
            : claude(text);
        return reply(JSON.stringify({ items: items.map((it) => ({ id: it.id, ...(it.need?.includes("ms") ? { ms: `Terjemahan ${it.id}` } : {}), ...(it.need?.includes("zh") ? { zh: "中文意思" } : {}) })) }));
      }
      if (!body.output_config) return claude('{"items":[]}');
      calls.judge.push({ system: (body.system ?? []).map((b: { text: string }) => b.text).join("\n"), user: String(body.messages?.[0]?.content ?? "") });
      const ids: string[] = body.output_config.format.schema.properties.lines.items.properties.id.enum;
      const lines = ids.map((id) => (id === "l0002" ? { id, pick: "C", text: "", lang: "ms", confidence: "high", reason: "A 和 C 都是馬來文" } : { id, pick: "A", text: "", lang: "zh", confidence: "high", reason: "A 通順" }));
      return new Response(
        JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  return calls;
}

const KEYS = { elevenlabs: "el-secret-111", google: "AIza-secret-222", openai: "sk-proj-secret-333", anthropic: "sk-ant-secret-444" } as const;

/** 上傳 → 風格 → 第 3 步，填人名和「只跑這幾段」 */
async function toStep3(o: { ranges?: string; third?: boolean } = {}) {
  await toStep3Closed();
  if (o.third === false) await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="再請 GPT Transcribe 聽一次"]')!.click());
  if (o.ranges) await setValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="只跑這幾段的時間範圍"]')!, o.ranges);
}
async function toStep3Closed() {
  setKey("elevenlabs", KEYS.elevenlabs);
  setKey("google", KEYS.google);
  setKey("openai", KEYS.openai);
  setKey("anthropic", KEYS.anthropic);
  window.location.hash = "#/transcribe";
  await act(async () => root.render(<App />));
  await wait(() => !!container.querySelector("input[type=file]"));
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 })], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(() => !!container.querySelector(".drop.has-file"));
  await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, "Amira, Kenji");
}

async function lastBlobText(): Promise<string> {
  return blobs[blobs.length - 1].text();
}


const showAll = () => act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".view-tab")).find((b) => b.textContent!.startsWith("全部"))!.click());
const nap = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const stepTo = (label: string) => act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".stepper button")).find((b) => b.textContent!.includes(label))!.click());
async function begin(o: { output?: string } = {}) {
  scanBusy();
  if (o.output) localStorage.setItem("atsub.output.ccy-long", o.output);
  const calls = mockApis();
  await toStep3();
  await clickText("開始做字幕");
  await wait(() => !!container.querySelector(".cue-list"), 15000);
  await showAll();
  return calls;
}
async function setStart(row: number, t: number) {
  await act(async () => container.querySelectorAll<HTMLElement>(".cue-row")[row].click());
  const v = container.querySelector("video")!;
  Object.defineProperty(v, "currentTime", { configurable: true, writable: true, value: t });
  await act(async () => void v.dispatchEvent(new Event("seeked")));
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", code: "KeyI", bubbles: true })));
}

const note = () => container.querySelector('section[aria-label="下載"] .result-note')!.textContent!;
const msg = () => container.querySelector(".auto-cut-msg")?.textContent ?? "";
const starts = () => loadWork()!.cues.map((c) => c.start);
const ZH = JSON.stringify({ kind: "zh" });

describe("鏡頭自動貼齊：整頁", () => {
  beforeEach(() => void vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {}));
  afterEach(() => localStorage.removeItem("atsub.output.ccy-long"));

  it("人自己調過的時間，去下載頁、回準備頁都不會又被移走；下載的就是調好的", async () => {
    await begin({ output: ZH });
    await setStart(2, 5.3);
    await scanDone([2.2, 5.6]);
    await nap(600);
    expect(msg()).toContain("你已經自己調過時間");
    await clickText("去下載");
    await nap(700);
    expect(starts()[2]).toBe(5.3);
    expect(note()).not.toContain("貼齊鏡頭切換");
    await clickText("下載中文 SRT");
    expect(await lastBlobText()).toContain("00:00:05,300");
    await stepTo("準備");
    await nap(600);
    expect(starts()[2]).toBe(5.3);
  }, 40000);

  it("復原自動貼齊之後，下載頁不能說貼齊了", async () => {
    await begin({ output: ZH });
    const before = loadWork()?.cues.map((c) => c.start);
    await scanDone([2.2, 5.6]);
    await nap(600);
    expect(msg()).toContain("貼齊鏡頭切換");
    await clickText("復原");
    await nap(600);
    if (before) expect(starts()).toEqual(before);
    await clickText("去下載");
    expect(note()).not.toContain("貼齊鏡頭切換");
  }, 40000);

  it("切過的句子寫好翻譯，之後才貼齊：翻譯還在，可以直接下載", async () => {
    const calls = await begin();
    const box = container.querySelectorAll<HTMLInputElement>(".cue-text")[2];
    await act(async () => box.focus());
    box.setSelectionRange(2, 2);
    await act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    await act(async () => (document.activeElement as HTMLElement).blur());
    await nap(600);
    await clickText("寫馬來文");
    await wait(() => !!button("下載雙語 SRT") && !button("下載雙語 SRT")!.disabled, 6000);
    await nap(600);
    const was = loadWork()!.episode!.lines;
    const last = was[was.length - 1];
    await scanDone([last.start + 0.2]);
    await nap(700);
    const now = loadWork()!.episode!.lines;
    expect(now[now.length - 1].start).toBeCloseTo(last.start + 0.2, 3);
    expect(now.map((l) => [l.id, l.ms?.text])).toEqual(was.map((l) => [l.id, l.ms?.text]));
    expect(button("下載雙語 SRT")!.disabled).toBe(false);
    expect(calls.translate).toHaveLength(1);
  }, 40000);

  it("先下載、之後才貼齊：說剛才那份還沒貼齊；再下載一次就不說了", async () => {
    await begin({ output: ZH });
    await clickText("去下載");
    await clickText("下載中文 SRT");
    await scanDone([2.2, 5.3]);
    await nap(700);
    expect(note()).toContain("剛才下載的那份還沒貼齊，請再下載一次");
    await clickText("下載中文 SRT");
    expect(note()).toContain("貼齊鏡頭切換");
    expect(note()).not.toContain("請再下載一次");
  }, 40000);

  it("依停頓斷句：改斷句設定之後是新的一份，會再貼齊一次", async () => {
    scanBusy();
    mockApis();
    await toStep3();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".link-btn")).find((b) => b.textContent!.includes("其他做法"))?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".mode-card")).find((b) => b.textContent!.includes("依停頓"))!.click());
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    await scanDone([2.2, 5.6]);
    await nap(600);
    const aligned = starts();
    expect(msg()).toContain("貼齊鏡頭切換");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await act(async () => Array.from(container.querySelectorAll<HTMLLabelElement>(".seg-controls label")).find((l) => l.textContent!.includes("拿掉標點"))!.querySelector("input")!.click());
    await nap(700);
    expect(starts()).toEqual(aligned);
  }, 40000);

  it("從紀錄打開做完的字幕：時間是人定好的，不再自動貼齊", async () => {
    await begin({ output: ZH });
    await scanDone([2.2, 5.6]);
    await clickText("復原");
    await setStart(1, 2.7);
    await nap(600);
    await clickText("去下載");
    await clickText("下載中文 SRT");
    await nap(1500);
    act(() => root.unmount());
    await workSaved();
    clearWork();
    keepFile(null);
    window.location.hash = await openEntry((await listHistory()).find((x) => x.tool === "transcribe")!);
    root = createRoot(container);
    await act(async () => root.render(<App />));
    await wait(() => !!container.querySelector(".resume-card input[type=file]"));
    const again = container.querySelector<HTMLInputElement>(".resume-card input[type=file]")!;
    await act(async () => {
      Object.defineProperty(again, "files", { value: [new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 })], configurable: true });
      again.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await nap(900);
    expect(starts()[1]).toBe(2.7);
  }, 40000);

  it("換翻譯語言：英文寫失敗，馬來文還在；寫好英文再換回馬來文，不用重翻，人改過的也在", async () => {
    const calls = await begin();
    await clickText("寫馬來文");
    await wait(() => !!button("下載雙語 SRT") && !button("下載雙語 SRT")!.disabled, 6000);
    await nap(600);
    const malay = loadWork()!.episode!.lines.map((l) => l.ms!.text);
    const to = async (lang: string) => {
      await stepTo("準備");
      const sel = container.querySelector<HTMLSelectElement>('select[aria-label="翻譯成什麼語言"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, lang);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await stepTo("下載");
    };
    await to("en");
    const good = getClientOverrides();
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => Response.json({ error: { message: "Incorrect API key" } }, { status: 401 }) });
    await clickText("寫英文");
    await wait(() => container.textContent!.includes("key 無效"), 6000);
    await nap(600);
    expect(loadWork()!.episode!.lines.map((l) => l.ms!.text)).toEqual(malay);
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_u, init) => {
        const user = JSON.parse(String(init!.body)).messages[1].content as string;
        const items = JSON.parse(user.slice(user.indexOf("(JSON):\n") + 8).split("\n\n")[0]) as { id: string }[];
        return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({ items: items.map((x) => ({ id: x.id, t: `English ${x.id}` })) }) }, finish_reason: "stop" }], usage: {} });
      },
    });
    await clickText("寫英文");
    await wait(() => !!button("下載雙語 SRT") && !button("下載雙語 SRT")!.disabled, 6000);
    await clickText("下載雙語 SRT");
    expect(await lastBlobText()).toContain("English l0001");
    setClientOverridesForTests(good);
    await to("ms");
    await wait(() => !button("下載雙語 SRT")!.disabled, 3000);
    await clickText("下載雙語 SRT");
    const srt = await lastBlobText();
    for (const t of malay) expect(srt).toContain(t);
    expect(calls.translate).toHaveLength(1);
  }, 40000);
});
