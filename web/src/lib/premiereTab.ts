// 這個分頁是不是從 Premiere 打開的。外框（App.tsx）一開始就要知道，所以和 premiereLink.ts 分開，首頁才不用多載一大包。
import { useSyncExternalStore } from "react";

export const PREMIERE_TAB = "atsub.premiere";
const watchers = new Set<() => void>();
export const tellPremiereTab = () => {
  for (const f of watchers) f();
};
/** 正在改的那一份叫什麼；不是從 Premiere 來的就空的 */
export function premiereTabName(): string {
  try {
    const v = JSON.parse(sessionStorage.getItem(PREMIERE_TAB) ?? "null") as { name?: unknown } | null;
    return typeof v?.name === "string" ? v.name : "";
  } catch {
    return "";
  }
}
export const usePremiereName = (): string => useSyncExternalStore((f) => (watchers.add(f), () => void watchers.delete(f)), premiereTabName);
