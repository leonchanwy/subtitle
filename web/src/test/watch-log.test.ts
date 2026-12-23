// 「看一遍」的自動紀錄：同一句記兩次、復原再停、紀錄頁留得住。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportAll, getEntry, importAll, recordTranscribe } from "../lib/history";
import { setBackend } from "../lib/store";
import { stopFrom, stopsFor } from "../lib/watch";
import { NO_WATCH, type WatchLog, addSeconds, countWatch, noteLine, redoLines, undoLines, watchSays } from "../lib/watchLog";
import type { SavedWork } from "../lib/work";

beforeEach(() => setBackend(null));
afterEach(() => setBackend(null));

const line = (id: string, from: Parameters<typeof noteLine>[1]["from"], did: "ok" | "edit", sec?: number) => ({ id, t: 1, from, did, ...(sec === undefined ? {} : { sec }) });

describe("記一句", () => {
  it("改完又按沒問題還是改過；重聽再改一次不會變成自己聽到的", () => {
    let l = noteLine(NO_WATCH, line("a", ["claude"], "edit", 8.4));
    l = noteLine(l, line("a", [], "edit"));
    l = noteLine(l, line("a", ["claude"], "ok", 3));
    expect(l.lines).toEqual([{ id: "a", t: 1, from: ["claude"], did: "edit", sec: 3 }]);
    expect(countWatch(l)).toEqual({ stops: 1, fixed: 1, own: 0, claude: { stops: 1, fixed: 1 } });
  });
  it("改錯了按復原、或打回原本的字：不算改；標過的還是算停過", () => {
    const own = noteLine(NO_WATCH, { ...line("a", [], "edit"), was: "好", now: "壞" });
    expect(countWatch(own).own).toBe(1);
    expect(undoLines(own, [{ id: "a", start: 1, text: "好" }]).lines).toEqual([]);
    expect(undoLines(own, [{ id: "a", start: 1, text: "壞" }])).toBe(own);
    expect(noteLine(own, { ...line("a", [], "edit"), was: "壞", now: "好" }).lines).toEqual([]);
    // 重做：放回來
    expect(redoLines(NO_WATCH, own.lines, [{ id: "a", start: 1, text: "壞" }]).lines).toEqual(own.lines);
    expect(redoLines(own, own.lines, [{ id: "a", start: 1, text: "壞" }])).toBe(own);
    const flagged = noteLine(noteLine(NO_WATCH, { ...line("b", ["site"], "edit"), was: "好", now: "壞" }), { ...line("b", [], "edit"), was: "壞", now: "好" });
    expect(countWatch(flagged)).toMatchObject({ stops: 1, fixed: 0, own: 0 });
    expect(addSeconds(NO_WATCH, 0)).toBe(NO_WATCH);
  });
  it("說法：看不到一分鐘不說；Claude 找的只在紀錄頁分開說", () => {
    const l: WatchLog = { sec: 1260, lines: [line("a", ["site"], "ok"), line("b", ["claude"], "edit"), line("c", [], "edit")] };
    expect(watchSays({ ...l, sec: 59 })).toBe("");
    expect(watchSays(undefined)).toBe("");
    expect(watchSays(l)).toBe("看了 21 分鐘，停 2 次改了 1 句，自己聽到再改 1 句");
    expect(watchSays(l, true)).toBe("看了 21 分鐘，停 2 次改了 1 句，其中 Claude 找的 1 次改了 1 句，自己聽到再改 1 句");
  });
  it("誰標的和停下來的說明是同一份", () => {
    const cues = [{ id: "a", start: 1, end: 2, text: "十五個字的句子", langUnsure: true }, { id: "b", start: 2, end: 3, text: "好" }];
    const args = [cues, [{ i: 0, kind: "zhLong", msg: "太長" }], new Set<string>(), true, [{ key: "b|好", why: "怪", text: "" }]] as Parameters<typeof stopsFor>;
    expect([...stopsFor(...args)]).toEqual([[0, "分不出這句講的是哪種語言；太長"], [1, "Claude 覺得怪：怪"]]);
    expect(stopFrom(0, ...args)).toEqual(["site", "check"]);
    expect(stopFrom(1, ...args)).toEqual(["claude"]);
    expect(stopFrom(9, ...args)).toEqual([]);
  });
});

describe("跟著紀錄走", () => {
  const work = (watched?: WatchLog): SavedWork => ({ v: 1, id: "w1", savedAt: 1, fileName: "a.mp4", fileSize: 1, fileModified: 1, step: 4, presetId: "ccy-long", language: "zh", mode: "opus", cues: [{ start: 0, end: 1, text: "好" }], downloaded: true, ...(watched ? { watched } : {}) });
  it("下載時記進紀錄；再下載一次沒帶的不會弄丟；匯出帶得走", async () => {
    const log: WatchLog = { sec: 600, lines: [line("a", ["claude"], "edit", 5)] };
    const e = await recordTranscribe(work(log));
    expect(e.watched).toEqual(log);
    expect((await recordTranscribe(work())).watched).toEqual(log);
    const out = JSON.stringify(await exportAll());
    setBackend(null);
    localStorage.clear();
    await importAll(out);
    expect((await getEntry(e.id))?.watched).toEqual(log);
  });
});
