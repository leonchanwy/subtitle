// 同一份從 Premiere 打開兩個分頁：一頁花錢請人聽好了，另一頁不知道，存檔不能把付過錢的蓋掉
import { beforeEach, expect, it, vi } from "vitest";
import { type Backend, memoryBackend } from "../lib/store";
import type { SavedWork } from "../lib/work";

let db: Backend;
const tab = async () => {
  vi.resetModules();
  (await import("../lib/store")).setBackend(db);
  const w = await import("../lib/work");
  await w.hydrateWork();
  return w;
};
const work = { fileName: "a.mp3", fileSize: 1, fileModified: 1, step: 2, presetId: "ccy-long", language: "zh", mode: "rule", cues: [{ start: 0, end: 1, text: "你好" }], result: { words: [], segments: [], text: "" }, second: null, downloaded: false } as unknown as SavedWork;
const paid = { words: [{ text: "你好", start: 0, end: 1 }], segments: [], text: "你好", by: { provider: "elevenlabs" as const, model: "scribe_v3" } };
const file = new File(["x"], "a.mp3", { lastModified: 1 });
const tick = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  localStorage.clear();
  db = memoryBackend();
});

it("舊的那一頁再存：付過錢的還在，兩邊都拿得到，不會再付一次", async () => {
  const one = await tab();
  one.saveWork(work);
  await one.workSaved();
  expect(await one.paidEar(file)).toBeNull();
  await tick();
  const two = await tab();
  two.saveWork({ ...two.loadWork()!, second: paid });
  await two.workSaved();
  await tick();
  one.saveWork({ ...work, seen: 3 });
  await one.workSaved();
  expect(await one.paidEar(file)).toEqual(paid);
  expect(one.workState()).toEqual({ failed: false, newer: false });
  expect(await one.paidEar(new File(["y"], "別支.mp3", { lastModified: 1 }))).toBeNull();
});
