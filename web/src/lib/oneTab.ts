// 從 Premiere 打開的同一份，只留一個分頁在做。
// 面板的「去看一遍」「再打開網頁」都是開一個新分頁：兩頁一起做，會重聽一遍，也會搶著跟面板說做到哪（進度跳來跳去）。
// 新的那一頁先問一聲：舊的停著等人，就存好、交給新的；舊的還有事沒完，就請人去那一頁，不要從頭來。

/** 為什麼不能交：ai AI 還在做（what＝哪一件）｜paid 付費的在做｜unsaved 有改過的字存不進去、或還沒選要用哪一份 */
export type Busy = { why: "ai" | "paid" | "unsaved"; what?: string };
type Say = { say: "wait" } | { say: "gone" } | ({ say: "busy" } & Busy);
type Msg = { ask: string; from: string; force: boolean } | ({ to: string } & Say);

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("atsub.premiere-tab");
// Node（測試）裡不要因為這條頻道一直不結束
(channel as unknown as { unref?: () => void } | null)?.unref?.();
const me = Math.random().toString(36).slice(2);

/** 沒有人回就是沒有別的分頁；有人說「等一下」是在存檔 */
export const CLAIM = { quiet: 300, saving: 5000 };

/** 這一份我來做。null 可以做了；不然是另一個分頁為什麼不能交。force＝不等 AI 了，改用這一頁 */
export function claimTab(token: string, force = false): Promise<Busy | null> {
  if (!channel) return Promise.resolve(null);
  return new Promise((done) => {
    let t = setTimeout(() => end(null), CLAIM.quiet);
    const end = (r: Busy | null) => {
      clearTimeout(t);
      channel.removeEventListener("message", hear);
      done(r);
    };
    const hear = (e: MessageEvent<Msg>) => {
      if (!("to" in e.data) || e.data.to !== me) return;
      if (e.data.say === "busy") return end({ why: e.data.why, ...(e.data.what ? { what: e.data.what } : {}) });
      if (e.data.say === "gone") return end(null);
      clearTimeout(t);
      t = setTimeout(() => end(null), CLAIM.saving);
    };
    channel.addEventListener("message", hear);
    channel.postMessage({ ask: token, from: me, force } satisfies Msg);
  });
}

let giving = false;
/** 正在交出去：改到一半的那一句現在就要存。平常離開視窗是去查名字，不存（WatchPanel.tsx） */
export const handing = () => giving;
/** 打到一半的字先收下來。背景的分頁沒有游標，叫它離開輸入框 Chrome 不會理，所以自己說一聲 */
export async function takeTyping(): Promise<void> {
  giving = true;
  try {
    document.activeElement?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await new Promise((r) => setTimeout(r)); // 等畫面收下那一句
  } finally {
    giving = false;
  }
}

/** 現在就把改過的字存起來（自動存檔慢半秒）；影音轉字幕那一頁給的 */
let saveNow: (() => void) | null = null;
export const onSaveNow = (f: (() => void) | null) => void (saveNow = f);
export const saveTyped = () => saveNow?.();

/** 別的分頁來要這一份。has：是不是這一份；busy：為什麼現在不能交；give：存好、收掉，存不成就回 Busy */
export function onClaimed(h: { has(token: string): boolean; busy(force: boolean): Promise<Busy | null>; give(): Promise<Busy | null> }): () => void {
  if (!channel) return () => {};
  const hear = (e: MessageEvent<Msg>) => {
    if (!("ask" in e.data) || e.data.from === me || !h.has(e.data.ask)) return;
    const { from, force } = e.data;
    const say = (s: Say) => channel.postMessage({ to: from, ...s } satisfies Msg);
    say({ say: "wait" });
    void h
      .busy(force)
      .then((b) => b ?? h.give())
      .then(
        (b) => say(b ? { say: "busy", ...b } : { say: "gone" }),
        () => say({ say: "busy", why: "unsaved" }), // 出了錯：這一頁還在，不要當成交出去了
      );
  };
  channel.addEventListener("message", hear);
  return () => channel.removeEventListener("message", hear);
}
