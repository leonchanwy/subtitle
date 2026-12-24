// 正在請 Claude 做的（面板去問，用公司的額度）：記在按鈕外面。
// 要等好幾分鐘，人會去看一遍、換一步、切到別的分頁；按鈕那時候不在畫面上，答案一樣要等得到、收得到，不能不見又花一次。
import { useSyncExternalStore } from "react";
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
export function startPanelAsk(id: string, link: PremiereLink, name: string, prompt: string, before: unknown[]) {
  const me: PanelAsk = { since: Date.now(), token: link.token, name, before };
  put(id, me);
  void askPanel(link, prompt).then(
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
export const usePanelAsk = (id: string) => useSyncExternalStore(watch, () => asks.get(id));
/** 請了還沒收下的；shown：按鈕在不在畫面上 */
export const usePanelAsks = () => useSyncExternalStore(watch, () => going);
