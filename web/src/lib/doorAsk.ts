// 請自己的 Claude 做的（走連接器，lib/claudeDoor.ts）：記在按鈕外面，換一步、去看一遍、重新整理都還在等。
// 格式不對才請它改，最多兩次；對不上的就停下來跟人說，不能一直叫它整集重寫。
import { useSyncExternalStore } from "react";
import { type TaskView, countRows, doorPrompt, dropTask, putTask, saidTask, watchTask, wrongJson, wrongRows } from "./claudeDoor";
import type { PremiereLink } from "./premiereLink";

export type DoorAsk = {
  link: PremiereLink;
  what: string;
  /** 按鈕上的字：不在畫面上的時候，跟人說是哪一件 */
  name: string;
  /** 給 Claude 的那一份；面板重開過要原封不動再放一次，換成新的它交回來會對不上 */
  prompt: string;
  code: string;
  /** 一句一行的，寫完要有「完」 */
  whole: boolean;
  /** 按下去那時候的字幕 */
  before: unknown[];
  view: TaskView | null;
  /** 代號；given：Claude 已經交過一部分，面板重開過就不能再用同一個（前面交的不見了） */
  task?: string;
  given?: boolean;
  /** 連不到面板幾次了 */
  lost: number;
  /** 請它重寫幾次了、為什麼 */
  tries: number;
  again?: string;
  /** 交回來了，還沒收下 */
  text?: string;
  /** 會蓋掉人做的：等他自己按 */
  held?: boolean;
  /** 用不了：要人決定 */
  failed?: string;
};
const KEY = "atsub.askedDoor";
type Kept = Pick<DoorAsk, "what" | "name" | "prompt" | "code" | "whole" | "before"> & { token: string };

const asks = new Map<string, DoorAsk>();
const stops = new Map<string, AbortController>();
/** 畫面上有按鈕的 */
const shown = new Map<string, number>();
const watchers = new Set<() => void>();
/** token：是哪一份字幕的（面板那一份的密碼）；別支影片請的不擋這一支 */
export type Going = { id: string; token: string; name: string; failed: boolean; ready: boolean; shown: boolean };
let going: Going[] = [];
function tell() {
  going = [...asks].map(([id, a]) => ({ id, token: a.link.token, name: a.name, failed: !!a.failed, ready: a.text !== undefined, shown: !!shown.get(id) }));
  for (const f of watchers) f();
}
function keep() {
  try {
    const list = [...asks].filter(([, a]) => !a.failed).map(([id, { link, what, name, prompt, code, whole, before }]): [string, Kept] => [id, { token: link.token, what, name, prompt, code, whole, before }]);
    sessionStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // 存不下：這一頁沒關就還在
  }
}
const put = (id: string, a: DoorAsk) => {
  asks.set(id, a);
  tell();
};
const change = (id: string, patch: Partial<DoorAsk>) => {
  const a = asks.get(id);
  if (a) put(id, { ...a, ...patch });
};
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};

export const doorAsk = (id: string): DoorAsk | undefined => asks.get(id);
export const useDoorAskOf = (id: string) => useSyncExternalStore(watch, () => asks.get(id));
export const doorGoing = () => going;
export const useDoorAsks = () => useSyncExternalStore(watch, () => going);
export function showDoorAsk(id: string): () => void {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  tell();
  return () => {
    shown.set(id, (shown.get(id) ?? 1) - 1);
    tell();
  };
}

function listen(id: string, link: PremiereLink) {
  stops.get(id)?.abort();
  const stop = new AbortController();
  stops.set(id, stop);
  void watchTask(link, id, {
    signal: stop.signal,
    onView: async (view) => {
      const a = asks.get(id);
      if (!a || stops.get(id) !== stop) return;
      if (!view) return change(id, { lost: a.lost + 1 });
      if (view.state === "taken") {
        stop.abort();
        return change(id, { view, lost: 0, failed: "這一份已經在另一個分頁收下了。" });
      }
      if (view.state === "none") {
        // 面板重開過，不記得了。寫好的已經在這裡就等人收；還沒交過的照原本的代號再放一次
        if (a.text !== undefined) return change(id, { lost: 0 });
        change(id, { view, lost: 0 });
        const again = await putTask(link, { id, what: a.what, prompt: a.prompt, ...(a.task && !a.given ? { task: a.task } : {}) }).catch(() => null);
        if (again) change(id, { task: again.task, given: false });
        return;
      }
      if (view.state !== "handed") return change(id, { view, lost: 0, text: undefined, held: false, task: view.task, ...(view.state === "writing" ? { given: true } : {}) });
      change(id, { view, lost: 0, task: view.task, given: true });
      if (!view.text || a.text !== undefined) return;
      const wrong = a.whole ? wrongRows(view.text) : wrongJson(view.text);
      if (!wrong) return change(id, { text: a.code ? `代碼 ${a.code}\n${view.text}` : view.text, again: undefined });
      if (wrong.more) await saidTask(link, id, { ok: false, more: true, text: wrong.text });
      else redoDoorAsk(id, wrong.text);
    },
  });
}

/** 放一份題目到面板、開始等。認不得題目、面板不收就丟錯，什麼都沒留下 */
export async function startDoorAsk(id: string, link: PremiereLink, o: { what: string; name: string; prompt: string; before: unknown[] }): Promise<void> {
  const p = doorPrompt(o.prompt);
  if (!p) throw new Error("這一份不能直接給");
  const view = await putTask(link, { id, what: o.what, prompt: p.prompt });
  put(id, { ...o, ...p, link, view, task: view.task, lost: 0, tries: 0 });
  keep();
  listen(id, link);
}
/** 重新整理之後接著等 */
export function resumeDoorAsks(link: PremiereLink): void {
  let list: [string, Kept][] = [];
  try {
    list = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as [string, Kept][];
  } catch {
    // 看不懂就當沒有
  }
  for (const [id, a] of Array.isArray(list) ? list : []) {
    const now = asks.get(id);
    // 面板重開過、號碼換了，從新的網址進來：接到新的號碼
    if (now && now.link.token === link.token && now.link.port !== link.port) {
      change(id, { link });
      listen(id, link);
    }
    if (now || typeof a?.prompt !== "string" || a.token !== link.token) continue; // 同一個分頁換了一集：不是這一份的不要接
    put(id, { ...a, link, view: null, lost: 0, tries: 0 });
    listen(id, link);
  }
}
/** 全部忘掉，不跟面板說（測試收拾用） */
export function clearDoorAsks(): void {
  for (const id of [...asks.keys()]) end(id);
}
/** 不要了：面板那份也收掉，Claude 不用再做 */
export function dropDoorAsk(id: string): void {
  const a = asks.get(id);
  if (!a) return;
  end(id);
  void dropTask(a.link, id);
}
function end(id: string) {
  stops.get(id)?.abort();
  stops.delete(id);
  asks.delete(id);
  keep();
  tell();
}
export const holdDoorAsk = (id: string) => change(id, { held: true });
/** 收下了 */
export function takenDoorAsk(id: string, text?: string): void {
  const a = asks.get(id);
  if (!a) return;
  end(id);
  void saidTask(a.link, id, { ok: true, text: text ?? countRows(a.text ?? "") });
}
/** 對不上、一直寫不對：停下來，跟人和 Claude 都說 */
export function failDoorAsk(id: string, why: string): void {
  const a = asks.get(id);
  if (!a) return;
  stops.get(id)?.abort();
  change(id, { failed: why, text: undefined, held: false });
  keep();
  void saidTask(a.link, id, { ok: false, stop: true, text: why });
}
/** 格式不對：請它改，兩次還不對就停 */
export function redoDoorAsk(id: string, why: string): void {
  const a = asks.get(id);
  if (!a) return;
  if (a.tries >= 2) return failDoorAsk(id, "Claude 改了兩次，格式還是不對。");
  change(id, { tries: a.tries + 1, again: why, text: undefined, held: false });
  void saidTask(a.link, id, { ok: false, text: why }).then((heard) => {
    if (!heard && asks.get(id)?.again === why) failDoorAsk(id, "Claude 這次的回答用不了，它已經收工了。"); // 隔了很久才收：沒有人在聽，不會重寫
  });
}
