// 從 Premiere 面板打開的「在網頁改字幕」：拿聲音和字幕 → 校對頁 → 放回去。面板用假的（fetch），句子是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LinkError, type PremiereJob, fetchJob, linkFromHash, loadSession, paintSrt, readJob, saveSession, workFromJob } from "../lib/premiereLink";
import { loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { listHistory } from "../lib/history";
import { settlePreset } from "../lib/presets";
import { clearKeys, setKey } from "../lib/keys";
import { clearWork, keepFile, loadWork, saveWork, workSaved } from "../lib/work";

// 第二個免費的耳朵：測試不跑真的模型
const ear = vi.hoisted(() => ({ heard: [] as { text: string; start: number; end: number }[], times: 0 }));
vi.mock("../lib/audio", async (real) => ({ ...(await real<typeof import("../lib/audio")>()), decodeToMono16k: async () => new Float32Array(16000) }));
vi.mock("../lib/sense/store", async (real) => ({ ...(await real<typeof import("../lib/sense/store")>()), findModel: async () => ({ version: "t", size: 1, sha256: "", parts: [] }), hasModel: async () => true }));
vi.mock("../lib/sense/listen", async (real) => ({ ...(await real<typeof import("../lib/sense/listen")>()), listen: async () => (ear.times++, { cues: [{ start: 0, end: 3, text: "聽到了" }], words: ear.heard, missed: [] }) }));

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
const panel = { token: K, job: JOB as unknown, up: true, permission: "granted" as string | null, reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" } as unknown, posts: [] as { url: string; srt: string }[], asked: [] as string[] };

beforeEach(() => {
  Object.assign(panel, { token: K, job: JOB, up: true, permission: "granted", reply: { ok: true, text: "2 句字幕已經放上時間軸「EP42_full/精剪」。" }, posts: [], asked: [] });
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
const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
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

  it("改完字馬上按「放回」：按下去的那一刻輸入框不失去焦點，按鈕才不會被推走、點空", async () => {
    await open();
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
    await wait(() => !!line(1));
  });

  it("中間做過別支影片，再打開：從紀錄接回改過的字，不是面板那份原稿；每個字的時間也補回來", async () => {
    await open();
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
    await open();
    await wait(() => !!line(1));
    expect(line(1).value).toBe("我改過的一句話");
    expect(loadWork()?.result?.words.length).toBe(JOB.words.length);
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => panel.posts.length === 1);
    expect(panel.posts[0].srt).toContain("我改過的一句話");
  });

  it("別的分頁換過自動存檔，這個分頁重新整理：回到自己那一份", async () => {
    await open();
    await wait(() => !!line(1));
    await type(line(1), "分頁一改的");
    await pause(700);
    saveWork({ fileName: "EP02.mp3", fileSize: 9, fileModified: 9, step: 2, presetId: "long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "好" }], downloaded: false });
    await workSaved();
    act(() => root.unmount());
    keepFile(null);
    root = createRoot(container);
    await open("#/transcribe/2");
    await wait(() => !!line(1));
    expect(line(1).value).toBe("分頁一改的");
  });

  it("沒有改過就不再送一次，時間軸不會多一條一樣的", async () => {
    await open();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await press(button(/回去看字幕/)[0]);
    await press(button(/^放回 Premiere/).at(-1)!);
    await pause(80);
    expect(panel.posts).toHaveLength(1);
    expect(text()).toContain("已經放上時間軸");
  });

  it("雙語字幕：上下兩格都改得到；切開、搬字、復原兩行一起走；放回去兩行都在", async () => {
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市吃飯因為很便宜\nKami makan di pasar malam sebab murah" }, { start: 2, end: 3, text: "真的很好吃\nMemang sedap" }, { start: 3, end: 4, text: "OK" }] };
    await open();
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
    await open();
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
    await open();
    await wait(() => !!line(1));
    expect(container.querySelector(".stage")!.textContent).toContain("Kami pergi pasar malam");
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    expect(text()).not.toContain("字卡");
  });

  it("放不回去、自己下載：本來的顏色在檔案裡，也記成下載過了", async () => {
    let file: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => ((file = b), "blob:test")) as typeof URL.createObjectURL;
    panel.job = { ...JOB, from: "timeline", words: [], cuts: [], color: "#32347C", cues: [{ start: 0, end: 2, text: "我們去夜市\nKami pergi pasar malam" }, { start: 2, end: 3, text: "OK" }] };
    panel.reply = { ok: false, text: "這一份在 Premiere 已經收起來了，沒有放上去。請下載 SRT 自己放。" };
    await open();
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
    await open();
    await wait(() => !!line(1));
    // 之前挑好的一支：30 秒到 60 秒
    await pause(700);
    saveWork({ ...loadWork()!, highlights: [{ start: 30, end: 60, title: "測試短片", hook: "", why: "" }] } as never);
    await workSaved();
    act(() => root.unmount());
    root = createRoot(container);
    keepFile(null);
    await open();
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
    await open();
    await wait(() => !!line(1));
    await press(button(/^放回 Premiere/).at(-1)!);
    await wait(() => text().includes("還差一步"));
    expect(text()).not.toContain("可以關掉這一頁了。");
    expect(button(/下載 SRT 自己放/)).toHaveLength(1);
  });

  it("只有兩步、沒有「回到準備」；電腦剛聽的不打勾說沒有要確認；紀錄寫的是誰聽的", async () => {
    await open();
    await wait(() => !!line(1));
    expect([...container.querySelectorAll(".stepper-label")].map((x) => x.textContent)).toEqual(["看一遍", "放回 Premiere"]);
    expect(button(/回到準備/)).toHaveLength(0);
    await press(button(/^看一遍/).at(-1)!);
    expect(text()).toContain("電腦轉的，要從頭聽一遍");
    expect(text()).not.toContain("沒有要確認的了");
    await press(button(/放回 Premiere/).at(-1)!);
    await wait(() => text().includes("已經放上時間軸"));
    await pause(900);
    await workSaved();
    expect((await listHistory()).map((e) => e.service)).toEqual(["這台 Mac 免費轉"]);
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
      await wait(() => button(/^\s*開始$/).length === 1);
      await press(button(/^\s*開始$/)[0]);
      await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
    };

    it("再聽一遍 → 複製 → 貼回來：字換掉、沒把握的列在「要你確認」、放回去的是改好的", async () => {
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
      await wait(() => text().includes("Claude 改好了。有 1 句它沒把握，在「要你確認」裡，先聽那幾句。它聽不到聲音，沒標的也可能有錯"));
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

    it("從來沒用過網站的人：給 Claude 的是公司的寫法，不是一般影片的", async () => {
      localStorage.clear();
      settlePreset(false);
      await ready();
      expect(text()).toContain("CCY 長影片");
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      expect(board).toContain("你是馬來西亞華語節目的字幕定稿員");
      expect(board).toContain("全部寫成中文");
      expect(localStorage.getItem("atsub.preset.long")).toBe("long"); // 他自己上傳影片時的風格沒有被改掉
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
        await open();
        await wait(() => button(/^\s*開始$/).length === 1);
        expect(button(/請 ElevenLabs 聽/)).toHaveLength(0);
        await press(button(/存 ElevenLabs 的 key/)[0]);
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ElevenLabs");
        expect(paid).toHaveLength(0);
      });

      it("按之前看得到價錢；聽一次就好，準的當 A、這台 Mac 聽的當 B；名字有送；紀錄寫是誰聽的；重新整理不會再付一次", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await open();
        await wait(() => button(/請 ElevenLabs 聽，約 US\$0\.04/).length === 1);
        expect(text()).toContain("聲音會傳給 ElevenLabs");
        expect(paid).toHaveLength(0); // 沒按就不會送出去
        await press(button(/請 ElevenLabs 聽/)[0]);
        await wait(() => button(/複製(一次)?，打開 Claude/).length === 1);
        expect(paid).toHaveLength(1);
        expect(paid[0].headers["xi-api-key"]).toBe("sk_test_1234567890");
        expect(JSON.stringify([...paid[0].form.entries()].filter(([, v]) => typeof v === "string"))).toContain("Zaza");
        expect(ear.times).toBe(0);
        expect(button(/請 ElevenLabs 聽/)).toHaveLength(0); // 不會再叫人付第二次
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
        expect(button(/請 ElevenLabs 聽/)).toHaveLength(0);

        board = `${/代碼 \w+/.exec(board)![0]}\n完`;
        await press(button(/貼上 Claude 的回答/)[0]);
        await wait(() => text().includes("Claude 改好了"));
        await press(button(/^全部/)[0]);
        expect(line(1).value).toBe("今天我們去夜市吃飯");
        await press(button(/^放回 Premiere/).at(-1)!);
        await wait(() => panel.posts.length === 1);
        await pause(900);
        await workSaved();
        expect((await listHistory())[0].service).toBe("ElevenLabs ＋ 訂閱的 Claude");
      });

      it("講什麼語言照這個風格平常的設定送：CCY 是華馬混講，面板只說得出「中文」", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await open();
        await wait(() => button(/請 ElevenLabs 聽/).length === 1);
        await press(button(/請 ElevenLabs 聽/)[0]);
        await wait(() => paid.length === 1);
        expect(paid[0].form.get("language_code")).toBe("zh");
        expect(JSON.stringify([...paid[0].form.entries()])).toMatch(/secondary_language_codes.*ms/);
        await wait(() => text().includes("聽好了"));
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
          await open();
          await wait(() => button(/請 ElevenLabs 聽/).length === 1);
          await press(button(/請 ElevenLabs 聽/)[0]);
          await wait(() => text().includes("ElevenLabs 正在聽") && paid.length === 1);
        };
        const guarded = () => {
          const e = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(e);
          return e.defaultPrevented;
        };

        it("先把草稿放回 Premiere：不說可以關掉、關掉會提醒；回來還看得到正在聽，沒有第二顆付錢的按鈕", async () => {
          await listening();
          await press(button(/^放回 Premiere/).at(-1)!);
          await wait(() => panel.posts.length === 1 && text().includes("聽好之前先不要關掉這一頁"));
          expect(text()).not.toContain("可以關掉這一頁了");
          expect(guarded()).toBe(true);
          await press(button(/回去看字幕/)[0]);
          expect(text()).toContain("ElevenLabs 正在聽");
          expect(button(/請 ElevenLabs 聽|^\s*開始$/)).toHaveLength(0);
          finish();
          await wait(() => text().includes("聽好了"));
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
          await wait(() => text().includes("聽好了"));
          expect(button(/請 ElevenLabs 聽/)).toHaveLength(0);
          expect(paid).toHaveLength(1);
        });

        it("按停止：說清楚可能還是會算錢，按鈕回來", async () => {
          await listening();
          await press(button(/停止/)[0]);
          await wait(() => text().includes("ElevenLabs 可能還是會算錢"));
          expect(button(/請 ElevenLabs 聽/)).toHaveLength(1);
        });
      });

      it("免費的聽過、複製過才付費：要重新複製，不會叫人貼舊的回答", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await ready();
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        const old = board;
        const box = () => container.querySelector(".free-fix")!.textContent!;
        expect(box()).toContain("指令已經複製好");
        await press(button(/請 ElevenLabs 聽/)[0]);
        await wait(() => text().includes("聽好了，把這一份給 Claude"));
        expect(box()).not.toContain("指令已經複製好");
        await press(button(/複製(一次)?，打開 Claude/)[0]);
        expect(board).not.toBe(old);
        expect(board).toMatch(/A.*夜市.* ┃ B.*爺市/);
      });

      it("付過費、先把草稿放回去：紀錄裡留著那一份，之後再打開不用再付", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        await open();
        await wait(() => button(/請 ElevenLabs 聽/).length === 1);
        await press(button(/請 ElevenLabs 聽/)[0]);
        await wait(() => text().includes("聽好了"));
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
        await open();
        await wait(() => button(/請 ElevenLabs 聽/).length === 1);
        await press(button(/請 ElevenLabs 聽/)[0]);
        await wait(() => !!container.querySelector(".free-fix [role='alert'], .free-fix .alert"));
        expect(line(1).value).toBe("今天我們去夜市吃飯");
        expect(button(/^\s*開始$/)).toHaveLength(1);
        expect(button(/請 ElevenLabs 聽/)).toHaveLength(1);
      });

      it("Audit 轉的（已經花過錢）、時間軸上本來的字幕：不問要不要再花錢", async () => {
        setKey("elevenlabs", "sk_test_1234567890");
        panel.job = { ...JOB, from: "audit" };
        await open();
        await wait(() => button(/^\s*開始$/).length === 1);
        expect(text()).not.toContain("請 ElevenLabs 聽");
      });
    });

    it("貼錯了說得出是什麼錯，字沒有動；重新整理不用再聽一次", async () => {
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      await press(button(/貼上 Claude 的回答/)[0]); // 還沒去問，剪貼簿是指令自己
      await wait(() => text().includes("不是它的回答"));
      expect(line(1).value).toBe("今天我們去夜市吃飯");
      await pause(700);
      act(() => root.unmount());
      keepFile(null);
      root = createRoot(container);
      await open("#/transcribe/2");
      await wait(() => button(/打開 Claude/).length > 0);
      expect(ear.times).toBe(1);
    });

    it("自己改過字才貼：先問，不要就留著自己的", async () => {
      await ready();
      await type(line(1), "我自己改的");
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = "1|Claude 改的\n完";
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      await press(button(/貼上 Claude 的回答/)[0]);
      expect(ask).toHaveBeenCalledOnce();
      expect(line(1).value).toBe("我自己改的");
    });

    it("加馬來文：複製 → 貼回來就變成上下兩格，放回去是雙語；復原、不要了都退得回只有中文", async () => {
      panel.job = { ...JOB, from: "timeline", words: [], cuts: [], names: "小美", cues: [{ start: 0, end: 2, text: "我們去夜市吃飯" }, { start: 2, end: 3, text: "小美你吃過嗎？" }, { start: 3, end: 4, text: "蝦米碗糕" }] };
      const sub = (n: number) => container.querySelector<HTMLInputElement>(`input[aria-label="第 ${n} 句的第二行"]`);
      await open();
      await wait(() => button(/複製給 Claude 寫馬來文/).length === 1);
      expect(sub(1)).toBeNull();
      await press(button(/複製給 Claude 寫馬來文/)[0]);
      expect(board).toMatch(/\n1\|\d+\|我們去夜市吃飯\n/);
      const answer = `${/代碼 \w+/.exec(board)![0]}\n1|kami makan di pasar malam\n2|Siao Mei pernah makan\n3|? 看不出在講什麼\n完`;
      board = answer;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("寫好 2 句馬來文；1 句請你看一下"));
      await press(button(/^全部/)[0]);
      expect([1, 2, 3].map((n) => sub(n)!.value)).toEqual(["Kami makan di pasar malam", "Siao Mei pernah makan?", ""]);

      // 復原：回到只有中文，可以再請一次
      line(1).focus();
      await act(async () => void line(1).dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true })));
      expect(sub(1)).toBeNull();
      expect(text()).not.toContain("寫好 2 句");
      await press(button(/複製給 Claude 寫馬來文/)[0]);
      board = answer;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => !!sub(1));
      await type(sub(3)!, "Kuih apa ini");
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => panel.posts.length === 1);
      expect(panel.posts[0].srt).toContain("我們去夜市吃飯\nKami makan di pasar malam\n");
      expect(panel.posts[0].srt).toContain("蝦米碗糕\nKuih apa ini\n");

      await press(button(/回去看字幕/)[0]);
      await press(button(/不要馬來文了/)[0]);
      expect(sub(1)).toBeNull();
      expect(line(1).value).toBe("我們去夜市吃飯");
    });

    it("免費草稿改好之後加馬來文：放回去、下載的都是雙語，不會又冒出只有中文的大按鈕", async () => {
      await ready();
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|今天我們去夜市吃飯\n2|什麼都好吃\n完`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes("Claude 改好了"));
      await press(button(/複製給 Claude 寫馬來文/)[0]);
      const n = board.split("\n").filter((l) => /^\d+\+?\|\d+\|/.test(l)).length;
      board = [/代碼 \w+/.exec(board)![0], ...Array.from({ length: n }, (_, i) => `${i + 1}|Ayat ${i + 1}`), "完"].join("\n");
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => text().includes(`寫好 ${n} 句馬來文`));
      await press(button(/^放回 Premiere/).at(-1)!);
      await wait(() => panel.posts.length === 1);
      expect(panel.posts[0].srt).toMatch(/\nAyat 1\n/);
      expect(text()).not.toContain("下載中文 SRT");
      // 重新整理：兩行都還在
      await pause(700);
      expect(loadWork()?.cues[0]).toMatchObject({ sub: "Ayat 1" });
    });

    it("兩格都在畫面上：貼錯格就擋下來、說是哪一格的，字都沒有動", async () => {
      await ready();
      const paste = (n: number) => press(button(/貼上 Claude 的回答/)[n]); // 0 是「改一遍」，1 是「加馬來文」
      await press(button(/複製給 Claude 寫馬來文/)[0]);
      const code = /代碼 \w+/.exec(board)![0];
      for (const t of [`${code}\n1|Hari ini kami makan\n2|Semua sedap\n完`, "1|Hari ini kami makan\n2|Semua sedap\n完"]) {
        board = t;
        await paste(0);
        await wait(() => text().includes("這是馬來文的回答，貼到下面"));
      }
      board = "1|今天我們去夜市吃飯\n2|什麼都好吃\n完";
      await paste(1);
      await wait(() => text().includes("這是中文的回答，不是馬來文"));
      expect([line(1).value, line(2).value]).toEqual(["今天我們去夜市吃飯", "什麼都好吃"]);
      expect(container.querySelector(".cue-text.sub")).toBeNull();
    });

    it("改過字、重新整理之後再請 Claude 改一遍：照樣先問；加了馬來文就不再給這一步", async () => {
      panel.job = { ...JOB, made: JOB.made + 1 }; // 自己的一支檔，不接到別的測試存的紀錄
      await ready();
      await type(line(1), "我自己改的");
      await pause(700);
      act(() => root.unmount());
      keepFile(null);
      root = createRoot(container);
      await open("#/transcribe/2");
      await wait(() => button(/複製(一次)?，打開 Claude/).length > 0);
      await press(button(/複製(一次)?，打開 Claude/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|Claude 改的\n完`;
      const asking = vi.spyOn(window, "confirm").mockReturnValue(false);
      await press(button(/貼上 Claude 的回答/)[0]);
      expect(asking).toHaveBeenCalledOnce();
      expect(line(1).value).toBe("我自己改的");

      await press(button(/複製給 Claude 寫馬來文/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n1|Ayat saya`;
      await press(button(/貼上 Claude 的回答/).at(-1)!);
      await wait(() => text().includes("寫好 1 句馬來文"));
      expect(button(/複製(一次)?，打開 Claude/)).toHaveLength(0);
      // 還有幾句沒有：照現在算，自己打完就不說了
      expect(text()).toContain("還有 1 句沒有馬來文");
      await type(container.querySelector<HTMLInputElement>('input[aria-label="第 2 句的第二行"]')!, "Semua sedap");
      expect(text()).not.toContain("沒有馬來文");
      expect(button(/不要馬來文了/)).toHaveLength(1);
    });

    it("本來就是雙語、只請 Claude 補一句：不給「不要馬來文了」，人寫好的不會被拿掉", async () => {
      panel.job = { ...JOB, made: JOB.made + 2, from: "timeline", words: [], cuts: [], cues: [{ start: 0, end: 2, text: "我們去夜市\nKami pergi pasar malam" }, { start: 2, end: 3, text: "走吧" }] };
      await open();
      await wait(() => button(/複製給 Claude 補這 1 句/).length === 1);
      await press(button(/複製給 Claude 補這 1 句/)[0]);
      board = `${/代碼 \w+/.exec(board)![0]}\n2|Jom`;
      await press(button(/貼上 Claude 的回答/)[0]);
      await wait(() => !!container.querySelector<HTMLInputElement>('input[aria-label="第 2 句的第二行"]')?.value);
      expect(button(/不要馬來文了/)).toHaveLength(0);
      expect(container.querySelector<HTMLInputElement>('input[aria-label="第 1 句的第二行"]')!.value).toBe("Kami pergi pasar malam");
    });

    it("時間軸上人校對過的，不叫 Claude 整份重寫", async () => {
      panel.job = { ...JOB, from: "timeline", words: [] };
      await open();
      await wait(() => !!line(1));
      expect(text()).not.toContain("免費草稿");
    });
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
