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
/** 這個分頁做的是不是面板的這一份 */
export function premiereTabHas(token: string): boolean {
  try {
    return (JSON.parse(sessionStorage.getItem(PREMIERE_TAB) ?? "null") as { token?: unknown } | null)?.token === token;
  } catch {
    return false;
  }
}
/** 走到哪：從一打開到放好，最上面都是同一條（App.tsx 畫，Transcribe.tsx 說） */
export type PremiereStep = { label: string; state: "done" | "now" | "next" | "warn"; note?: string };
const NONE: PremiereStep[] = [];
let path = NONE;
export function setPremierePath(next: PremiereStep[]) {
  if (JSON.stringify(next) === JSON.stringify(path)) return;
  path = next;
  tellPremiereTab();
}
export const usePremierePath = (): PremiereStep[] => useSyncExternalStore((f) => (watchers.add(f), () => void watchers.delete(f)), () => path);

/** AI 真的在做（不是停下來等人） */
let working = false;
export const premiereWorking = (now?: boolean): boolean => (now === undefined ? working : (working = now));

/** 請了 Claude、還沒收回來的那一件叫什麼（寫馬來文、找怪怪的句子）：這一頁關掉就收不到了 */
let asking = "";
export const premiereAsking = (what?: string): string => (what === undefined ? asking : (asking = what));

/** 剛離開的那一支：平常的首頁說一次怎麼回來 */
let left = "";
export const leftPremiere = (name?: string): string => (name === undefined ? left : (left = name));
/** 搬到新的分頁去了的那一支 */
let moved = "";
export const movedPremiere = (name?: string): string => (name === undefined ? moved : (moved = name));

export const usePremiereName = (): string => useSyncExternalStore((f) => (watchers.add(f), () => void watchers.delete(f)), premiereTabName);
