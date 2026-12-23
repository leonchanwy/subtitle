// 從 Premiere 面板打開的「在網頁改字幕」：拿聲音和字幕 → 校對頁 → 放回去。面板用假的（fetch），句子是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LinkError, type PremiereJob, fetchJob, linkFromHash, loadSession, readJob, saveSession, workFromJob } from "../lib/premiereLink";
import { loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { clearWork, keepFile, loadWork, saveWork, workSaved } from "../lib/work";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
const K = "a1".repeat(24);
const HASH = `#/premiere?p=51234&k=${K}`;
const say = (text: string, at: number) => [...text].map((ch, i) => ({ text: ch, start: at + i * 0.2, end: at + (i + 1) * 0.2 }));
const JOB: PremiereJob = {
  v: 1,
  name: "EP42_full/精剪",
  made: 1_760_000_000_000,
  seconds: 600,
  from: "local",
  language: "zh",
  vertical: false,
  cues: [
    { start: 0, end: 1.8, text: "今天我們去夜市吃飯" },
    { start: 2, end: 3, text: "什麽都好吃" },
  ],
  words: [...say("今天我們", 0), ...say("去夜市吃飯", 0.8), ...say("什麽都好吃", 2)],
  cuts: [2],
};

let container: HTMLDivElement;
let root: Root;
const real = { fetch: globalThis.fetch, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
/** 假的面板 */
const panel = { job: JOB as unknown, up: true, permission: "granted" as string | null, reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" } as unknown, posts: [] as { url: string; srt: string }[], asked: [] as string[] };

beforeEach(() => {
  Object.assign(panel, { job: JOB, up: true, permission: "granted", reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" }, posts: [], asked: [] });
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("atsub.preset", "long");
  URL.createObjectURL = (() => "blob:test") as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value: {
      query: async ({ name }: { name: string }) => {
        if (panel.permission === null || name === "loopback-network") throw new TypeError("沒有這一種");
        return { state: panel.permission };
      },
    },
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith("http://127.0.0.1:")) throw new Error("測試不能連出去：" + url);
    panel.asked.push(String(url).split("/").pop()!);
    if (!panel.up) throw new TypeError("Failed to fetch");
    if (!String(url).startsWith(`http://127.0.0.1:51234/${K}/`)) return new Response("", { status: 404 });
    if (init?.method === "POST") {
      panel.posts.push({ url: String(url), srt: (JSON.parse(String(init.body)) as { srt: string }).srt });
      return new Response(JSON.stringify(panel.reply));
    }
    return String(url).endsWith("/audio") ? new Response(new Uint8Array([1, 2, 3])) : new Response(JSON.stringify(panel.job));
  }) as typeof fetch;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  Object.assign(globalThis, { fetch: real.fetch });
  URL.createObjectURL = real.create;
  URL.revokeObjectURL = real.revoke;
  Reflect.deleteProperty(navigator, "permissions");
  window.location.hash = "";
  clearWork();
  await workSaved();
  keepFile(null);
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const text = () => container.textContent ?? "";
const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + text().slice(0, 500));
    await act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  }
};
const open = async (hash = HASH) => {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
};
const button = (name: RegExp) => [...container.querySelectorAll("button")].filter((b) => name.test(b.textContent ?? "") && !b.disabled);
const press = (b: HTMLElement) => act(async () => b.click());
const line = (n: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${n} 句"]`)!;
const type = (el: HTMLInputElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("從 Premiere 打開", () => {
  it("拿到聲音和字幕就直接進整份清單；切句切在真正開口的時間；放回去的是改好的那一份", async () => {
    localStorage.setItem("atsub.preset", "ccy-long");
    await open();
    await wait(() => !!line(1));
    expect(window.location.hash).toBe("#/transcribe/2");
    expect(window.location.href).not.toContain(K); // 密碼不留在網址
    expect(text()).toContain("Premiere「EP42_full/精剪」");
    expect([line(1).value, line(2).value]).toEqual(["今天我們去夜市吃飯", "什麼都好吃"]); // 用字表套過了
    expect(localStorage.getItem("atsub.proofView")).toBeNull(); // 平常的習慣沒有被改掉

    line(1).setSelectionRange(4, 4);
    await act(async () => void line(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect([line(1).value, line(2).value]).toEqual(["今天我們", "去夜市吃飯"]);
    await type(line(3), "什麼都很好吃");

    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    expect(panel.posts).toHaveLength(1);
    expect(panel.posts[0].srt).toContain("00:00:00,000 --> 00:00:00,800\n今天我們\n");
    expect(panel.posts[0].srt).toContain("00:00:00,800 --> 00:00:01,800\n去夜市吃飯\n");
    expect(panel.posts[0].srt).toContain("什麼都很好吃");
    expect(text()).toContain("可以關掉這一頁了");
    await act(async () => void (await new Promise((r) => setTimeout(r, 600))));
    expect(loadWork()?.downloaded).toBe(true); // 關掉不會再問「還沒下載」
  });

  it("放回去之後又改：要說、可以再放一次", async () => {
    await open();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await press(button(/回去看字幕/)[0]);
    await type(line(1), "改過的");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => panel.posts.length === 2);
    expect(panel.posts[1].srt).toContain("改過的");
  });

  it("面板說放不上去：看得到為什麼，字還在，可以再按", async () => {
    panel.reply = { ok: false, text: "Premiere 正在送審或交片，等它做完再按一次。" };
    await open();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("正在送審或交片"));
    expect(text()).not.toContain("可以關掉這一頁了");
    panel.reply = { ok: true, text: "2 句字幕已經放上時間軸。" };
    await press(button(/再放一次/)[0]);
    await wait(() => text().includes("已經放上時間軸"));
    // 面板關掉了也說得清楚
    panel.up = false;
    await press(button(/回去看字幕/)[0]);
    await type(line(1), "又改");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("連不到 Premiere 的面板"));
    expect(button(/下載 SRT/).length).toBeGreaterThan(0);
  });

  it("改到一半重新整理：聲音再拿一次，改過的字不會被面板那份蓋掉", async () => {
    await open();
    await wait(() => !!line(1));
    await type(line(1), "我改過的");
    await act(async () => void (await new Promise((r) => setTimeout(r, 700))));
    act(() => root.unmount());
    keepFile(null); // 重新整理：影片檔不在記憶體了
    root = createRoot(container);
    await open("#/transcribe/2");
    await wait(() => !!line(1));
    expect(line(1).value).toBe("我改過的");
    expect(panel.asked.filter((x) => x === "audio")).toHaveLength(2);
  });

  it("瀏覽器沒准、面板關了、Safari：各說各的，不會只說失敗", async () => {
    panel.up = false;
    panel.permission = "denied";
    await open();
    await wait(() => text().includes("還沒有准這個網站"));
    panel.permission = "granted";
    await press(button(/再試一次/)[0]);
    await wait(() => text().includes("連不到 Premiere 的面板"));
    panel.up = true;
    await press(button(/再試一次/)[0]);
    await wait(() => !!line(1));
  });

  it("沒有號碼密碼、或別人亂給的網址：不會去連", async () => {
    await open("#/premiere?p=80&k=xyz");
    await wait(() => text().includes("連不到 Premiere 的面板"));
    expect(panel.asked).toEqual([]);
  });
});

describe("兩邊講好的格式", () => {
  it("網址", () => {
    expect(linkFromHash(HASH)).toEqual({ port: 51234, token: K });
    for (const bad of ["", "#/premiere", `#/premiere?p=0&k=${K}`, `#/premiere?p=70000&k=${K}`, "#/premiere?p=5000&k=../x", `#/premiere?p=5000.5&k=${K}`]) expect(linkFromHash(bad)).toBeNull();
  });
  it("壞的資料不收，怪的時間拿掉", () => {
    for (const bad of [null, 1, {}, { ...JOB, v: 2 }, { ...JOB, cues: [] }, { ...JOB, seconds: "x" }]) expect(() => readJob(bad)).toThrow(LinkError);
    const j = readJob({ ...JOB, cues: [{ start: 5, end: 6, text: "後" }, { start: 0, end: 1, text: "前" }, { start: 3, end: 2, text: "反" }, { start: 1, end: 2, text: " " }, null], words: "x", cuts: [9, 1, NaN, -1], from: "怪" });
    expect([j.cues.map((c) => c.text), j.words, j.cuts, j.from]).toEqual([["前", "後"], [], [1, 9], "timeline"]);
  });
  it("別的程式剛好用同一個號碼（404）：當成面板關了", async () => {
    await expect(fetchJob({ port: 51234, token: "b".repeat(48) })).rejects.toMatchObject({ why: "gone" });
  });
  it("電腦聽的套名詞表，時間軸上人校對過的一個字都不動；直式、三分鐘以內當短片", () => {
    localStorage.setItem("atsub.preset", "ccy-long");
    saveGlossary("ccy-long", mergeEntries(loadGlossary("ccy-long"), [{ group: "brands", zh: "夜市王", ms: "", misheard: ["夜市"] }], "merge").glossary);
    const f = new File(["x"], "a.mp3", { lastModified: 1 });
    expect(workFromJob(JOB, f).cues.map((c) => c.text)).toEqual(["今天我們去夜市王吃飯", "什麼都好吃"]);
    expect(workFromJob({ ...JOB, from: "timeline" }, f).cues.map((c) => c.text)).toEqual(JOB.cues.map((c) => c.text));
    expect(workFromJob({ ...JOB, vertical: true }, f).presetId).toBe("short-show");
    expect(workFromJob({ ...JOB, vertical: undefined, seconds: 60 }, f).presetId).toBe("short-show");
    expect(workFromJob(JOB, f).presetId).toBe("ccy-long");
  });
  it("這個分頁改做別支影片：重新整理不會跳回 Premiere 那一份", async () => {
    saveSession({ port: 51234, token: K, name: "EP42", video: "EP42.mp3|3|1", cuts: [] });
    saveWork({ fileName: "別支.mp4", fileSize: 9, fileModified: 9, step: 2, presetId: "long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "好" }], downloaded: false });
    await open("#/transcribe/2");
    await act(async () => void (await new Promise((r) => setTimeout(r, 60))));
    expect(window.location.hash).toBe("#/transcribe");
    expect([panel.asked, loadSession()?.name]).toEqual([[], "EP42"]);
  });
});
