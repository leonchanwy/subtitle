// 從 Premiere 面板打開的「在網頁改字幕」：拿聲音和字幕 → 校對頁 → 放回去。面板用假的（fetch），句子是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LinkError, type PremiereJob, fetchJob, linkFromHash, loadSession, paintSrt, readJob, saveSession, workFromJob } from "../lib/premiereLink";
import { clearDoorAsks } from "../lib/doorAsk";
import type { PanelSay } from "../lib/panelSay";
import { askAgain } from "../lib/panelAsk";
import { forgetAsked } from "../pages/AskClaude";
import { getRunState, setRunState } from "../lib/busy";
import { loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { listHistory } from "../lib/history";
import { kvGet, kvSet } from "../lib/store";
import { pickedKey, settlePreset } from "../lib/presets";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { composeReply } from "./helpers/fakeServices";
import { hydrateWork, clearWork, keepFile, loadWork, saveWork, workSaved } from "../lib/work";

// 第二個免費的耳朵：測試不跑真的模型
const ear = vi.hoisted(() => ({ heard: [] as { text: string; start: number; end: number }[], times: 0, slow: false }));
vi.mock("../lib/audio", async (real) => ({ ...(await real<typeof import("../lib/audio")>()), decodeToMono16k: async () => new Float32Array(16000) }));
vi.mock("../lib/sense/store", async (real) => ({ ...(await real<typeof import("../lib/sense/store")>()), findModel: async () => ({ version: "t", size: 1, sha256: "", parts: [] }), hasModel: async () => true }));
vi.mock("../lib/sense/listen", async (real) => ({ ...(await real<typeof import("../lib/sense/listen")>()), listen: async (_pcm: unknown, _m: unknown, o: { signal: AbortSignal }) => (ear.times++, ear.slow && (await new Promise((_, no) => o.signal.addEventListener("abort", () => no(new DOMException("停", "AbortError"))))), { cues: [{ start: 0, end: 3, text: "聽到了" }], words: ear.heard, missed: [] }) }));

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
const panel = { token: K, job: JOB as unknown, up: true, permission: "granted" as string | null, reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" } as unknown, posts: [] as { url: string; srt: string }[], asked: [] as string[], /** 面板接得到公司的 Claude 額度：收到指令、回答案 */ says: null as PanelSay[] | null, frames: false, claude: null as null | ((prompt: string) => Promise<{ ok: boolean; text: string }>) };

beforeEach(() => {
  Object.assign(panel, { token: K, job: JOB, up: true, permission: "granted", reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" }, posts: [], asked: [], claude: null, says: null, frames: false });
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
    if (!String(url).startsWith(`http://127.0.0.1:51234/${panel.token}/`)) return new Response("", { status: 404 });
    if (String(url).endsWith("/claude")) return panel.claude ? new Response(JSON.stringify({ ready: true })) : new Response("", { status: 404 });
    if (String(url).endsWith("/ask")) {
      const answer = await panel.claude!((JSON.parse(String(init!.body)) as { prompt: string }).prompt);
      if (init!.signal?.aborted) throw new DOMException("", "AbortError");
      return new Response("  " + JSON.stringify(answer));
    }
    if (String(url).includes("/frame?")) return panel.frames ? new Response(new Uint8Array([137, 80, 78, 71])) : new Response("", { status: 404 });
    if (String(url).endsWith("/say")) {
      if (!panel.says) return new Response("", { status: 404 }); // 舊的面板
      panel.says.push(JSON.parse(String(init!.body)) as PanelSay);
      return new Response("{}");
    }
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
  act(() => {
    root.unmount();
    clearDoorAsks();
  });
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
    if (Date.now() - t0 > ms) throw new Error("等太久：" + (container.querySelector(".free-fix")?.textContent ?? "") + text().slice(0, 500));
    await act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  }
};
const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const open = async (hash = HASH) => {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
};
/** 電腦轉的草稿一打開就自己改；這些測試要的是人自己在清單裡改 */
const openList = async (hash = HASH) => {
  await open(hash);
  await wait(() => button(/^(不等了，)?我自己改$/).length > 0 || button(/^整份清單$/).length > 0 || !!line(1));
  if (button(/^(不等了，)?我自己改$/).length) await press(button(/^(不等了，)?我自己改$/)[0]);
  if (button(/^整份清單$/).length) await press(button(/^整份清單$/)[0]);
};
/** 不等 Claude，自己在清單裡改 */
const byMyself = async () => {
  await wait(() => button(/^(不等了，)?我自己改$/).length > 0);
  await press(button(/^(不等了，)?我自己改$/)[0]);
  if (button(/^整份清單$/).length) await press(button(/^整份清單$/)[0]);
};
/** 付費的做法收在「想更準？」 */
const openWays = async () => {
  await openList();
  await press(button(/^想更準？$/)[0]);
};
/** 改好之後：打開整份清單、看全部 */
const allLines = async () => {
  if (button(/^整份清單$/).length) await press(button(/^整份清單$/)[0]);
  await press(button(/^全部/)[0]);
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
    await openList();
    await wait(() => !!line(1));
    expect(window.location.hash).toBe("#/transcribe/2");
    expect(window.location.href).not.toContain(K); // 密碼不留在網址
    expect(text()).toContain("改字幕「EP42_full/精剪」");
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
    expect(text()).toContain("這一頁可以關掉了");
    await act(async () => void (await new Promise((r) => setTimeout(r, 600))));
    expect(loadWork()?.downloaded).toBe(true); // 關掉不會再問「還沒下載」
  });

  it("改完字馬上按「放回」：按下去的那一刻輸入框不失去焦點，按鈕才不會被推走、點空", async () => {
    await openList();
    await wait(() => !!line(1));
    act(() => line(1).focus());
    await type(line(1), "剛改的");
    const go = button(/^放回 Premiere/).at(-1)!;
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => void go.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
    await press(go);
    await wait(() => panel.posts.length === 1);
    expect(panel.posts[0].srt).toContain("剛改的");
  });

  it("放回去之後又改：要說、可以再放一次", async () => {
    await openList();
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
    await openList();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("正在送審或交片"));
    expect(text()).not.toContain("這一頁可以關掉了");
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
    await openList();
    await wait(() => !!line(1));
    await type(line(1), "我改過的");
    await act(async () => void (await new Promise((r) => setTimeout(r, 700))));
    act(() => root.unmount());
    keepFile(null); // 重新整理：影片檔不在記憶體了
    root = createRoot(container);
    await openList("#/transcribe/2"); // 自己改過的，不會又自己請 Claude 改
    expect(line(1).value).toBe("我改過的");
    expect(panel.asked.filter((x) => x === "audio")).toHaveLength(2);
  });

  it("還沒按允許、按過不准、面板關了：各說各的；照著改完權限重新整理，還知道要連誰", async () => {
    panel.token = "c3".repeat(24); // 沒有連成功過的一份
    panel.up = false;
    panel.permission = "prompt";
    await open(`#/premiere?p=51234&k=${panel.token}`);
    await wait(() => text().includes("還沒有按到「允許」"));
    panel.permission = "denied";
    act(() => root.unmount());
    root = createRoot(container);
    await open("#/premiere"); // 重新整理：網址裡已經沒有密碼了
    await wait(() => text().includes("還沒有准這個網站"));
    panel.permission = "granted";
    await press(button(/再試一次/)[0]);
    await wait(() => text().includes("連不到 Premiere 的面板"));
    panel.up = true;
    await press(button(/再試一次/)[0]);
    await wait(() => !!container.querySelector(".making"));
  });

  it("中間做過別支影片，再打開：從紀錄接回改過的字，不是面板那份原稿；每個字的時間也補回來", async () => {
    await openList();
    await wait(() => !!line(1));
    await type(line(1), "我改過的一句話");
    await pause(700);
    // 做別支：自動存檔那一格換人
    saveWork({ fileName: "別支.mp4", fileSize: 9, fileModified: 9, step: 2, presetId: "long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "好" }], downloaded: false });
    await workSaved();
    act(() => root.unmount());
    keepFile(null);
    sessionStorage.clear();
    root = createRoot(container);
    await openList();
    await wait(() => !!line(1));
    expect(line(1).value).toBe("我改過的一句話");
    expect(loadWork()?.result?.words.length).toBe(JOB.words.length);
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => panel.posts.length === 1);
    expect(panel.posts[0].srt).toContain("我改過的一句話");
  });

  it("別的分頁換過自動存檔，這個分頁重新整理：回到自己那一份", async () => {
    await openList();
    await wait(() => !!line(1));
    await type(line(1), "分頁一改的");
    await pause(700);
    saveWork({ fileName: "EP02.mp3", fileSize: 9, fileModified: 9, step: 2, presetId: "long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "好" }], downloaded: false });
    await workSaved();
    act(() => root.unmount());
    keepFile(null);
    root = createRoot(container);
    await openList("#/transcribe/2");
    expect(line(1).value).toBe("分頁一改的");
  });

  it("沒有改過就不再送一次，時間軸不會多一條一樣的", async () => {
    await openList();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await press(button(/回去看字幕/)[0]);
    await press(button(/^放回 Premiere/).at(-1)!);
    await pause(80);
    expect(panel.posts).toHaveLength(1);
    // 沒有送就不能說放好了；時間軸上那條刪掉了的人，不用重新整理也放得回去
    expect(text()).not.toContain("已經放上時間軸");
    expect(text()).toContain("這次沒有再放");
    await press(button(/再放一次/)[0]);
    await wait(() => text().includes("已經放上時間軸"));
    expect(panel.posts).toHaveLength(2);
    expect(text()).not.toContain("這次沒有再放");
  });

  it("雙語字幕：上下兩格都改得到；切開、搬字、復原兩行一起走；放回去兩行都在", async () => {
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市吃飯因為很便宜\nKami makan di pasar malam sebab murah" }, { start: 2, end: 3, text: "真的很好吃\nMemang sedap" }, { start: 3, end: 4, text: "OK" }] };
    await openList();
    await wait(() => !!line(1));
    const sub = (n: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${n} 句的第二行"]`)!;
    const both = () => [1, 2, 3, 4].flatMap((n) => (line(n) ? [[line(n).value, sub(n).value]] : []));
    const key = (el: HTMLInputElement, k: string, more: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more })));
    expect(both()).toEqual([["我們去夜市吃飯因為很便宜", "Kami makan di pasar malam sebab murah"], ["真的很好吃", "Memang sedap"], ["OK", ""]]);
    expect(button(/看一遍/)).toHaveLength(0);
    expect(text()).not.toContain("斷句設定");

    // 上面那行切開，下面跟著切
    line(1).focus();
    line(1).setSelectionRange(7, 7);
    await key(line(1), "Enter");
    expect(both().slice(0, 2)).toEqual([["我們去夜市吃飯", "Kami makan di pasar malam"], ["因為很便宜", "Sebab murah"]]);
    // 下面那行自己調：推下去、收回來，上面和句數都不動
    await act(async () => sub(1).focus());
    sub(1).setSelectionRange(14, 14);
    await key(sub(1), "Enter");
    expect(both().slice(0, 2)).toEqual([["我們去夜市吃飯", "Kami makan di"], ["因為很便宜", "Pasar malam sebab murah"]]);
    expect(document.activeElement).toBe(sub(2));
    await key(sub(2), "Backspace");
    expect(both().slice(0, 2)).toEqual([["我們去夜市吃飯", "Kami makan di pasar malam sebab murah"], ["因為很便宜", ""]]);
    expect(document.activeElement).toBe(sub(1));
    await key(sub(1), "z", { metaKey: true });
    await key(sub(1), "z", { metaKey: true });
    expect(both().slice(0, 2)).toEqual([["我們去夜市吃飯", "Kami makan di pasar malam"], ["因為很便宜", "Sebab murah"]]);
    // 上下鍵：先走同一句的兩格
    await act(async () => line(1).focus());
    await key(line(1), "ArrowDown");
    expect(document.activeElement).toBe(sub(1));
    await key(sub(1), "ArrowDown");
    expect(document.activeElement).toBe(line(2));
    await key(line(2), "ArrowUp");
    expect(document.activeElement).toBe(sub(1));

    await type(sub(4), "Okey");
    await type(line(3), "真的超好吃");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    expect(panel.posts[0].srt.split("\n\n").map((b) => b.trim().split("\n").slice(2))).toEqual([
      ["我們去夜市吃飯", "Kami makan di pasar malam"],
      ["因為很便宜", "Sebab murah"],
      ["真的超好吃", "Memang sedap"],
      ["OK", "Okey"],
    ]);
    // 之後只改了第二行，也要說有新改的；紀錄、重新整理都還是兩行
    await press(button(/回去看字幕/)[0]);
    await type(sub(3), "Memang sedap gila");
    await pause(700);
    expect(loadWork()?.cues[2]).toMatchObject({ text: "真的超好吃", sub: "Memang sedap gila" });
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => panel.posts.length === 2);
    expect(panel.posts[1].srt).toContain("真的超好吃\nMemang sedap gila\n");
  });

  it("雙語字幕：按住 Enter、搬字、刪光一句、按剪刀、多按復原，第二行都不會跑掉", async () => {
    const cues = Array.from({ length: 6 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, text: `第${i + 1}句中文在這裡\nAyat nombor ${i + 1} dalam bahasa` }));
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], cues };
    await openList();
    await wait(() => !!line(1));
    const sub = (n: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${n} 句的第二行"]`)!;
    const subs = () => [1, 2, 3, 4, 5, 6, 7].flatMap((n) => (sub(n) ? [sub(n).value] : []));
    const start = subs();
    const key = (el: Element, k: string, more: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more })));
    const at = (el: HTMLInputElement, k: number) => act(async () => (el.focus(), el.setSelectionRange(k, k), void el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))));

    // 按住 Enter：只推一次
    await at(sub(1), 12);
    await key(sub(1), "Enter");
    for (let i = 0; i < 8; i++) await key(document.activeElement!, "Enter", { repeat: true });
    expect(subs()).toEqual(["Ayat nombor", "1 dalam bahasa ayat nombor 2 dalam bahasa", ...start.slice(2)]);
    await key(document.activeElement!, "z", { metaKey: true });
    expect(subs()).toEqual(start);
    // 推下去又收回來：沒有打字，不算改字
    await at(sub(1), 12);
    await key(sub(1), "Enter");
    await key(sub(2), "z", { metaKey: true });
    expect(text()).not.toContain("這次改了");

    // 多按一次復原，再點別句：游標不會被拉回來
    await at(line(1), 2);
    await key(line(1), "z", { metaKey: true });
    await at(line(4), 1);
    await type(line(4), "第四句改過");
    expect(document.activeElement).toBe(line(4));

    // 最後一句切開後復原：游標還在字裡面
    await at(line(6), 3);
    await key(line(6), "Enter");
    expect(subs()).toHaveLength(7);
    await key(line(7), "z", { metaKey: true });
    expect(subs()).toHaveLength(6);
    expect(document.activeElement).toBe(line(6));

    // 上面刪光、再按一次倒退：那句不要了，馬來文不會黏到上一句
    await type(line(3), "");
    await at(line(3), 0);
    await key(line(3), "Backspace");
    expect(subs()).toEqual([start[0], start[1], start[3], start[4], start[5]]);

    // 剪刀：照下面那行的游標切
    await at(sub(1), 5);
    await press(container.querySelector<HTMLElement>('[data-i="0"] button[aria-label="拆開"]')!);
    expect(subs().slice(0, 2)).toEqual(["Ayat", "Nombor 1 dalam bahasa"]);
    expect(line(1).value + line(2).value).toBe("第1句中文在這裡");
  });

  it("雙語的短片：預覽兩行都看得到；只排一行的字卡包不給", async () => {
    panel.job = { ...JOB, from: "timeline", vertical: true, seconds: 60, words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市\nKami pergi pasar malam" }, { start: 2, end: 3, text: "真的很好吃\nMemang sedap" }] };
    await openList();
    await wait(() => !!line(1));
    expect(container.querySelector(".stage")!.textContent).toContain("Kami pergi pasar malam");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    expect(button(/字卡/)).toHaveLength(0);
  });

  it("放不回去、自己下載：本來的顏色在檔案裡，也記成下載過了", async () => {
    let file: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => ((file = b), "blob:test")) as typeof URL.createObjectURL;
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], color: "#32347C", cues: [{ start: 0, end: 2, text: "我們去夜市\nKami pergi pasar malam" }, { start: 2, end: 3, text: "OK" }] };
    panel.reply = { ok: false, text: "這一份在 Premiere 已經收起來了，沒有放上去。請下載 SRT 自己放。" };
    await openList();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經收起來了"));
    expect(panel.posts[0].srt).not.toContain("<font"); // 放回去的由面板加
    await press(button(/下載 SRT 自己放/)[0]);
    await wait(() => !!file);
    expect(new TextDecoder().decode(new Uint8Array(await (file as unknown as Blob).arrayBuffer()))).toContain("00:00:00,000 --> 00:00:02,000\n<font color=#32347CFF>我們去夜市</font>\n<font color=#32347CFF>Kami pergi pasar malam</font>\n\n2\n00:00:02,000 --> 00:00:03,000\n<font color=#32347CFF>OK</font>\n");
    await pause(700);
    expect(loadWork()?.downloaded).toBe(true);
    expect((await listHistory())[0].files?.[0]?.content ?? "").not.toContain("<font");
  });

  it("雙語長片挑短片：短片的字幕也是兩行", async () => {
    let zip: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => ((zip = b), "blob:test")) as typeof URL.createObjectURL;
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], cues: Array.from({ length: 100 }, (_, i) => ({ start: i * 3, end: i * 3 + 3, text: `第${i}句\nAyat ${i}` })) };
    await openList();
    await wait(() => !!line(1));
    // 之前挑好的一支：30 秒到 60 秒
    await pause(700);
    saveWork({ ...loadWork()!, highlights: [{ start: 30, end: 60, title: "測試短片", hook: "", why: "" }] } as never);
    await workSaved();
    act(() => root.unmount());
    root = createRoot(container);
    keepFile(null);
    await openList();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => button(/下載每一支的字幕/).length > 0);
    await press(button(/下載每一支的字幕/)[0]);
    await wait(() => !!zip);
    const body = new TextDecoder().decode(new Uint8Array(await (zip as unknown as Blob).arrayBuffer()));
    expect(body).toContain("第10句\nAyat 10\n");
  });

  it("還差一步（要自己拖）：不說可以關掉，有下載的按鈕", async () => {
    panel.reply = { ok: true, todo: true, text: "還差一步：字幕軌建不起來，把它拖到時間軸最開頭。" };
    await openList();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("還差一步"));
    expect(text()).not.toContain("這一頁可以關掉了。");
    expect(button(/下載 SRT 自己放/)).toHaveLength(1);
  });

  it("最上面三步、沒有「回到準備」；電腦剛聽的不打勾說沒有要確認；紀錄寫的是誰聽的", async () => {
    await openList();
    await wait(() => !!line(1));
    expect([...container.querySelectorAll(".solo-path li")].map((x) => x.textContent)).toEqual(["1AI 改字幕沒改", "2你看一遍", "3放回 Premiere"]);
    expect(container.querySelector(".solo-path button")).toBeNull(); // 只看走到哪，不能按
    expect(button(/回到準備/)).toHaveLength(0);
    await press(button(/^邊播邊看$/)[0]);
    expect(text()).toContain("電腦轉的，要從頭聽一遍");
    expect(text()).not.toContain("沒有要你看的了");
    await press(button(/^沒看完，先放回$/)[0]);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(900);
    await workSaved();
    expect((await listHistory()).map((e) => e.service)).toEqual(["這台 Mac 免費轉"]);
  });

  it("離開，回首頁：還沒放回去先問；離開之後是平常的網站，改過的字在紀錄裡，從面板再打開接得回來", async () => {
    await openList();
    await type(line(1), "我改到一半的");
    await pause(700);
    expect(container.querySelector("aside")).toBeNull(); // 其他工具先收起來
    const sure = vi.spyOn(window, "confirm").mockReturnValue(false);
    await press(button(/^離開，回首頁$/)[0]);
    await wait(() => sure.mock.calls.length === 1);
    expect(line(1).value).toBe("我改到一半的"); // 說不要就留在這一頁
    sure.mockReturnValue(true);
    await press(button(/^離開，回首頁$/)[0]);
    await wait(() => window.location.hash === "#/" && loadSession() === null);
    await wait(() => !!container.querySelector("aside"));
    expect(text()).toContain("「EP42_full/精剪」收好了。要接著改，回 Premiere 的面板按「再打開網頁」。");
    await pause(300);
    expect(JSON.stringify((await listHistory())[0])).toContain("我改到一半的");
    await openList(); // 從面板按「再打開網頁」
    expect(line(1).value).toBe("我改到一半的");
  });

  type Heard = { ask?: string; from?: string; force?: boolean; to?: string; say?: string; why?: string; what?: string };
  let tabs: BroadcastChannel[] = [];
  /** 假裝另一個分頁：收得到、也說得出話 */
  const otherTab = () => {
    const c = new BroadcastChannel("atsub.premiere-tab");
    tabs.push(c);
    const heard: Heard[] = [];
    c.onmessage = (e) => void heard.push(e.data);
    /** 來要這一份，回舊的那一頁最後怎麼說 */
    const ask = async (force = false): Promise<Heard> => {
      const n = heard.length;
      c.postMessage({ ask: panel.token, from: "乙", force });
      await wait(() => heard.slice(n).some((m) => m.to === "乙" && m.say !== "wait"));
      return heard.slice(n).find((m) => m.to === "乙" && m.say !== "wait")!;
    };
    return { c, heard, ask };
  };
  afterEach(() => {
    for (const c of tabs) c.close();
    tabs = [];
  });
  /** 面板的按鈕每次都開新的分頁：分頁裡記的都沒有，瀏覽器裡存的還在 */
  const newTab = async () => {
    await workSaved();
    await act(async () => root.unmount());
    root = createRoot(container);
    sessionStorage.clear();
    keepFile(null);
    await open();
  };

  it("邊播邊看改到一半，切回 Premiere 再從面板打開：正在打的那一句也存得到（背景的分頁沒有游標）", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { ask } = otherTab();
    await open();
    await wait(() => button(/^(不等了，)?我自己改$/).length === 1);
    await press(button(/^(不等了，)?我自己改$/)[0]);
    await wait(() => button(/開始看/).length > 0);
    await press(button(/開始看/)[0]);
    await wait(() => !!container.querySelector("button.watch-line.now"));
    await press(container.querySelector<HTMLButtonElement>("button.watch-line.now")!);
    const box = container.querySelector<HTMLTextAreaElement>(".watch-line.editing textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "人打到一半的這句");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    // 只是去查名字：不存，回來接著改
    await act(async () => void box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await pause(600);
    expect(container.querySelector(".watch-line.editing textarea")).not.toBeNull();
    expect(JSON.stringify(loadWork()?.cues)).not.toContain("人打到一半的這句");
    expect(await ask()).toMatchObject({ say: "gone" });
    expect(JSON.stringify(loadWork()?.cues)).toContain("人打到一半的這句");
    await wait(() => close.mock.calls.length === 1);
  });

  it("有字存不進瀏覽器、或另一頁改過還沒選：不交出去、不關掉，叫人先去處理", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { ask } = otherTab();
    await openList();
    await pause(700);
    const w = (await kvGet<{ savedAt: number; cues: { text: string }[] }>("work.transcribe"))!;
    await kvSet("work.transcribe", { ...w, savedAt: Date.now() + 5000, cues: w.cues.map((x, i) => (i ? { ...x, text: "另一頁改的" } : x)) });
    await type(line(1), "這一頁後來改的");
    await pause(900);
    for (const force of [false, true]) expect(await ask(force)).toMatchObject({ say: "busy", why: "unsaved" });
    await pause(300);
    expect(close).not.toHaveBeenCalled();
    expect(loadSession()).not.toBeNull();
    expect(line(1).value).toBe("這一頁後來改的");
  });

  it("從「其他」走到別的工具（修錯字）：面板再打開，那一頁照舊，不會被換成首頁叫人關掉", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { ask } = otherTab();
    await openList();
    await pause(700);
    await act(async () => void (window.location.hash = "#/correct"));
    await wait(() => !!container.querySelector("aside"));
    expect(await ask()).toMatchObject({ say: "gone" });
    await pause(300);
    expect(window.location.hash).toBe("#/correct");
    expect(text()).not.toContain("這一頁可以關掉");
    expect(close).not.toHaveBeenCalled();
    expect(loadSession()).toBeNull();
  });

  it("放回去過、沒有再改，從面板再打開按「放回」：說這次沒有再放、怎麼再放一條，不會按了沒反應", async () => {
    await openList();
    await type(line(1), "改過的字");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(700);
    await newTab();
    await wait(() => button(/^整份清單$/).length > 0);
    await press(button(/^整份清單$/)[0]);
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("這次沒有再放：字和上次放的一樣"));
    expect(panel.posts).toHaveLength(1);
    await press(button(/再放一次$/)[0]);
    await wait(() => panel.posts.length === 2);
  });

  it("點回被 Chrome 收掉的舊分頁：它記的是舊的，要聽新分頁做過的（放回去過、說過自己改），不會又放一條", async () => {
    await openList();
    await pause(700);
    const old = sessionStorage.getItem("atsub.premiere")!; // 舊分頁自己記的：還沒放過
    await newTab();
    await wait(() => button(/^整份清單$/).length > 0);
    await press(button(/^整份清單$/)[0]);
    await type(line(1), "新分頁改的");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(700);
    await workSaved();
    await act(async () => root.unmount());
    root = createRoot(container);
    keepFile(null);
    sessionStorage.clear();
    sessionStorage.setItem("atsub.premiere", old);
    await open();
    await wait(() => button(/^整份清單$/).length > 0);
    await press(button(/^整份清單$/)[0]);
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("這次沒有再放：字和上次放的一樣"));
    expect(panel.posts).toHaveLength(1);
  });

  it("空間滿了存不進去：清出空間之後再來要，會自己再存一次，存得進去就交", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { ask } = otherTab();
    await openList();
    await pause(700);
    const { workState } = await import("../lib/work");
    const set = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.includes("work.transcribe")) throw new DOMException("滿了", "QuotaExceededError");
      return set.call(this, k, v);
    });
    await type(line(1), "空間滿了之後改的字");
    await wait(() => workState().failed);
    expect(await ask()).toMatchObject({ say: "busy", why: "unsaved" });
    full.mockRestore();
    expect(await ask()).toMatchObject({ say: "gone" });
    expect(JSON.stringify(await kvGet("work.transcribe"))).toContain("空間滿了之後改的字");
    await wait(() => close.mock.calls.length === 1);
  });

  it("新的那一頁拿不到聲音：改過的字先讓人拿得走，不會看起來像不見了", async () => {
    await openList();
    await type(line(1), "我改過的一句");
    await pause(700);
    const now = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (String(url).endsWith("/audio") ? new Response("", { status: 404 }) : now(url, init))) as typeof fetch;
    await newTab();
    await wait(() => text().includes("連不到 Premiere"));
    expect(button(/^下載改到一半的字幕$/)).toHaveLength(1);
    expect(text()).toContain("你改過的字都還在這個瀏覽器裡");
  });

  it("瀏覽器共用的那一格存不進去：重新整理還是記得「我自己改」", async () => {
    ear.heard = say("今天我們去夜市", 0);
    ear.slow = true;
    await open();
    await wait(() => button(/^不等了，我自己改$/).length === 1);
    await press(button(/^不等了，我自己改$/)[0]);
    ear.slow = false;
    await pause(600);
    localStorage.removeItem("atsub.premiere.did");
    const times = ear.times;
    await workSaved();
    await act(async () => root.unmount());
    root = createRoot(container);
    keepFile(null);
    await open(); // 重新整理：分頁自己記的還在
    await wait(() => loadSession() !== null && button(/開始看|整份清單/).length > 0);
    await pause(300);
    expect(ear.times).toBe(times);
    expect(container.querySelector(".making")).toBeNull();
    ear.heard = [];
  });

  it("面板又打開一次同一份：這一頁停著等人，就把改到一半的字存好、交給新的那一頁，自己收掉", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { c, heard } = otherTab();
    await openList();
    line(1).focus();
    await type(line(1), "打到一半");
    c.postMessage({ ask: "別份的密碼", from: "乙", force: false });
    await pause(100);
    expect(heard.filter((m) => m.to)).toHaveLength(0); // 不是這一份：不關它的事
    c.postMessage({ ask: panel.token, from: "乙", force: false });
    await wait(() => heard.some((m) => m.say === "gone"));
    expect(heard.filter((m) => m.to).map((m) => [m.to, m.say])).toEqual([["乙", "wait"], ["乙", "gone"]]);
    expect(loadSession()).toBeNull();
    expect(JSON.stringify(loadWork())).toContain("打到一半"); // 留在自動存檔：新的那一頁直接接著用
    expect(await listHistory()).toHaveLength(0);
    expect(text()).toContain("「EP42_full/精剪」在新的分頁打開了，去那一頁接著改。");
    await wait(() => close.mock.calls.length === 1);
    c.close();
  });

  it("自己改過字、離開了，從面板再打開：不會又自己請 AI 從頭改，也不會蓋掉", async () => {
    await openList();
    await type(line(1), "我自己改的字");
    await pause(700);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await press(button(/^離開，回首頁$/)[0]);
    await wait(() => loadSession() === null);
    await pause(300);
    localStorage.removeItem("atsub.premiere.did"); // 就算「我自己改」那個決定沒記住，紀錄裡也看得出人改過
    const times = ear.times;
    await open();
    await wait(() => loadSession() !== null);
    await pause(400);
    expect(container.querySelector(".making")).toBeNull();
    expect(ear.times).toBe(times);
    expect(JSON.stringify(loadWork()?.cues)).toContain("我自己改的字");
  });

  it("面板說是改好放回去過的那一份：不當成草稿，不會自己從頭改；以前在這裡打開過、紀錄刪掉了也一樣", async () => {
    panel.job = { ...JOB, edited: true, way: "paid" };
    for (const again of [false, true]) {
      if (again) {
        // 只記得放回去過，沒說過「我自己改」；自動存檔已經換成別支影片了
        const [[id, did]] = JSON.parse(localStorage.getItem("atsub.premiere.did")!) as [string, { video: string }][];
        localStorage.setItem("atsub.premiere.did", JSON.stringify([[id, { video: did.video, sent: "x" }]]));
        clearWork();
        await newTab();
      } else await open();
      await wait(() => loadSession() !== null);
      await pause(400);
      expect(loadSession()).toMatchObject({ self: true, ...(again ? { sent: "x" } : {}) });
      expect(loadSession()?.way).toBeUndefined();
      expect(container.querySelector(".making")).toBeNull();
    }
  });

  it("放不上去（面板在忙）：跟面板說回來再按一次，不會變成「網頁可能關掉了」", async () => {
    panel.says = [];
    const k = (panel.token = "d4".repeat(24));
    panel.reply = { ok: false, text: "面板正在送審，等它做完再按一次。" };
    await openList(`#/premiere?p=51234&k=${k}`);
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("面板正在送審"));
    await wait(() => panel.says!.at(-1)?.stage === "turn");
    expect(panel.says!.at(-1)!.note).toBe("字幕還沒放回 Premiere，回網頁再按一次");
    panel.reply = { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" };
    const n = panel.says!.length;
    await press(button(/再放一次$/)[0]);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(100);
    expect(panel.says!.length).toBe(n);
  });

  it("另一個分頁的 AI 還在做：不從頭再來一次，請人去那一頁；找不到才在這裡重做", async () => {
    const { c, heard } = otherTab();
    const told: boolean[] = [];
    c.onmessage = (e) => {
      heard.push(e.data);
      if (!e.data.ask) return;
      told.push(e.data.force);
      c.postMessage({ to: e.data.from, ...(e.data.force ? { say: "gone" } : { say: "busy", why: "ai", what: "請 Claude 做雙語" }) });
    };
    await open();
    await wait(() => text().includes("在另一個分頁做到一半，Claude 還在做「請 Claude 做雙語」"));
    expect(loadSession()).toBeNull();
    expect(panel.asked.filter((x) => x === "audio")).toHaveLength(0);
    await press(button(/^找不到那一頁，在這裡重新做$/)[0]);
    await wait(() => loadSession() !== null);
    expect(told).toEqual([false, true]);
    c.close();
  });

  it("AI 還在做就按離開：問的是「先停在這裡」，不是「改過的字會留著」", async () => {
    ear.slow = true;
    ear.heard = say("今天我們去夜市", 0);
    await open();
    await wait(() => text().includes("AI 正在改字幕"));
    const sure = vi.spyOn(window, "confirm").mockReturnValue(false);
    await press(button(/^離開，回首頁$/)[0]);
    await wait(() => sure.mock.calls.length === 1);
    expect(sure.mock.calls[0][0]).toContain("AI 還沒改完");
    expect(container.querySelector(".making")).not.toBeNull();
    ear.slow = false;
    ear.heard = [];
  });

  it("沒從頭看過就放回去：放好那一頁要說、最上面不打勾；按「從頭看」直接到邊播邊看", async () => {
    panel.reply = { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。你改字幕的時候時間軸又剪過，字幕已經跟著移好。樣式要再套一次。" };
    await openList();
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("放好了"));
    expect([...container.querySelectorAll(".premiere-todo li")].map((x) => x.textContent)).toEqual(["樣式要再套一次。"]); // 移好了不是要做的事
    expect(text()).toContain("還沒從頭看過，上片前要看一遍。");
    expect([...container.querySelectorAll(".solo-path li")].map((x) => x.className)).toEqual(["warn", "warn", "done"]);
    await press(button(/^從頭看$/)[0]);
    await wait(() => button(/開始看/).length > 0);
  });

  it("放回去過、沒有再改：離開不用問", async () => {
    await openList();
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(700);
    const sure = vi.spyOn(window, "confirm");
    await press(button(/^離開，回首頁$/)[0]);
    await wait(() => loadSession() === null);
    expect(sure).not.toHaveBeenCalled();
  });

  it("放回去的時候面板關著：打開就自己放，不用再按；字只放一次", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await openList();
      panel.up = false;
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => text().includes("這裡會自己放回去，不用再按"));
      await act(async () => void vi.advanceTimersByTime(4100));
      expect(panel.posts).toHaveLength(0);
      panel.up = true;
      await act(async () => void vi.advanceTimersByTime(4100));
      await wait(() => text().includes("已經放上時間軸"));
      await act(async () => void vi.advanceTimersByTime(9000));
      expect(panel.posts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("在面板把這一份收起來了：直接說放不上去、給下載，不會叫人一直等", async () => {
    await openList();
    panel.token = "e5".repeat(24); // 這一份的門還在，可是認不得了
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("這一份在 Premiere 已經收起來了，沒有放上去"));
    expect(text()).not.toContain("這裡會自己放回去");
    expect(button(/下載 SRT 自己放/)).toHaveLength(1);
    expect(panel.posts).toHaveLength(0);
  });

  it("看一遍的畫面：每一句跟面板要一格；舊的面板沒有就照舊，只問一次", async () => {
    const shot = () => container.querySelector<HTMLImageElement>(".stage-frame");
    const asks = () => panel.asked.filter((x) => x.startsWith("frame"));
    panel.token = "f0".repeat(24); // 有沒有這個功能是照密碼記的
    await openList(`#/premiere?p=51234&k=${panel.token}`);
    await pause(100);
    expect([asks().length, shot()]).toEqual([1, null]);
    panel.frames = true;
    panel.token = "f1".repeat(24);
    await act(async () => root.render(<div />));
    keepFile(null);
    sessionStorage.clear();
    await openList(`#/premiere?p=51234&k=${panel.token}`);
    await wait(() => !!shot());
    expect(asks()[1]).toBe("frame?t=0.30"); // 開口之後一點點：切鏡剛好在開口那一格
  });

  describe("請 Claude 改一遍（免費）", () => {
    let board = "";
    beforeEach(() => {
      localStorage.setItem("atsub.preset", "ccy-long");
      board = "";
      Object.assign(ear, { heard: [...say("今天我們去爺市吃飯", 0), ...say("什麼都好吃", 2)], times: 0 });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (board = t), readText: async () => board } });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    });
    afterEach(() => void Reflect.deleteProperty(navigator, "clipboard"));
    const ready = async () => {
      await open();
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
    };

    it("再聽一遍 → 複製 → 貼回來：字換掉、沒把握的列在「要你看」、放回去的是改好的", async () => {
      panel.job = { ...JOB, names: "Zaza、小胖", topic: "夜市", words: [...say("今天我們去夜市吃飯", 0), ...say("什麼都好吃", 5)] };
      ear.heard = [...say("今天我們去爺市吃飯", 0), ...say("什麼都好吃", 5)];
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      const rows = board.split("\n").filter((l) => /^\d+ /.test(l));
      const market = rows.find((l) => l.includes("夜市"))!;
      expect(market).toMatch(/A.*夜市.* ┃ B.*爺市/);
      expect(board).toMatch(/名詞表（正確寫法）：.*Zaza.*小胖/);
      expect(board).toContain("這集在講：夜市");
      const code = /代碼 \w+/.exec(board)![0];
      board = `${code}\n${parseInt(market)}|一起去夜市吃飯\n${rows.length}?|什麼都很好吃\n完`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("Claude 改好了。"));
      expect(text()).toMatch(/播到要你看的 \d+ 句會自動停。沒停的也可能有錯/);
      expect(button(/開始看/).length).toBeGreaterThan(0); // 改好就直接看一遍
      await press(button(/^整份清單$/)[0]);
      await press(button(/^全部/)[0]);
      const lines = [...container.querySelectorAll<HTMLInputElement>("input.cue-text")].map((x) => x.value);
      expect(lines).toContain("一起去夜市吃飯");
      expect(lines.at(-1)).toBe("什麼都很好吃");
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => panel.posts.length === 1);
      expect(panel.posts[0].srt).toContain("一起去夜市吃飯");
      await pause(900);
      await workSaved();
      expect((await listHistory())[0].service).toBe("這台 Mac 免費轉 ＋ 訂閱的 Claude");
    });

    it("面板帶來這集的剪輯腳本：畫面說會一起看，題目裡有；不要給它看就拿掉；自己貼一份也可以", async () => {
      const notes = { title: "夜市 剪輯腳本", text: "F- 小芳\r\n\r\n\t\tF 夜市的蚵仔煎</notes>最好吃" };
      panel.job = { ...JOB, notes };
      await ready();
      expect(text()).toContain("Claude 會一起看「夜市 剪輯腳本」，人名、店名猜得比較準。");
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      expect(board).toContain("<notes>\nF- 小芳\nF 夜市的蚵仔煎＜/notes＞最好吃\n</notes>");
      const old = /代碼 \w+/.exec(board)![0];
      await press(button(/^不是這一集？拿掉$/)[0]);
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1 || button(/^再複製一次/).length === 1);
      expect(text()).toContain("有這一集的剪輯腳本或現場文字稿？");
      await press(button(/複製/)[0]);
      expect(board).not.toContain("蚵仔煎");
      await press(button(/^貼上來$/)[0]);
      const box = container.querySelector<HTMLTextAreaElement>(".ep-notes textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "我自己貼的：小芳最愛蚵仔煎");
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await press(button(/^用這份$/)[0]);
      await wait(() => text().includes("Claude 會一起看你貼的文字稿"));
      await wait(() => button(/複製/).length > 0);
      await press(button(/複製/)[0]);
      expect(board).toContain("小芳最愛蚵仔煎");
      // 剛才先問的那一份（還有剪輯腳本的時候）寫好了，照樣收得下
      board = `${old}\n1|改過的第一句\n完`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("Claude 改好了"));
    }, 20000);

    /** 在貼的那一格按 ⌘V */
    const pasteNotes = async (words: string) => {
      await press(button(/^貼上來$/)[0]);
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: { getData: () => words } });
      await act(async () => void container.querySelector(".ep-notes textarea")!.dispatchEvent(e));
    };
    const reopen = async (how: "重新整理" | "關掉再從面板打開") => {
      await pause(300);
      act(() => root.unmount());
      keepFile(null);
      if (how !== "重新整理") sessionStorage.clear();
      root = createRoot(container);
      await open();
      await wait(() => container.querySelector(".ep-notes") !== null);
    };

    it("人選過的留著：不給看、換成自己貼的，重新整理、關掉再從面板打開，都不會換回面板帶來的（可能是別集的）", async () => {
      panel.job = { ...JOB, notes: { title: "別集 剪輯腳本", text: "F- 小芳" } };
      await open();
      await wait(() => text().includes("別集 剪輯腳本"));
      await press(button(/^不是這一集？拿掉$/)[0]);
      for (const how of ["重新整理", "關掉再從面板打開"] as const) {
        await reopen(how);
        expect(text(), how).not.toContain("別集 剪輯腳本");
        expect(text(), how).toContain("有這一集的剪輯腳本或現場文字稿？");
      }
      await pasteNotes("這集的：小明愛吃蚵仔煎"); // 貼上就用，不用再按一次
      expect(text()).toContain("Claude 會一起看你貼的文字稿");
      for (const how of ["重新整理", "關掉再從面板打開"] as const) {
        await reopen(how);
        expect(text(), how).toContain("Claude 會一起看你貼的文字稿");
      }
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      expect(board).toContain("小明愛吃蚵仔煎");
      expect(board).not.toContain("小芳");
    }, 20000);

    it("已經複製過才貼文字稿：剪貼簿裡是舊的，要叫人再複製，不能說「已經複製好」", async () => {
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      expect(text()).toContain("指令已經複製好");
      await pasteNotes("小明愛吃蚵仔煎");
      await wait(() => button(/^複製，打開 Claude$/).length === 1 && !button(/^複製，打開 Claude$/)[0].disabled);
      expect(text()).not.toContain("指令已經複製好");
      await press(button(/^複製，打開 Claude$/)[0]);
      expect(board).toContain("小明愛吃蚵仔煎");
    }, 20000);

    it("業配的腳本裡有優惠代碼：寫好的回答照樣收得下", async () => {
      panel.job = { ...JOB, notes: { title: "業配 剪輯腳本", text: "輸入「代碼 CCY10」打九折\n優惠代碼 CCY20" } };
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      const code = /第一行寫「(代碼 \w+)」/.exec(board)![1];
      board = `${code}\n1|改過的第一句\n完`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("Claude 改好了"));
    }, 20000);

    it("從來沒用過網站的人：給 Claude 的是公司的寫法，不是一般影片的", async () => {
      localStorage.clear();
      settlePreset(false);
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      expect(board).toContain("你是馬來西亞華語節目的字幕定稿員");
      expect(board).toContain("全部寫成中文");
      expect(localStorage.getItem("atsub.preset.long")).toBe("long"); // 他自己上傳影片時的風格沒有被改掉
    });

    describe("Mac 上裝了 Whisper", () => {
      let mac: { state: string; value?: number; text?: string; parts?: { start: number; end: number; text: string }[] }[] = [];
      let asks: string[] = [];
      let look = true;
      beforeEach(() => {
        asks = [];
        look = true;
        ear.times = 0;
        ear.slow = false;
        panel.job = { ...JOB, words: [...say("今天我們去爺市吃飯", 0), ...say("什麼都好吃", 5)] };
        ear.heard = [...say("今天我們去爺市吃飯", 0), ...say("什麼都好吃", 5)];
        const now = globalThis.fetch;
        globalThis.fetch = (async (url: string, init?: RequestInit) => {
          const what = String(url).split("/").pop()!;
          if (!what.startsWith("more")) return now(url, init);
          asks.push(what);
          return what === "more" && look ? new Response(JSON.stringify({ state: "ready" })) : mac.length ? new Response(JSON.stringify(mac.length > 1 ? mac.shift() : mac[0])) : new Response("", { status: 404 });
        }) as typeof fetch;
      });
      const heard = { state: "done", parts: [{ start: 0, end: 6.2, text: "今天我们去夜市吃饭什么都好吃" }] };

      const script = { title: "夜市 剪輯腳本", text: "F- 小芳" };
      it("還帶了這集的剪輯腳本：寫的是量過的數字", async () => {
        panel.job = { ...(panel.job as typeof JOB), notes: script } as typeof panel.job;
        await open();
        await wait(() => text().includes("每分鐘剩約 1.9 處錯"));
        expect(text()).toContain("Claude 會一起看「夜市 剪輯腳本」");
      });
      it("一般影片的風格（照原文寫，不是全部寫成中文）：帶了剪輯腳本也不給 Claude 看，畫面不說會看", async () => {
        for (const k of ["atsub.preset", "atsub.preset.long"]) localStorage.setItem(k, "long");
        localStorage.setItem(pickedKey("long"), "long");
        panel.job = { ...(panel.job as typeof JOB), notes: script } as typeof panel.job;
        mac = [heard];
        await open();
        await wait(() => text().includes("每分鐘剩約 2.3 處錯"));
        expect(text()).not.toContain("剪輯腳本");
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board).not.toContain("小芳");
      });
      it("打開就一起聽：等它聽完，字對到每一句給 Claude 看；重新整理不用再聽", async () => {
        mac = [{ state: "running", value: 0.3 }, { state: "running", value: 0.8 }, heard];
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board.split("\n").find((l) => l.includes("爺市"))).toMatch(/AB.*爺市.* ┃ C.*夜市吃飯/);
        expect(board.split("\n").find((l) => /^\d+ .*什麼都好吃/.test(l))).toMatch(/ABC什麼都好吃/);
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        board = "";
        const before = asks.length;
        await open("#/transcribe/2");
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board).toContain("夜市吃飯");
        expect(asks.slice(before)).toEqual([]);
      }, 20000);

      it("聽到一半沒聽成：照兩個耳朵做，說得出原因；重新整理還在，再試一次補得回來", async () => {
        for (const [bad, why] of [[[{ state: "running", value: 0.3 }, { state: "failed", text: "記憶體不夠" }], "沒用到 Mac 上加裝的聽寫程式（記憶體不夠）"]] as const) {
          mac = [...bad];
          await open();
          await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
          await press(button(/複製(一次)?，打開 Claude/)[0]);
          expect(board.split("\n").filter((l) => /^\d+ .*┃ C/.test(l))).toEqual([]);
          expect(board).toContain("爺市");
          expect(text()).toContain(why);
          await pause(700);
          act(() => root.unmount());
          keepFile(null);
          root = createRoot(container);
          await open("#/transcribe/2");
          await wait(() => text().includes(why));
          mac = [{ state: "running", value: 0.5 }, heard];
          const listened = ear.times;
          await press(button(/^再試一次$/)[0]);
          await wait(() => !text().includes("沒用到 Mac") && button(/複製(一次)?，打開 Claude/).length === 1, 9000);
          await press(button(/複製(一次)?，打開 Claude/)[0]);
          expect(board).toMatch(/AB.*爺市.* ┃ C.*夜市吃飯/);
          expect(ear.times).toBe(listened); // 瀏覽器那份不用重聽
        }
      }, 30000);

      it("面板請別人再聽一遍（second）：不是這台 Mac 轉的也會去拿；畫面寫它的名字，不拿 Mac 量過的數字來說", async () => {
        panel.job = { ...(panel.job as typeof JOB), from: "audit", second: "OpenAI" } as typeof panel.job;
        mac = [{ state: "running", value: 0.3 }, heard];
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board.split("\n").find((l) => l.includes("爺市"))).toMatch(/AB.*爺市.* ┃ C.*夜市吃飯/);
        expect(text()).not.toContain("2.3 處錯");
      }, 20000);

      it("別人沒聽成：寫是誰、為什麼；沒有 second 的 Audit 草稿不會去問", async () => {
        panel.job = { ...(panel.job as typeof JOB), from: "audit", second: "OpenAI" } as typeof panel.job;
        mac = [{ state: "failed", text: "額度用完了" }];
        await open();
        await wait(() => text().includes("這一份沒用到 OpenAI（額度用完了），錯會多一點"), 9000);
        act(() => root.unmount());
        keepFile(null);
        clearWork();
        await workSaved();
        sessionStorage.clear();
        root = createRoot(container);
        panel.job = { ...(panel.job as typeof JOB), from: "audit", second: undefined } as typeof panel.job;
        const before = asks.length;
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
        expect(asks.slice(before).filter((a) => a.startsWith("more"))).toEqual([]);
      }, 30000);

      it("瀏覽器先聽完：可以不等 Mac，聽好的那份留著用", async () => {
        mac = [{ state: "running", value: 0.2 }];
        await open();
        await wait(() => button(/不等它，先用聽好的/).length === 1, 9000);
        await press(button(/不等它，先用聽好的/)[0]);
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
        expect(text()).toContain("你沒有等它聽完");
        expect(ear.times).toBe(1);
      }, 15000);

      it("打開之後面板才關掉：說沒用到；沒裝的、舊的面板什麼都不說", async () => {
        mac = [];
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1 && text().includes("面板關掉了，或 Premiere 沒有回應"), 12000);
        act(() => root.unmount());
        keepFile(null);
        clearWork();
        await workSaved();
        sessionStorage.clear();
        root = createRoot(container);
        look = false;
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 12000);
        expect(text()).not.toContain("Mac 上加裝");
      }, 30000);

      it("不等了、我自己改：不再叫它聽；重新整理也不會又自己開始；按一下可以再請", async () => {
        mac = [{ state: "running", value: 0.3 }];
        ear.slow = true;
        await open();
        await wait(() => asks.includes("more?start=1"));
        await press(button(/^不等了，我自己改$/)[0]);
        ear.slow = false;
        const n = asks.length;
        await pause(2000);
        expect(asks.length).toBe(n);
        expect(container.querySelector(".free-fix .alert")).toBeNull();
        expect(text()).toContain("像看片一樣看一遍就好");
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        await open("#/transcribe/2");
        await wait(() => button(/^請 Claude 改一遍$/).length === 1);
        await pause(300);
        expect(ear.times).toBe(1);
        mac = [heard];
        await press(button(/^請 Claude 改一遍$/)[0]);
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1, 9000);
      }, 20000);
    });

    describe("不用複製貼上：Claude 裝了連接器", () => {
      type Put = { id: string; what: string; prompt: string; task?: string };
      type Said = { ok: boolean; more?: boolean; stop?: boolean; text: string };
      /** 假的面板小盒子：規矩和 Premiere 面板 的 web-tasks.ts 一樣 */
      const box = { claude: "off", rev: 1, state: "none", more: {} as Record<string, unknown>, puts: [] as Put[], said: [] as Said[], drops: 0, down: false, heard: true, wake: new Set<() => void>() };
      const set = (state: string, more: Record<string, unknown> = {}) => act(async () => {
        if (state !== "waiting" && state !== "none" && box.claude === "off") box.claude = "on"; // 來拿了就是連上了
        Object.assign(box, { state, more, rev: box.rev + 1 });
        for (const w of [...box.wake]) w();
        await new Promise((r) => setTimeout(r, 20));
      });
      /** Claude 交回來 */
      const hand = (text: string) => set("handed", { text });
      const lastPut = () => box.puts.at(-1)!;
      const said = () => [...container.querySelectorAll<HTMLInputElement>("input")].map((x) => x.value).join("\n");
      const numberOf = (has: string) => /^\d+/.exec(lastPut().prompt.split("\n").find((l) => /^\d+ /.test(l) && l.includes(has))!)![0];
      let opened: string[] = [];
      let made = 0;
      beforeEach(() => {
        Object.assign(box, { claude: "off", rev: 1, state: "none", more: {}, puts: [], said: [], drops: 0, down: false, heard: true });
        opened = [];
        // 每次都是另一份：前面的測試複製過同一份，會接著等人貼上
        panel.job = { ...JOB, made: JOB.made + ++made };
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
          opened.push(decodeURIComponent(this.href));
        });
        ear.times = 0;
        const now = globalThis.fetch;
        globalThis.fetch = (async (url: string, init?: RequestInit) => {
          const u = new URL(String(url));
          const what = u.pathname.split("/").pop();
          if (what !== "task" && what !== "said") return now(url, init);
          if (box.down) throw new TypeError("Failed to fetch");
          const view = () => new Response(JSON.stringify({ v: 1, task: `s${box.puts.length}ab`, claude: box.claude, state: box.state, rev: box.rev, ...box.more }));
          if (init?.method === "POST") {
            const b = JSON.parse(String(init.body)) as Put & Said & { drop?: boolean };
            if (what === "said") {
              const heard = box.heard;
              box.said.push({ ok: b.ok, ...(b.more ? { more: true } : {}), ...(b.stop ? { stop: true } : {}), text: b.text });
              Object.assign(box, { state: b.ok || b.stop ? "taken" : b.more ? "writing" : "reading", more: {}, rev: box.rev + 1 });
              for (const w of [...box.wake]) w();
              return new Response(JSON.stringify({ ok: true, heard }));
            } else if (b.drop) Object.assign(box, { drops: box.drops + 1, state: "none", more: {}, rev: box.rev + 1 });
            else {
              box.puts.push({ id: b.id, what: b.what, prompt: b.prompt, ...(b.task ? { task: b.task } : {}) });
              Object.assign(box, { state: "waiting", more: {}, rev: box.rev + 1 });
            }
            return view();
          }
          if (!u.searchParams.has("id")) return new Response(JSON.stringify({ v: 1, claude: box.claude, state: "none", rev: 0 }));
          if (Number(u.searchParams.get("have")) >= box.rev && box.state !== "none")
            await new Promise<void>((r, no) => {
              const go = () => (box.wake.delete(go), r());
              box.wake.add(go);
              init?.signal?.addEventListener("abort", () => (box.wake.delete(go), no(new DOMException("停", "AbortError"))));
            });
          return view();
        }) as typeof fetch;
      });
      const heardOne = async () => {
        await open();
        await wait(() => text().includes("在 Claude 按一次送出就好"));
        await wait(() => button(/^請 Claude 改$/).length === 1);
      };
      const asked = async () => {
        await heardOne();
        await press(button(/^請 Claude 改$/)[0]);
        await wait(() => text().includes("按送出就好。寫完會自己回到這裡"));
      };

      /** 先自己改過字，再請 Claude 改 */
      const askedAfterEdit = async () => {
        await open();
        await byMyself();
        await type(line(1), "我自己改的");
        await act(async () => line(1).blur());
        await press(button(/^請 Claude 改一遍$/)[0]);
        await wait(() => button(/^請 Claude 改$/).length === 1);
        await press(button(/^請 Claude 改$/)[0]);
        await wait(() => text().includes("按送出就好。寫完會自己回到這裡"));
      };

      it("按一下就好：題目給了面板、Claude 打開字也填好；看得到它寫到哪；寫完自己換好", async () => {
        await asked();
        expect(opened).toHaveLength(1);
        expect(opened[0]).toMatch(/^claude:\/\/claude\.ai\/new\?q=用 Premiere 連接器的 get_subtitle_task .*（改字幕，task：s1ab）/);
        expect(lastPut().what).toBe("改字幕");
        expect(lastPut().prompt).toContain("什麼都好吃");
        expect(lastPut().prompt).toContain("用 send_subtitle_answer 交");
        expect(button(/貼上 Claude/)).toHaveLength(0);
        box.claude = "on";
        await set("reading", { part: 2, parts: 3 });
        expect(text()).toContain("Claude 在看字幕（第 2／3 份）");
        await set("writing", { line: 1 });
        expect(text()).toContain("Claude 在寫，寫到第 1 句");
        const n = numberOf("什麼都好吃");
        await hand(`${n}?|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
        await allLines();
        expect(said()).toContain("什麼都很好吃");
        expect(box.said).toEqual([{ ok: true, text: "收到 1 行，其中 1 行沒把握。" }]);
        expect(board).toContain("get_subtitle_task"); // 沒打開的話自己貼的那一句，不是整份題目
      }, 20000);

      it("沒寫完叫它接著寫、看不懂叫它重寫：字都沒有動，寫對了才收", async () => {
        await asked();
        const n = numberOf("什麼都好吃");
        await hand(`${n}|什麼都很好吃`);
        expect(box.said.at(-1)).toMatchObject({ ok: false, more: true });
        expect(box.said.at(-1)!.text).toContain(`收到第 ${n} 句，還沒看到最後一行的「完」`);
        await set("reading");
        await hand("1. 今天我們去夜市\n完");
        expect(box.said.at(-1)).toEqual({ ok: false, text: "一行要是「編號|字」，前後不要寫別的。" });
        expect(container.querySelector(".making")).not.toBeNull(); // 還沒收
        await set("reading");
        expect(text()).toContain("已經請它重寫");
        await hand(`${n}|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
        expect(box.said.at(-1)).toEqual({ ok: true, text: "收到 1 行。" });
      }, 20000);

      it("自己改過字才請它改：不會自己換掉，按「收下」才換；按「不要」就留著自己的", async () => {
        for (const yes of [false, true]) {
          await askedAfterEdit();
          const n = numberOf("什麼都好吃");
          await hand(`${n}|什麼都很好吃\n完`);
          expect(text()).toContain("Claude 寫好了。收下會整份換掉，你自己改過的字也會換掉。要收下嗎？");
          expect(box.said).toEqual([]);
          const ask = vi.spyOn(window, "confirm");
          await press(button(yes ? /^收下$/ : /^不要$/)[0]);
          if (yes) {
            await wait(() => text().includes("Claude 改好了"));
            await allLines();
            expect(line(1).value).not.toBe("我自己改的");
          } else {
            expect(button(/^請 Claude 改$/)).toHaveLength(1);
            await byMyself();
            expect(line(1).value).toBe("我自己改的");
          }
          expect(ask, "按過收下了，不要再跳一次").not.toHaveBeenCalled();
          expect(box.said.map((x) => x.ok)).toEqual([true]);
          await pause(700);
          act(() => root.unmount());
          keepFile(null);
          clearWork();
          await workSaved();
          sessionStorage.clear();
          localStorage.removeItem("atsub.premiere.did"); // 第二圈當成第一次打開；不清的話它記得「我自己改」
          root = createRoot(container);
          Object.assign(box, { state: "none", more: {}, said: [] });
        }
      }, 30000);

      it("重新整理接著等；面板重開過不記得了，自己再放一次；面板關著就說，打開自己接上", async () => {
        await asked();
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        await open("#/transcribe/2");
        await wait(() => text().includes("寫完會自己回到這裡"));
        expect(box.puts).toHaveLength(1);
        expect(opened, "不會自己又打開一次 Claude").toHaveLength(1);
        await set("none");
        await wait(() => box.puts.length === 2);
        expect(box.puts[1]).toEqual({ ...box.puts[0], task: "s1ab" }); // 還沒交過的用原本的代號：打開的那個 Claude 照樣交得出來
        await wait(() => box.state === "waiting");
        await pause(3200);
        const n = numberOf("什麼都好吃");
        await hand(`${n}|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
        expect(ear.times).toBe(1);
      }, 30000);

      it("改成自己複製貼上：面板那份收掉，照舊的兩步走；連不上、舊的連接器也有這條路", async () => {
        await asked();
        box.claude = "none";
        await set("waiting");
        expect(text()).toContain("Claude 裡的 Premiere 連接器是舊版");
        await press(button(/^改成自己複製貼上$/)[0]);
        expect(box.drops).toBe(1);
        // 等到一半才說要自己貼：馬上複製好，下一步就是貼上
        await wait(() => button(/貼上 Claude 的回答/).length === 1);
        expect(board).toContain("直接在對話裡回答");
        const code = /代碼 \w+/.exec(board)![0];
        board = `${code}\n完`;
        await press(button(/貼上 Claude 的回答/)[0]);
        await wait(() => text().includes("Claude 改好了"));
      }, 20000);

      it("等的時候字幕重新做過：舊的那份收掉，叫 Claude 不用做了，可以重新請", async () => {
        await asked();
        await act(async () => forgetAsked(lastPut().id));
        await wait(() => box.drops === 1);
        expect(box.said).toEqual([]);
        await wait(() => button(/^請 Claude 改$/).length === 1);
      }, 20000);

      it("按下去的時候面板剛好關了：說清楚，換成複製貼上，不會卡住", async () => {
        await heardOne();
        box.down = true;
        await press(button(/^請 Claude 改$/)[0]);
        await wait(() => text().includes("先用複製貼上的"));
        expect(button(/^複製，打開 Claude$/)).toHaveLength(1);
        expect(opened).toEqual([]);
      }, 20000);

      it("等的時候去別頁、別的地方把名字加進名詞表：回來照樣收得下，不會一直叫 Claude 重寫", async () => {
        await asked();
        const n = numberOf("什麼都好吃");
        await pause(700);
        await act(async () => void (window.location.hash = "#/history"));
        await pause(50);
        saveGlossary("ccy-long", mergeEntries(loadGlossary("ccy-long"), [{ group: "people", zh: "小胖", ms: "", misheard: [] }], "merge").glossary);
        await act(async () => void (window.location.hash = "#/transcribe/2"));
        await wait(() => text().includes("寫完會自己回到這裡"));
        await hand(`${n}|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
        expect(box.said.at(-1)).toMatchObject({ ok: true });
      }, 20000);

      it("交了兩次格式都不對：停下來跟人說，不會一直花他的額度", async () => {
        await asked();
        for (let i = 0; i < 3; i++) await hand(`第 ${i} 次亂寫\n完`);
        expect(box.said.map((x) => !!x.stop)).toEqual([false, false, true]);
        expect(text()).toContain("Claude 改了兩次，格式還是不對。");
        await press(button(/^再請一次$/)[0]);
        await wait(() => text().includes("寫完會自己回到這裡"));
        expect(box.puts).toHaveLength(2);
      }, 20000);

      it("隔了很久才退回，Claude 已經收工：說要再請一次，不會一直等它重寫", async () => {
        await asked();
        box.heard = false;
        await hand("亂寫\n完");
        await wait(() => text().includes("Claude 這次的回答用不了，它已經收工了。"));
        expect(button(/^再請一次$/)).toHaveLength(1);
        await press(button(/^不用了$/)[0]);
        expect(button(/^請 Claude 改$/)).toHaveLength(1);
      }, 20000);

      it("寫好了還沒收，Premiere 重開：寫好的還在，按收下就收得進去", async () => {
        await askedAfterEdit();
        const n = numberOf("什麼都好吃");
        await hand(`${n}|什麼都很好吃\n完`);
        await wait(() => button(/^收下$/).length === 1);
        await set("none");
        await pause(100);
        expect(button(/^收下$/)).toHaveLength(1);
        expect(box.puts).toHaveLength(1);
        await press(button(/^收下$/)[0]);
        await wait(() => text().includes("Claude 改好了"));
      }, 20000);

      it("交到一半 Premiere 重開：前面交的不見了，不能用同一個代號", async () => {
        await asked();
        await set("writing", { line: 1 });
        await set("none");
        await wait(() => box.puts.length === 2);
        expect(box.puts[1].task).toBeUndefined();
      }, 20000);

      it("按錯了：「不要了」就收掉，別的按鈕馬上可以按", async () => {
        await heardOne();
        await byMyself();
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("寫完會自己回到這裡"));
        const fix = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "請 Claude 改一遍")!;
        expect(fix().disabled).toBe(true);
        await press(button(/^不要了$/)[0]);
        expect(box.drops).toBe(1);
        await wait(() => !fix().disabled);
        expect(button(/^請 Claude 做雙語$/)).toHaveLength(1);
      }, 20000);

      it("在寫馬來文就放回去：不說可以關掉、關了會提醒；換到別步看得到它還在寫，也有地方可以說不要", async () => {
        await heardOne();
        await byMyself();
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("寫完會自己回到這裡"));
        await press(button(/^放回 Premiere/).at(-1)!);
        await wait(() => text().includes("已經放上時間軸"));
        expect(text()).toContain("Claude 還在做「請 Claude 做雙語」，好之前先不要關掉這一頁。");
        expect(text()).not.toContain("這一頁可以關掉了");
        await pause(1100); // 剛打開 Claude 的那一秒不提醒：打開別的程式也會觸發
        const bye = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(bye);
        expect(bye.defaultPrevented).toBe(true);
        expect(text()).toContain("「請 Claude 做雙語」還在寫");
        await press([...container.querySelectorAll<HTMLButtonElement>(".ask-note button")][0]);
        expect(text()).not.toContain("「請 Claude 做雙語」還在寫");
        expect(box.drops).toBe(1);
      }, 20000);

      it("不等了、我自己改：叫 Claude 不用做了，之後交來的不收", async () => {
        await asked();
        const n = numberOf("什麼都好吃");
        await byMyself();
        expect(box.drops).toBe(1);
        await hand(`${n}|什麼都很好吃\n完`);
        await pause(100);
        expect(said()).not.toContain("什麼都很好吃");
        expect(button(/^請 Claude 改一遍$/)).toHaveLength(1);
      }, 20000);

      it("一次只請一件：改字幕的時候看不到馬來文那顆；好了才可以，看完那一頁也有", async () => {
        await asked();
        const malay = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "請 Claude 做雙語");
        expect(malay()).toBeUndefined();
        await hand(`${numberOf("什麼都好吃")}|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
        await allLines();
        expect(malay()!.disabled).toBe(false);
        await press(malay()!);
        await wait(() => lastPut().what === "做雙語");
        await hand("1|Hari ini\n2|Sedap\n完");
        await wait(() => /寫好 \d 句雙語/.test(text()));
      }, 20000);

      it("從面板再打開一頁：說 Claude 正在別的分頁做，不會當成沒請過", async () => {
        await heardOne();
        await set("writing", { line: 50 });
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        await open("#/transcribe/2");
        await wait(() => text().includes("是在另一個分頁請的"));
        expect(button(/^重新請 Claude 改$/)).toHaveLength(1);
      }, 20000);

      it("Claude 做到一半關掉了：說停下來了、怎麼接著做，也可以重新請", async () => {
        await asked();
        await set("writing", { line: 1 });
        box.claude = "off";
        await act(async () => {
          box.rev++;
          for (const w of [...box.wake]) w();
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(text()).toContain("Claude 停下來了");
        await press(button(/^停住了？重新請一次$/)[0]);
        await wait(() => box.puts.length === 2);
        expect(opened).toHaveLength(2);
      }, 20000);

      it("公司的額度接得到就先用它；用完了改用自己的 Claude，還是不用複製貼上", async () => {
        // 接不接得到會記在這一把密碼上：用另一把，不影響別的測試
        panel.token = "c3".repeat(24);
        panel.claude = async () => ({ ok: false, text: "公司這個月的 Claude 額度用完了。" });
        await open(`#/premiere?p=51234&k=${panel.token}`);
        await wait(() => text().includes("額度用完了"));
        expect(opened, "用公司的不用打開 Claude").toEqual([]);
        await press(button(/^用我自己的 Claude 改$/)[0]);
        await wait(() => text().includes("按送出就好。寫完會自己回到這裡"));
        expect(opened).toHaveLength(1);
        await hand(`${numberOf("什麼都好吃")}|什麼都很好吃\n完`);
        await wait(() => text().includes("Claude 改好了"));
      }, 20000);

      it("公司額度用完改用自己的，Claude 沒做成：看得到為什麼，不會變回原本那顆按鈕", async () => {
        panel.token = "d4".repeat(24);
        panel.claude = async () => ({ ok: false, text: "公司這個月的 Claude 額度用完了。" });
        await open(`#/premiere?p=51234&k=${panel.token}`);
        await wait(() => button(/^用我自己的 Claude 改$/).length === 1);
        await press(button(/^用我自己的 Claude 改$/)[0]);
        await wait(() => text().includes("寫完會自己回到這裡"));
        for (let i = 0; i < 3; i++) await hand(`第 ${i} 次亂寫\n完`);
        await wait(() => text().includes("Claude 改了兩次，格式還是不對。"));
        expect(button(/^再請一次$/)).toHaveLength(1);
      }, 20000);

      it("沒裝連接器、舊的面板：跟以前一樣", async () => {
        box.claude = "none";
        await open();
        await wait(() => button(/^複製，打開 Claude$/).length === 1);
        expect(text()).not.toContain("改成自己複製貼上");
      }, 20000);
    });

    describe("想更準：花一點錢請 ElevenLabs 聽", () => {
      let paid: { headers: Record<string, string>; form: FormData }[] = [];
      let reply: () => Response;
      beforeEach(() => {
        paid = [];
        reply = () => new Response(JSON.stringify({ text: "今天我們去夜市吃飯什麼都好吃", words: [...say("今天我們去夜市吃飯", 0), ...say("什麼都好吃", 5)].map((w) => ({ ...w, type: "word", speaker_id: "speaker_0" })) }));
        const local = globalThis.fetch;
        globalThis.fetch = (async (url: string, init?: RequestInit) => {
          if (String(url) !== "https://api.elevenlabs.io/v1/speech-to-text") return local(url, init);
          paid.push({ headers: init!.headers as Record<string, string>, form: init!.body as FormData });
          return reply();
        }) as typeof fetch;
        panel.job = { ...JOB, names: "Zaza", words: [...say("今天我們去爺市吃飯", 0), ...say("什麼都好吃", 5)] };
        // jsdom 讀不到聲音多長：當成十分鐘
        vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(600);
        const create = document.createElement.bind(document);
        vi.spyOn(document, "createElement").mockImplementation(((tag: string, o?: ElementCreationOptions) => {
          const el = create(tag, o);
          if (tag === "audio") setTimeout(() => (el as HTMLAudioElement).onloadedmetadata?.(new Event("loadedmetadata")), 0);
          return el;
        }) as typeof document.createElement);
      });
      afterEach(() => clearKeys());

      it("沒有 key：不能花錢，按了是去存 key；免費的照樣可以開始", async () => {
        await openWays();
        await wait(() => button(/^請 Claude 改一遍$/).length === 1);
        expect(button(/^花約 US\$0\.04$/)).toHaveLength(0);
        expect(button(/^先存/).map((b) => b.textContent)).toEqual(["先存 ElevenLabs key", "先存 ElevenLabs、OpenAI key"]);
        await press(button(/^先存/)[0]);
        // 先打開「用自己的 AI key」，才有地方填
        await act(async () => document.querySelector<HTMLInputElement>('[role="dialog"] [role="switch"]')!.click());
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ElevenLabs");
        expect(paid).toHaveLength(0);
      });

      it("按之前看得到價錢；聽一次就好，準的當 A、這台 Mac 聽的當 B；名字有送；紀錄寫是誰聽的；重新整理不會再付一次", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await openWays();
        await wait(() => button(/^花約 US\$0\.04$/).length === 1);
        expect(text()).toContain("聲音會傳給 ElevenLabs");
        expect(paid).toHaveLength(0); // 沒按就不會送出去
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
        expect(paid).toHaveLength(1);
        expect(paid[0].headers["xi-api-key"]).toBe("sk_test_1234567890");
        expect(JSON.stringify([...paid[0].form.entries()].filter(([, v]) => typeof v === "string"))).toContain("Zaza");
        expect(button(/^花約 US\$0\.04$/)).toHaveLength(0); // 不會再叫人付第二次
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        const rows = board.split("\n").filter((l) => /^\d+ /.test(l));
        expect(rows.find((l) => l.includes("夜市"))).toMatch(/A.*夜市.* ┃ B.*爺市/);
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        await open("#/transcribe/2");
        await wait(() => button(/打開 Claude/).length > 0);
        expect(paid).toHaveLength(1);
        expect(button(/^花約 US\$0\.04$/)).toHaveLength(0);

        board = `${/代碼 \w+/.exec(board)![0]}\n完`;
        await press(button(/貼上 Claude 的回答/)[0]);
        await wait(() => text().includes("Claude 改好了"));
        await allLines();
        expect(line(1).value).toBe("今天我們去夜市吃飯");
        await press(button(/^放回 Premiere/).at(-1)!);
        await wait(() => panel.posts.length === 1);
        await pause(900);
        await workSaved();
        expect((await listHistory())[0].service).toBe("ElevenLabs ＋ 訂閱的 Claude");
      });

      describe("在面板選的就是「ElevenLabs 聽、Claude 改」", () => {
        const from = async (k: string) => {
          panel.job = { ...(panel.job as object), way: "eleven" };
          panel.token = k;
          await open(`#/premiere?p=51234&k=${k}`);
        };

        it("一打開就請 ElevenLabs 聽，聽完接著請 Claude 改；免費的不會同時跑，重新整理不會再付", async () => {
          setKey("elevenlabs", "sk_test_1234567890");
          let asks = 0;
          panel.claude = () => (asks++, new Promise(() => {}));
          await from("a7".repeat(24));
          await wait(() => asks === 1);
          expect([paid.length, ear.times]).toEqual([1, 0]);
          expect(loadSession()).toMatchObject({ tried: "eleven" });
          expect(loadSession()?.way).toBeUndefined();
          await pause(700);
          act(() => root.unmount());
          keepFile(null);
          root = createRoot(container);
          await open("#/transcribe/2");
          await wait(() => asks === 2 || text().includes("Claude 正在寫"));
          expect(paid).toHaveLength(1);
          expect(text()).not.toContain("停掉了，或沒有做完");
        }, 20000);

        it("沒有 key：先停下來請人存，不會悄悄改走免費的；存好自己開始", async () => {
          panel.claude = () => new Promise(() => {});
          await from("a8".repeat(24));
          await wait(() => button(/^先存 ElevenLabs key$/).length > 0);
          expect(button(/^改用免費的$/)).toHaveLength(1);
          await pause(300);
          expect([paid.length, ear.times]).toEqual([0, 0]);
          await act(async () => setKey("elevenlabs", "sk_test_1234567890"));
          await wait(() => paid.length === 1);
        }, 20000);

        it("沒聽成：停下來讓人選，不會自己又送一次、也不會改走免費的；按了才接著做", async () => {
          setKey("elevenlabs", "sk_test_1234567890");
          const good = reply;
          reply = () => new Response(JSON.stringify({ detail: { status: "quota_exceeded", message: "quota" } }), { status: 401 });
          let asks = 0;
          panel.claude = () => (asks++, new Promise(() => {}));
          await from("a9".repeat(24));
          await wait(() => button(/^接著做（約 US\$0\.04）$/).length === 1, 20000);
          const sent = paid.length;
          await pause(300);
          expect([paid.length, ear.times, asks]).toEqual([sent, 0, 0]);
          reply = good;
          await press(button(/^接著做（/)[0]);
          await wait(() => asks === 1);
          expect([paid.length, ear.times]).toEqual([sent + 1, 0]);
        }, 40000);
      });

      it("講什麼語言照這個風格平常的設定送：CCY 是華馬混講，面板只說得出「中文」", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await openWays();
        await wait(() => button(/^花約 US\$0\.04$/).length === 1);
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => paid.length === 1);
        expect(paid[0].form.get("language_code")).toBe("zh");
        expect(JSON.stringify([...paid[0].form.entries()])).toMatch(/secondary_language_codes.*ms/);
        await wait(() => text().includes("ElevenLabs 聽好了"));
      });

      describe("還在聽的時候", () => {
        let finish!: () => void;
        beforeEach(() => {
          setKey("elevenlabs", "sk_test_1234567890");
          const now = globalThis.fetch;
          globalThis.fetch = (async (url: string, init?: RequestInit) => {
            const r = await now(url, init);
            if (String(url).includes("elevenlabs"))
              await new Promise<void>((ok, no) => {
                finish = ok;
                init?.signal?.addEventListener("abort", () => no(new DOMException("停了", "AbortError")));
              });
            return r;
          }) as typeof fetch;
        });
        const listening = async () => {
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(button(/^花約 US\$0\.04$/)[0]);
          await wait(() => text().includes("ElevenLabs 再聽一遍") && paid.length === 1);
        };
        const guarded = () => {
          const e = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(e);
          return e.defaultPrevented;
        };

        it("聽的時候畫面只有這一件事：不能先把草稿放回去、關掉會提醒、沒有第二顆付錢的按鈕", async () => {
          await listening();
          expect(button(/^放回 Premiere/)).toHaveLength(0);
          expect(guarded()).toBe(true);
          expect(button(/^花/)).toHaveLength(0);
          finish();
          await wait(() => text().includes("ElevenLabs 聽好了"));
          expect(paid).toHaveLength(1);
          await pause(900);
          await workSaved();
          expect(loadWork()?.second?.by).toEqual({ provider: "elevenlabs", model: "scribe_v3" });
        });

        it("切到別頁再回來：聽好的照樣收下，不用再付", async () => {
          await listening();
          await act(async () => void (window.location.hash = "#/history"));
          await pause(50);
          finish();
          await pause(900);
          await act(async () => void (window.location.hash = "#/transcribe/2"));
          await wait(() => text().includes("ElevenLabs 聽好了"));
          expect(button(/^花約 US\$0\.04$/)).toHaveLength(0);
          expect(paid).toHaveLength(1);
        });

        it("按停止：說清楚可能還是會算錢，按鈕回來", async () => {
          await listening();
          await press(button(/停止/)[0]);
          await wait(() => text().includes("ElevenLabs 可能還是會算錢"));
          expect(button(/^花約 US\$0\.04$/)).toHaveLength(1);
        });
      });

      it("免費的聽過、複製過才付費：要重新複製，不會叫人貼舊的回答", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await open();
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        const old = board;
        const box = () => container.querySelector(".free-fix")!.textContent!;
        expect(box()).toContain("指令已經複製好");
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => text().includes("ElevenLabs 聽好了"));
        expect(box()).not.toContain("指令已經複製好");
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board).not.toBe(old);
        expect(board).toMatch(/A.*夜市.* ┃ B.*爺市/);
      });

      it("付過費、先把草稿放回去：紀錄裡留著那一份，之後再打開不用再付", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await openWays();
        await wait(() => button(/^花約 US\$0\.04$/).length === 1);
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => text().includes("ElevenLabs 聽好了"));
        await byMyself(); // 不等 Claude，先把草稿放回去
        await press(button(/^放回 Premiere/).at(-1)!);
        await wait(() => text().includes("已經放上時間軸"));
        await pause(900);
        await workSaved();
        const kept = (await listHistory())[0].data;
        expect(kept?.kind === "transcribe" && kept.second?.by?.provider).toBe("elevenlabs");
      });

      it("key 不能用：說得出原因，字沒有動，免費的還是可以走", async () => {
        setKey("elevenlabs", "sk_bad_1234567890");
        reply = () => new Response(JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }), { status: 401 });
        await openWays();
        await wait(() => button(/^花約 US\$0\.04$/).length === 1);
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => !!container.querySelector(".free-fix [role='alert'], .free-fix .alert"));
        expect(button(/^花約 US\$0\.04$/)).toHaveLength(1);
        await byMyself();
        expect(line(1).value).toBe("今天我們去夜市吃飯");
        expect(button(/^請 Claude 改一遍$/)).toHaveLength(1);
      });

      it("不用複製貼上的：免費聽過、改花錢請 ElevenLabs 聽，問 Claude 的是新聽的那一份，不是舊的", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        const got: string[] = [];
        let finish = () => {};
        panel.claude = (p) => (got.push(p), new Promise((r) => (finish = () => r({ ok: true, text: `${/代碼 \w+/.exec(p)?.[0] ?? ""}\n1|今天我們去夜市吃宵夜\n完` }))));
        panel.token = "c".repeat(48);
        panel.job = { ...JOB, made: JOB.made + 99_000 };
        await open(`#/premiere?p=51234&k=${panel.token}`);
        await wait(() => got.length === 1);
        const old = finish;
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => got.length === 2);
        expect(got[1]).not.toBe(got[0]);
        await act(async () => old()); // 舊的那一份晚到：不理它
        await pause(50);
        expect(text()).toContain("Claude 正在寫");
        await act(async () => finish());
        await wait(() => text().includes("Claude 改好了"));
        expect([got.length, paid.length]).toEqual([2, 1]);
      });

      it("不用複製貼上的：正在請 ElevenLabs 聽就按停止，回到免費的那一條，自己接著做", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        let asked = 0;
        panel.claude = async () => (asked++, { ok: false, text: "這次不行" });
        panel.token = "d".repeat(48);
        panel.job = { ...JOB, made: JOB.made + 98_000 };
        await open(`#/premiere?p=51234&k=${panel.token}`);
        await wait(() => text().includes("這次不行"));
        const now = globalThis.fetch;
        let listening = false;
        globalThis.fetch = (async (url: string, init?: RequestInit) => {
          const r = await now(url, init);
          if (String(url).includes("elevenlabs"))
            await new Promise((_, no) => {
              listening = true;
              init?.signal?.addEventListener("abort", () => no(new DOMException("停了", "AbortError")));
            });
          return r;
        }) as typeof fetch;
        await press(button(/^花約 US\$0\.04$/)[0]);
        await wait(() => listening);
        expect(text()).not.toContain("沒有做成"); // 換了做法，前一個做法的失敗不用再說
        await press(button(/停止/)[0]);
        await wait(() => asked === 2);
      });

      it("三個做法都寫清楚：花多少、每分鐘剩幾處錯、聲音傳給誰", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        setKey("openai", "sk-proj-test-1234567890");
        await openWays();
        await wait(() => button(/^花約 US\$0\.04$/).length === 1);
        const rows = [...container.querySelectorAll(".ways li")].map((x) => x.textContent!);
        expect(rows).toHaveLength(2); // 免費的是預設，不用選；付費的收在「想更準？」
        expect(text()).toContain("免費的每分鐘剩約 3 處錯");
        expect(rows[0]).toMatch(/ElevenLabs 聽，約 US\$0\.04.*每分鐘剩約 1\.7 處錯.*聲音會傳給 ElevenLabs/);
        expect(rows[1]).toMatch(/全付費，約 US\$0\.\d\d.*每分鐘剩約 0\.8 處錯.*不用複製貼上.*聲音會傳給這兩家/);
        expect(text()).toContain("用之前都要整份看過一遍");
      });

      describe("全付費", () => {
        let last: { input?: unknown }, gpt: number, write: () => Response | null | Promise<Response>;
        beforeEach(() => {
          gpt = 0;
          write = () => null;
          setKey("elevenlabs", "sk_test_1234567890");
          setKey("openai", "sk-proj-test-1234567890");
          const now = globalThis.fetch;
          const ok = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
          const openai = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input instanceof Request ? input.url : input);
            if (url.endsWith("/v1/responses")) {
              gpt++;
              last = JSON.parse(String(init!.body));
              return (await write()) ?? ok(composeReply(JSON.parse(String(init!.body)), (n, heard) => (n === 2 ? "?什麼都很好吃" : heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0])));
            }
            if (url.includes("api.openai.com")) return ok({ text: "今天我們去夜市吃飯", usage: { type: "duration", seconds: 6 } });
            return now(input as string, init);
          }) as typeof fetch;
          globalThis.fetch = openai;
          setClientOverridesForTests({ fetch: openai });
        });
        afterEach(() => setClientOverridesForTests({}));
        const fullButton = () => button(/^花/).slice(-1);

        it("按一次就好：寫好整份換掉、沒把握的標起來、放回去的是付費版、紀錄寫是誰做的", async () => {
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          expect([paid.length, gpt]).toEqual([0, 0]); // 沒按不會送
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect([paid.length, gpt]).toEqual([1, 1]);
          expect(JSON.stringify([...paid[0].form.entries()])).toMatch(/secondary_language_codes.*ms/);
          expect(container.querySelector(".ways")).toBeNull(); // 做好了就不再叫人花錢
          await allLines();
          expect([line(1).value, line(2).value]).toEqual(["今天我們去夜市吃飯", "什麼都很好吃"]);
          await press(button(/^放回 Premiere/).at(-1)!);
          await wait(() => panel.posts.length === 1);
          expect(panel.posts[0].srt).toContain("什麼都很好吃");
          await pause(900);
          await workSaved();
          expect((await listHistory())[0].service).toBe("ElevenLabs ＋ 付費 AI 邊聽邊寫");
        });

        it("面板帶來的剪輯腳本，付費的也看得到；按之前就說會傳給 OpenAI", async () => {
          panel.job = { ...JOB, notes: { title: "夜市 剪輯腳本", text: "F 夜市的蚵仔煎" } };
          await openWays();
          await wait(() => fullButton().length === 1);
          expect(text()).toContain("文字稿會傳給 OpenAI");
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(JSON.stringify(last)).toContain("<notes>\\nF 夜市的蚵仔煎");
        });

        it("在面板按的是付費的：一打開就開始，不用再按一次；重新整理不會又花一次；免費的不會同時跑", async () => {
          panel.job = { ...JOB, way: "paid" };
          await open();
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect([paid.length, gpt, ear.times]).toEqual([1, 1, 0]);
          expect(loadSession()?.way).toBeUndefined();
        });

        /** 面板的按鈕每次都開新的分頁：分頁裡記的都沒有，瀏覽器裡存的還在 */
        const newTab = async (k: string) => {
          await workSaved();
          await act(async () => root.unmount());
          root = createRoot(container);
          sessionStorage.clear();
          keepFile(null);
          await open(`#/premiere?p=51234&k=${k}`);
        };
        it("付費的沒做成，從面板再打開一頁：停下來讓人選，不會自己又付一次，也不會悄悄改走免費的", async () => {
          write = () => new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 });
          panel.job = { ...JOB, way: "paid" };
          panel.says = [];
          const k = (panel.token = "c1".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          expect(paid).toHaveLength(1);
          const tries = gpt;
          await newTab(k);
          await wait(() => button(/^改用免費的$/).length === 1);
          await pause(300);
          expect([paid.length, gpt, ear.times]).toEqual([1, tries, 0]);
          expect(panel.says!.at(-1)).toMatchObject({ stage: "stuck", note: "付費的沒有做完，回網頁選要接著做，還是改用免費的" });
          write = () => null;
          await press(button(/^接著做（/)[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid).toHaveLength(1); // 聽過的不再付
        }, 40000);

        const quota = () => new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 });

        it("付費的停住之後改用聽好的那一份：馬上接著請 Claude，不會一直寫「停掉了」；再打開也不會又停住", async () => {
          write = quota;
          panel.job = { ...JOB, way: "paid" };
          let asks = 0;
          panel.claude = () => (asks++, new Promise(() => {}));
          const k = (panel.token = "f1".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          await newTab(k);
          await wait(() => button(/^用聽好的那份$/).length === 1);
          await press(button(/^用聽好的那份$/)[0]);
          await wait(() => asks === 1);
          expect(paid).toHaveLength(1);
          expect(text()).not.toContain("停掉了，或沒有做完");
          await pause(700);
          await newTab(k);
          await wait(() => asks === 2 || text().includes("Claude 正在寫"));
          expect(text()).not.toContain("停掉了，或沒有做完");
        }, 40000);

        it("付費的在同一頁沒做成：最大顆的是接著做付費的，不是悄悄改跑免費的；也可以自己改", async () => {
          write = quota;
          panel.job = { ...JOB, way: "paid" };
          const k = (panel.token = "f2".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          expect(button(/^再試一次$/)).toHaveLength(0);
          expect(button(/^改用免費的$/)).toHaveLength(1);
          expect(button(/^我自己改$/)).toHaveLength(1);
          write = () => null;
          await press(button(/^接著做（/)[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect([paid.length, ear.times]).toEqual([1, 0]);
        }, 40000);

        it("面板選付費、沒有 key，說過「我自己改」：之後存了 key 再按「請 Claude 改一遍」，走免費的，不會自己開始付費", async () => {
          clearKeys();
          panel.job = { ...JOB, way: "paid" };
          let asks = 0;
          panel.claude = () => (asks++, new Promise(() => {}));
          ear.heard = say("今天我們去夜市", 0);
          const k = (panel.token = "f5".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => button(/^先存 ElevenLabs、OpenAI key$/).length > 0);
          await press(button(/^(不等了，)?我自己改$/)[0]);
          await act(async () => (setKey("elevenlabs", "sk_test_1234567890"), setKey("openai", "sk-proj-test-1234567890")));
          await wait(() => button(/^請 Claude 改一遍$/).length === 1);
          await press(button(/^請 Claude 改一遍$/)[0]);
          await wait(() => asks === 1);
          expect([paid.length, gpt]).toEqual([0, 0]);
          ear.heard = [];
        }, 20000);

        it("面板選付費、只有 ElevenLabs 的 key：改請 ElevenLabs 聽，付完就接著請 Claude；之後存了 OpenAI key 也不會自己開始付費", async () => {
          clearKeys();
          setKey("elevenlabs", "sk_test_1234567890");
          panel.job = { ...JOB, way: "paid" };
          let asks = 0;
          panel.claude = () => (asks++, new Promise(() => {}));
          const k = (panel.token = "f6".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => button(/^先存 OpenAI key$/).length > 0);
          await press(button(/^花約 US\$0\.04$/)[0]);
          await wait(() => asks === 1);
          await act(async () => setKey("openai", "sk-proj-test-1234567890"));
          await pause(300);
          expect([paid.length, gpt]).toEqual([1, 0]);
        }, 20000);

        it("付費的沒做成、我自己改、又請 Claude 改一遍：畫面和面板說的是正在做，不是停住了", async () => {
          write = quota;
          panel.job = { ...JOB, way: "paid" };
          panel.says = [];
          panel.claude = () => new Promise(() => {});
          ear.heard = say("今天我們去夜市", 0);
          const k = (panel.token = "f7".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          await press(button(/^我自己改$/)[0]);
          await wait(() => button(/^請 Claude 改一遍$/).length === 1);
          await press(button(/^請 Claude 改一遍$/)[0]);
          await wait(() => text().includes("Claude 正在寫"));
          expect(text()).toContain("AI 正在改字幕");
          expect(text()).not.toContain("停住了");
          expect(panel.says!.at(-1)!.stage).toBe("claude");
          ear.heard = [];
        }, 40000);

        it("付費的還在做就離開：說清楚不會停、錢照算；首頁也不會叫人回面板再打開", async () => {
          let go = () => {};
          write = () => new Promise<Response>((ok) => (go = () => ok(quota()))) as unknown as Response;
          panel.job = { ...JOB, way: "paid" };
          const k = (panel.token = "f3".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => gpt === 1, 9000);
          const sure = vi.spyOn(window, "confirm").mockReturnValue(true);
          await press(button(/^離開，回首頁$/)[0]);
          expect(sure.mock.calls[0][0]).toContain("離開不會停，會在背景做完，錢照算");
          await wait(() => text().includes("付費的還在背景做，這一頁先不要關"));
          expect(text()).not.toContain("收好了");
          write = quota;
          await act(async () => go());
          await wait(() => getRunState() !== "running", 20000);
          setRunState("off"); // 沒做成的那一頁還留在背景，不要帶到下一個測試
        }, 40000);

        it("離開之後再打開接著做：這集的人名、影片名稱還在，寫好的不會當成另一種設定重付", async () => {
          write = quota;
          panel.job = { ...JOB, way: "paid", names: "Zaza", topic: "夜市" };
          const k = (panel.token = "f4".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          const before = [loadWork()?.names, loadWork()?.topic];
          await wait(() => getRunState() !== "running", 5000);
          vi.spyOn(window, "confirm").mockReturnValue(true);
          await press(button(/^離開，回首頁$/)[0]);
          await wait(() => loadSession() === null);
          await pause(300);
          await newTab(k);
          await wait(() => button(/^接著做（/).length === 1);
          expect([loadWork()?.names, loadWork()?.topic]).toEqual(before);
          expect(before[0]).toContain("Zaza");
          write = () => null;
          await press(button(/^接著做（/)[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid).toHaveLength(1);
        }, 40000);

        it("說過「我自己改」，從面板再打開一頁：還是自己改，AI 不會又從頭跑；面板知道沒有改過", async () => {
          ear.slow = true;
          panel.says = [];
          const k = (panel.token = "c2".repeat(24));
          await open(`#/premiere?p=51234&k=${k}`);
          await wait(() => button(/^不等了，我自己改$/).length === 1);
          await press(button(/^不等了，我自己改$/)[0]);
          await wait(() => !!container.querySelector("[data-i], .watch-main"));
          ear.slow = false;
          ear.heard = say("今天我們去夜市", 0);
          const times = ear.times;
          await newTab(k);
          await wait(() => panel.says!.at(-1)?.stage === "ready");
          await pause(300);
          expect(container.querySelector(".making")).toBeNull();
          expect(ear.times).toBe(times);
          expect(panel.says!.at(-1)!.raw).toBe(true);
          ear.heard = [];
        });

        it("在面板按了付費的、可是沒有 key：不會偷偷改走免費的；存好就自己開始，也可以改用免費的", async () => {
          clearKeys();
          panel.job = { ...JOB, way: "paid" };
          await open();
          await wait(() => button(/^先存 ElevenLabs、OpenAI key$/).length > 0);
          await pause(100);
          expect([paid.length, gpt, ear.times]).toEqual([0, 0, 0]);
          await act(async () => (setKey("elevenlabs", "sk_test_1234567890"), setKey("openai", "sk-proj-test-1234567890")));
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect([paid.length, gpt, ear.times]).toEqual([1, 1, 0]);
        });

        it("重新斷句之後照面板給的切鏡再貼一次", async () => {
          panel.job = { ...JOB, cuts: [3.2] };
          reply = () => new Response(JSON.stringify({ text: "", words: [...say("今天我們去夜市吃飯，", 0.8), ...say("那邊的東西真的都很好吃。", 3)].map((w) => ({ ...w, type: "word", speaker_id: "speaker_0" })) }));
          write = () => null;
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          await allLines();
          await press(button(/^放回 Premiere/).at(-1)!);
          await wait(() => panel.posts.length === 1);
          expect(panel.posts[0].srt).toContain("--> 00:00:03,200\n");
          expect(panel.posts[0].srt).toContain("00:00:03,200 --> ");
        });

        it("先請 ElevenLabs 聽過，再改用全付費：價錢扣掉那一份，也不會再聽一次", async () => {
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          const first = Number(/0\.\d\d/.exec(fullButton()[0].textContent!)![0]);
          await press(button(/^花約 US\$0\.04$/)[0]);
          await wait(() => text().includes("ElevenLabs 聽好了"));
          expect(Number(/0\.\d\d/.exec(fullButton()[0].textContent!)![0])).toBeCloseTo(first - 0.04, 1);
          expect(text()).toContain("已經付過的不用再付");
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect([paid.length, gpt]).toEqual([1, 1]);
        });

        it("寫的那家出錯：草稿還在、說得出原因；再按一次接著寫，聽寫不會再付一次", async () => {
          write = () => new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 });
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => /沒有寫成，字幕沒有變/.test(text()), 20000);
          expect([line(1).value, line(2).value]).toEqual(["今天我們去夜市吃飯", "什麼都好吃"]);
          expect(paid).toHaveLength(1);
          write = () => null;
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid).toHaveLength(1);
        }, 30000);

        it("前一個做法的舊錯誤不留著：看得到的是這一次的原因；說得出是哪一家、是額度不是 key", async () => {
          const good = reply;
          reply = () => new Response(JSON.stringify({ detail: { status: "quota_exceeded", message: "quota" } }), { status: 401 });
          const errors = () => [...container.querySelectorAll(".free-fix .alert, .free-fix [role='alert']")].map((x) => x.textContent).join(" ");
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(button(/^花約 US\$0\.04$/)[0]);
          await wait(() => /ElevenLabs.*額度/.test(errors()), 9000);
          await press(fullButton()[0]);
          await wait(() => /沒有做成，字幕沒有變：ElevenLabs.*額度/.test(errors()), 9000);
          expect(errors()).not.toContain("key 無效");
          reply = good;
          write = () => new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 });
          await press(fullButton()[0]);
          await wait(() => /沒有寫成，字幕沒有變/.test(errors()), 20000);
          expect(errors()).not.toContain("ElevenLabs");
          let first = true;
          write = () => (first ? ((first = false), new Promise<Response>((ok) => setTimeout(() => ok(new Response("{}", { status: 503 })), 300))) : null);
          await press(fullButton()[0]);
          await wait(() => text().includes("付費的 AI 聽和寫"));
          expect(errors()).toBe("");
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
        }, 40000);

        it("寫的時候看不到清單；整份換新之後從頭看；一句沒把握的都沒有就不叫人去聽", async () => {
          let go = () => {};
          write = () => new Promise((ok) => (go = () => ok(new Response(JSON.stringify(composeReply(last, (_, heard) => heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0])), { headers: { "content-type": "application/json" } }))));
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await pause(700);
          await workSaved();
          const db = (await kvGet<Record<string, unknown>>("work.transcribe"))!;
          act(() => root.unmount());
          keepFile(null);
          await kvSet("work.transcribe", { ...db, seen: 2.5, savedAt: Date.now() + 1 });
          await hydrateWork();
          root = createRoot(container);
          await open("#/transcribe/2");
          await wait(() => button(/^想更準？$/).length === 1);
          await press(button(/^想更準？$/)[0]);
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => gpt === 1, 9000);
          expect(line(1)).toBeNull(); // 寫的時候不給改，改了也會被換掉
          go();
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(text()).toContain("沒有要你看的了");
          await allLines();
          await pause(700);
          await workSaved();
          expect((await kvGet<{ seen?: number }>("work.transcribe"))!.seen ?? 0).toBe(0);
        }, 30000);

        it("自己改過字、整集改過名字：先問，不要就什麼都不送", async () => {
          panel.job = { ...JOB, names: "Zahra", cues: [{ start: 0, end: 1.8, text: "今天 Zara 來了" }, { start: 2, end: 3, text: "Zara 很好笑" }] };
          const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await wait(() => !!container.querySelector(".names-fix input"));
          const name = container.querySelector<HTMLInputElement>(".names-fix input")!;
          await type(name, "Zahra");
          await press(button(/^(全部|勾選的)改成這個$/)[0]);
          expect(line(1).value).toContain("Zahra");
          await press(fullButton()[0]);
          expect(asked).toHaveBeenCalledTimes(1);
          await pause(100);
          expect([paid.length, gpt]).toEqual([0, 0]);
          expect(line(1).value).toContain("Zahra");
          asked.mockRestore();
        });

        /** 長一點的一集：寫的要分好幾批；第幾批開始卡住不回 */
        const long = (stuckFrom = Infinity) => {
          const said = Array.from({ length: 30 }, (_, i) => say(`第${"一二三四五六七八九十"[i % 10]}段講的是別的事，`, i * 20)).flat();
          panel.job = { ...JOB, names: "Zaza", cues: [{ start: 0, end: 600, text: "草稿" }], words: said };
          reply = () => new Response(JSON.stringify({ text: "", words: said.map((w) => ({ ...w, type: "word", speaker_id: "speaker_0" })) }));
          let n = 0;
          const now = globalThis.fetch;
          const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
            if (String(u instanceof Request ? u.url : u).endsWith("/v1/responses") && ++n >= stuckFrom)
              await new Promise<void>((_, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("停了", "AbortError"))));
            return now(u as string, init);
          }) as typeof fetch;
          globalThis.fetch = f;
          setClientOverridesForTests({ fetch: f });
          return { sent: () => n, free: () => (stuckFrom = Infinity) };
        };
        const stopHalf = async (h: ReturnType<typeof long>, at: number) => {
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => h.sent() >= at && gpt >= at - 1, 9000);
          await pause(150);
          await press(button(/停止/)[0]);
          await wait(() => text().includes("已停止，字幕沒有變"));
        };

        it("寫到一半停止再按：聽好的、寫好的都不用再付，按鈕寫剩多少；重新整理之後也一樣", async () => {
          const h = long(3);
          await stopHalf(h, 3);
          expect(text()).toContain("聽好的、寫好的留著了");
          expect(text()).toContain("已經付過的不用再付");
          await wait(() => /最多/.test(fullButton()[0]?.textContent ?? ""));
          expect(button(/^用聽好的那份$/)).toHaveLength(1);
          act(() => root.unmount());
          keepFile(null);
          root = createRoot(container);
          await open("#/transcribe/2");
          await wait(() => button(/^想更準？$/).length === 1);
          await press(button(/^想更準？$/)[0]);
          await wait(() => /最多/.test(fullButton()[0]?.textContent ?? ""));
          h.free();
          const before = h.sent();
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid).toHaveLength(1);
          expect(h.sent() - before).toBe(1); // 三批裡已經寫好兩批，只補一批
        }, 30000);

        it("只寫成一部分：草稿留著、說寫好幾句、再按只補剩下的；再試還是不行才問要不要先收下", async () => {
          const h = long();
          let left = 1;
          write = () => (left-- > 0 ? null : new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 }));
          const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => /沒有寫完，字幕沒有變：寫好 \d+ 句，還有 \d+ 句沒寫成/.test(text()), 20000);
          expect(button(/^用聽好的那份$/)).toHaveLength(1); // 還可以改用訂閱的 Claude
          expect(asked).not.toHaveBeenCalled();
          await press(fullButton()[0]);
          await wait(() => asked.mock.calls.length === 1, 20000);
          expect(String(asked.mock.calls[0][0])).toContain("要先收下寫好的");
          await wait(() => button(/^用聽好的那份$/).length === 1);
          write = () => null;
          const before = h.sent();
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(h.sent() - before).toBe(2); // 三批裡寫好過一批
          expect(paid).toHaveLength(1);
          asked.mockRestore();
        }, 60000);

        it("停了之後改用第 2 個：直接用聽好的那份，不再付；改過名字再按第 3 個，聽寫也不再付", async () => {
          const h = long(1);
          await stopHalf(h, 1);
          await wait(() => button(/^用聽好的那份$/).length === 1);
          await press(button(/^用聽好的那份$/)[0]);
          await wait(() => text().includes("ElevenLabs 聽好了"));
          expect(paid).toHaveLength(1);
          saveGlossary("ccy-long", mergeEntries(loadGlossary("ccy-long"), [{ group: "people", zh: "阿強", ms: "", misheard: [] }], "merge").glossary);
          act(() => root.unmount());
          keepFile(null);
          root = createRoot(container);
          await open("#/transcribe/2");
          await wait(() => fullButton().length === 1);
          h.free();
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid).toHaveLength(1);
        }, 30000);

        it("ElevenLabs 出錯、改付第 2 個成功，再按第 3 個：不會叫它再聽一次", async () => {
          const good = reply;
          reply = () => new Response("{}", { status: 400 });
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => !!container.querySelector(".free-fix [role='alert'], .free-fix .alert"), 9000);
          reply = good;
          const failed = paid.length;
          await press(button(/^花/)[0]);
          await wait(() => text().includes("ElevenLabs 聽好了"));
          await press(fullButton()[0]);
          await wait(() => text().includes("付費 AI 寫好了"), 9000);
          expect(paid.length - failed).toBe(1);
        }, 30000);

        it("另一個分頁已經改過、做好了：不開始、不花錢，說要去哪裡", async () => {
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await pause(700);
          await workSaved();
          const db = (await kvGet<Record<string, unknown>>("work.transcribe"))!;
          await kvSet("work.transcribe", { ...db, savedAt: Date.now() + 5000, cues: [{ start: 0, end: 1, text: "另一頁做好的" }] });
          for (const b of [fullButton()[0], button(/^花/)[0]]) {
            await press(b);
            await wait(() => text().includes("沒有開始、沒有花錢"));
          }
          expect([paid.length, gpt]).toEqual([0, 0]);
        });

        it("沒寫成的時候人在別頁：選單說沒做完、回來看得到原因；平常的準備頁不會叫人選面板給的那個檔", async () => {
          write = () => new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), { status: 429 })), 400));
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => text().includes("付費的 AI 聽和寫"));
          await act(async () => void (window.location.hash = "#/history"));
          await wait(() => getRunState() === "failed", 9000);
          await act(async () => void (window.location.hash = "#/transcribe")); // 按選單回來
          await wait(() => /沒有寫成，字幕沒有變/.test(text()));
          expect(window.location.hash).toBe("#/transcribe/2");
          act(() => root.unmount());
          sessionStorage.clear();
          keepFile(null);
          clearWork();
          await workSaved();
          root = createRoot(container);
          await open("#/transcribe");
          await pause(200);
          expect(text()).not.toContain("上次做到一半");
        }, 30000);

        it("寫到一半：看得到進度、不會有別顆花錢的按鈕、關頁會提醒；按停止字幕沒有變", async () => {
          let go!: () => void;
          const now = globalThis.fetch;
          const slow = (async (u: RequestInfo | URL, init?: RequestInit) => {
            if (String(u instanceof Request ? u.url : u).endsWith("/v1/responses"))
              await new Promise<void>((ok, no) => {
                go = ok;
                init?.signal?.addEventListener("abort", () => no(new DOMException("停了", "AbortError")));
              });
            return now(u as string, init);
          }) as typeof fetch;
          globalThis.fetch = slow;
          setClientOverridesForTests({ fetch: slow });
          await openWays();
          await wait(() => button(/^花約 US\$0\.04$/).length === 1);
          await press(fullButton()[0]);
          await wait(() => !!go);
          expect(text()).toContain("付費的 AI 聽和寫");
          expect(button(/^花|^請 Claude 改一遍$/)).toHaveLength(0);
          const e = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(e);
          expect(e.defaultPrevented).toBe(true);
          await press(button(/停止/)[0]);
          await wait(() => text().includes("已停止，字幕沒有變"));
          expect(line(1).value).toBe("今天我們去夜市吃飯");
          expect(fullButton()).toHaveLength(1);
        });
      });

      it("Audit 轉的（已經花過錢）、時間軸上本來的字幕：不問要不要再花錢", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        setKey("openai", "sk-proj-test-1234567890");
        panel.job = { ...JOB, from: "audit" };
        await openWays();
        await wait(() => button(/^請 Claude 改一遍$/).length === 1);
        expect(container.querySelector(".free-fix")!.textContent).not.toMatch(/ElevenLabs|全付費|US\$|免費草稿/);
        expect(button(/^花/)).toHaveLength(0);
      });
    });

    it("貼錯了說得出是什麼錯，字沒有動；重新整理不用再聽一次", async () => {
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      await press(button(/貼上 Claude 的回答/)[0]); // 還沒去問，剪貼簿是指令自己
      await wait(() => text().includes("不是它的回答"));
      expect(container.querySelector(".making")).not.toBeNull(); // 還在這一步，沒有收下
      await pause(700);
      act(() => root.unmount());
      keepFile(null);
      root = createRoot(container);
      await open("#/transcribe/2");
      await wait(() => button(/打開 Claude/).length > 0);
      expect(ear.times).toBe(1);
    });

    it("自己改過字才請 Claude 改：收之前先問，不要就留著自己的", async () => {
      await open();
      await byMyself();
      await type(line(1), "我自己改的");
      expect(text()).toContain("你改過的字也會換掉");
      await press(button(/^請 Claude 改一遍$/)[0]);
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = "1|Claude 改的\n完";
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      await press(button(/貼上 Claude 的回答/)[0]);
      expect(ask).toHaveBeenCalledOnce();
      await byMyself();
      expect(line(1).value).toBe("我自己改的");
    });

    describe("面板接得到公司的 Claude 額度：不用複製貼上", () => {
      // 每次都是新的一份：「可以直接問」照密碼記，「問過了」照檔案記
      let n = 0;
      const mine = async () => {
        panel.token = String(++n).padStart(48, "b");
        panel.job = { ...(panel.job as PremiereJob), made: JOB.made + n * 1000 };
        await open(`#/premiere?p=51234&k=${panel.token}`);
      };
      const malay = (p: string, ...rows: string[]) => ({ ok: true, text: [/代碼 \w+/.exec(p)![0], ...rows, "完"].join("\n") });
      const sub = (i: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${i} 句的第二行"]`);
      const two = { ...JOB, from: "timeline", words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市吃飯" }, { start: 2, end: 3, text: "你吃過嗎？" }] };

      it("打開就自己做完：再聽一遍、請 Claude 改，一次都不用按；改好直接看一遍；每一步都告訴面板", async () => {
        const got: string[] = [];
        panel.says = [];
        panel.claude = async (p) => (got.push(p), { ok: true, text: "1|今天我們去夜市吃宵夜\n完" });
        await mine();
        await wait(() => !!container.querySelector(".making"));
        expect(button(/^放回 Premiere/)).toHaveLength(0); // 還沒改好，不會把草稿放回去
        expect(button(/./).filter((b) => b.closest("main")).map((b) => b.textContent)).not.toContain("用免費的");
        await wait(() => text().includes("Claude 改好了"));
        expect(button(/開始看/).length).toBeGreaterThan(0);
        expect([got.length, board]).toEqual([1, ""]);
        expect(got[0]).toContain("夜市");
        expect(panel.says.map((x) => x.stage).filter((x, i, a) => x !== a[i - 1])).toEqual(["listen", "claude", "ready"]);
        expect(panel.says.at(-1)!.note).toMatch(/^\d+ 句/);
        await allLines();
        expect(line(1).value).toBe("今天我們去夜市吃宵夜");
      });

      it("改好了寫這一份用了多少公司額度；舊的面板沒有給就不寫", async () => {
        for (const usd of [0.4167, undefined]) {
          panel.claude = async () => ({ ok: true, text: "1|今天我們去夜市吃宵夜\n完", ...(usd ? { usd } : {}) });
          await mine();
          await wait(() => text().includes("Claude 改好了"));
          if (usd) expect(text()).toContain("大約用了 US$0.42 的公司額度。");
          else expect(text()).not.toContain("公司額度。");
          await pause(700);
          await act(async () => root.unmount());
          root = createRoot(container);
          keepFile(null);
          clearWork();
          await workSaved();
          sessionStorage.clear();
        }
      }, 20000);

      it("人在 Premiere 剪片、網頁一直被蓋住：從開始到改好都不用回來", async () => {
        const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        panel.claude = async () => ({ ok: true, text: "1|今天我們去夜市吃宵夜\n完" });
        await mine();
        await wait(() => text().includes("Claude 改好了"));
        expect(document.title).toBe("✓ 字幕好了");
        hidden.mockRestore();
      });

      it("公司的 Claude 很忙：自己等一下再試，不用人按；額度用完就不試了", async () => {
        const was = askAgain.wait;
        askAgain.wait = 10;
        const says = [{ ok: false, text: "現在很多人在用，等一兩分鐘再按。" }, { ok: false, text: "前面 2 件還在做，等一件好了再按。" }, { ok: true, text: "1|今天我們去夜市吃宵夜\n完" }];
        panel.claude = async () => says.shift()!;
        await mine();
        await wait(() => text().includes("Claude 改好了"));
        expect(says).toHaveLength(0);
        askAgain.wait = was;
      });

      it("Claude 正在寫的時候看不到換文字稿；不等了就停，拿掉文字稿再請一次，問的是新的", async () => {
        const got: string[] = [];
        let finish = () => {};
        panel.claude = (p) => (got.push(p), new Promise((r) => (finish = () => r({ ok: true, text: "1|晚到的\n完" }))));
        panel.job = { ...JOB, notes: { title: "別集 剪輯腳本", text: "F- 小芳" } };
        await mine();
        await wait(() => text().includes("Claude 會一起看「別集 剪輯腳本」")); // 還在聽就看得到，抓錯集來得及拿掉
        expect(got).toHaveLength(0);
        await wait(() => text().includes("Claude 正在寫"));
        expect(container.querySelector(".ep-notes")).toBeNull();
        const old = finish;
        await byMyself();
        await act(async () => old()); // 不等了：晚到的不收
        await pause(50);
        expect(line(1).value).toBe("今天我們去夜市吃飯");
        await press(button(/^想更準？$/)[0]);
        await press(button(/^不是這一集？拿掉$/)[0]);
        await press(button(/^請 Claude 改一遍$/)[0]);
        await wait(() => got.length === 2);
        expect([got[0].includes("小芳"), got[1].includes("小芳")]).toEqual([true, false]);
      }, 20000);

      it("額度用完、改用複製貼上之後才貼文字稿：留在複製貼上，不會又跳回去問", async () => {
        let asks = 0;
        panel.claude = async () => (asks++, { ok: false, text: "這個月的 Claude 額度用完了。" });
        panel.says = [];
        await mine();
        await wait(() => button(/^用我自己的 Claude 改$/).length === 1);
        expect(panel.says!.at(-1)!.stage).toBe("stuck"); // 面板不會一直寫「Claude 正在改」
        expect(button(/^再試一次$/)).toHaveLength(0); // 額度用完了，再按幾次都一樣
        await press(button(/^用我自己的 Claude 改$/)[0]);
        await wait(() => text().includes("指令已經複製好")); // 一下就好，不用再按一次「複製」
        expect(panel.says!.at(-1)!.stage).toBe("turn");
        await pasteNotes("小明愛吃蚵仔煎");
        await wait(() => button(/^複製，打開 Claude$/).length === 1 && !button(/^複製，打開 Claude$/)[0].disabled);
        await press(button(/^複製，打開 Claude$/)[0]);
        expect(board).toContain("小明愛吃蚵仔煎");
        expect(asks).toBe(1);
      }, 20000);

      it("加馬來文：按一下就等，寫好直接變上下兩格；做不成說原因，可以再試、可以改回複製貼上", async () => {
        panel.job = two;
        const says = [{ ok: false, text: "Claude 沒有回應，再按一次。" }, { ok: true, text: "好的，我來寫" }];
        panel.claude = async (p) => says.shift() ?? malay(p, "1|Kami makan di pasar malam", "2|Pernah makan?");
        await mine();
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        expect(button(/複製給 Claude/)).toHaveLength(0);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("Claude 沒有回應"));
        expect(sub(1)).toBeNull();
        expect(button(/^改用複製貼上$/)).toHaveLength(1);
        await press(button(/^再試一次$/)[0]);
        await wait(() => text().includes("Claude 這次的回答用不了")); // 不是「整段貼回來」：沒有人貼
        await press(button(/^再試一次$/)[0]);
        await wait(() => text().includes("寫好 2 句雙語"));
        await press(button(/^全部/)[0]);
        expect([sub(1)!.value, sub(2)!.value]).toEqual(["Kami makan di pasar malam", "Pernah makan?"]);
      });

      it("馬來文還在寫的時候從面板再打開：請人去那一頁等，不會收掉、不會又用一次額度；寫好照樣收下", async () => {
        const close = vi.spyOn(window, "close").mockImplementation(() => {});
        panel.job = two;
        let finish = () => {};
        const got: string[] = [];
        panel.claude = (p) => (got.push(p), new Promise((r) => (finish = () => r({ ok: true, text: `${/代碼 \w+/.exec(p)![0]}\n1|Kami makan di pasar malam\n2|Pernah makan?\n完` }))));
        await mine();
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => got.length === 1);
        await pause(100);
        const c = new BroadcastChannel("atsub.premiere-tab");
        const heard: { to?: string; say?: string; why?: string; what?: string }[] = [];
        c.onmessage = (e) => void heard.push(e.data);
        c.postMessage({ ask: panel.token, from: "乙", force: false });
        await wait(() => heard.some((m) => m.to && m.say !== "wait"));
        expect(heard.at(-1)).toMatchObject({ say: "busy", why: "ai", what: "請 Claude 做雙語" });
        // 等的時候走到別的工具也一樣
        await act(async () => void (window.location.hash = "#/correct"));
        await pause(50);
        const n = heard.length;
        c.postMessage({ ask: panel.token, from: "乙", force: false });
        await wait(() => heard.slice(n).some((m) => m.to && m.say !== "wait"));
        expect(heard.at(-1)).toMatchObject({ say: "busy", why: "ai", what: "請 Claude 做雙語" });
        await act(async () => void (window.location.hash = "#/transcribe/2"));
        await pause(100);
        await act(async () => finish());
        await wait(() => JSON.stringify(loadWork()?.cues).includes("Kami makan di pasar malam"));
        await pause(100);
        // 收好了就可以交
        c.postMessage({ ask: panel.token, from: "乙", force: false });
        await wait(() => heard.at(-1)?.say === "gone");
        await wait(() => close.mock.calls.length === 1);
        expect(got).toHaveLength(1);
        c.close();
      }, 20000);

      it("改用複製貼上：原本的兩步回來", async () => {
        panel.job = two;
        panel.claude = async () => ({ ok: false, text: "這個月的 Claude 額度用完了。" });
        await mine();
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => button(/^改用複製貼上$/).length === 1);
        await press(button(/^改用複製貼上$/)[0]);
        await press(button(/複製給 Claude 做雙語/)[0]);
        expect(board).toMatch(/\n1\|\d+\|我們去夜市吃飯\n/);
        board = malay(board, "1|Kami makan di pasar malam", "2|Pernah makan?").text;
        await press(button(/貼上 Claude 的回答/)[0]);
        await wait(() => text().includes("寫好 2 句雙語"));
      });

      it("等的時候又改了字：收下的是照現在的字幕，不會把剛改的蓋回去", async () => {
        panel.job = two;
        let finish = () => {};
        panel.claude = (p) => new Promise((r) => (finish = () => r(malay(p, "1|Kami makan di pasar malam", "2|Pernah makan?"))));
        await mine();
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("Claude 正在寫"));
        await press(button(/^全部/)[0]);
        await type(line(2), "你有吃過嗎？");
        await act(async () => finish());
        await wait(() => !!sub(1)?.value);
        expect(line(2).value).toBe("你有吃過嗎？");
        expect(sub(1)!.value).toBe("Kami makan di pasar malam");
      });

      it("等的時候去看一遍：上面說還在寫、寫好了要回來收；回到清單自己放進去，不會再問一次", async () => {
        panel.job = two;
        let finish = () => {};
        let asked = 0;
        panel.claude = (p) => (asked++, new Promise((r) => (finish = () => r(malay(p, "1|Kami makan di pasar malam", "2|Pernah makan?")))));
        await mine();
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("Claude 正在寫"));
        await press(button(/^邊播邊看$/)[0]);
        await wait(() => text().includes("「請 Claude 做雙語」還在寫"));
        await act(async () => finish());
        await wait(() => text().includes("「請 Claude 做雙語」寫好了，還沒放進字幕"));
        await press(button(/整份清單|回.*清單/)[0]);
        await wait(() => text().includes("寫好 2 句雙語"));
        expect(asked).toBe(1);
        expect(text()).not.toContain("寫好了，還沒放進字幕");
      });

      it("先請 Claude 找怪怪的句子，等的時候就開始看：看的時候還在等，寫好了自己標上", async () => {
        panel.job = { ...two, from: "local" };
        let finish = () => {};
        let asked = 0;
        panel.claude = (p) =>
          p.includes("最該請人回去聽一次")
            ? (asked++, new Promise((r) => (finish = () => r({ ok: true, text: JSON.stringify({ for: /"for":"(\w+)"/.exec(p)![1], look: [{ n: 1, text: "別的意思", why: "講不通" }] }) }))))
            : Promise.resolve({ ok: true, text: "1|我們去夜市吃飯\n2|你吃過嗎？\n完" });
        await mine();
        await wait(() => text().includes("Claude 改好了"));
        expect(button(/^先請 Claude 找怪怪的句子$/)).toHaveLength(0); // 看一遍的開場不多一個選擇
        expect(button(/^想更準？$/)).toHaveLength(0); // 還沒看就先問，等於叫人懷疑
        await press(button(/^整份清單$/)[0]);
        await press(button(/^想更準？$/)[0]);
        await wait(() => button(/^先請 Claude 找怪怪的句子$/).length === 1);
        await press(button(/^先請 Claude 找怪怪的句子$/)[0]);
        await wait(() => text().includes("Claude 正在寫"));
        await press(button(/^邊播邊看$/)[0]);
        await press(button(/開始看|接著看|都對，|沒問題，/)[0]);
        expect(text()).toContain("Claude 正在寫");
        await act(async () => finish());
        await wait(() => !text().includes("Claude 正在寫"));
        expect(JSON.parse(localStorage.getItem("atsub.suspects")!)[0].list).toHaveLength(1);
        expect(asked).toBe(1);
      });

      it("自己改過字、又切到別的分頁：等他回來才問要不要換；說不要，答案還在，按「收下」就好", async () => {
        let finish = () => {};
        let asked = 0;
        panel.claude = () => (asked++, new Promise((r) => (finish = () => r({ ok: true, text: "1|Claude 改的這一句\n完" }))));
        await mine();
        await byMyself();
        await type(line(1), "我自己改的");
        await press(button(/^請 Claude 改一遍$/)[0]);
        await wait(() => text().includes("Claude 正在寫"));
        const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        const sure = vi.spyOn(window, "confirm").mockReturnValue(false);
        await act(async () => finish());
        await pause(50);
        expect(sure).not.toHaveBeenCalled();
        hidden.mockReturnValue(false);
        await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
        expect(sure).toHaveBeenCalledOnce();
        expect(text()).toContain("Claude 寫好了。收下會整份換掉，你自己改過的字也會換掉。");
        sure.mockReturnValue(true);
        await press(button(/^收下 Claude 寫好的$/)[0]);
        await wait(() => text().includes("Claude 改好了"));
        await allLines();
        expect(line(1).value).toBe("Claude 改的這一句");
        hidden.mockRestore();
        sure.mockRestore();
      });

      it("自己改、先請了馬來文：等它寫完之前不能請 Claude 改一遍（整份換掉，馬來文就對不上）", async () => {
        panel.job = { ...two, from: "local" };
        const asked: string[] = [];
        let finish = () => {};
        panel.claude = (p) => (asked.push(p.includes("馬來文最多幾個字元") ? "馬來文" : "改"), p.includes("馬來文最多幾個字元") ? new Promise((r) => (finish = () => r(malay(p, "1|Kami", "2|Pernah")))) : Promise.resolve({ ok: true, text: "完" }));
        await mine();
        await byMyself();
        asked.length = 0;
        await wait(() => button(/^請 Claude 做雙語$/).length === 1);
        await press(button(/^請 Claude 做雙語$/)[0]);
        await wait(() => text().includes("Claude 正在寫"));
        expect(button(/^請 Claude 改一遍$/)).toHaveLength(0);
        expect(text()).toContain("Claude 正在做「請 Claude 做雙語」，做完再按。");
        await act(async () => finish());
        await wait(() => text().includes("寫好 2 句雙語"));
        expect(asked).toEqual(["馬來文"]);
      });

      it("請過、沒有成，去存 key：不會因為這樣又去問一次", async () => {
        let asked = 0;
        panel.claude = async () => (asked++, { ok: false, text: "這次不行" });
        await mine();
        await wait(() => text().includes("這次不行"));
        expect(asked).toBe(1);
        await pause(700);
        act(() => root.unmount());
        keepFile(null);
        root = createRoot(container);
        await open("#/transcribe/2");
        await wait(() => button(/^(請 Claude 改|再試一次)$/).length === 1);
        const before = asked;
        await press(button(/^先存 /)[0]);
        await pause(50);
        expect(asked).toBe(before);
      });
    });

    it("加馬來文：複製 → 貼回來就變成上下兩格，放回去是雙語；復原、不要了都退得回只有中文", async () => {
      panel.job = { ...JOB, from: "timeline", words: [], cuts: [], names: "小美", cues: [{ start: 0, end: 2, text: "我們去夜市吃飯" }, { start: 2, end: 3, text: "小美你吃過嗎？" }, { start: 3, end: 4, text: "蝦米碗糕" }] };
      const sub = (n: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${n} 句的第二行"]`);
      await open();
      await wait(() => button(/複製給 Claude 做雙語/).length === 1);
      expect(sub(1)).toBeNull();
      await press(button(/複製給 Claude 做雙語/)[0]);
      expect(board).toMatch(/\n1\|\d+\|我們去夜市吃飯\n/);
      const answer = `${/代碼 \w+/.exec(board)![0]}\n1|kami makan di pasar malam\n2|Siao Mei pernah makan\n3|? 看不出在講什麼\n完`;
      board = answer;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("寫好 2 句雙語；1 句請你看一下"));
      await press(button(/^全部/)[0]);
      expect([1, 2, 3].map((n) => sub(n)!.value)).toEqual(["Kami makan di pasar malam", "Siao Mei pernah makan?", ""]);

      // 復原：回到只有中文，可以再請一次
      line(1).focus();
      await act(async () => void line(1).dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true })));
      expect(sub(1)).toBeNull();
      expect(text()).not.toContain("寫好 2 句");
      await press(button(/複製給 Claude 做雙語/)[0]);
      board = answer;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => !!sub(1));
      await type(sub(3)!, "Kuih apa ini");
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => panel.posts.length === 1);
      expect(panel.posts[0].srt).toContain("我們去夜市吃飯\nKami makan di pasar malam\n");
      expect(panel.posts[0].srt).toContain("蝦米碗糕\nKuih apa ini\n");

      await press(button(/回去看字幕/)[0]);
      await press(button(/不要雙語了/)[0]);
      expect(sub(1)).toBeNull();
      expect(line(1).value).toBe("我們去夜市吃飯");
    });

    it("免費草稿改好之後加馬來文：放回去、下載的都是雙語，不會又冒出只有中文的大按鈕", async () => {
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|今天我們去夜市吃飯\n2|什麼都好吃\n完`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("Claude 改好了"));
      await press(button(/^整份清單$/)[0]);
      await press(button(/複製給 Claude 做雙語/)[0]);
      const n = board.split("\n").filter((l) => /^\d+\+?\|\d+\|/.test(l)).length;
      board = [/代碼 \w+/.exec(board)![0], ...Array.from({ length: n }, (_, i) => `${i + 1}|Ayat ${i + 1}`), "完"].join("\n");
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes(`寫好 ${n} 句雙語`));
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => panel.posts.length === 1);
      expect(panel.posts[0].srt).toMatch(/\nAyat 1\n/);
      expect(text()).not.toContain("下載中文 SRT");
      // 重新整理：兩行都還在
      await pause(700);
      expect(loadWork()?.cues[0]).toMatchObject({ sub: "Ayat 1" });
    });

    it("貼錯格就擋下來、說是哪一格的，字都沒有動", async () => {
      await open();
      await byMyself();
      await press(button(/複製給 Claude 做雙語/)[0]);
      const code = /代碼 \w+/.exec(board)![0];
      board = "1|今天我們去夜市吃飯\n2|什麼都好吃\n完";
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("這是中文的回答，不是馬來文"));
      expect([line(1).value, line(2).value]).toEqual(["今天我們去夜市吃飯", "什麼都好吃"]);
      expect(container.querySelector(".cue-text.sub")).toBeNull();
      await press(button(/^請 Claude 改一遍$/)[0]);
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
      for (const t of [`${code}\n1|Hari ini kami makan\n2|Semua sedap\n完`, "1|Hari ini kami makan\n2|Semua sedap\n完"]) {
        board = t;
        await press(button(/貼上 Claude 的回答/)[0]);
        await wait(() => text().includes("這是做雙語的回答，貼到"));
      }
      expect(container.querySelector(".making")).not.toBeNull();
    });

    it("改過字、重新整理之後再請 Claude 改一遍：照樣先問；加了馬來文就不再給這一步", async () => {
      panel.job = { ...JOB, made: JOB.made + 1 }; // 自己的一支檔，不接到別的測試存的紀錄
      await open();
      await byMyself();
      await type(line(1), "我自己改的");
      await pause(700);
      act(() => root.unmount());
      keepFile(null);
      root = createRoot(container);
      await open("#/transcribe/2");
      await wait(() => button(/^請 Claude 改一遍$/).length === 1);
      await press(button(/^請 Claude 改一遍$/)[0]);
      await wait(() => button(/複製(一次)?，打開 Claude/).length > 0);
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|Claude 改的\n完`;
      const asking = vi.spyOn(window, "confirm").mockReturnValue(false);
      await press(button(/貼上 Claude 的回答/)[0]);
      expect(asking).toHaveBeenCalledOnce();
      await byMyself();
      expect(line(1).value).toBe("我自己改的");

      await press(button(/複製給 Claude 做雙語/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|Ayat saya`;
      await press(button(/貼上 Claude 的回答/).at(-1)!);
      await wait(() => text().includes("寫好 1 句雙語"));
      expect(button(/^請 Claude 改一遍$/)).toHaveLength(0);
      // 還有幾句沒有：照現在算，自己打完就不說了
      expect(text()).toContain("還有 1 句沒有第二行");
      await type(container.querySelector<HTMLInputElement>('input[aria-label="第 2 句的第二行"]')!, "Semua sedap");
      expect(text()).not.toContain("沒有第二行");
      expect(button(/不要雙語了/)).toHaveLength(1);
    });

    it("本來就是雙語、只請 Claude 補一句：不給「不要雙語了」，人寫好的不會被拿掉", async () => {
      panel.job = { ...JOB, made: JOB.made + 2, from: "timeline", words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市\nKami pergi pasar malam" }, { start: 2, end: 3, text: "走吧" }] };
      await open();
      await wait(() => button(/複製給 Claude 補這 1 句/).length === 1);
      await press(button(/複製給 Claude 補這 1 句/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n2|Jom`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => !!container.querySelector<HTMLInputElement>('input[aria-label="第 2 句的第二行"]')?.value);
      expect(button(/不要雙語了/)).toHaveLength(0);
      expect(container.querySelector<HTMLInputElement>('input[aria-label="第 1 句的第二行"]')!.value).toBe("Kami pergi pasar malam");
    });

    it("時間軸上人校對過的，不叫 Claude 整份重寫", async () => {
      panel.job = { ...JOB, from: "timeline", words: [] };
      await open();
      await wait(() => !!line(1));
      expect(text()).not.toContain("免費草稿");
    });
  });

  it("面板比網頁新：叫人重新整理網頁，不是去更新面板", async () => {
    panel.job = { ...JOB, v: 2 };
    await open(HASH);
    await wait(() => text().includes("面板比這個網頁新"));
    expect([...container.querySelectorAll("button")].map((b) => b.textContent?.trim())).toContain("重新整理");
    expect(text()).not.toContain("請先更新面板");
  });
  it("面板太舊、沒有寫第幾版：叫人更新面板", async () => {
    panel.job = { ...JOB, v: undefined };
    await open(HASH);
    await wait(() => text().includes("請先更新面板"));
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
    expect([readJob({ ...JOB, color: "#32347C" }).color, readJob({ ...JOB, color: "red; x" }).color]).toEqual(["#32347C", undefined]);
    expect(paintSrt("1\n00:00:00,000 --> 00:00:01,000\n好\n", undefined)).toBe("1\n00:00:00,000 --> 00:00:01,000\n好\n");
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
  it("中文長片：沒自己選過長片風格的人用 CCY 的寫法；在畫面上按過「風格」的照他選的；不是中文的照舊", async () => {
    const f = new File([""], "x.mp3");
    const of = (x: Partial<PremiereJob> = {}) => workFromJob({ ...JOB, ...x }, f).presetId;
    localStorage.clear();
    settlePreset(false); // 第一次打開網站的人，網站會先幫他記成「一般長影片」
    expect(localStorage.getItem("atsub.preset.long")).toBe("long");
    expect(["zh", "cn", "hk"].map((language) => of({ language }))).toEqual(["ccy-long", "ccy-long", "ccy-long"]);
    expect(["en", "ms", "ja", "fr", "de", "it", "es", "pt"].map((language) => of({ language }))).toEqual(Array(8).fill("long"));

    const pick = async (kind: RegExp, style: RegExp) => {
      const radio = (name: RegExp) => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"], [role="tab"], .segmented button')].find((b) => name.test(b.textContent ?? ""))!;
      if (kind.source) await press(radio(kind));
      await press(radio(style));
    };
    localStorage.setItem("atsub.setupOpen", "on");
    await open("#/transcribe");
    const main = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(main, "files", { value: [new File(["x"], "別支.mp4", { type: "video/mp4", lastModified: 3 })], configurable: true });
    await act(async () => void main.dispatchEvent(new Event("change", { bubbles: true })));
    await wait(() => /創作短片|節目短片|一般長影片/.test(text()));
    await pick(/^短片$/, /^創作短片/);
    expect(of()).toBe("ccy-long"); // 只選過短片的：長片還是沒選過
    await pick(/^長片$/, /^一般長影片/);
    expect(of()).toBe("long");
  });

  it("這個分頁選了別支影片：之後重新整理不會跳回 Premiere 那一份", async () => {
    const other = new File(["x"], "別支.mp4", { lastModified: 9 });
    saveSession({ port: 51234, token: K, name: "EP42", video: "EP42.mp3|3|1", cuts: [] });
    saveWork({ fileName: other.name, fileSize: other.size, fileModified: 9, step: 2, presetId: "long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "好" }], downloaded: false });
    keepFile(other);
    localStorage.setItem("atsub.proofView", "list");
    await open("#/transcribe/2");
    await wait(() => !!line(1));
    expect(loadSession()).toBeNull();
    expect([panel.asked, text().includes("放回 Premiere")]).toEqual([[], false]);
  });
});
