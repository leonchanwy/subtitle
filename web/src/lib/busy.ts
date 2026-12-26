// 影音轉字幕正在跑：切到別頁時那一頁要留著跑完，不然已經付錢的結果會不見。選單上也照這個顯示狀態。
import { useSyncExternalStore } from "react";

/** running 正在做；failed 沒做完、還沒回去看；done 做好了、還沒回去看 */
export type RunState = "off" | "running" | "failed" | "done";

let state: RunState = "off";
const listeners = new Set<() => void>();

export function setRunState(v: RunState) {
  if (state === v) return;
  state = v;
  listeners.forEach((f) => f());
}
export const getRunState = () => state;

/** 正在錄拍攝現場：這時候網頁不能自己重新整理，拍攝不能重來 */
let recording = false;
export const setRecording = (v: boolean) => void (recording = v);
export const isRecording = () => recording;

/** 電腦正在聽哪一場的 1A、聽到幾成。要好幾分鐘，網頁也不要自己重新整理 */
export type Listening = { title: string; percent: number } | null;
let listening: Listening = null;
export function setListening(v: Listening) {
  if (listening?.title === v?.title && listening?.percent === v?.percent) return;
  listening = v;
  listeners.forEach((f) => f());
}
export const isListening = () => listening !== null;
export const useListening = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => listening,
  );

/** 雙語字幕翻譯、錯字修正也會花錢：和影音轉字幕一樣，切到別頁留在背景做完，選單上看得到 */
export type PaidPage = "translate" | "correct";
export const PAID_PAGES: PaidPage[] = ["translate", "correct"];
let paid: Record<PaidPage, RunState> = { translate: "off", correct: "off" };
/** 同一頁還在做的有幾份：做到一半又從別頁帶了新的字幕過來，舊的那份還在背景跑 */
const going: Record<PaidPage, number> = { translate: 0, correct: 0 };
function setPaid(page: PaidPage, v: RunState) {
  if (paid[page] === v) return;
  paid = { ...paid, [page]: v };
  tellBusy();
  listeners.forEach((f) => f());
}
/** 開始送了。拿到的函式做完的時候叫一次：ok 是不是全部做好了 */
export function startPaid(page: PaidPage): (ok: boolean) => void {
  going[page]++;
  setPaid(page, "running");
  return (ok) => {
    going[page]--;
    setPaid(page, going[page] ? "running" : ok ? "done" : "failed");
  };
}
/** 人回到那一頁看過了，標示拿掉 */
export function seenPaid(page: PaidPage) {
  if (paid[page] !== "running") setPaid(page, "off");
}
export const getPaid = () => paid;
export const usePaid = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => paid,
  );

/** 正在讀 1A、找笑聲，或付費的在做：關掉分頁要先問，網頁也不要自己重新整理 */
const busy = new Set<string>();
let busyNow = false;
export function setBusy(what: "align" | "laugh", on: boolean) {
  if (on) busy.add(what);
  else busy.delete(what);
  tellBusy();
}
function tellBusy() {
  const now = busy.size > 0 || Object.values(paid).includes("running");
  if (busyNow === now) return;
  busyNow = now;
  listeners.forEach((f) => f());
}
export const isBusy = () => busyNow;
export const useBusy = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => busyNow,
  );

export const useRunState = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => state,
  );
