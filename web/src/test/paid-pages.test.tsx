// 雙語字幕翻譯、錯字修正：付費的做到一半離開，要先問、選單看得到、回來結果還在。句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { errorNote } from "../errorNote";
import { getPaid, isBusy, seenPaid, startPaid } from "../lib/busy";
import { clearHistory, listHistory } from "../lib/history";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { handOff } from "../lib/srt";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  clearKeys();
  setClientOverridesForTests({});
  seenPaid("translate");
  seenPaid("correct");
  window.location.hash = "";
  void clearHistory();
});
const nap = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const wait = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + box.textContent?.slice(0, 300));
    await nap(20);
  }
};
async function go(hash: string) {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
  await act(async () => void window.dispatchEvent(new HashChangeEvent("hashchange")));
  await nap();
}
const shown = () => box.querySelector<HTMLElement>("main > div:not([hidden])")!;
const btn = (t: string) => Array.from(shown().querySelectorAll("button")).find((b) => b.textContent === t);
const mark = (label: string) => Array.from(box.querySelectorAll("nav a")).find((a) => a.textContent!.startsWith(label))!.querySelector(".pill")?.textContent;
const asksToLeave = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const claude = (text: string) =>
  new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
/** Claude 先不回，叫 answer 才回 */
function slow() {
  let answer = (_: string) => {};
  const reply = new Promise<Response>((r) => (answer = (t) => r(claude(t))));
  setClientOverridesForTests({ baseURL: "https://fake.test", fetch: () => reply });
  return (t: string) => act(async () => answer(t));
}
async function start(hash: string, label: string, srt = "1\n00:00:00,000 --> 00:00:01,000\n我們去沙拉月\n\n") {
  setKey("anthropic", "sk-ant-test");
  await go(hash);
  await wait(() => !!shown()?.querySelector("input[type=file]"));
  const input = shown().querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File([srt], "trip.srt")], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(() => !!btn(label) && !btn(label)!.disabled);
  expect(asksToLeave()).toBe(false);
  await act(async () => btn(label)!.click());
}

describe("付費的做到一半離開", () => {
  it("錯字修正：關分頁先問；去別頁選單寫製作中，做好寫好了，回來結果還在", async () => {
    const answer = slow();
    await start("#/correct", "開始修正");
    expect(asksToLeave()).toBe(true);
    await go("#/");
    expect(mark("錯字修正")).toBe("製作中");
    expect(asksToLeave()).toBe(true);
    await answer("1|我們去沙拉越");
    await wait(() => mark("錯字修正") === "好了");
    await go("#/correct");
    expect(shown().textContent).toContain("找到 1 處修正");
    expect(mark("錯字修正")).toBeUndefined();
    expect(getPaid().correct).toBe("off");
  });

  it("雙語字幕翻譯也一樣", async () => {
    const answer = slow();
    await start("#/translate", "開始翻譯");
    expect(asksToLeave()).toBe(true);
    await go("#/history");
    expect(mark("雙語字幕翻譯")).toBe("製作中");
    await answer(JSON.stringify({ translations: [{ id: "1", original: "我們去沙拉月", 廣東話口語: "我哋去沙拉月", 英文: "Off we go" }] }));
    await wait(() => mark("雙語字幕翻譯") === "好了");
    await go("#/translate");
    expect(shown().textContent).toContain("翻譯完成");
  });

  it("做好了還沒回去看，又從別頁帶了新的字幕過來：打開新的那一份", async () => {
    const answer = slow();
    await start("#/correct", "開始修正");
    await go("#/");
    await answer("無");
    await wait(() => mark("錯字修正") === "好了");
    handOff("新的.srt", "1\n00:00:00,000 --> 00:00:01,000\n新的一句\n");
    await go("#/correct");
    await wait(() => shown().textContent!.includes("新的.srt"));
    expect(shown().querySelector(".result")).toBeNull();
  });
});

it("錯字修正有一批沒做成：做好的看得到，按一下只重送那幾條；紀錄也記得還沒檢查完", async () => {
  const sent: string[] = [];
  let refuse = true;
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (_i, init) => {
      const user = String(JSON.parse(String(init?.body)).messages[0].content);
      const first = user.match(/\n(\d+)\|/)![1];
      sent.push(first);
      if (first === "41" && refuse) return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
      return claude(`${first}|改過`);
    },
  });
  await start("#/correct", "開始修正", Array.from({ length: 60 }, (_, i) => `${i + 1}\n00:00:${String(i % 60).padStart(2, "0")},000 --> 00:00:${String(i % 60).padStart(2, "0")},900\n好\n`).join("\n"));
  await wait(() => shown().textContent!.includes("還有 20 條沒檢查到（第 41–60 條）"));
  expect(shown().textContent).toContain("找到 1 處修正");
  let left: string[] | undefined;
  await wait(() => (void listHistory().then((l) => (left = l[0]?.data?.kind === "correct" ? l[0].data.left : undefined)), left?.length === 20));
  refuse = false;
  sent.length = 0;
  await act(async () => Array.from(shown().querySelectorAll("button")).find((b) => b.textContent!.startsWith("只重送這 20 條"))!.click());
  await wait(() => shown().textContent!.includes("找到 2 處修正"));
  expect(sent).toEqual(["41"]);
  expect(shown().textContent).not.toContain("沒檢查到");
});

it("對方太忙：畫面先說人話，原本的訊息收在下面", async () => {
  await act(async () => root.render(errorNote(Object.assign(new Error("529 Overloaded"), { status: 529 }), "Claude")));
  expect(box.firstChild!.textContent).toBe("Claude 現在太忙，等一分鐘再按一次。");
  expect(box.querySelector("details")!.open).toBe(false);
  expect(box.querySelector("details")!.textContent).toContain("529 Overloaded");
});

it("同一頁有兩份在做：兩份都好了才算好；做的時候網頁不會自己重新整理", () => {
  const a = startPaid("translate");
  const b = startPaid("translate");
  expect(isBusy()).toBe(true);
  a(true);
  seenPaid("translate");
  expect([getPaid().translate, isBusy()]).toEqual(["running", true]);
  b(false);
  expect([getPaid().translate, isBusy()]).toEqual(["failed", false]);
  seenPaid("translate");
  expect(getPaid().translate).toBe("off");
});
