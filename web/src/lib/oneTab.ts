// 從 Premiere 打開的同一份，只留一個分頁在做。
// 面板的「去看一遍」「再打開網頁」都是開一個新分頁：兩頁一起做，會重聽一遍，也會搶著跟面板說做到哪（進度跳來跳去）。
// 新的那一頁先問一聲：舊的停著等人，就存好、交給新的；舊的 AI 還在做，就請人去那一頁，不要從頭來。
type Say = "wait" | "busy" | "gone";
type Msg = { ask: string; from: string; force: boolean } | { to: string; say: Say };

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("atsub.premiere-tab");
// Node（測試）裡不要因為這條頻道一直不結束
(channel as unknown as { unref?: () => void } | null)?.unref?.();
const me = Math.random().toString(36).slice(2);

/** 沒有人回就是沒有別的分頁；有人說「等一下」是在存檔 */
export const CLAIM = { quiet: 300, saving: 5000 };

/** 這一份我來做：mine 可以做了｜busy 另一個分頁的 AI 還在做。force＝不管，改用這一頁 */
export function claimTab(token: string, force = false): Promise<"mine" | "busy"> {
  if (!channel) return Promise.resolve("mine");
  return new Promise((done) => {
    let t = setTimeout(() => end("mine"), CLAIM.quiet);
    const end = (r: "mine" | "busy") => {
      clearTimeout(t);
      channel.removeEventListener("message", hear);
      done(r);
    };
    const hear = (e: MessageEvent<Msg>) => {
      if (!("to" in e.data) || e.data.to !== me) return;
      if (e.data.say === "busy") return end("busy");
      if (e.data.say === "gone") return end("mine");
      clearTimeout(t);
      t = setTimeout(() => end("mine"), CLAIM.saving);
    };
    channel.addEventListener("message", hear);
    channel.postMessage({ ask: token, from: me, force } satisfies Msg);
  });
}

/** 別的分頁來要這一份。has：是不是這一份；busy：現在不能交；give：存好、收掉 */
export function onClaimed(h: { has(token: string): boolean; busy(force: boolean): boolean; give(): Promise<void> }): () => void {
  if (!channel) return () => {};
  const hear = (e: MessageEvent<Msg>) => {
    if (!("ask" in e.data) || e.data.from === me || !h.has(e.data.ask)) return;
    const say = (s: Say) => channel.postMessage({ to: from, say: s } satisfies Msg);
    const { from, force } = e.data;
    if (h.busy(force)) return say("busy");
    say("wait");
    void h.give().finally(() => say("gone"));
  };
  channel.addEventListener("message", hear);
  return () => channel.removeEventListener("message", hear);
}
