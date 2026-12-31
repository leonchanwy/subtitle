// 沒有 key 也能把影片轉成字幕：這台電腦自己聽。聽寫模型用假的，句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { clearHistory } from "../lib/history";
import { clearKeys, getKeys, setKey, setOwn } from "../lib/keys";
import { onlyRanges } from "../lib/localEar";
import { oddPieces } from "../lib/sense/cut";
import type { Heard } from "../lib/sense/listen";
import { clearWork, keepFile } from "../lib/work";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
vi.mock("../lib/audio", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/audio")>()), decodeToMono16k: async () => new Float32Array(16000 * 30) }));
vi.mock("../lib/sense/store", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/sense/store")>()), findModel: async () => ({ version: "x", size: 1, sha256: "", parts: [{ name: "p", bytes: 149 * 1048576 }] }), hasModel: async () => false }));
let hear: (o: { onProgress: (p: { step: "open" | "listen"; value: number; left?: number }) => void }) => Promise<Heard>;
vi.mock("../lib/sense/listen", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/sense/listen")>()), listen: (_p: unknown, _m: unknown, o: never) => hear(o) }));

const say = (text: string, at: number) => [...text].map((t, i) => ({ text: t, start: at + i * 0.2, end: at + i * 0.2 + 0.2 }));
const heard = (more: Partial<Heard> = {}): Heard => ({
  words: [...say("今天天气很好。", 0), ...say("오케", 12)],
  cues: [{ start: 0, end: 2, text: "今天天气很好。" }, { start: 12, end: 13, text: "오케" }],
  missed: [], odd: [], most: false, langs: [{ from: 0, to: 10, lang: "zh" }, { from: 10, to: 20, lang: "ko" }], ...more,
});

let box: HTMLDivElement;
let root: Root;
let asked: string[];
const realFetch = globalThis.fetch;
beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  clearKeys();
  clearWork();
  keepFile(null);
  await clearHistory();
  asked = [];
  globalThis.fetch = (async (u: RequestInfo | URL) => (asked.push(String(u)), new Response("{}", { status: 404 }))) as typeof fetch;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  clearKeys();
  clearWork();
  globalThis.fetch = realFetch;
  window.location.hash = "";
});
const nap = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const wait = async (ok: () => boolean) => {
  for (let i = 0; i < 150 && !ok(); i++) await nap();
  expect(ok()).toBe(true);
};
const button = (t: string) => Array.from(box.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent!.includes(t));
async function open() {
  window.location.hash = "#/transcribe";
  await act(async () => root.render(<App />));
  await wait(() => !!box.querySelector("input[type=file]"));
  const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File([new Uint8Array(9)], "第一支.m4a", { type: "audio/mp4" })], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(() => !!box.querySelector(".ear-line")?.textContent?.includes("149 MB"));
}

describe("第一次來、沒有 key", () => {
  it("可以直接開始；說清楚不上傳、要下載多大、馬來語聽不懂；不叫人填 key，中文和翻譯按不下去", async () => {
    await open();
    expect(button("開始做字幕")!.disabled).toBe(false);
    expect(box.querySelector(".need-key")).toBeNull();
    expect(box.querySelector(".ear-line")!.textContent).toContain("不會上傳");
    expect(box.querySelector(".ear-line")!.textContent).toContain("馬來語還聽不懂");
    expect(box.querySelector(".setup-line")!.textContent).toContain("免費");
    expect(Array.from(box.querySelectorAll<HTMLButtonElement>('[aria-label="字幕要什麼語言"] button')).map((b) => b.disabled)).toEqual([false, true, true]);
  });

  it("做得完：算不出幾成的那一步不寫數字；轉成繁體；聽不懂的那段說是哪裡；沒有連到別的服務", async () => {
    let go = () => {};
    hear = async ({ onProgress }) => {
      onProgress({ step: "open", value: 0 });
      await new Promise<void>((r) => (go = r));
      return heard({ odd: [{ from: 10, to: 20 }] });
    };
    await open();
    await act(async () => button("開始做字幕")!.click());
    await wait(() => !!box.querySelector(".run-steps")?.textContent?.includes("打開聽寫程式"));
    expect(box.querySelector(".run-steps .progress.unsure")).not.toBeNull();
    expect(box.querySelector(".run-steps")!.textContent).not.toContain("%");
    go();
    await wait(() => !!box.querySelector('[aria-label="看一遍"]'));
    expect(box.textContent).toContain("這 1 段聽不太懂");
    await act(async () => button("0:10–0:20")!.click());
    await wait(() => !!box.querySelector(".cue-list"));
    // 上面才說有一段聽不懂，下面不能又說都沒有問題
    const check = () => box.querySelector('[data-testid="check-panel"] summary')!.textContent;
    expect(check()).toContain("寫法沒有找到問題；聽不懂或沒聽成的 1 段，要自己聽");
    await act(async () => button("去下載")!.click());
    await wait(() => !!box.querySelector('[aria-label="下載"]'));
    expect(check()).toContain("要自己聽");
    await act(async () => button("回去看字幕")!.click());
    await wait(() => !!box.querySelector(".cue-list"));
    expect(box.querySelector(".cue-list")!.innerHTML).toContain("今天天氣很好");
    expect(asked.filter((u) => /^https?:/.test(u) && !u.includes("localhost"))).toEqual([]);
  });

  it("大半聽不懂：直說不能用，也說是哪幾段，點了跳過去", async () => {
    hear = async () => heard({ odd: [{ from: 10, to: 28 }], most: true });
    await open();
    await act(async () => button("開始做字幕")!.click());
    await wait(() => !!box.querySelector('[aria-label="看一遍"]'));
    expect(box.textContent).toContain("大半聽不懂");
    await act(async () => button("0:10–0:28")!.click());
    await wait(() => !!box.querySelector(".cue-list"));
  });

  it("沒做成：說原因、還能怎麼辦，可以馬上再按", async () => {
    hear = async () => {
      throw new Error("這台電腦的記憶體不夠。請關掉其他分頁和程式，再按一次。");
    };
    await open();
    await act(async () => button("開始做字幕")!.click());
    await wait(() => !!box.querySelector(".alert.error"));
    expect(box.textContent).toContain("記憶體不夠");
    expect(box.textContent).toContain("先只跑其中一段");
    expect(button("開始做字幕")!.disabled).toBe(false);
  });
});

describe("自己的 key 是選填", () => {
  it("以前填過的照舊能用；關掉就誰都拿不到，打開還在；全部清除就回到預設", () => {
    expect(getKeys().openai).toBe("");
    setKey("openai", "sk-1");
    expect(getKeys().openai).toBe("sk-1");
    setOwn(false);
    expect(Object.values(getKeys()).some(Boolean)).toBe(false);
    expect(localStorage.getItem("atsub.ownKey")).toBe("off");
    setOwn(true);
    expect(getKeys().openai).toBe("sk-1");
    clearKeys();
    expect(localStorage.getItem("atsub.ownKey")).toBeNull();
  });
});

describe("聽不懂的幾段", () => {
  const S = 16000;
  const loud = new Float32Array(40 * S).map((_, i) => 0.1 * Math.sin(i / 7));
  const piece = (from: number, to: number, text: string, lang: string) => ({ from: from * S, to: to * S, text, lang });
  const zh = "今天我們去吃飯然後再回家看電視";
  it("有聲音沒有字、中文片裡突然變韓文的算；相鄰的接起來；講得好好的不算", () => {
    const r = oddPieces(loud, [piece(0, 10, zh, "zh"), piece(10, 20, "content", "en"), piece(20, 23, "오케 오케 오케", "ko"), piece(23, 40, zh + zh, "zh")]);
    expect(r).toEqual({ odd: [{ from: 10 * S, to: 23 * S }], most: false });
  });
  it("整支韓文片不算；沒聲音的不算；大半聽不懂的說得出來", () => {
    expect(oddPieces(loud, [piece(0, 5, "오늘은날씨가좋아요", "ko")]).odd).toEqual([]);
    expect(oddPieces(new Float32Array(10 * S), [piece(0, 10, "", "zh")]).odd).toEqual([]);
    expect(oddPieces(loud, [piece(0, 10, "", "en"), piece(10, 20, zh, "zh")]).most).toBe(true);
  });
  it("不到一半聽不懂就不說大半：40 秒裡有 18 秒", () => {
    expect(oddPieces(loud, [piece(0, 11, zh, "zh"), piece(11, 29, "리니티", "ko"), piece(29, 40, zh, "zh")])).toEqual({ odd: [{ from: 11 * S, to: 29 * S }], most: false });
  });
  it("只跑幾段：其他地方沒有聲音，時間不動", () => {
    const out = onlyRanges(loud, [{ start: 2, end: 3 }]);
    expect([out.length, out[S], out[2 * S + 5], out[3 * S + 5]]).toEqual([loud.length, 0, loud[2 * S + 5], 0]);
  });
});
