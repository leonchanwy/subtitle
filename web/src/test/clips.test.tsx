// 獨立的「挑短片」頁：放做好的字幕就能挑，不用重新轉錄
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { linesFromSrt, longSequences, mainRow } from "../lib/clipSource";
import { recordHistory } from "../lib/history";
import { clearKeys, setKey } from "../lib/keys";

const T = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace(".", ",");
const srt = (n = 100, row = (i: number) => `<font color=#FFFF00>第${i}句</font>\n<font color=#FFFF00>Baris ${i}</font>`) => Array.from({ length: n }, (_, i) => `${i + 1}\n${T(i * 3)} --> ${T(i * 3 + 3)}\n${row(i)}\n`).join("\n");
const PICK = [{ parts: [{ from: 10, to: 15 }, { from: 18, to: 20 }], title: "第一支", why: "好笑" }, { parts: [{ from: 40, to: 48 }], title: "第二支", why: "" }];

let box: HTMLDivElement;
let root: Root;
let asked: string[] = [];
/** 猜會不會紅：叫 go 才回來 */
let guess: { fail?: boolean; hold?: Promise<void> } = {};
const text = () => box.textContent ?? "";
const nap = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const wait = async (f: () => unknown, what: string) => {
  for (let i = 0; i < 120; i++) {
    if (f()) return;
    await nap(25);
  }
  throw new Error(`等太久：${what}\n${text().slice(0, 600)}`);
};
const btn = (t: string) => Array.from(box.querySelectorAll("button")).find((b) => b.textContent!.includes(t));
const click = async (t: string) => (await wait(() => btn(t) && !btn(t)!.disabled, `按鈕「${t}」`), act(async () => btn(t)!.click()));
const put = async (f: File, k = 0) => {
  const input = box.querySelectorAll<HTMLInputElement>(".drop input[type=file]")[k];
  Object.defineProperty(input, "files", { configurable: true, value: [f] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
};
const go = async (hash: string) =>
  act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
const go2 = go;
const titles = () => Array.from(box.querySelectorAll(".highlights li strong")).map((x) => x.firstChild!.textContent);
const scores = () => Array.from(box.querySelectorAll(".highlights .guess")).map((x) => x.textContent);

beforeEach(async () => {
  localStorage.clear();
  asked = [];
  setKey("openai", "sk-test");
  URL.createObjectURL = (() => "blob:x") as never;
  URL.revokeObjectURL = () => {};
  guess = {};
  vi.stubGlobal("fetch", async (url: unknown, init: RequestInit) => {
    const body = String(init.body);
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (String(url instanceof Request ? url.url : url).includes("/embeddings")) return json({ object: "list", data: (JSON.parse(body).input as string[]).map((_, index) => ({ object: "embedding", index, embedding: [index ? 0 : 1, index, 0] })), model: "m", usage: {} });
    if (body.includes("你要猜")) {
      await guess.hold;
      if (guess.fail) return json({ error: { message: "Incorrect API key provided", code: "invalid_api_key" } }, 401);
      return json({ id: "c", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ scores: [{ id: 0, score: 81 }, { id: 1, score: 35 }] }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }
    asked.push(body);
    return new Response(JSON.stringify({ id: "c", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ clips: PICK }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } });
  });
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  window.location.hash = "#/clips";
  await act(async () => root.render(<App />));
  await wait(() => box.querySelector(".drop"), "頁面");
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  clearKeys();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("獨立的挑短片頁", () => {
  it("只放 SRT 就能挑：不轉錄、只問一次；交出去的字幕兩行都在；換頁、同一份再放一次都不用再付", async () => {
    await put(new File([srt()], "定稿.srt"));
    await wait(() => text().includes("100 句・5:00"), "讀好字幕");
    expect(btn("用 key 直接挑")).toBeTruthy();
    await click("CCY 節目");
    await click("用 key 直接挑");
    await wait(() => titles().length === 2, "挑好");
    expect(titles()).toEqual(["第一支", "第二支"]);
    expect(asked).toHaveLength(1);
    // 給 AI 看的只有中文那一行，不會付兩倍
    expect(asked[0]).toContain("第10句");
    expect(asked[0]).not.toContain("Baris 10");
    // 沒放頻道成績也會猜，只是沒有以前類似的可以看
    await wait(() => scores().length === 2, "猜好");
    const wrote: string[] = [];
    vi.stubGlobal("navigator", Object.create(navigator, { userAgent: { value: "Macintosh" }, clipboard: { value: { writeText: async (t: string) => void wrote.push(t) } } }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await act(async () => box.querySelector<HTMLInputElement>('[aria-label="要剪「第一支」"]')!.click());
    await click("交給 Claude 剪 1 支");
    await wait(() => wrote.length, "指令");
    expect(wrote[0]).toContain("長片：定稿");
    expect(wrote[0]).toContain("第10句\nBaris 10");
    expect(JSON.parse(wrote[0].match(/\nranges：(.*)/)![1])).toEqual([{ start: 30, end: 48 }, { start: 54, end: 63 }]);
    await go("#/history");
    await go("#/clips");
    await wait(() => titles().length === 2, "換頁回來還在");
    await put(new File([srt()], "同一份換了名字.srt"));
    await wait(() => text().includes("同一份換了名字・"), "再放一次");
    expect(titles()).toEqual(["第一支", "第二支"]);
    expect(box.querySelector<HTMLInputElement>('[aria-label="要剪「第一支」"]')!.checked).toBe(true);
    expect(asked).toHaveLength(1);
    // 沒有影片：看得到怎麼拼，請人放影片
    await act(async () => box.querySelector<HTMLButtonElement>(".play")!.click());
    expect(box.querySelectorAll(".clip-lines input:checked")).toHaveLength(9);
    expect(text()).toContain("放影片就能照這個拼法預覽");
    await put(new File(["x"], "長片.mp4", { type: "video/mp4" }), 1);
    await wait(() => box.querySelector(".clip-cut video"), "有影片就能播");
  });

  it("放錯格子也認得；讀不到字幕說清楚；換一份字幕不會留著上一份挑的", async () => {
    await put(new File([srt()], "a.srt"), 1);
    await wait(() => text().includes("a・100 句"), "放在影片那格");
    await click("用 key 直接挑");
    await wait(() => titles().length === 2, "挑好");
    await put(new File(["這不是字幕"], "b.srt"));
    await wait(() => box.querySelector(".alert.error"), "說讀不到");
    expect(titles()).toEqual([]);
    await put(new File([srt(90)], "c.srt"));
    await wait(() => btn("用 key 直接挑"), "新的一份還沒挑");
    expect(box.querySelector(".alert.error")).toBeNull();
  });

  it("放了頻道成績：挑好就先看得到，接著標出看好幾分和以前類似的；等的時候改的不會被蓋掉；失敗不影響挑好的", async () => {
    const file = JSON.stringify({ format: "atsub-past-shorts", version: 1, name: "西西歪", until: "2026-12-10", model: "m", dims: 3, rows: [["移民官查護照", "2026-01-01", 80, "https://y/1"], ["印度人的家", "2026-01-02", 97, null]], vectors: btoa(String.fromCharCode(127, 0, 0, 0, 127, 0)) });
    await put(new File(["{}"], "錯的.json"));
    await wait(() => text().includes("不是頻道成績檔"), "說不對");
    await put(new File([file], "成績.json"));
    await wait(() => text().includes("西西歪 2 支短片，到 2026-12-10"), "放好");
    await put(new File([srt(120)], "新的一集.srt"));
    let go = () => {};
    guess.hold = new Promise<void>((r) => (go = r));
    await click("CCY 節目");
    await click("用 key 直接挑");
    await wait(() => titles().length === 2 && text().includes("正在猜哪支會紅"), "挑好、還在比");
    await act(async () => box.querySelector<HTMLInputElement>('[aria-label="要剪「第二支」"]')!.click());
    await act(async () => go());
    await wait(() => text().includes("看好 81"), "比好");
    expect(scores()).toEqual(["看好 81", "看好 35"]);
    expect(box.querySelector<HTMLInputElement>('[aria-label="要剪「第二支」"]')!.checked).toBe(true);
    await act(async () => box.querySelector<HTMLButtonElement>(".play")!.click());
    expect(box.querySelector(".like")!.textContent).toContain("贏過 80% 移民官查護照");
    // 重開還在，不用再比
    await go2("#/history");
    await go2("#/clips");
    await wait(() => text().includes("看好 81"), "還在");
    // 比的時候出錯：挑好的留著，可以再按
    vi.spyOn(window, "confirm").mockReturnValue(true);
    guess = { fail: true };
    await click("重新挑");
    await click("用 key 直接挑");
    await wait(() => text().includes("短片挑好了，但猜哪支會紅沒有成功"), "說清楚");
    expect(titles()).toEqual(["第一支", "第二支"]);
    guess = {};
    await click("猜哪支會紅");
    await wait(() => text().includes("看好 81"), "再按就好");
    await click("拿掉");
    await wait(() => text().includes("放一次，會列出以前類似的"), "拿掉了");
  });

  it("片頭預告：貼回答、照正片順序列出來、先勾 30 秒；改順序、拿掉一段，交給 Claude 的就是那樣", async () => {
    clearKeys();
    let board = "";
    const clipboard = { writeText: async (t: string) => void (board = t), readText: async () => board };
    vi.stubGlobal("navigator", Object.create(navigator, { userAgent: { value: "Macintosh" }, clipboard: { value: clipboard } }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await put(new File([srt(110)], "預告的一集.srt"));
    await click("CCY 節目");
    const teaser = () => box.querySelector<HTMLElement>(".highlights.teaser")!;
    const tap = (label: string) => act(async () => [...teaser().querySelectorAll("button")].find((b) => b.textContent!.includes(label) || b.getAttribute("aria-label") === label)!.click());
    await wait(() => teaser(), "片頭預告");
    await tap("請 Claude 挑預告");
    await wait(() => board.includes("片頭預告"), "複製指令");
    expect(board).toContain("109|第109句");
    const code = board.match(/"for":"(\w+)"/)![1];
    // 貼成挑短片的回答：說清楚
    board = JSON.stringify({ for: code, clips: [] });
    await tap("貼上 Claude 的回答");
    await wait(() => teaser().textContent!.includes("這是「挑短片」的回答"), "說貼錯了");
    const seg = (from: number, to: number) => ({ from, to, why: `第${from}` });
    board = "```json\n" + JSON.stringify({ for: code, teaser: [seg(60, 63), seg(10, 12), seg(30, 32), seg(61, 62), seg(80, 83), seg(90, 93)] }) + "\n```";
    await tap("貼上 Claude 的回答");
    const rows = () => [...teaser().querySelectorAll("ol > li")].map((li) => [li.querySelector("strong")!.textContent!.split(" / ")[0], li.querySelector("input")!.checked]);
    await wait(() => teaser().querySelector("ol > li strong"), "列出來");
    // 和前面重疊的（61–62）不要；照正片順序排
    expect(rows().map((r) => r[0])).toEqual(["第10句", "第30句", "第60句", "第80句", "第90句"]);
    expect(rows().filter((r) => r[1]).length).toBeGreaterThan(1);
    expect(rows().find((r) => r[0] === "第60句")![1]).toBe(true);
    // 只留兩段，把後面的搬到最前面
    for (const li of teaser().querySelectorAll("ol > li")) if (li.querySelector("input")!.checked !== /第10句|第60句/.test(li.textContent!)) await act(async () => li.querySelector("input")!.click());
    await act(async () => teaser().querySelectorAll<HTMLButtonElement>('[aria-label="往前移"]')[2].click());
    await act(async () => teaser().querySelectorAll<HTMLButtonElement>('[aria-label="往前移"]')[1].click());
    await tap("交給 Claude 接好");
    await wait(() => board.includes("build_teaser"), "交給 Claude");
    const sent = JSON.parse(board.match(/segments：(\[.*\])/)![1]) as { start: number; end: number; label: string }[];
    expect(sent.map((x) => x.label.slice(0, 5))).toEqual(["第60句 ".trim().slice(0, 5), "第10句 ".trim().slice(0, 5)].map((x) => expect.stringContaining(x)));
    expect(sent[0].start).toBeGreaterThan(sent[1].end);
    // 存好了：同一份再放一次還在
    await put(new File([srt(110)], "同一集預告.srt"));
    await wait(() => text().includes("同一集預告・"), "再放一次");
    expect(rows().filter((r) => r[1]).map((r) => r[0])).toEqual(["第60句", "第10句"]);
  });
  it("沒有 key 也能挑：複製指令、打開 Claude，把回答貼回來就列出來；貼錯了說清楚", async () => {
    clearKeys();
    let board = "";
    const opened: string[] = [];
    const clipboard = { writeText: async (t: string) => void (board = t), readText: async () => board };
    vi.stubGlobal("navigator", Object.create(navigator, { userAgent: { value: "Macintosh" }, clipboard: { value: clipboard } }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { opened.push(this.href); });
    await put(new File([srt(110)], "免費的一集.srt"));
    await click("CCY 節目");
    await wait(() => btn("請 Claude 挑短片"), "第一步");
    expect(btn("用 key 直接挑")).toBeUndefined();
    await click("請 Claude 挑短片");
    await wait(() => opened.length, "打開 Claude");
    expect(opened[0]).toMatch(/^claude:\/\/claude\.ai\/new/);
    const prompt = board;
    expect(prompt).toContain("109|第109句");
    expect(prompt).not.toContain("Baris 10");
    // 還沒複製回答就按貼上：剪貼簿裡還是指令
    await click("貼上 Claude 的回答");
    await wait(() => text().includes("不是它的回答"), "說貼錯了");
    const code = prompt.match(/"for":"(\w+)"/)![1];
    const answer = (c: string) => "好的，挑好了：\n```json\n" + JSON.stringify({ for: c, clips: PICK.map((p, i) => ({ ...p, score: [72, 41][i] })) }, null, 1) + "\n```";
    board = answer("別的");
    await click("貼上 Claude 的回答");
    await wait(() => text().includes("另一份字幕的回答"), "認得不是這一集");
    expect(titles()).toEqual([]);
    board = answer(code);
    await click("貼上 Claude 的回答");
    await wait(() => titles().length === 2, "列出來");
    expect(scores()).toEqual(["看好 72", "看好 41"]);
    expect(box.querySelector(".highlights:not(.teaser) > .ask-claude")).toBeNull();
    expect(asked).toHaveLength(0);
    // 瀏覽器不給讀剪貼簿：自己貼。改過的要先問才換掉
    await act(async () => box.querySelector<HTMLInputElement>('[aria-label="要剪「第一支」"]')!.click());
    await click("重新挑");
    // 還在等人按允許：說得出來，也給一格自己貼
    let allow = (_t: string) => {};
    clipboard.readText = () => new Promise<string>((ok) => (allow = ok));
    await click("貼上 Claude 的回答");
    expect(box.querySelector("textarea")).toBeNull();
    await wait(() => text().includes("請按左上角的「允許」"), "說在等什麼");
    expect(box.querySelector("textarea")).not.toBeNull();
    await act(async () => allow(prompt));
    await wait(() => !text().includes("請按左上角的「允許」") && text().includes("不是它的回答"), "允許了就照收");
    clipboard.readText = async () => { throw new Error("NotAllowedError"); };
    await click("貼上 Claude 的回答");
    await wait(() => box.querySelector("textarea"), "一格自己貼");
    const paste = (t: string) =>
      act(async () => {
        const el = box.querySelector("textarea")!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, t);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    const swapped = answer(code).replace("第一支", "換一支");
    await paste(swapped);
    expect(titles()).toEqual(["第一支", "第二支"]);
    ask.mockReturnValue(true);
    clipboard.readText = () => new Promise<string>((ok) => (allow = ok));
    await click("貼上 Claude 的回答");
    await paste(swapped);
    await wait(() => titles()[0] === "換一支", "換掉");
    await act(async () => allow(answer(code)));
    await nap(50);
    expect(titles()[0]).toBe("換一支");
    // 存好了：同一份再放一次還在
    await put(new File([srt(110)], "同一集.srt"));
    await wait(() => text().includes("同一集・"), "再放一次");
    expect(titles()).toEqual(["換一支", "第二支"]);
    ask.mockRestore();
  });

  it("以前在這裡做好的長片可以直接用，挑過的也帶過來；短片不列", async () => {
    const cues = Array.from({ length: 100 }, (_, i) => ({ start: i * 3, end: i * 3 + 3, text: `第${i}句` }));
    const entry = (id: string, n: number, highlights?: unknown) => recordHistory({ id, tool: "transcribe", sourceName: `${id}.mp4`, lines: n, files: [{ label: "SRT", name: "x.srt", content: srt(n) }], data: { kind: "transcribe", cues: cues.slice(0, n), fileName: `${id}.mp4`, fileSize: 1, fileModified: 1, presetId: "ccy-long", language: "zh", mode: "opus", ...(highlights ? { highlights } : {}) } } as never);
    await entry("長的一集", 100, [{ start: 30, end: 60, title: "以前挑的", why: "" }]);
    await entry("一支短片", 10);
    await go("#/history");
    await go("#/clips");
    // 前一個測試留著的先換掉
    if (!btn("長的一集")) await put(new File(["壞的"], "壞.srt"));
    await wait(() => btn("長的一集"), "列出做過的");
    expect(btn("一支短片")).toBeUndefined();
    await click("長的一集");
    await wait(() => titles()[0] === "以前挑的", "帶過來");
    expect(asked).toHaveLength(0);
  });
});

describe("挑短片的字幕來源", () => {
  it("雙語拿中文那一行；去掉字色；時間照順序；空的不要", () => {
    const l = linesFromSrt(`1\n00:00:05,000 --> 00:00:06,500\n<font color=#FFFF00>Selamat pagi</font>\n<font color=#FFFF00>早安</font>\n\n2\n00:00:01,000 --> 00:00:02,000\nhello\n`);
    expect(l).toEqual([{ start: 1, end: 2, rows: ["hello"] }, { start: 5, end: 6.5, rows: ["Selamat pagi", "早安"] }]);
    expect(l.map((x) => mainRow(x.rows))).toEqual(["hello", "早安"]);
  });

  it("專案裡好幾條時間軸：短片、只有幾句的不算；影片長度只對得上一條就不用問，不然照句數排", () => {
    const seq = (name: string, n: number, step = 3) => ({ name, cues: Array.from({ length: n }, (_, i) => ({ start: i * step, end: i * step + step, text: "字" })) });
    const all = [seq("short", 30), seq("full_0901", 400), seq("full_0909", 380), seq("highlight", 10), seq("maybe", 3, 240)];
    expect(longSequences(all, 1141).map((s) => s.name)).toEqual(["full_0909"]);
    expect(longSequences(all, 310).map((s) => s.name)).toEqual(["full_0901", "full_0909"]);
    expect(longSequences([...all, seq("full_0909 Copy", 379)], 1141).map((s) => s.name)).toEqual(["full_0909", "full_0909 Copy", "full_0901"]);
    expect(longSequences(all, null).map((s) => s.name)).toEqual(["full_0901", "full_0909"]);
    expect(longSequences([seq("short", 30)], null).map((s) => s.name)).toEqual(["short"]);
  });
});
