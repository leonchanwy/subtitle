// 紀錄：儲存層、紀錄的新增更新搜尋改名刪除、匯出匯入、保留上限、舊存檔搬移、紀錄頁的操作、各工具做完會存進紀錄
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import {
  type HistoryEntry,
  type NewEntry,
  clearHistory,
  exportAll,
  getEntry,
  historyStatus,
  importAll,
  listHistory,
  recordHistory,
  recordTranslate,
  removeEntry,
  renameEntry,
  searchHistory,
  setLimit,
} from "../lib/history";
import { setKey, clearKeys } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { bringBack, kvDelete, kvGet, kvList, kvSet, localStorageBackend, memoryBackend, setBackend } from "../lib/store";
import { LEGACY_KEY, WORK_KEY, clearWork, hydrateWork, loadWork, markDownloaded, saveWork, workSaved, workStoredFor } from "../lib/work";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const cues = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 0.9, text: `自己編的第 ${i + 1} 句` }));
const work = { fileName: "ep1.mp4", fileSize: 1000, fileModified: 1, step: 4, presetId: "ccy-long", language: "zh", mode: "rule", cues: cues(3), result: null, second: null, downloaded: false };

function entry(id: string, over: Partial<NewEntry> = {}): NewEntry {
  return { id, tool: "timesync", sourceName: `${id}.srt`, lines: 2, files: [{ label: "SRT", name: `${id}.srt`, content: `1\n00:00:00,000 --> 00:00:01,000\n${id}\n` }], ...over };
}

beforeEach(() => {
  setBackend(memoryBackend());
});
afterEach(async () => {
  clearWork();
  await workSaved();
  setBackend(null);
});

describe("自動存檔只有一格", () => {
  it("換做別支影片時，上一支還沒下載就先放進紀錄；下載過的、同一支影片不重複放", async () => {
    saveWork(work);
    saveWork({ ...work, cues: cues(2) });
    await workSaved();
    expect(await listHistory()).toHaveLength(0);
    saveWork({ ...work, fileName: "ep2.mp4", fileSize: 2, downloaded: true });
    await workSaved();
    expect((await listHistory()).map((e) => [e.sourceName, e.lines])).toEqual([["ep1.mp4", 2]]);
    saveWork({ ...work, fileName: "ep3.mp4", fileSize: 3 });
    await workSaved();
    expect(await listHistory()).toHaveLength(1);
    expect(await workStoredFor(new File(["xxx"], "ep3.mp4", { lastModified: 1 }))).toBe(true);
    expect(await workStoredFor(new File(["x"], "別支.mp4", { lastModified: 1 }))).toBe(false);
  });
});

describe("儲存層", () => {
  it("記憶體版本：存、讀、依前綴列出、刪除、清空；任意 JSON 值", async () => {
    await kvSet("cut.a", { times: [1.5, 2] });
    await kvSet("cut.b", [1, "二", null]);
    await kvSet("other", "x");
    expect(await kvGet("cut.a")).toEqual({ times: [1.5, 2] });
    expect((await kvList("cut.")).map(([k]) => k).sort()).toEqual(["cut.a", "cut.b"]);
    await kvDelete("cut.a");
    expect(await kvGet("cut.a")).toBeUndefined();
    expect(await kvList()).toHaveLength(2);
  });
  it("拿出來的資料改了不會改到存的", async () => {
    await kvSet("k", { a: 1 });
    const v = (await kvGet<{ a: number }>("k"))!;
    v.a = 2;
    expect(await kvGet("k")).toEqual({ a: 1 });
  });
  it("退回 localStorage 時也一樣能用，而且只動自己的 key", async () => {
    localStorage.setItem("atsub.preset", "ccy-long");
    const b = localStorageBackend();
    await b.put("kv", "cut.x", { n: 1 });
    await b.put("history", "h1", { id: "h1" });
    expect(await b.entries("kv", "cut.")).toEqual([["cut.x", { n: 1 }]]);
    await b.clear("history");
    expect(await b.entries("history")).toEqual([]);
    expect(await b.get("kv", "cut.x")).toEqual({ n: 1 });
    expect(localStorage.getItem("atsub.preset")).toBe("ccy-long");
    await b.clear("kv");
    localStorage.removeItem("atsub.preset");
  });

  it("資料庫暫時打不開時存在 localStorage 的會搬回來；比較新的留著，分不出來的兩份都留", async () => {
    const db = memoryBackend();
    const ls = localStorageBackend();
    await db.put("history", "both", { id: "both", updatedAt: 5, title: "舊" });
    await db.put("history", "newer", { id: "newer", updatedAt: 9, title: "資料庫的" });
    await db.put("kv", "work", { id: "A", savedAt: 1 });
    await ls.put("history", "lost", { id: "lost", updatedAt: 3 });
    await ls.put("history", "both", { id: "both", updatedAt: 6, title: "新" });
    await ls.put("history", "newer", { id: "newer", updatedAt: 2, title: "備用的" });
    await ls.put("kv", "work", { id: "B", savedAt: 2 });
    await bringBack(db, ls);
    expect(await db.get("history", "lost")).toEqual({ id: "lost", updatedAt: 3 });
    expect(await db.get("history", "both")).toMatchObject({ title: "新" });
    expect(await db.get("history", "newer")).toMatchObject({ title: "資料庫的" });
    expect(await ls.entries("history")).toEqual([]);
    // 正在做的是另一集：不能蓋掉，也不能丟掉
    expect(await db.get("kv", "work")).toMatchObject({ id: "A" });
    expect(await ls.get("kv", "work")).toMatchObject({ id: "B" });
    // 存不進資料庫：備用的那份要留著
    await ls.put("history", "full", { id: "full", updatedAt: 1 });
    await bringBack({ ...db, put: () => Promise.reject(new Error("滿了")) }, ls);
    expect(await ls.get("history", "full")).toBeTruthy();
    await ls.clear("history");
    await ls.clear("kv");
  });
});

describe("紀錄", () => {
  it("新增後同一個編號再存是更新同一筆，保留改過的名稱和建立時間", async () => {
    const a = await recordHistory(entry("a"));
    expect(a.title).toBe("a");
    await renameEntry("a", "  第一集定稿  ");
    await new Promise((r) => setTimeout(r, 5));
    const b = await recordHistory(entry("a", { lines: 9 }));
    expect(b.title).toBe("第一集定稿");
    expect(b.createdAt).toBe(a.createdAt);
    expect(b.updatedAt).toBeGreaterThan(a.updatedAt);
    expect(await listHistory()).toHaveLength(1);
    expect((await getEntry("a"))!.lines).toBe(9);
  });
  it("依時間列出（新的在前），可以搜尋檔名、名稱、工具，刪除和全部清除", async () => {
    await recordHistory(entry("海邊訪談"));
    await new Promise((r) => setTimeout(r, 5));
    await recordHistory(entry("夜市", { tool: "resize" }));
    const all = await listHistory();
    expect(all.map((e) => e.id)).toEqual(["夜市", "海邊訪談"]);
    expect(searchHistory(all, "海邊").map((e) => e.id)).toEqual(["海邊訪談"]);
    expect(searchHistory(all, "雙語字幕大小").map((e) => e.id)).toEqual(["夜市"]);
    expect(searchHistory(all, "SRT 夜市").map((e) => e.id)).toEqual(["夜市"]);
    expect(searchHistory(all, "  ")).toHaveLength(2);
    await removeEntry("夜市");
    expect((await listHistory()).map((e) => e.id)).toEqual(["海邊訪談"]);
    await clearHistory();
    expect(await listHistory()).toEqual([]);
  });
  it("同一份來源和語言翻兩次只有一筆；換了語言是另一筆", async () => {
    const subs = [{ id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "你好" }];
    const r = { subs, trans: [{ original: "你好", 馬來語: "Helo", 英文: "Hello" }], lang1: "馬來語", lang2: "英文", name: "ep1", standard: false, mixed: false };
    await recordTranslate(r, "Claude claude-opus-5-5");
    await recordTranslate(r, "Claude claude-opus-5-5");
    expect(await listHistory()).toHaveLength(1);
    await recordTranslate({ ...r, lang2: "日文" });
    expect(await listHistory()).toHaveLength(2);
  });
  it("匯出成有格式和版本的 JSON，匯入時合併：新的加進來、比較新的覆蓋、一樣或比較舊的跳過、壞的略過", async () => {
    await recordHistory(entry("a"));
    await recordHistory(entry("b"));
    const backup = await exportAll();
    expect(backup.format).toBe("atsub-history");
    expect(backup.version).toBe(1);
    expect(backup.entries).toHaveLength(2);
    const newer: HistoryEntry = { ...backup.entries.find((e) => e.id === "a")!, title: "備份裡改過", updatedAt: Date.now() + 1000 };
    const c: HistoryEntry = { ...backup.entries[0], id: "c" };
    await clearHistory();
    await recordHistory(entry("a"));
    await recordHistory(entry("b"));
    const r = await importAll(JSON.stringify({ ...backup, entries: [newer, backup.entries.find((e) => e.id === "b"), c, { id: 3 }] }));
    expect(r).toEqual({ added: 1, updated: 1, skipped: 1, invalid: 1 });
    expect((await getEntry("a"))!.title).toBe("備份裡改過");
    expect(await listHistory()).toHaveLength(3);
    await expect(importAll("{ 不是 JSON")).rejects.toThrow("不是 Audit 網頁版的紀錄備份");
    await expect(importAll(JSON.stringify({ format: "別的", entries: [] }))).rejects.toThrow("不是 Audit 網頁版的紀錄備份");
    await expect(importAll(JSON.stringify({ format: "atsub-history", version: 99, entries: [] }))).rejects.toThrow("比較新的版本");
  });
  it("超過保留上限：新的照存、不刪舊的，狀態標出超過；快到上限也會標出", async () => {
    await setLimit(3);
    for (const id of ["a", "b", "c"]) await recordHistory(entry(id));
    let s = await historyStatus();
    expect(s).toMatchObject({ count: 3, limit: 3, over: false, near: true });
    await recordHistory(entry("d"));
    s = await historyStatus();
    expect(s).toMatchObject({ count: 4, limit: 3, over: true, near: false });
    expect(await listHistory()).toHaveLength(4);
    expect(s.usage.bytes).toBeGreaterThan(0);
    expect(s.usage.kind).toBe("memory");
  });
});

describe("自動存檔和紀錄共用同一套儲存", () => {
  it("舊版存在 localStorage 的自動存檔會搬進資料庫，搬完刪掉舊的", async () => {
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ ...work, v: 1, savedAt: 123 }));
    await hydrateWork();
    expect(loadWork()!.cues).toHaveLength(3);
    expect(loadWork()!.id).toBeTruthy();
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    expect((await kvGet<{ fileName: string }>(WORK_KEY))!.fileName).toBe("ep1.mp4");
  });
  it("資料庫裡的比較新就留資料庫的", async () => {
    await kvSet(WORK_KEY, { ...work, v: 1, id: "w1", savedAt: 999, cues: cues(5) });
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ ...work, v: 1, savedAt: 1 }));
    await hydrateWork();
    expect(loadWork()!.cues).toHaveLength(5);
    expect(loadWork()!.id).toBe("w1");
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });
  it("存檔寫進資料庫；同一支影片延用同一個編號，換影片換編號；清掉會從資料庫刪掉", async () => {
    saveWork(work);
    const id = loadWork()!.id;
    saveWork({ ...work, step: 5 });
    expect(loadWork()!.id).toBe(id);
    await workSaved();
    expect((await kvGet<{ step: number }>(WORK_KEY))!.step).toBe(5);
    saveWork({ ...work, fileName: "ep2.mp4" });
    expect(loadWork()!.id).not.toBe(id);
    clearWork();
    await workSaved();
    expect(await kvGet(WORK_KEY)).toBeUndefined();
  });
  it("下載字幕會存進紀錄；再下載一次是更新同一筆", async () => {
    saveWork(work);
    await markDownloaded({ srt: "1\n00:00:00,000 --> 00:00:00,900\n下載的版本\n", service: "ElevenLabs scribe_v2" }, 0);
    let list = await listHistory();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ tool: "transcribe", sourceName: "ep1.mp4", lines: 3, service: "ElevenLabs scribe_v2", preset: "ccy-long" });
    expect(list[0].files[0].content).toContain("下載的版本");
    expect(loadWork()!.downloaded).toBe(true);
    saveWork({ ...work, cues: cues(4) });
    await markDownloaded(undefined, 0);
    list = await listHistory();
    expect(list).toHaveLength(1);
    expect(list[0].lines).toBe(4);
  });
  it("下載時自動存檔還是別支影片：不會記錯", async () => {
    saveWork(work);
    await markDownloaded({ fileName: "別支.mp4" }, 0);
    expect(await listHistory()).toEqual([]);
  });
});

// ---------- 介面 ----------

let container: HTMLDivElement;
let root: Root;
let downloads: { name: string; text: string }[];
const realCreate = URL.createObjectURL;
const realClick = HTMLAnchorElement.prototype.click;
const realConfirm = window.confirm;

async function go(hash: string) {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await new Promise((r) => setTimeout(r, 30));
  });
}
const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 400));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
};
const btn = (label: string, scope: ParentNode = container) => Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent!.trim() === label);
const click = async (el: HTMLElement | undefined) => {
  if (!el) throw new Error("找不到按鈕：" + container.textContent?.slice(0, 300));
  await act(async () => el.click());
};
const item = (title: string) => Array.from(container.querySelectorAll<HTMLElement>(".history-item")).find((li) => li.querySelector(".history-title")?.textContent === title);
const setInput = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const pickFile = async (input: HTMLInputElement, file: File) => {
  await act(async () => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("紀錄頁", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    downloads = [];
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = (b: Blob) => {
      const u = `blob:test/${blobs.size}`;
      blobs.set(u, b);
      return u;
    };
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      const b = blobs.get(this.href);
      if (!b || !this.download) return realClick.call(this);
      const name = this.download;
      void b.text().then((text) => downloads.push({ name, text }));
    };
    window.confirm = () => true;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    URL.createObjectURL = realCreate;
    HTMLAnchorElement.prototype.click = realClick;
    window.confirm = realConfirm;
    window.location.hash = "";
    clearKeys();
    setClientOverridesForTests({});
  });

  const subs = [
    { id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "今天天氣很好" },
    { id: "2", timestamp: "00:00:01,000 --> 00:00:02,000", text: "我們去散步" },
  ];
  const translated = {
    subs,
    trans: subs.map((s) => ({ original: s.text, 馬來語: `MS ${s.id}`, 英文: `EN ${s.id}` })),
    lang1: "馬來語",
    lang2: "英文",
    name: "散步",
    standard: false,
    mixed: false,
  };

  it("說明存在哪裡、列出紀錄、搜尋、下載各種格式、改名、刪除；選單有紀錄", async () => {
    await recordTranslate(translated, "Claude claude-opus-5-5");
    await recordHistory(entry("夜市同步"));
    await go("#/history");
    await wait(() => !!item("散步"));
    expect(container.textContent).toContain("這台電腦的這個瀏覽器");
    expect(container.textContent).toContain("清除瀏覽資料、用無痕模式");
    expect(container.textContent).toContain("保留上限 50 筆");
    expect(container.querySelector('nav a[href="#/history"]')!.textContent).toContain("紀錄");
    const li = item("散步")!;
    expect(li.textContent).toContain("雙語字幕翻譯");
    expect(li.textContent).toContain("2 句");
    expect(li.textContent).toContain("Claude claude-opus-5-5");

    // 搜尋
    await setInput(container.querySelector<HTMLInputElement>('input[aria-label="搜尋紀錄"]')!, "夜市");
    expect(item("散步")).toBeUndefined();
    expect(item("夜市同步")).toBeTruthy();
    await setInput(container.querySelector<HTMLInputElement>('input[aria-label="搜尋紀錄"]')!, "");

    // 翻譯的紀錄可以選格式下載（和翻譯頁的格式一樣）
    const select = item("散步")!.querySelector<HTMLSelectElement>('select[aria-label="下載格式"]')!;
    expect(Array.from(select.options).map((o) => o.textContent)).toContain("馬來語 + 英文");
    await act(async () => {
      select.value = String(Array.from(select.options).findIndex((o) => o.textContent === "馬來語 + 英文"));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(btn("下載", item("散步")!));
    await wait(() => downloads.length === 1);
    expect(downloads[0].name).toBe("散步_馬來語_英文.srt");
    expect(downloads[0].text).toContain("MS 1\nEN 1");

    // 看內容
    await click(btn("看內容", item("夜市同步")!));
    expect(item("夜市同步")!.querySelector("textarea")!.value).toContain("夜市同步");

    // 改名
    await click(btn("改名", item("夜市同步")!));
    await setInput(container.querySelector<HTMLInputElement>('input[aria-label="新的名稱"]')!, "第二集同步");
    await click(btn("儲存", container.querySelector(".history-rename")!));
    await wait(() => !!item("第二集同步"));
    expect((await getEntry("夜市同步"))!.title).toBe("第二集同步");

    // 刪除（要確認）
    await click(btn("刪除", item("第二集同步")!));
    await wait(() => !item("第二集同步"));
    expect(await listHistory()).toHaveLength(1);
  });

  it("超過上限時明顯提醒，選單也標出要清理，但不會刪掉任何一筆", async () => {
    await setLimit(1);
    await recordHistory(entry("a"));
    await recordHistory(entry("b"));
    await go("#/history");
    await wait(() => !!item("a") && !!item("b"));
    expect(container.textContent).toContain("超過保留上限 1 筆");
    expect(container.textContent).toContain("不會自動刪掉舊的");
    await wait(() => container.querySelector('nav a[href="#/history"]')!.textContent!.includes("請清理"));
    // 把上限調高，提醒就不見
    await setInput(container.querySelector<HTMLInputElement>('input[aria-label="保留上限"]')!, "10");
    await click(btn("儲存上限"));
    await wait(() => !container.textContent!.includes("超過保留上限"));
    expect(await listHistory()).toHaveLength(2);
  });

  it("匯出全部、匯入備份、全部清除（要確認）", async () => {
    await recordHistory(entry("a"));
    await go("#/history");
    await wait(() => !!item("a"));
    await click(btn("匯出全部紀錄"));
    await wait(() => downloads.length === 1);
    expect(downloads[0].name).toMatch(/^Audit網頁版紀錄_\d{8}\.json$/);
    const backup = JSON.parse(downloads[0].text);
    expect(backup).toMatchObject({ format: "atsub-history", version: 1 });

    let asked = "";
    window.confirm = (m?: string) => ((asked = String(m)), false);
    await click(btn("全部清除"));
    expect(asked).toContain("全部 1 筆");
    expect(await listHistory()).toHaveLength(1);
    window.confirm = () => true;
    await click(btn("全部清除"));
    await wait(() => !item("a"));
    expect(container.textContent).toContain("還沒有紀錄");

    await pickFile(container.querySelector<HTMLInputElement>('input[aria-label="匯入紀錄備份"]')!, new File([downloads[0].text], "backup.json", { type: "application/json" }));
    await wait(() => !!item("a"));
    expect(container.textContent).toContain("匯入完成：新增 1 筆");
  });

  it("翻譯的紀錄打開繼續：回到翻譯頁並帶入結果，可以換格式下載", async () => {
    await recordTranslate(translated, "Claude claude-opus-5-5");
    await go("#/history");
    await wait(() => !!item("散步"));
    await click(btn("打開繼續", item("散步")!));
    await wait(() => container.textContent!.includes("從紀錄打開的翻譯結果"));
    expect(window.location.hash).toBe("#/translate");
    expect(container.querySelector<HTMLTextAreaElement>("textarea.preview")!.value).toContain("MS 1");
    expect(btn("下載 SRT")!.disabled).toBe(false);
  });

  it("影音轉字幕的紀錄打開繼續：放回自動存檔，提示選同一支影片回到校對", async () => {
    saveWork(work);
    await markDownloaded(undefined, 0);
    // 之後又開始做別支影片
    saveWork({ ...work, fileName: "ep2.mp4", cues: cues(7) });
    await go("#/history");
    await wait(() => !!item("ep1"));
    expect(container.textContent).toContain("還在做的影音轉字幕");
    expect(container.textContent).toContain("ep2.mp4・7 句");
    await click(btn("打開繼續", item("ep1")!));
    await wait(() => container.textContent!.includes("要接著上次的工作嗎？"));
    expect(container.textContent).toContain("ep1.mp4・3 句");
    expect(container.textContent).toContain("選同一支影片，接著校對");
    // 原本在做的那支沒有不見：存進紀錄了
    expect((await listHistory()).map((e) => e.sourceName).sort()).toEqual(["ep1.mp4", "ep2.mp4"]);
  });

  it("錯字修正做完存進紀錄，從紀錄打開回到修正結果，手動改的地方還在", async () => {
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_i, init) => {
        const body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "1|我們去沙拉越" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    setKey("anthropic", "sk-ant-test");
    await go("#/correct");
    await wait(() => !!container.querySelector("input[type=file]"));
    await pickFile(container.querySelector<HTMLInputElement>("input[type=file]")!, new File(["1\n00:00:00,000 --> 00:00:01,000\n我們去沙拉月\n\n2\n00:00:01,000 --> 00:00:02,000\n好\n\n"], "trip.srt"));
    await wait(() => !!btn("開始修正") && !btn("開始修正")!.disabled);
    await click(btn("開始修正"));
    await wait(() => container.textContent!.includes("找到 1 處修正"));
    let list: HistoryEntry[] = [];
    await wait(() => (void listHistory().then((l) => (list = l)), list.length === 1));
    expect(list[0]).toMatchObject({ tool: "correct", sourceName: "trip.srt", lines: 2 });
    // 手動改一處再下載：紀錄更新
    const ta = container.querySelector<HTMLTextAreaElement>(".change textarea")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(ta, "我們去砂拉越");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(btn("下載修正後的 SRT"));
    await wait(() => (void listHistory().then((l) => (list = l)), list[0]?.files.length === 2));
    expect(list[0].files[0].content).toContain("我們去砂拉越");

    await go("#/history");
    await wait(() => !!item("trip"));
    await click(btn("打開繼續", item("trip")!));
    await wait(() => container.textContent!.includes("從紀錄打開的修正結果"));
    expect(window.location.hash).toBe("#/correct");
    expect(container.querySelector<HTMLTextAreaElement>(".change textarea")!.value).toBe("我們去砂拉越");
  });

  it("時間軸同步和雙語字幕大小做完也會存進紀錄", async () => {
    const xml = readFileSync(resolve(process.cwd(), "src/test/fixtures/edit.xml"), "utf8");
    const srt = readFileSync(resolve(process.cwd(), "src/test/fixtures/sample.srt"));
    await go("#/sync");
    await wait(() => container.querySelectorAll("input[type=file]").length === 2);
    const [xi, si] = Array.from(container.querySelectorAll<HTMLInputElement>("input[type=file]"));
    await pickFile(xi, new File([xml], "edit.xml"));
    await pickFile(si, new File([srt], "sample.srt"));
    await click(btn("開始貼齊"));
    await wait(() => /貼齊了 \d+ 條/.test(container.textContent!));
    let list: HistoryEntry[] = [];
    await wait(() => (void listHistory().then((l) => (list = l)), list.length === 1));
    expect(list[0]).toMatchObject({ tool: "timesync", sourceName: "sample.srt", lines: 45 });
    expect(list[0].files[0].name).toBe("sample_synced.srt");

    await go("#/resize");
    await wait(() => !!container.querySelector("input[type=file]"));
    await pickFile(container.querySelector<HTMLInputElement>("input[type=file]")!, new File(["1\n00:00:00,000 --> 00:00:01,000\n上面\n下面\n"], "bi.srt"));
    await click(btn("做好檔案"));
    await wait(() => container.textContent!.includes("轉換完成"));
    await wait(() => (void listHistory().then((l) => (list = l)), list.length === 2));
    expect(list[0]).toMatchObject({ tool: "resize", sourceName: "bi.srt", lines: 1 });
    expect(list[0].files[0].mime).toBe("application/xml");
  });
});
