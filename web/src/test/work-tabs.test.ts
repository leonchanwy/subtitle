// 改好的字不會不見：下載後又改、放定稿、換別集、空間快滿、開兩個分頁。每個「分頁」都把程式從頭載入一次，資料庫是同一個。
// 2026-12-23 合併前請人專門來弄壞，這些情境是那時候留下的（修之前都會丟字）。句子都是編的。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Backend, memoryBackend } from "../lib/store";

const line = (i: number, zh: string, ms = "") => ({ id: `l000${i}`, start: i, end: i + 1, source: zh, lang: "zh", candidates: [], flags: [], status: "reviewed", locked: true, zh: { text: zh }, ...(ms ? { ms: { text: ms } } : {}) });
const ep = (...lines: unknown[]) => ({ v: 1, ranges: null, zhMain: true, terms: [], lines }) as any;
const work = (o: any = {}): any => {
  const e = o.episode ?? ep(line(1, "大家好"), line(2, "吃飯"));
  return { fileName: "ep1.mp4", fileSize: 10, fileModified: 1, step: 3, presetId: "ccy-long", language: "mixed", mode: "opus", cues: e.lines.map((l: any) => ({ id: l.id, start: l.start, end: l.end, text: l.zh!.text })), result: null, second: null, downloaded: false, episode: e, output: { kind: "to", lang: "ms", withZh: true }, ...o };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let be: Backend;
/** 開一個新的分頁：程式從頭載入一次，資料庫是同一個 */
async function tab() {
  vi.resetModules();
  const store = await import("../lib/store");
  store.setBackend(be);
  const w = await import("../lib/work");
  const h = await import("../lib/history");
  const o = (await import("../pages/History")) as any;
  await w.hydrateWork();
  return { w, h, openEntry: o.openEntry as (e: any) => Promise<string>, store };
}
const all = async (h: any) => JSON.stringify((await h.listHistory()).map((e: any) => [e.sourceName, e.files.map((f: any) => f.content), e.data?.cues?.map((c: any) => c.text)]));
beforeEach(() => {
  localStorage.clear();
  be = memoryBackend();
});

describe("一個分頁", () => {
  it("A 下載後又改字 → 在紀錄放剪完的定稿 → 做下一支：後來改的字還在哪裡", async () => {
    const t = await tab();
    t.w.saveWork(work());
    await t.w.markDownloaded({ srt: "第一次下載", fileName: "ep1.mp4" }, 5);
    await wait(5);
    t.w.saveWork(work({ episode: ep(line(1, "後來改好的字"), line(2, "吃飯")) }));
    await t.w.workSaved();
    await wait(5);
    const id = (await t.h.listHistory())[0].id;
    await t.h.setFinalSrt(id, "1\n00:00:01,000 --> 00:00:02,000\n定稿\n");
    t.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await t.w.workSaved();
    const left = (await all(t.h)) + JSON.stringify(await t.store.kvGet("work.transcribe"));
    expect(left).toContain("後來改好的字");
  });
  it("A 下載後又改字 → 挑短片，人去紀錄頁等，挑好了 → 打開別集", async () => {
    const t = await tab();
    t.w.saveWork(work({ fileName: "ep0.mp4", fileSize: 5 }));
    await t.w.markDownloaded({ srt: "零", fileName: "ep0.mp4" }, 5);
    t.w.saveWork(work());
    await t.w.markDownloaded({ srt: "第一次下載", fileName: "ep1.mp4" }, 5);
    await wait(5);
    t.w.saveWork(work({ episode: ep(line(1, "後來改好的字"), line(2, "吃飯")) }));
    await t.w.workSaved();
    await wait(5);
    const f = new File(["x"], "ep1.mp4", { lastModified: 1 });
    Object.defineProperty(f, "size", { value: 10 });
    t.w.saveHighlights(f, [{ title: "x", start: 1, end: 2 } as any]);
    await t.w.workSaved();
    await wait(20);
    const other = (await t.h.listHistory()).find((e: any) => e.sourceName === "ep0.mp4");
    await t.openEntry(other);
    await t.w.workSaved();
    const left = (await all(t.h)) + JSON.stringify(await t.store.kvGet("work.transcribe"));
    expect(left).toContain("後來改好的字");
  });
  it("空間剩一點：A 沒下載，做下一支", async () => {
    const t = await tab();
    const words = Array.from({ length: 12000 }, (_, i) => ({ text: "字", start: i * 0.15, end: i * 0.15 + 0.15, speaker: "s1" }));
    const raw = { text: "", words, segments: [] };
    const lines = Array.from({ length: 1400 }, (_, i) => line(i, i === 3 ? "辛苦改好的字" : `這是第${i}句話`, "Ini terjemahan ujian"));
    t.w.saveWork(work({ episode: ep(...lines), result: raw, second: raw }));
    await t.w.workSaved();
    const used = async () => t.store.sizeOf(await be.entries("kv")) + t.store.sizeOf(await be.entries("history"));
    const now = await used();
    const put = be.put.bind(be);
    const LIMIT = now + 1_200_000; // 還剩 1.2 MB
    be.put = async (s, k, v) => {
      const old = t.store.sizeOf((await be.get(s, k)) ?? "");
      if ((await used()) - old + t.store.sizeOf(v) > LIMIT) throw new DOMException("滿了", "QuotaExceededError");
      return put(s, k, v);
    };
    t.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await t.w.workSaved();
    const left = (await all(t.h)) + JSON.stringify(await t.store.kvGet("work.transcribe"));
    expect(left).toContain("辛苦改好的字");
  });
});

describe("兩個分頁", () => {
  it("分頁二做完 A、改做 B；回到舊的分頁一接著 A 改一個字、再做 C", async () => {
    const one = await tab();
    one.w.saveWork(work());
    await one.w.workSaved();
    const two = await tab();
    await wait(5);
    two.w.saveWork(work({ episode: ep(line(1, "分頁二改好的"), line(2, "分頁二也改了")) }));
    await two.w.markDownloaded({ srt: "分頁二改好的", fileName: "ep1.mp4" }, 5);
    two.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await two.w.workSaved();
    await wait(5);
    one.w.saveWork(work({ seen: 9 }));
    await one.w.workSaved();
    one.w.saveWork(work({ fileName: "ep3.mp4", fileSize: 30 }));
    await one.w.workSaved();
    const left = (await all(one.h)) + JSON.stringify(await one.store.kvGet("work.transcribe"));
    expect(left).toContain("分頁二也改了");
  });
  it("跳出「另一個分頁改過」沒理它，直接換下一支", async () => {
    const one = await tab();
    one.w.saveWork(work());
    await one.w.workSaved();
    const two = await tab();
    await wait(5);
    two.w.saveWork(work({ episode: ep(line(1, "大家好"), line(2, "分頁二也改了")) }));
    await two.w.workSaved();
    await wait(5);
    one.w.saveWork(work({ episode: ep(line(1, "分頁一改的"), line(2, "吃飯")) }));
    await one.w.workSaved();
    one.w.saveWork(work({ fileName: "ep3.mp4", fileSize: 30 }));
    await one.w.workSaved();
    const left = (await all(one.h)) + JSON.stringify(await one.store.kvGet("work.transcribe"));
    expect(left).toContain("分頁一改的");
    expect(left).toContain("分頁二也改了");
  });
  it("分頁一做過 A 又在做 B；分頁二從紀錄打開 A 改字（沒下載）就關掉；分頁一繼續做 B", async () => {
    const one = await tab();
    one.w.saveWork(work());
    await one.w.workSaved();
    one.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await one.w.workSaved();
    const two = await tab();
    await wait(5);
    const a = (await two.h.listHistory()).find((e: any) => e.sourceName === "ep1.mp4");
    await two.openEntry(a);
    two.w.saveWork(work({ episode: ep(line(1, "大家好"), line(2, "分頁二也改了")) }));
    await two.w.workSaved();
    await wait(5);
    one.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20, seen: 5 }));
    await one.w.workSaved();
    const left = (await all(one.h)) + JSON.stringify(await one.store.kvGet("work.transcribe"));
    expect(left).toContain("分頁二也改了");
  });
  it("分頁二做完 B 沒下載就關掉；舊的分頁一對 A 按「不用了」", async () => {
    const one = await tab();
    one.w.saveWork(work());
    await one.w.workSaved();
    const two = await tab();
    await wait(5);
    two.w.saveWork(work({ fileName: "ep2.mp4", fileSize: 20, episode: ep(line(1, "分頁二做的第二集")) }));
    await two.w.workSaved();
    one.w.clearWork();
    await one.w.workSaved();
    const left = (await all(one.h)) + JSON.stringify(await one.store.kvGet("work.transcribe"));
    expect(left).toContain("分頁二做的第二集");
  });
});

it("舊版存檔：沒有編號、沒有這些欄位，也在 localStorage", async () => {
  const { output: _, episode: __, downloaded: ___, ...old } = work();
  await be.put("kv", "work.transcribe", { ...old, v: 1, savedAt: Date.now() - 86400000 });
  localStorage.setItem("atsub.work.transcribe", JSON.stringify({ ...old, v: 1, savedAt: Date.now() - 90000000 }));
  const t = await tab();
  for (let i = 0; i < 30; i++) { t.w.saveWork(work({ episode: ep(line(1, `改${i}`), line(2, "吃飯")) })); if (i % 7 === 0) await t.w.workSaved(); }
  await t.w.workSaved();
  expect(t.w.workState().newer).toBe(false);
});
it("放定稿之後按同一集的「打開繼續」", async () => {
  const t = await tab();
  t.w.saveWork(work()); await t.w.markDownloaded({ srt: "一", fileName: "ep1.mp4" }, 5);
  t.w.saveWork(work({ episode: ep(line(1, "後來改好的"), line(2, "吃飯")) })); await t.w.workSaved();
  const real = Date.now; Date.now = () => real() + 60000; // 一分鐘後放定稿
  const id = (await t.h.listHistory())[0].id; await t.h.setFinalSrt(id, "1\n00:00:01,000 --> 00:00:02,000\n定稿\n");
  await t.openEntry((await t.h.listHistory())[0]); await t.w.workSaved(); Date.now = real;
  const left = JSON.stringify([await t.h.listHistory(), await t.store.kvGet("work.transcribe")]);
  expect(left).toContain("後來改好的");
});
