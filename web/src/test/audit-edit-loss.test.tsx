// 錯字修正那一頁：人自己改過的字，沒按下載就離開、重新整理，也要還在「紀錄」裡。句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { type CorrectData, clearHistory, listHistory, recordCorrect, setPendingOpen } from "../lib/history";
import { clearKeys } from "../lib/keys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
let box: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  await clearHistory();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  act(() => root.unmount());
  box.remove();
  clearKeys();
  window.location.hash = "";
  await clearHistory();
});
const nap = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
async function go(hash: string) {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
  await act(async () => void window.dispatchEvent(new HashChangeEvent("hashchange")));
  await nap();
}
const asksToLeave = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const cues = [{ index: "1", start: "00:00:00,000", end: "00:00:01,000", original: "我們去沙拉月", content: "我們去砂拉越" }];
/** 從「紀錄」打開一份修正過的，回傳那個可以自己改字的框 */
async function open(): Promise<HTMLTextAreaElement> {
  setPendingOpen(await recordCorrect("trip.srt", cues as never, {}, "Claude m"));
  await go("#/correct");
  for (let i = 0; i < 100 && !box.querySelector(".change textarea"); i++) await nap(20);
  return box.querySelector<HTMLTextAreaElement>(".change textarea")!;
}
const type = (el: HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const saved = async () => (await listHistory()).map((e) => (e.data as CorrectData).edits);

describe("錯字修正：自己改過的字", () => {
  it("改完沒下載就切到別頁：紀錄裡有改過的字，打開接得回來", async () => {
    await type(await open(), "我們去砂拉越玩");
    await go("#/sync");
    await nap();
    expect(await saved()).toEqual([{ "1": "我們去砂拉越玩" }]);
    expect((await listHistory())[0].service).toBe("Claude m");
  });
  it("停手一下就存好，不用等離開（當機、分頁被瀏覽器收掉也還在）", async () => {
    await type(await open(), "我們去砂拉越玩");
    await nap(700);
    expect(await saved()).toEqual([{ "1": "我們去砂拉越玩" }]);
  });
  it("下載過、從紀錄打開之後又改字：關分頁要先問", async () => {
    const el = await open();
    expect(asksToLeave()).toBe(false);
    await type(el, "我們去砂拉越玩");
    expect(asksToLeave()).toBe(true);
  });
});
