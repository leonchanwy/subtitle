// 正在請 Claude 做的（面板去問，用公司的額度）：記在按鈕外面。
// 要等好幾分鐘，人會去看一遍、換一步、切到別的分頁；按鈕那時候不在畫面上，答案一樣要等得到、收得到，不能不見又花一次。
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Going } from "./doorAsk";
import { type PremiereLink, askPanel } from "./premiereLink";

export type PanelAsk = {
  since: number;
  token: string;
  /** 按鈕上的字：不在畫面上的時候，跟人說是哪一件 */
  name: string;
  /** 按下去那時候的字幕 */
  before: unknown[];
  /** 寫好了，還沒收下 */
  text?: string;
  /** 人說先不要換：留著，等他自己按 */
  held?: boolean;
  failed?: string;
};
const asks = new Map<string, PanelAsk>();
/** 畫面上有按鈕的 */
const shown = new Map<string, number>();
const watchers = new Set<() => void>();
let going: Going[] = [];
const tell = () => {
  going = [...asks].map(([id, a]) => ({ id, token: a.token, name: a.name, failed: !!a.failed, ready: a.text !== undefined, shown: !!shown.get(id) }));
  for (const f of watchers) f();
};
const put = (id: string, a: PanelAsk | null) => {
  if (a) asks.set(id, a);
  else asks.delete(id);
  tell();
};
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};

export const panelAsk = (id: string): PanelAsk | undefined => asks.get(id);
/** 只有「現在很忙」才自己再試；額度用完、今天次數到了，等也沒有用，馬上讓人換一條路 */
const BUSY = /太忙|很多人在用|還在做/;
export const askAgain = { times: 2, wait: 60_000 };
async function patient(link: PremiereLink, prompt: string, still: () => boolean): Promise<string> {
  for (let n = 0; ; n++) {
    try {
      return await askPanel(link, prompt);
    } catch (e) {
      if (n >= askAgain.times || !BUSY.test((e as Error)?.message ?? "")) throw e;
      await new Promise((r) => setTimeout(r, askAgain.wait));
      if (!still()) throw e;
    }
  }
}
/** 什麼時候開始請的。重新整理之後再問同一份，面板給的是同一個答案：從第一次問的時候算，才不會說「只花了三秒」 */
function firstAsked(id: string, prompt: string): number {
  const key = `atsub.askedAt.${id}`;
  try {
    const [size, at] = (sessionStorage.getItem(key) ?? "").split("|").map(Number);
    if (size === prompt.length && at > 0) return at;
    sessionStorage.setItem(key, `${prompt.length}|${Date.now()}`);
  } catch {
    // 記不下來：從現在算
  }
  return Date.now();
}
export function startPanelAsk(id: string, link: PremiereLink, name: string, prompt: string, before: unknown[]) {
  const me: PanelAsk = { since: firstAsked(id, prompt), token: link.token, name, before };
  put(id, me);
  void patient(link, prompt, () => asks.get(id) === me).then(
    (text) => ({ text }),
    (e: unknown) => ({ failed: (e as Error)?.message || String(e) }),
  ).then((r) => {
    if (asks.get(id) === me) put(id, { ...me, ...r }); // 這段時間換了一份、不要了：不理它
  });
}
export const holdPanelAsk = (id: string) => {
  const a = asks.get(id);
  if (a) put(id, { ...a, held: true });
};
export const failPanelAsk = (id: string, failed: string) => {
  const a = asks.get(id);
  if (a) put(id, { since: a.since, token: a.token, name: a.name, before: a.before, failed });
};
export const dropPanelAsk = (id: string) => {
  if (asks.has(id)) put(id, null);
};
/** 有按鈕在畫面上 */
export function showPanelAsk(id: string): () => void {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  tell();
  return () => {
    shown.set(id, (shown.get(id) ?? 1) - 1);
    tell();
  };
}
/** 改一句大約幾秒：收到一次記一次，下次估得出還要多久。第一次沒有記錄就不猜 */
const PACE = "atsub.claudePace";
const lastPace = (): number => {
  try {
    return Number(localStorage.getItem(PACE)) || 0;
  } catch {
    return 0;
  }
};
/** 正在寫的那一件做到幾成、還要幾秒；不會走到底，寫完才算完 */
export function useClaudePace(a: PanelAsk | undefined, lines: number): { value?: number; left?: number } {
  const going = !!a && a.text === undefined && !a.failed;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!going) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [going]);
  const spent = a ? Math.max(0, (now - a.since) / 1000) : 0;
  const done = a?.text !== undefined;
  useEffect(() => {
    if (!done || !lines || !a) return;
    try {
      localStorage.setItem(PACE, String((Date.now() - a.since) / 1000 / lines));
      for (const k of Object.keys(sessionStorage)) if (k.startsWith("atsub.askedAt.")) sessionStorage.removeItem(k);
    } catch {
      // 記不下來：下次一樣不猜
    }
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps
  const whole = lastPace() * lines;
  return going && whole > 0 ? { value: Math.min(0.95, spent / whole), ...(spent < whole ? { left: Math.max(20, whole - spent) } : {}) } : {};
}
export const usePanelAsk = (id: string) => useSyncExternalStore(watch, () => asks.get(id));
/** 請了還沒收下的；shown：按鈕在不在畫面上 */
export const panelGoing = () => going;
export const usePanelAsks = () => useSyncExternalStore(watch, () => going);
