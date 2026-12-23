// @vitest-environment jsdom
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { reloadForUpdate } from "../ErrorScreen";
import { recorderState, stopRecording } from "../lib/live/recorder";
import { forgetForTests, getSession, loadSessions } from "../lib/live/sessions";
import { readTake } from "../lib/live/tape";
import { memoryBackend, setBackend } from "../lib/store";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeRecorder extends EventTarget {
  static isTypeSupported = (m: string) => m.startsWith("audio/webm");
  static last: FakeRecorder | null = null;
  state = "inactive";
  mimeType = "audio/webm";
  constructor() {
    super();
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
    this.dispatchEvent(new Event("start"));
  }
  chunk(text: string) {
    this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob([text]) }));
  }
  stop() {
    this.state = "inactive";
    this.chunk("尾巴");
    this.dispatchEvent(new Event("stop"));
  }
}
class FakeTrack extends EventTarget {
  label = "內建麥克風";
  stop() {}
}

let root: Root;
let box: HTMLDivElement;
let track: FakeTrack;
const settle = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await settle(20);
  if (!cond()) throw new Error(`等太久：${box.textContent?.slice(0, 400)}`);
};
const button = (name: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;
const click = async (name: string) => {
  await act(async () => button(name).click());
  await settle();
};
const key = async (code: string, target: EventTarget = document.body, more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { code, key: code === "Space" ? " " : code.replace("Key", "").toLowerCase(), bubbles: true, cancelable: true, ...more });
  await act(async () => void target.dispatchEvent(e));
  return e;
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(async () => {
  setBackend(memoryBackend());
  forgetForTests();
  track = new FakeTrack();
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  window.location.hash = "#/live";
  await act(async () => root.render(<App />));
  await until(() => !!box.querySelector(".live-new"));
  // 什麼都不用填就能開始
  expect(box.querySelector(".live-new input")).toBeNull();
  await click("開始現場筆記");
  await until(() => !!button("開始錄音"));
});
afterEach(async () => {
  await act(async () => stopRecording());
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const kinds = () => [...box.querySelectorAll(".live-marks li")].map((x) => x.className);
const say = () => box.querySelector<HTMLInputElement>(".live-say input")!;

describe("現場筆記：錄音", () => {
  it("空白鍵是星星、X 是可以不要、Enter 寫評論；邊錄邊存，停了之後還在", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    const space = await key("Space");
    expect(space.defaultPrevented).toBe(true);
    await key("KeyX");
    await key("Space", document.body, { repeat: true });
    await key("Enter");
    expect(document.activeElement).toBe(say());
    // 在框裡打字，空白和 x 都是字
    await type(say(), "這句 xd");
    await key("Space", say());
    await key("KeyX", say());
    await key("Enter", say(), { key: "Enter", isComposing: true });
    expect(kinds()).toHaveLength(2);
    await key("Enter", say(), { key: "Enter" });
    await settle();
    expect(kinds()).toEqual(["note", "cut", "star"]);
    FakeRecorder.last!.chunk("第一塊");
    await settle();
    await click("停");
    await until(() => !!button("拍完了"));
    forgetForTests();
    const [s] = await loadSessions();
    expect(s.marks.map((m) => [m.kind, m.take, m.text])).toEqual([
      ["star", 1, ""],
      ["cut", 1, ""],
      ["note", 1, "這句 xd"],
    ]);
    expect(await (await readTake(s.id, 1, "audio/webm"))!.text()).toBe("第一塊尾巴");
  });

  it("下載的時候才問影片 CODE：看得到檔名，填過就記住；沒有 CODE 也能下載", async () => {
    const names: string[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) names.push(this.download);
    });
    const ask = () => box.querySelector<HTMLElement>('[role="dialog"]');
    const send = async () => {
      await act(async () => ask()!.querySelector("form")!.requestSubmit());
      await settle(60);
    };
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await key("Space");
    await click("停");
    await until(() => !!button("拍完了"));
    await until(() => !!button("下載備份") && !button("下載備份").disabled);
    const day = getSession([...(await loadSessions())][0].id)!.date.replace(/-/g, "");
    await click("下載備份");
    expect(names).toEqual([]);
    expect(ask()!.textContent).toMatch(new RegExp(`現場筆記_${day}_\\d{4}\\.zip`));
    // 按 Esc 不下載；視窗開著的時候按空白鍵、X 都不會多記
    await key("Space");
    await key("KeyX");
    expect(getSession((await loadSessions())[0].id)!.marks).toHaveLength(1);
    await key("Escape", ask()!.querySelector("input")!, { key: "Escape" });
    expect(ask()).toBeNull();
    await click("下載備份");
    await send();
    expect(names[0]).toMatch(new RegExp(`^現場筆記_${day}_\\d{4}\\.zip$`));
    await click("下載備份");
    await type(ask()!.querySelector("input")!, "rw_my_0021");
    expect(ask()!.textContent).toContain(`現場筆記_${day}_RW_MY_0021.zip`);
    await send();
    expect(names[1]).toBe(`現場筆記_${day}_RW_MY_0021.zip`);
    // 記住了：直接下載，不再問
    await click("下載備份");
    await until(() => names.length === 3);
    expect(ask()).toBeNull();
    expect(names[2]).toBe(names[1]);
    expect(box.querySelector(".live-head")!.textContent).toContain("RW_MY_0021");
    // 打錯了可以改
    await click("改檔名");
    await type(ask()!.querySelector("input")!, "RW_MY_0022");
    await send();
    await until(() => names.length === 4);
    expect(names[3]).toBe(`現場筆記_${day}_RW_MY_0022.zip`);
    vi.restoreAllMocks();
  });
  it("麥克風斷了馬上說，星星照樣記；接著錄是新的一段", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await act(async () => void track.dispatchEvent(new Event("ended")));
    await until(() => box.textContent!.includes("麥克風斷了"));
    await key("Space");
    expect(kinds()).toEqual(["star"]);
    await click("接著錄");
    await until(() => recorderState().phase === "on" && recorderState().take === 2);
    await key("Space");
    await settle();
    forgetForTests();
    const [s] = await loadSessions();
    expect(s.marks.map((m) => m.take)).toEqual([null, 2]);
  });

  it("斷了再接、沒接好：還是可以按星星，標題說斷了", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    expect(document.title).toContain("錄音中");
    await act(async () => void track.dispatchEvent(new Event("ended")));
    await until(() => document.title.includes("錄音斷了"));
    expect(box.querySelector(".pill.rec")?.textContent).toBe("錄音斷了");
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("x", "NotFoundError");
    };
    await click("接著錄");
    await until(() => box.textContent!.includes("找不到麥克風"));
    await key("Space");
    expect(kinds()).toEqual(["star"]);
  });

  it("停著的時候按星星：先記下來，並說沒有在錄", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await click("停");
    await until(() => !!button("拍完了"));
    await key("Space");
    expect(kinds()).toEqual(["star"]);
    expect(box.textContent).toContain("現在沒有在錄音！");
  });

  it("評論打到一半按停、切到別頁：都會存起來", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await type(say(), "這句當開頭");
    await click("停");
    await until(() => !!button("拍完了"));
    await type(say(), "還有這句");
    await click("拍完了");
    await settle();
    forgetForTests();
    const [s] = await loadSessions();
    expect(s.marks.map((m) => m.text)).toEqual(["這句當開頭", "還有這句"]);
  });

  it("補一句之後按 Enter 就離開，空白鍵又是星星；用鍵盤移到按鈕上，空白鍵是按那顆按鈕；按住不放不會捲頁", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await key("Space");
    const row = box.querySelector<HTMLInputElement>(".live-marks input")!;
    await act(async () => row.focus());
    expect(box.textContent).toContain("正在打字");
    await key("Enter", row, { key: "Enter" });
    expect(document.activeElement).not.toBe(row);
    await key("Space");
    expect(kinds()).toHaveLength(2);
    expect((await key("Space", button("停"))).defaultPrevented).toBe(false);
    expect(kinds()).toHaveLength(2);
    expect((await key("Space", document.body, { repeat: true })).defaultPrevented).toBe(true);
    expect(kinds()).toHaveLength(2);
  });

  it("有一塊讀不出來、筆記一時存不進去：後面照存，恢復後補存", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    const bad = new Blob(["壞"]);
    let times = 0;
    const real = bad.arrayBuffer.bind(bad);
    bad.arrayBuffer = () => (times++ ? real() : Promise.reject(new Error("NotReadable")));
    FakeRecorder.last!.dispatchEvent(Object.assign(new Event("dataavailable"), { data: bad }));
    FakeRecorder.last!.chunk("好");
    const mem = memoryBackend();
    const id = recorderState().session!;
    await mem.put("kv", `live.${id}`, getSession(id));
    let broken = true;
    setBackend({ ...mem, put: (...a) => (broken ? Promise.reject(new Error("滿了")) : mem.put(...a)) });
    await key("Space");
    await until(() => box.textContent!.includes("存不進筆記"));
    await key("KeyX");
    broken = false;
    await key("Space");
    await until(() => !box.textContent!.includes("存不進筆記"));
    await click("停");
    await until(() => !!button("拍完了"));
    expect(await (await readTake(id, 1, "audio/webm"))!.text()).toBe("壞好尾巴");
    forgetForTests();
    expect((await loadSessions())[0].marks.map((m) => m.kind)).toEqual(["star", "cut", "star"]);
  });

  it("正在錄的那一場不能刪；錄音中網頁不會自己重新整理", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    expect(reloadForUpdate()).toBe(false);
    await act(async () => {
      window.location.hash = "#/live";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await until(() => !!box.querySelector(".live-list"));
    expect(button("刪除").disabled).toBe(true);
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
  });

  it("麥克風沒開放：說怎麼開，不會卡住", async () => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("x", "NotAllowedError");
    };
    await click("開始錄音");
    await until(() => box.textContent!.includes("把麥克風改成「允許」"));
    expect(button("開始錄音").disabled).toBe(false);
  });

  it("錄到一半切到別頁：還在錄，選單看得到", async () => {
    await click("開始錄音");
    await until(() => recorderState().phase === "on");
    await act(async () => {
      window.location.hash = "#/sync";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await until(() => box.textContent!.includes("上傳兩個檔案"));
    expect(recorderState().phase).toBe("on");
    expect(box.querySelector(".pill.rec")?.textContent).toBe("錄音中");
  });
});
