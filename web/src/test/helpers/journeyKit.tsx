// 整頁測試用的工具：假的服務（ElevenLabs、OpenAI、Gemini、Claude）、假的播放器（currentTime 由測試推進），走「看一遍」的預設流程。句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import App from "../../App";
import { clearKeys, setKey } from "../../lib/keys";
import { setClientOverridesForTests } from "../../lib/llm";
import { clearPending, loadPendings } from "../../lib/pending";
import { clearWork, hydrateWork, keepFile, workSaved } from "../../lib/work";
import { composeReply, listenReply } from "./fakeServices";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
export const S: { container: HTMLDivElement; root: Root; blobs: Blob[]; names: string[]; posts: number; ready: boolean } = { posts: 0, ready: true } as never;
export const player = { t: 0, paused: true };
const proto = HTMLMediaElement.prototype;
const own = ["paused", "currentTime", "seeking"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const);
const realFetch = globalThis.fetch;
const later = globalThis.setTimeout;
export type Said = [string, number, number, string][];
export const LONG: Said = [
  ["大家好我是Amira", 0, 1.5, "speaker_0"],
  ["kau nak makan apa", 2.5, 4, "speaker_1"],
  ["今天我們去夜市", 5, 7, "speaker_0"],
  ["這個真的很好吃", 8, 10, "speaker_0"],
  ["我想買三個帶回家", 11, 13, "speaker_1"],
  ["下次再一起來吧", 14, 16, "speaker_0"],
];
export function install() {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(player, { t: 0, paused: true });
    Object.assign(S, { blobs: [], names: [], posts: 0, ready: true });
    S.container = document.createElement("div");
    document.body.appendChild(S.container);
    S.root = createRoot(S.container);
    URL.createObjectURL = ((b: Blob) => { S.blobs.push(b); return "blob:test"; }) as never;
    URL.revokeObjectURL = () => {};
    Object.defineProperty(proto, "paused", { configurable: true, get: () => player.paused });
    Object.defineProperty(proto, "seeking", { configurable: true, get: () => false });
    Object.defineProperty(proto, "currentTime", { configurable: true, get: () => player.t, set: (v: number) => (player.t = v) });
    vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) { player.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); });
    vi.spyOn(proto, "pause").mockImplementation(function (this: HTMLMediaElement) { if (player.paused) return; player.paused = true; this.dispatchEvent(new Event("pause")); });
    vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => later(f, ms === 10_000 ? 30 : ms)) as typeof setTimeout);
  });
  afterEach(async () => {
    act(() => S.root.unmount());
    for (const p of await loadPendings()) await clearPending(p.key);
    S.container.remove();
    clearKeys();
    setClientOverridesForTests({});
    globalThis.fetch = realFetch;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [k, d] of own) if (d) Object.defineProperty(proto, k, d);
    window.location.hash = "";
    clearWork();
    await workSaved();
    keepFile(null);
  });
}
export type Calls = { breaks: number; clips: number; eleven: number; gemini: number; openai: number; compose: string[]; listen: number; judge: number; translate: { id: string; need?: string[]; text?: string; zh?: string }[][]; other: string[] };
export type Api = { said: () => Said; zh?: Record<number, string>; src?: Record<number, string>; clips?: () => unknown[] | Promise<unknown[]> };
export function api(o: Api): Calls {
  const c: Calls = { breaks: 0, clips: 0, eleven: 0, gemini: 0, openai: 0, compose: [], listen: 0, judge: 0, translate: [], other: [] };
  const toks = (t: string) => t.match(/[A-Za-z']+|\S/g)!;
  const write = (sys: string) => (n: number, heard: string) => {
    const general = sys.includes("不要翻譯");
    const t = (general ? o.src : o.zh)?.[n];
    return t ?? heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0];
  };
  const comp = (body: unknown) => composeReply(body, write(JSON.stringify(body)));
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const bg = new Map<string, unknown>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("elevenlabs")) {
      c.eleven++;
      return json({ text: "", words: o.said().flatMap(([t, s, e, sp]) => { const k = toks(t); const per = (e - s) / k.length; return k.map((x, i) => ({ text: x, start: s + i * per, end: s + (i + 1) * per, type: "word", speaker_id: sp })); }) });
    }
    if (url.includes("googleapis")) {
      const b = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      const w = b ? comp(b) : null;
      if (w) { c.compose.push("gemini"); return json(w); }
      if (url.includes("interactions") || !b?.contents) {
        c.gemini++;
        return json({ outputs: [{ type: "transcription", content: o.said().flatMap(([t, s, e]) => { const k = toks(t); const per = (e - s) / k.length; return k.map((x, i) => ({ type: "word_info", text: x, start_offset: s + i * per, end_offset: s + (i + 1) * per })); }) }] });
      }
      c.other.push(url + " " + String(init?.body).slice(0, 1500));
      return json({});
    }
    if (url.includes("/v1/responses")) {
      if (init?.method === "DELETE" || url.endsWith("/cancel")) return json({});
      if (init?.method === "POST") {
        const b = JSON.parse(String(init.body));
        const w = comp(b);
        if (w) {
          c.compose.push(b.background ? "openai-bg" : "openai");
          if (b.background) { const id = `job${++S.posts}`; bg.set(id, w); return json({ id, status: "queued" }); }
          return json(w);
        }
        c.listen++;
        return json(listenReply(b, () => null));
      }
      const id = url.split("/").pop()!;
      return json(S.ready ? { id, status: "completed", ...(bg.get(id) as object) } : { id, status: "in_progress" });
    }
    if (url.includes("api.openai.com")) { c.openai++; return json({ text: o.said().map((x) => x[0]).join(""), usage: { type: "duration", seconds: 6 } }); }
    c.other.push(url);
    throw new Error(`沒有攔截到的網址：${url}`);
  }) as typeof fetch;
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = JSON.parse(String(init?.body ?? "{}"));
      const gpt = /\/chat\/completions/.test(url);
      const gtext = body.contents?.[0]?.parts?.map((x: { text?: string }) => x.text ?? "").join("") ?? "";
      if (gtext.includes("翻譯以下字幕 (JSON):\n")) {
        const items = JSON.parse(gtext.split("翻譯以下字幕 (JSON):\n")[1].split("\n\n")[0]) as { id: string; need?: string[]; needZh?: boolean }[];
        c.translate.push(items as never);
        return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items: items.map((it) => ({ id: it.id, t: `Trans ${it.id}`, ...(it.need?.includes("ms") ? { ms: `Terjemahan ${it.id}` } : {}), ...(it.need?.includes("zh") ? { zh: "中文意思" } : {}) })) }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
      }
      // AI 斷句：照停頓和換人的記號切
      if (gpt && JSON.stringify(body.messages ?? "").includes("只決定在哪裡換行")) {
        c.breaks++;
        const user = String(body.messages[1].content?.[0]?.text ?? body.messages[1].content);
        const text = JSON.stringify({ lines: user.split(/[|‖⇄]/) });
        return json({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
      }
      // 挑短片：o.clips 給模型回的片段；丟錯就當服務出錯
      if (gpt && JSON.stringify(body.messages ?? "").includes("單獨剪成直式短片")) {
        c.clips++;
        const text = JSON.stringify({ clips: (await o.clips?.()) ?? [] });
        return json({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
      }
      if (/api\.openai\.com|googleapis/.test(url) && !gpt) return globalThis.fetch(input, init);
      const claude = (text: string) => json({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } });
      const content = body.messages?.[gpt ? 1 : 0]?.content;
      const user = typeof content === "string" ? content : Array.isArray(content) ? content.map((b: { text?: string }) => b.text ?? "").join("") : "";
      const at = user.indexOf("翻譯以下字幕 (JSON):\n");
      if (at >= 0) {
        const items = JSON.parse(user.slice(at + "翻譯以下字幕 (JSON):\n".length).split("\n\n")[0]) as never[];
        c.translate.push(items);
        const text = JSON.stringify({ items: (items as { id: string; need?: string[]; needZh?: boolean }[]).map((it) => ({ id: it.id, t: `Trans ${it.id}`, ...(it.needZh ? { zh: "中文意思" } : {}), ...(it.need?.includes("ms") ? { ms: `Terjemahan ${it.id}` } : {}), ...(it.need?.includes("zh") ? { zh: "中文意思" } : {}) })) });
        return gpt ? json({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }) : claude(text);
      }
      const ids: string[] | undefined = body.output_config?.format?.schema?.properties?.lines?.items?.properties?.id?.enum;
      if (!ids) { c.other.push("claude:" + JSON.stringify(body.system ?? "").slice(0, 300) + user.slice(0, 500)); return claude('{"items":[]}'); }
      c.judge++;
      return claude(JSON.stringify({ lines: ids.map((id) => ({ id, pick: "A", text: "", lang: "zh", confidence: "high", reason: "A 通順" })) }));
    },
  });
  return c;
}
export const nap = (ms: number) => act(async () => void (await new Promise((r) => later(r, ms))));
export const wait = async (cond: () => boolean, what = "", ms = 8000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`等太久（${what}）：` + S.container.querySelector("main")?.textContent?.slice(0, 900));
    await nap(20);
  }
};
export const text = () => S.container.querySelector("main")?.textContent ?? S.container.textContent!;
export const btn = (label: string | RegExp) => Array.from(S.container.querySelectorAll<HTMLButtonElement>("button")).find((b) => (typeof label === "string" ? b.textContent!.trim() === label : label.test(b.textContent!.trim())));
export const click = async (label: string | RegExp) => {
  await wait(() => !!btn(label) && !btn(label)!.disabled, `按鈕 ${label}`);
  await act(async () => btn(label)!.click());
};
export const setVal = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) =>
  act(async () => {
    const p = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
export const KEYS = { elevenlabs: "el-111", google: "AIza-222", openai: "sk-proj-333", anthropic: "sk-ant-444" } as const;
export const useKeys = (ks: (keyof typeof KEYS)[]) => ks.forEach((k) => setKey(k, KEYS[k]));
export const vid = (name = "ep.mp4") => new File(["x"], name, { type: "video/mp4", lastModified: 5 });
export const open = async () => {
  window.location.hash = "#/transcribe";
  await act(async () => S.root.render(<App />));
  await wait(() => !!S.container.querySelector(".drop input[type=file]"), "開頁");
};
export const pickFile = async (sel: string, f: File) => {
  await wait(() => !!S.container.querySelector(sel), sel);
  await act(async () => {
    const el = S.container.querySelector<HTMLInputElement>(sel)!;
    Object.defineProperty(el, "files", { value: [f], configurable: true });
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
export const reopen = async () => {
  act(() => S.root.unmount());
  await workSaved();
  keepFile(null);
  await hydrateWork();
  S.root = createRoot(S.container);
  Object.assign(player, { t: 0, paused: true });
  await open();
};
export const output = (label: string) => act(async () => Array.from(S.container.querySelectorAll<HTMLButtonElement>(".output-card")).find((b) => b.querySelector("strong")!.textContent === label)!.click());
export const names = (v: string) => setVal(S.container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, v);
export const step = (label: string) => act(async () => Array.from(S.container.querySelectorAll<HTMLButtonElement>(".stepper button")).find((b) => b.textContent!.includes(label))!.click());
export const media = () => S.container.querySelector("video")!;
export const playTo = async (t: number) => {
  while (!player.paused && player.t < t) await act(async () => { player.t = Math.min(t, player.t + 0.25); media().dispatchEvent(new Event("timeupdate")); });
};
export const key = async (k: string, target: EventTarget = window, x: KeyboardEventInit = {}) => {
  await nap(420);
  await act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...x })));
};
export const box = () => S.container.querySelector<HTMLTextAreaElement>(".watch textarea")!;
export const now = () => S.container.querySelector(".watch-line.now")?.textContent;
export const wmain = () => act(async () => S.container.querySelector<HTMLButtonElement>(".watch-main")!.click());
export const lastText = () => S.blobs[S.blobs.length - 1].text();
