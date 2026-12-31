// 瀏覽器的資料庫一時讀不到、太慢、打不開，或空間滿了：做到一半的字幕、現場筆記、填的 key 都不能不見。句子都是編的。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../lib/live/notes";
import { type Backend, bringBack, localStorageBackend, memoryBackend } from "../lib/store";

beforeEach(() => localStorage.clear());
/** 開一個新的分頁：程式從頭載入一次 */
async function tab(be: Backend) {
  vi.resetModules();
  (await import("../lib/store")).setBackend(be);
  return { work: await import("../lib/work"), history: await import("../lib/history"), live: await import("../lib/live/sessions") };
}
const work = (name: string, text: string) => ({ fileName: `${name}.mp4`, fileSize: name.length, fileModified: 1, step: 2, presetId: "ccy-long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text }], downloaded: false });
const old = { ...work("old", "上一集還沒下載的"), v: 1, id: "OLD", savedAt: 1 };

describe("自動存檔只有一格：不知道裡面有上一集的時候，不能直接蓋掉", () => {
  it("打開時資料庫剛好讀不到：接著做新的一集，上一集會進紀錄", async () => {
    const be = memoryBackend();
    await be.put("kv", "work.transcribe", old);
    let n = 0;
    const t = await tab({ ...be, get: (s, k) => (n++ ? be.get(s, k) : Promise.reject(new Error("讀不到"))) });
    await t.work.hydrateWork();
    t.work.saveWork(work("new", "新的一集") as never);
    await t.work.workSaved();
    expect(JSON.stringify(await t.history.listHistory())).toContain("上一集還沒下載的");
    expect(JSON.stringify(await be.get("kv", "work.transcribe"))).toContain("新的一集");
  });
  it("資料庫很慢，還沒讀完就已經存了新的一集：上一集會進紀錄", async () => {
    const be = memoryBackend();
    await be.put("kv", "work.transcribe", old);
    const t = await tab(be);
    const reading = t.work.hydrateWork();
    t.work.saveWork(work("new", "新的一集") as never);
    await reading;
    await t.work.workSaved();
    expect(JSON.stringify(await t.history.listHistory())).toContain("上一集還沒下載的");
    expect(t.work.loadWork()?.cues[0].text).toBe("新的一集");
  });
});

describe("現場筆記：資料庫打不開，先存在別的地方", () => {
  // 測試環境沒有資料庫：有這個名字，程式才分得出「打不開，退到別的地方」
  beforeEach(() => void vi.stubGlobal("indexedDB", {}));
  afterEach(() => void vi.unstubAllGlobals());
  const shoot = { v: 1, id: "abc123", title: "x", createdAt: 1, updatedAt: 1, takes: [], marks: [] };
  const star = (id: string) => (s: Session): Session => ({ ...s, marks: [...s.marks, { id } as Session["marks"][number]] });
  it("另一個分頁把這一場搬回資料庫：這一頁不能當成被刪掉（錄音會跟著清掉），後來記的也要存得到", async () => {
    const ls = localStorageBackend();
    const db = memoryBackend();
    const a = await tab(ls);
    await a.live.loadSessions();
    await a.live.addSession(shoot as never);
    await bringBack(db, ls);
    await a.live.patchSession("abc123", star("m1"));
    await a.live.patchSession("abc123", star("m2"));
    expect(a.live.getSession("abc123")?.marks.map((m) => m.id)).toEqual(["m1", "m2"]);
    await bringBack(db, ls);
    expect(((await db.get("kv", "live.abc123")) as { marks: { id: string }[] }).marks.map((m) => m.id)).toEqual(["m1", "m2"]);
  });
  it("資料庫正常的時候，別的分頁刪了就是刪了，不會又寫回來", async () => {
    const db = memoryBackend();
    const a = await tab({ ...db, kind: "indexeddb" });
    await a.live.loadSessions();
    await a.live.addSession(shoot as never);
    await db.delete("kv", "live.abc123");
    await a.live.patchSession("abc123", star("m1"));
    expect(a.live.getSession("abc123")).toBeUndefined();
    expect(await db.get("kv", "live.abc123")).toBeUndefined();
  });
  it("搬回來的時候兩邊都有：留比較新的", async () => {
    const db: Backend = { ...memoryBackend(), kind: "indexeddb" };
    await db.put("kv", "live.abc123", shoot);
    await localStorageBackend().put("kv", "live.abc123", { ...shoot, updatedAt: 9, marks: [{ id: "後來記的" }] });
    await (await tab(db)).live.loadSessions();
    expect(JSON.stringify(await db.get("kv", "live.abc123"))).toContain("後來記的");
  });
});

it("備份檔裡有一筆壞掉的：略過那一筆，不要放進去之後整個「紀錄」都打不開", async () => {
  const h = await import("../lib/history");
  (await import("../lib/store")).setBackend(memoryBackend());
  const good = { id: "g", tool: "correct", title: "好的一筆", sourceName: "a.srt", lines: 1, createdAt: 1, updatedAt: 1, files: [] };
  const r = await h.importAll(JSON.stringify({ format: h.EXPORT_FORMAT, version: 1, entries: [good, { ...good, id: "b", title: { a: 1 } }] }));
  expect(r).toMatchObject({ added: 1, invalid: 1 });
  expect((await h.listHistory()).map((e) => e.id)).toEqual(["g"]);
});

it("瀏覽器空間滿了：填的 key 這一頁照樣能用，不會打字沒反應", async () => {
  vi.resetModules();
  const k = await import("../lib/keys");
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  k.setKey("openai", "sk-test");
  full.mockRestore();
  expect(k.getKeys().openai).toBe("sk-test");
});
