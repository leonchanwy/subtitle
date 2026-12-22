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

export const useRunState = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => state,
  );
