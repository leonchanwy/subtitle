// 把做到哪裡告訴 Premiere 面板：剪輯師留在 Premiere 剪片，在面板就看得到 AI 正在做什麼、還要多久、什麼時候要他回來。
// Leon 2026-12-24：「premiere 面板也應該有更多這種目前是等待什麼階段，進度條這些」。舊的面板沒有這個門（404），說一次就不再說。
import { useEffect, useSyncExternalStore } from "react";
import type { PremiereLink } from "./premiereLink";

export type PanelSay = {
  /** listen 再聽一遍｜claude Claude 正在改｜paid 付費的在做｜turn 停下來等人按一下｜ready 改好了，等人看｜watch 人正在看｜stuck 沒做成 */
  stage: "listen" | "claude" | "paid" | "turn" | "ready" | "watch" | "stuck";
  /** 0–1；算不出來就不給 */
  value?: number;
  /** 大約還要幾秒 */
  left?: number;
  /** 給人看的一句話：要按什麼、為什麼沒做成 */
  note?: string;
  /** ready、watch：AI 沒有改過，是電腦轉的草稿。面板才不會說「改好了」 */
  raw?: true;
};

let deaf = "";
let listens = "";
const watchers = new Set<() => void>();
let last = { token: "", stage: "", note: "", at: 0 };
/** 同一個階段最快兩秒說一次：聽的時候一秒會變好幾次 */
const EVERY = 2000;

export function tellPanel(l: PremiereLink, s: PanelSay): void {
  if (deaf === l.token) return;
  const same = last.token === l.token && last.stage === s.stage && last.note === (s.note ?? "");
  if (same && Date.now() - last.at < EVERY) return;
  last = { token: l.token, stage: s.stage, note: s.note ?? "", at: Date.now() };
  const { stage, value, left, note, raw } = s;
  const body = JSON.stringify({ stage, ...(value !== undefined ? { value: Math.round(value * 1000) / 1000 } : {}), ...(left ? { left: Math.round(left) } : {}), ...(note ? { note: note.slice(0, 200) } : {}), ...(raw ? { raw } : {}) });
  void fetch(`http://127.0.0.1:${l.port}/${l.token}/say`, { method: "POST", cache: "no-store", credentials: "omit", headers: { "Content-Type": "application/json" }, body }).then(
    (r) => {
      if (r.status === 404) deaf = l.token;
      if (r.ok && listens !== l.token) {
        listens = l.token;
        for (const f of watchers) f();
      }
    },
    () => {}, // 面板關著：等一下開了再說
  );
}

/** 這個面板會顯示我們說的進度（0.10.10 起） */
export const usePanelListens = (l: PremiereLink | null): boolean => useSyncExternalStore((f) => (watchers.add(f), () => void watchers.delete(f)), () => !!l && listens === l.token);

/** 這個階段還沒變也每 20 秒說一次：面板久久沒聽到，就知道網頁關掉了 */
export function usePanelSay(l: PremiereLink | null, s: PanelSay | null) {
  const key = l && s ? `${l.token}/${s.stage}/${s.note ?? ""}` : "";
  useEffect(() => {
    if (l && s) tellPanel(l, s);
  }, [key, s?.value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!l || !s) return;
    const t = setInterval(() => tellPanel(l, s), 20_000);
    return () => clearInterval(t);
  }, [key, s?.value]); // eslint-disable-line react-hooks/exhaustive-deps
}
