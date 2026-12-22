// 影音轉字幕正在跑（或剛跑完還沒存好）：切到別頁時那一頁要留著，不然已經付錢的結果會不見。
import { useSyncExternalStore } from "react";

let busy = false;
const listeners = new Set<() => void>();

export function setTranscribing(v: boolean) {
  if (busy === v) return;
  busy = v;
  listeners.forEach((f) => f());
}

export const useTranscribing = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => busy,
  );
