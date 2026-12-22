// 防止字幕遺失：自動存檔、錯誤畫面
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary, isStaleChunkError, reloadAgain } from "../ErrorScreen";
import { setBusy } from "../lib/busy";
import { clearHistory, listHistory } from "../lib/history";
import { kvSet } from "../lib/store";
import { WORK_KEY, clearWork, loadWork, markDownloaded, sameFile, saveWork, savedSrt, workSaved } from "../lib/work";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const work = {
  fileName: "ep1.mp4",
  fileSize: 3_770_000_000,
  fileModified: 1,
  step: 4,
  presetId: "ccy-long",
  language: "zh",
  mode: "opus",
  cues: Array.from({ length: 1200 }, (_, i) => ({ start: i, end: i + 0.9, text: `第 ${i} 句` })),
  result: { words: [], segments: [], text: "" },
  second: null,
  downloaded: false,
};

afterEach(() => clearWork());

describe("自動存檔", () => {
  it("一千多句也存得下，讀回來一樣，可以轉成 SRT", () => {
    expect(saveWork(work)).toBe(true);
    const w = loadWork()!;
    expect(w.cues).toHaveLength(1200);
    expect(w.step).toBe(4);
    expect(savedSrt(w).split("\n").slice(0, 3)).toEqual(["1", "00:00:00,000 --> 00:00:00,900", "第 0 句"]);
    markDownloaded();
    expect(loadWork()!.downloaded).toBe(true);
  });
  it("原始結果太大就只存字幕", () => {
    // 存在資料庫後空間比較大，上限是 8 MB；這裡做一份超過的
    const big = { ...work, result: { words: Array.from({ length: 250000 }, (_, i) => ({ text: "字字字字字字字字字字", start: i, end: i + 1 })), segments: [], text: "x".repeat(10) } };
    expect(saveWork(big)).toBe(true);
    expect(loadWork()!.result).toBeNull();
    expect(loadWork()!.cues).toHaveLength(1200);
  });
  it("別的分頁剛做好另一支、還沒下載：先放進「紀錄」再存自己的，不會悄悄蓋掉", async () => {
    await clearHistory();
    saveWork(work);
    await workSaved();
    await kvSet(WORK_KEY, { ...work, v: 1, id: "other-tab", fileName: "ep2.mp4", savedAt: Date.now() + 1000 });
    saveWork({ ...work, step: 2 });
    await workSaved();
    expect((await listHistory()).map((h) => h.sourceName)).toEqual(["ep2.mp4"]);
    saveWork({ ...work, step: 3 });
    await workSaved();
    expect(await listHistory()).toHaveLength(1);
  });
  it("比對是不是同一支影片", () => {
    const f = new File(["x"], "ep1.mp4", { lastModified: 1 });
    Object.defineProperty(f, "size", { value: 3_770_000_000 });
    expect(sameFile(f, work)).toBe(true);
    expect(sameFile(new File(["x"], "ep2.mp4"), work)).toBe(false);
  });
});

describe("錯誤畫面", () => {
  it("網站更新後載不到舊檔案算是要重新整理的錯誤", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Translate-abc.js"))).toBe(true);
    expect(isStaleChunkError(new Error("別的錯"))).toBe(false);
  });
  it("換版時新檔案還沒到：重新整理一次還不行就再試，最多十次，隔一分鐘重新算", () => {
    vi.useFakeTimers();
    sessionStorage.clear();
    let n = 0;
    vi.stubGlobal("location", { ...window.location, reload: () => n++ });
    for (let i = 0; i < 14; i++) (reloadAgain(), vi.advanceTimersByTime(8000));
    expect(n).toBe(10);
    vi.advanceTimersByTime(120_000);
    expect(reloadAgain()).toBe(true);
    setBusy("laugh", true);
    expect(reloadAgain()).toBe(false);
    setBusy("laugh", false);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("頁面丟出錯誤時不會整頁空白，可以下載自動存的字幕", async () => {
    saveWork(work);
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    const Boom = () => {
      throw new Error("壞掉了");
    };
    const err = console.error;
    console.error = () => {};
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      ),
    );
    console.error = err;
    expect(div.textContent).toContain("這一頁出了問題");
    expect(div.textContent).toContain("下載自動存的字幕（1200 句");
    expect(div.textContent).toContain("回到上一步");
    await act(async () => root.unmount());
    div.remove();
  });
});
