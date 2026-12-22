// @vitest-environment jsdom
// 現場筆記第 4 步「讓電腦聽一遍」的畫面。真的聽寫在 sense.test.ts 和瀏覽器裡驗，這裡換成假的。
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { reloadForUpdate } from "../ErrorScreen";
import { forgetHearingForTests, stopHearing } from "../lib/live/hearing";
import type { Session } from "../lib/live/notes";
import { forgetAligningForTests } from "../lib/live/aligning";
import { findSessionLaughs, stopLaughing } from "../lib/live/laughing";
import { SHEET, forgetForTests, getSession, loadSessions, patchSession } from "../lib/live/sessions";
import type { Heard } from "../lib/sense/listen";
import { kvGet, kvSet, memoryBackend, setBackend } from "../lib/store";

const fake = vi.hoisted(() => ({ model: true, sec: 100, finish: (_: unknown) => {}, calls: 0 }));
vi.mock("../lib/sense/store", () => ({
  findModel: async () => (fake.model ? { version: "x", size: 1, sha256: "", parts: [{ name: "p", bytes: 148 * 1048576 }] } : null),
  hasModel: async () => false,
  totalBytes: () => 148 * 1048576,
}));
vi.mock("../lib/sense/listen", () => ({ listen: () => (fake.calls++, new Promise((r) => (fake.finish = r))) }));
vi.mock("../lib/audio", async (real) => ({ ...(await real<object>()), decodeToMono16k: async () => ({ length: fake.sec * 16000 }) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** 假的找笑聲程式 */
const laugh = { fail: false, wait: false, jobs: [] as (() => void)[] };
class LaughWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror = null;
  postMessage() {
    const go = () => this.onmessage?.({ data: laugh.fail ? { type: "error", message: "載不到" } : { type: "done", laughs: [{ at: 12, sec: 3, power: 1 }] } });
    if (laugh.wait) laugh.jobs.push(go);
    else setTimeout(go, 5);
  }
  terminate() {}
}
let root: Root;
let box: HTMLDivElement;
const settle = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await settle(20);
  if (!cond()) throw new Error(`等太久：${box.textContent?.slice(0, 600)}`);
};
const has = (t: string) => !!box.textContent?.includes(t);
const area = () => box.querySelector<HTMLTextAreaElement>(".live-sheet");
const drop = async (name: string) => {
  const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], name)] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
};
const S: Session = {
  v: 1, id: "s1", title: "社交規則", date: "2026-12-22", planner: "小明", createdAt: 1, updatedAt: 1, backupAt: 2,
  takes: [{ n: 1, startedAt: 1, sec: 100, mime: "audio/webm", bytes: 0 }],
  marks: [{ id: "a", kind: "star", at: 40_000, take: 1, t: 40, text: "神廟約會" }],
  wrap: { peak: "", memory: "", careful: "" },
  sync: { fullName: "1A.mp3", fullSec: 100, takes: [{ n: 1, result: { segments: [{ from: 0, to: 100, shift: 0, drift: 0, score: 0.5 }], covered: 1, fullSec: 100 } }] },
} as unknown as Session;

beforeEach(async () => {
  setBackend(memoryBackend());
  forgetForTests();
  forgetHearingForTests();
  forgetAligningForTests();
  for (const id of ["s1", "a", "b", "c"]) stopLaughing(id);
  Object.assign(fake, { model: true, sec: 100, calls: 0 });
  Object.assign(laugh, { fail: false, wait: false, jobs: [] });
  vi.stubGlobal("Worker", LaughWorker);
  // 測試環境讀不了假檔案的內容，播放用的網址換成假的
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
  await kvSet("live.s1", S);
  await loadSessions();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  window.location.hash = "#/live/s1";
  await act(async () => root.render(<App />));
  await until(() => has("交給剪輯師"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  window.location.hash = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const heard: Heard = { cues: [{ start: 10, end: 12, text: "大家好" }, { start: 35, end: 38, text: "去神庙约会" }], missed: [] };

describe("讓電腦聽一遍", () => {
  it("打開對好 1A 的場次，直接到寫腳本那一步", () => expect(box.querySelector('[aria-current="step"]')!.textContent).toContain("寫腳本"));

  it("放 1A：聽的時候收起文字欄，聽完填好、轉繁體、星星插進去，重開還在", async () => {
    await until(() => has("148 MB"));
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    expect(area()).toBeNull();
    await act(async () => fake.finish(heard));
    await until(() => has("電腦聽好了，2 句"));
    expect(area()!.value).toContain("去神廟約會");
    expect(box.querySelector(".live-merged")!.textContent).toMatch(/去神廟約會[\s\S]*★.*神廟約會/);
    await settle();
    expect(await kvGet<{ heard: boolean }>(`${SHEET}s1`)).toMatchObject({ heard: true });
  });
  it("有幾段沒聽到：其他的照樣給，說是哪裡", async () => {
    await until(() => has("148 MB"));
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    await act(async () => fake.finish({ ...heard, missed: [{ from: 61, to: 75 }] }));
    await until(() => has("1 小段沒聽到"));
    expect(box.textContent).toContain("0:01:01 到 0:01:15");
    expect(area()!.value).toContain("大家好");
  });
  it("放錯檔（和對好的 1A 不一樣長）：不聽，直接說", async () => {
    await until(() => has("148 MB"));
    fake.sec = 40;
    await drop("別集.mp3");
    await until(() => has("可能放錯檔了"));
    expect(fake.calls).toBe(0);
    // 有地方換檔，換對的就能聽
    expect(has("換一個檔")).toBe(true);
    fake.sec = 100;
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    expect(has("可能放錯檔了")).toBe(false);
  });
  it("聽到一半去別的功能、看別場：還在聽，選單看得到，回來已經填好", async () => {
    await until(() => has("148 MB"));
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    await act(async () => void (window.location.hash = "#/sync"));
    await until(() => has("時間軸同步") && !has("交給剪輯師"));
    expect(has("聽寫 0%")).toBe(true);
    // 正在聽的時候，網站更新也不能自己重新整理
    expect(reloadForUpdate()).toBe(false);
    await act(async () => fake.finish(heard));
    await until(() => !has("聽寫 0%"));
    await act(async () => void (window.location.hash = "#/live/s1"));
    await until(() => has("電腦聽好了，2 句"));
  });
  it("按停：馬上停，之後才聽完的也不會填進去", async () => {
    await until(() => has("148 MB"));
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    await act(async () => stopHearing("s1"));
    await act(async () => fake.finish(heard));
    await settle();
    expect(area()!.value).toBe("");
    expect(has("聽寫沒有完成")).toBe(false);
  });
  it("聽好之後整份換成自己的：不再說是電腦聽的", async () => {
    await until(() => has("148 MB"));
    await drop("1A.mp3");
    await until(() => fake.calls === 1);
    await act(async () => fake.finish(heard));
    await until(() => has("電腦聽好了"));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(), "0010\n小明：自己打的");
      area()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(has("電腦聽好了")).toBe(false);
    await settle();
    expect(await kvGet<{ heard: boolean }>(`${SHEET}s1`)).toMatchObject({ heard: false });
  });
});

describe("沒有現場錄音，只放 1A", () => {
  it("第一頁直接去放 1A；放好、找到笑聲，備份可以下載", async () => {
    await act(async () => void (window.location.hash = "#/live"));
    await until(() => has("今天拍哪一場"));
    const name = box.querySelector<HTMLInputElement>('input[placeholder^="例如"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "舊的一集");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent!.includes("直接放 1A"))!.click());
    await until(() => has("沒有現場錄音也可以放"));
    await drop("舊的.mp3");
    await until(() => has("放好了"));
    await until(() => has("電腦聽到大家笑了 1 次"));
    expect(has("現場錄音有")).toBe(false);
    expect([...box.querySelectorAll("button")].find((b) => b.textContent === "下載備份")!.disabled).toBe(false);
    await act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent!.includes("寫剪輯腳本"))!.click());
    await until(() => has("筆記裡只有電腦聽到的笑聲"));
  });
  it("找到一半去弄別場：排隊，兩場都會有；刪掉的那一場不找", async () => {
    laugh.wait = true;
    const file = (n: string) => new File(["x"], n);
    const sync = (n: string) => ({ fullName: n, fullSec: 100, at: 7, takes: [] });
    for (const id of ["a", "b", "c"]) await kvSet(`live.${id}`, { ...S, id, takes: [], marks: [], sync: sync(id) });
    forgetForTests();
    await loadSessions();
    for (const id of ["a", "b", "c"]) findSessionLaughs(id, file(id));
    await until(() => laugh.jobs.length === 1);
    stopLaughing("b");
    laugh.jobs[0]();
    await until(() => laugh.jobs.length === 2);
    laugh.jobs[1]();
    await until(() => !!getSession("c")?.sync?.laughs);
    expect(getSession("a")!.sync!.laughs).toHaveLength(1);
    expect(getSession("b")!.sync!.laughs).toBeUndefined();
  });
  it("以前就對好、還沒找過的：說還沒找，不會讓人以為沒人笑", async () => {
    await act(async () => void (window.location.hash = "#/live/s1/3"));
    await until(() => has("還沒找大家笑的地方"));
    expect(has("再放一次 1A 就會找")).toBe(true);
  });
  it("找笑聲失敗：說一聲，不擋其他的", async () => {
    laugh.fail = true;
    await act(async () => void (await patchSession("s1", (x) => ({ ...x, takes: [], marks: [] }))));
    await act(async () => void (window.location.hash = "#/live/s1/3"));
    await until(() => has("放 1A 進來"));
    await drop("新的.mp3");
    await until(() => has("這次沒辦法找大家笑的地方"));
    expect(has("寫剪輯腳本")).toBe(true);
  });
});

describe("笑聲不會無聲無息不見", () => {
  const button = (t: string) => [...box.querySelectorAll("button")].find((b) => b.textContent!.includes(t))!;
  const click = (t: string) => act(async () => button(t).click());
  const to = (h: string) => act(async () => void (window.location.hash = h));
  const only1A = () => act(async () => void (await patchSession("s1", (x) => ({ ...x, takes: [], marks: [], sync: undefined }))));
  const put = async (name: string, size = "x") => {
    const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([size], name, { lastModified: 5 })] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await settle();
  };

  it("還在找就去複製：第 4 步會說還在找；這時候網頁不會自己重新整理", async () => {
    laugh.wait = true;
    await only1A();
    await to("#/live/s1/3");
    await put("1A.mp3");
    await until(() => laugh.jobs.length === 1);
    expect(reloadForUpdate()).toBe(false);
    await click("寫剪輯腳本");
    await until(() => has("還在找大家笑的地方，找完再複製"));
    await act(async () => laugh.jobs[0]());
    await until(() => !has("還在找大家笑的地方"));
    expect(has("還沒找大家笑的地方")).toBe(false);
  });
  it("讀 1A 的時候換頁：不會停，回來已經放好", async () => {
    await only1A();
    await to("#/live/s1/3");
    const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "1A.mp3")] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      window.location.hash = "#/sync";
    });
    await until(() => !!getSession("s1")?.sync?.laughs);
    await to("#/live/s1/3");
    await until(() => has("電腦聽到大家笑了 1 次"));
  });
  it("想聽再放一次同一個檔：找好的笑聲留著，不重找；換了檔才重找", async () => {
    await only1A();
    await to("#/live/s1/3");
    await put("1A.mp3");
    await until(() => !!getSession("s1")?.sync?.laughs);
    const { at, laughsAt } = getSession("s1")!.sync!;
    laugh.wait = true;
    await put("1A.mp3");
    await until(() => has("放好了"));
    expect(getSession("s1")!.sync).toMatchObject({ at, laughsAt });
    expect(laugh.jobs).toHaveLength(0);
    await put("1A.mp3", "內容改過");
    await until(() => laugh.jobs.length === 1);
    expect(getSession("s1")!.sync!.laughs).toBeUndefined();
  });
  it("換了 1A：舊檔聽出來的文字稿不能直接交給 Claude", async () => {
    await kvSet(`${SHEET}s1`, { text: "1\n00:00:10,000 --> 00:00:12,000\n大家好\n", heard: true, of: { name: "放錯的.mp3", sec: 40 } });
    await act(async () => root.unmount());
    forgetHearingForTests();
    root = createRoot(box);
    await act(async () => root.render(<App />));
    await until(() => has("這份文字稿是聽舊的 1A"));
    expect(button("打開 Claude").disabled).toBe(true);
    await click("內容一樣，繼續用");
    expect(button("打開 Claude").disabled).toBe(false);
  });
  it("放好 1A 之後又錄音：說還沒對時間，不說「不在 1A 裡」", async () => {
    await act(async () => void (await patchSession("s1", (x) => ({ ...x, sync: { ...x.sync!, at: 50 }, takes: [...x.takes, { n: 2, startedAt: 9e8, sec: 9, mime: "audio/webm", bytes: 9 }], marks: [{ id: "z", kind: "star" as const, at: 9e8, take: 2, t: 1, text: "新的" }] }))));
    await until(() => has("新的星星還沒對時間"));
    await to("#/live/s1/3");
    await until(() => has("放 1A 之後又錄了 1 段"));
    expect(has("對好了")).toBe(false);
    const { editorNotes } = await import("../lib/live/notes");
    expect(editorNotes(getSession("s1")!)).toContain("還有 1 個記號是放 1A 之後才按的，還沒對時間");
    expect(editorNotes(getSession("s1")!)).not.toContain("不在 1A 裡");
  });
  it("連點兩下「直接放 1A」：只開一場；還沒放好就重新打開，停在放 1A 那一步", async () => {
    await to("#/live");
    await until(() => has("今天拍哪一場"));
    const name = box.querySelector<HTMLInputElement>('input[placeholder^="例如"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "連點");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const b = button("直接放 1A");
    await act(async () => (b.click(), b.click()));
    await until(() => has("沒有現場錄音也可以放"));
    const mine = (await loadSessions()).filter((s) => s.title === "連點");
    expect(mine).toHaveLength(1);
    await to("#/live");
    await until(() => has("今天拍哪一場"));
    await to(`#/live/${mine[0].id}`);
    await until(() => box.querySelector('[aria-current="step"]')?.textContent?.includes("對 1A") ?? false);
  });
});

describe("網站沒有放模型", () => {
  it("這個選項收起來，自己的文字稿照樣能放", async () => {
    await act(async () => root.unmount());
    fake.model = false;
    root = createRoot(box);
    await act(async () => root.render(<App />));
    await until(() => has("交給剪輯師"));
    await settle(60);
    expect(has("讓電腦聽一遍")).toBe(false);
    expect(area()).not.toBeNull();
  });
});
