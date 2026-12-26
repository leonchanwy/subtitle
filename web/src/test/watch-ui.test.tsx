// 「看一遍」：播到沒把握的句子自動停、空白鍵沒問題、Enter 改字、再聽一次、看完、接著看；通知；key 面板只列兩把。
// 播放器是假的：currentTime 由測試推進。句子都是編的。
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyDrawer, openKeys } from "../components";
import type { Issue } from "../lib/checks";
import { CUT_TABLE_VERSION, type CutTable, type ScanState } from "../lib/cutscan";
import type { CutScanView } from "../lib/useCutScan";
import { clearKeys } from "../lib/keys";
import { notify } from "../lib/notify";
import type { Suspect } from "../lib/pipeline/suspect";
import { type ProofCue, needsCheck } from "../lib/proofread";
import { memoryBackend, setBackend } from "../lib/store";
import { NO_WATCH, type WatchLog } from "../lib/watchLog";
import SubtitlePreview, { defaultLook } from "../pages/SubtitlePreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let last: ProofCue[] | null;
let seen: number[];
let nexts: number;
let clock: number;
const player = { t: 0, paused: true, rate: 1 };
const proto = HTMLMediaElement.prototype;
const own = ["paused", "currentTime", "seeking"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const);

beforeEach(() => {
  localStorage.clear();
  setBackend(memoryBackend());
  Object.assign(player, { t: 0, paused: true });
  last = null;
  seen = [];
  nexts = 0;
  clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  Object.defineProperty(proto, "paused", { configurable: true, get: () => player.paused });
  Object.defineProperty(proto, "seeking", { configurable: true, get: () => false });
  Object.defineProperty(proto, "currentTime", { configurable: true, get: () => player.t, set: (v: number) => (player.t = v) });
  vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) {
    player.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(proto, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (player.paused) return;
    player.paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  for (const [k, d] of own) if (d) Object.defineProperty(proto, k, d);
  clearKeys();
  setBackend(null);
});

const cues: ProofCue[] = [
  { start: 1, end: 3, text: "今天我們去海邊" },
  { start: 3, end: 5, text: "吃飯然後回去", review: { status: "unsure", suggestion: "吃飯然後回去", original: "吃飯然後回家", alt: "", reason: "兩家聽到的不同" } },
  { start: 5, end: 7, text: "小棒說風很大" },
  { start: 8, end: 10, text: "我們明天早上再一起去海邊看日出吧" },
];
const ISSUES: Issue[] = [{ i: 3, kind: "zhLong", msg: "16 字，最多 14 字" }];
const video = new File([new Uint8Array(4)], "海邊.mp4", { type: "video/mp4" });

let watched: WatchLog = NO_WATCH;
function Host({ start = cues, issues = ISSUES, at = 0, intro, names, scan, suspects }: { suspects?: Suspect[]; start?: ProofCue[]; issues?: Issue[]; at?: number; intro?: string; names?: { n: number; apply: () => void }; scan?: CutScanView }) {
  const [done, setDone] = useState(false);
  const [list, setList] = useState(start);
  const [ok, setOk] = useState<ReadonlySet<string>>(new Set());
  const [log, setLog] = useState<WatchLog>(NO_WATCH);
  last = list;
  watched = log;
  return (
    <SubtitlePreview
      file={video}
      cues={list}
      onChange={setList}
      look={defaultLook("long")}
      onLook={() => {}}
      kind="long"
      maxChars={14}
      cutScan={scan}
      autoAlign={!!scan}
      aligned={done}
      onAligned={() => setDone(true)}
      watch={{ issues, seen: at, onSeen: (t) => void seen.push(t), intro, names, ok, onOk: (k) => setOk((s) => new Set(s).add(k)), askLang: true, log, onLog: setLog, suspects, next: { label: "寫馬來文", icon: null, onClick: () => nexts++ } }}
    />
  );
}
const show = (p: Parameters<typeof Host>[0] = {}) => act(async () => root.render(<Host {...p} />));
const media = () => container.querySelector("video")!;
/** 播放頭往前走到 t，每次 0.25 秒 */
async function playTo(t: number) {
  while (!player.paused && player.t < t) {
    await act(async () => {
      player.t = Math.min(t, player.t + 0.25);
      media().dispatchEvent(new Event("timeupdate"));
    });
  }
}
const key = async (k: string, target: EventTarget = window) => {
  clock += 1000;
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  await act(async () => void target.dispatchEvent(e));
  return e;
};
const text = () => container.querySelector(".watch")!.textContent!;
const main = () => container.querySelector<HTMLButtonElement>(".watch-main")!;
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const box = () => container.querySelector<HTMLTextAreaElement>(".watch textarea")!;
async function type(v: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), v);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const now = () => container.querySelector(".watch-line.now")!.textContent;

describe("看一遍", () => {
  it("一按就用 1.5 倍播；播到沒把握的句子自動停、說為什麼；空白鍵沒問題就接著播；看完只剩下一步", async () => {
    await show();
    expect(text()).toContain("播到要你看的 2 句會自動停");
    expect(container.querySelector(".cue-list")).toBeNull();
    await click(main());
    expect(player.paused).toBe(false);
    expect(media().playbackRate).toBe(1.5);
    await playTo(9);
    // 停在第 2 句的結尾，畫面和大字都是這一句
    expect(player.paused).toBe(true);
    expect(player.t).toBeCloseTo(5, 1);
    expect(now()).toBe("吃飯然後回去");
    expect(container.querySelector("[data-testid=sub-overlay]")!.textContent).toBe("吃飯然後回去");
    expect(text()).toContain("兩家聽到的不同");
    expect(main().textContent!.trim()).toBe("沒問題");
    await key(" ");
    expect(needsCheck(last![1])).toBe(false);
    expect(player.paused).toBe(false);
    await playTo(20);
    // 太長的那句也會停
    expect(now()).toBe("我們明天早上再一起去海邊看日出吧");
    expect(text()).toContain("最多 14");
    await key(" ");
    await playTo(20);
    expect(player.paused).toBe(true);
    expect(text()).toContain("看完了，字幕好了");
    expect(seen.at(-1)).toBe(10);
    await click(main());
    expect(nexts).toBe(1);
  });

  it("自動記：停幾次、誰標的、改了沒、自己聽到改的、實際看多久；放著不動的不算；看完說一句", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const wait = (s: number) =>
        act(async () => {
          for (let i = 0; i < s; i++) {
            clock += 1000;
            vi.advanceTimersByTime(1000);
          }
        });
      await show({ suspects: [{ key: "3.00|吃飯然後回去", why: "講不通", text: "" }] });
      await wait(50); // 還沒開始：不算
      await click(main());
      await wait(70); // 播著：算
      await playTo(2);
      await key("Enter");
      await type("昨天我們去海邊");
      await key("Enter", box());
      await playTo(9);
      expect(now()).toBe("吃飯然後回去");
      await wait(600); // 停著走開十分鐘：只算前面一分鐘左右
      await key("Enter");
      await type("吃飯然後回家");
      await key("Enter", box());
      await playTo(20);
      await key(" ");
      await playTo(20);
      expect(text()).toContain("看完了");
      const brief = watched.lines.map((l) => [l.t, l.from.join("+"), l.did]);
      expect(brief).toEqual([
        [1, "", "edit"],
        [3, "site+claude", "edit"],
        [8, "check", "ok"],
      ]);
      expect(watched.lines[1].sec).toBe(60);
      expect(watched.sec).toBeGreaterThan(120);
      expect(watched.sec).toBeLessThan(150);
      expect(text()).toContain("看了 2 分鐘，停 2 次改了 1 句，自己聽到再改 1 句。");
    } finally {
      vi.useRealTimers();
    }
  });

  it("標過的句子不等自動停就先改：功勞算標的人的；復原就不算改；補看時每句記自己的來源", async () => {
    await show();
    await click(main());
    await playTo(3.5);
    await key("Enter"); // 第 2 句（網站標的）還沒停就先改
    await type("吃飯然後回家");
    await key("Enter", box());
    expect(watched.lines.map((l) => [l.t, l.from.join("+"), l.did])).toEqual([[3, "site", "edit"]]);
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(last![1].text).toBe("吃飯然後回去");
    expect(watched.lines).toEqual([]);
  });
  it("看完再補看：每句記自己的來源和停多久，不會記成下一句的；刪掉一句之後那次停也算", async () => {
    const late: ProofCue[] = [cues[0], cues[1], { start: 5, end: 7, text: "二不起喝水", langUnsure: true, lang: "zh" }, cues[3]];
    await show({ start: late, at: 10 });
    await click([...container.querySelectorAll("button")].find((b) => b.textContent!.includes("去看那 3 句")));
    clock += 5000;
    await key("Enter");
    await type("吃飯然後回家");
    await key("Enter", box());
    expect(now()).toBe("二不起喝水");
    clock += 7000;
    await key("Enter");
    await type("");
    await key("Enter", box());
    expect(now()).toBe("我們明天早上再一起去海邊看日出吧");
    clock += 3000;
    await key(" ");
    expect(watched.lines.map((l) => [l.t, l.from.join("+"), l.did])).toEqual([
      [3, "site", "edit"],
      [5, "site", "edit"],
      [8, "check", "ok"],
    ]);
    expect(watched.lines.map((l) => l.sec! >= 3)).toEqual([true, true, true]);
  });

  it("剛好要按暫停時自動停了：那一下不算沒問題", async () => {
    await show();
    await click(main());
    await playTo(9);
    clock += 100;
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
    expect(needsCheck(last![1])).toBe(true);
    expect(player.paused).toBe(true);
  });

  it("聽到不對：Enter 改這句，再按 Enter 存好、從這句再播；選字中的 Enter 不算；Esc 不改；Ctrl+Z 退回", async () => {
    await show();
    await click(main());
    await playTo(2);
    await key("Enter");
    expect(player.paused).toBe(true);
    expect(box().value).toBe("今天我們去海邊");
    await type("今天我們去河邊");
    await act(async () => void box().dispatchEvent(Object.assign(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }))));
    expect(last![0].text).toBe("今天我們去海邊");
    await key("Enter", box());
    expect(last![0].text).toBe("今天我們去河邊");
    expect(box()).toBeNull();
    expect(player.paused).toBe(false);
    expect(player.t).toBe(1);
    await key("Enter");
    await type("亂打的");
    await key("Escape", box());
    expect(last![0].text).toBe("今天我們去河邊");
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(last![0].text).toBe("今天我們去海邊");
  });

  it("停住的句子直接改，不會又停在同一句；清空就是刪掉；點其他聽法就換成那個", async () => {
    await show();
    await click(main());
    await playTo(9);
    await click(Array.from(container.querySelectorAll(".watch-others button")).find((b) => b.textContent === "吃飯然後回家"));
    expect(last![1].text).toBe("吃飯然後回家");
    expect(needsCheck(last![1])).toBe(false);
    await playTo(6);
    expect(player.paused).toBe(false);
    await key("Enter");
    expect(box().value).toBe("小棒說風很大");
    await type("  ");
    await key("Enter", box());
    expect(last!.map((c) => c.text)).toEqual(["今天我們去海邊", "吃飯然後回家", "我們明天早上再一起去海邊看日出吧"]);
  });

  it("太長的一句：從游標切成兩句", async () => {
    await show({ start: [cues[3]], issues: [{ i: 0, kind: "zhLong", msg: "太長" }] });
    await click(main());
    player.t = 9;
    await playTo(20);
    await key("Enter");
    box().setSelectionRange(6, 6);
    await click(container.querySelector('[aria-label="從游標切成兩句"]'));
    expect(last!.map((c) => c.text)).toEqual(["我們明天早上", "再一起去海邊看日出吧"]);
    expect(last![0].end).toBe(last![1].start);
  });

  it("再聽一次：播完還停在這句，不會自己跳走", async () => {
    await show();
    await click(main());
    await playTo(9);
    await key("r");
    expect(player.t).toBe(2);
    expect(player.paused).toBe(false);
    await playTo(9);
    expect(player.paused).toBe(true);
    expect(now()).toBe("吃飯然後回去");
    expect(main().textContent!.trim()).toBe("沒問題");
  });

  it("上次看到一半：從那裡接著看；先確認名字才開始", async () => {
    await show({ at: 6, intro: "這集的名字寫對了嗎" });
    expect(text()).toContain("這集的名字寫對了嗎");
    expect(main().textContent).toContain("從 0:06 接著看");
  });

  it("看完那一頁：空白鍵就是大按鈕，剛跳出來的那一秒不算；Enter 還是改字，不會把錯的送出去", async () => {
    await show({ at: 10 });
    await key(" "); // 剛跳到這一頁：不算
    expect(text()).toContain("看完了，還有 2 句要你看");
    await key(" ");
    expect(now()).toBe("吃飯然後回去"); // 空白鍵＝去看那 2 句
    await key(" ");
    await playTo(20);
    await key(" ");
    expect(text()).toContain("看完了，字幕好了");
    const before = nexts;
    await key("Enter"); // 最後一句聽到錯：改它
    expect(box()).not.toBeNull();
    expect(nexts).toBe(before);
  });

  it("看完了、沒有剩的：過了一秒再按空白鍵才到下一步；按住不放的不算", async () => {
    await show({ at: 10, issues: [], start: cues.filter((c) => !c.review) });
    expect(text()).toContain("看完了，字幕好了");
    await key(" "); // 剛跳到這一頁
    expect(nexts).toBe(0);
    clock += 1000;
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true })));
    expect(nexts).toBe(0);
    await key(" ");
    expect(nexts).toBe(1);
  });

  it("看完還有沒確認的：先帶去看那幾句；看完的下次打開直接是下一步", async () => {
    await show({ at: 10 });
    // 一打開就是看完那一頁，不是按了沒反應的「開始看」
    expect(text()).toContain("看完了，還有 2 句要你看");
    await click(main());
    expect(now()).toBe("吃飯然後回去");
    await key(" ");
    await playTo(20);
    await key(" ");
    expect(text()).toContain("看完了，字幕好了");
    await key("ArrowLeft");
    expect(player.paused).toBe(false);
  });

 it("最後一句講到檔案結尾：影片先播完也會停在該停的句子，按沒問題就看完，不會從頭再播", async () => {
    await show();
    player.t = 7.5;
    await click(main());
    // 檔案只有 9.9 秒，字幕寫到 10 秒
    await playTo(9.9);
    expect(player.paused).toBe(false);
    await act(async () => {
      player.paused = true;
      media().dispatchEvent(new Event("pause"));
      media().dispatchEvent(new Event("ended"));
    });
    expect(now()).toBe("我們明天早上再一起去海邊看日出吧");
    await key("r");
    expect(player.t).toBe(7);
    await act(async () => {
      player.paused = true;
      media().dispatchEvent(new Event("timeupdate"));
      media().dispatchEvent(new Event("ended"));
    });
    expect(now()).toBe("我們明天早上再一起去海邊看日出吧");
    await key(" ");
    expect(player.paused).toBe(true);
    expect(text()).toContain("看完了，還有 1 句要你看");
  });

  it("名字卡上打好還沒按的：開始看的時候一起改，按鈕寫清楚要改幾個", async () => {
    const apply = vi.fn();
    await show({ intro: "這集的名字寫對了嗎", names: { n: 2, apply } });
    expect(main().textContent).toContain("改好這 2 個名字，開始看");
    await key(" ");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(player.paused).toBe(false);
    await key(" ");
    await key(" ");
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("改到一半按「不看了」：打好的字先存起來才走", async () => {
    await show();
    await click(main());
    await playTo(2);
    await key("Enter");
    await type("今天我們去河邊");
    await click(container.querySelector(".watch-skip"));
    expect(last![0].text).toBe("今天我們去河邊");
    expect(nexts).toBe(1);
  });

  const four: ProofCue[] = [
    { start: 1, end: 3, text: "一" },
    { start: 3, end: 5, text: "二" },
    { start: 100, end: 102, text: "三" },
    { start: 1500, end: 1502, text: "四" },
  ];
  const issue = (i: number, msg: string): Issue => ({ i, kind: "zhLong", msg });

  it("補看的時候：沒問題、改好、刪掉一句都是直接到下一句，全部看完就結束，不會從那裡播到底", async () => {
    await show({ start: four, issues: [issue(0, "甲"), issue(1, "乙"), issue(3, "丙")], at: 1502 });
    await click(main());
    expect(now()).toBe("一");
    await key("Enter");
    await type("");
    await key("Enter", box());
    expect(last!.map((c) => c.text)).toEqual(["二", "三", "四"]);
    // 檢查結果由外面重算；這裡的假資料沒有重算，只看有沒有留在補看、停在下一句
    expect(now()).toBe("二");
    expect(player.t).toBe(2);
    expect(main().textContent!.trim()).toBe("沒問題");
  });

  it("自動停住時貼齊鏡頭、再按復原：還停在同一句問同一個問題", async () => {
    const view = (x: Partial<ScanState>): CutScanView => ({ status: "scanning", progress: 0.3, etaSec: 0, table: null, pause: () => {}, resume: () => {}, ...x });
    const table: CutTable = { fileKey: "k", duration: 30, cuts: [3.3], scanned: [[0, 30]], scannedUntil: 30, version: CUT_TABLE_VERSION };
    await show({ scan: view({}) });
    await click(main());
    await playTo(9);
    await show({ scan: view({ status: "done", table }) });
    expect(last![1].start).toBe(3.3);
    expect(text()).toContain("兩家聽到的不同");
    await click(Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "復原"));
    expect(last![1].start).toBe(3);
    expect(text()).toContain("兩家聽到的不同");
    expect(main().textContent!.trim()).toBe("沒問題");
  });

  it("影片和聲音都播不了：名字照樣一起改，再一句一句問", async () => {
    const apply = vi.fn();
    await show({ intro: "這集的名字寫對了嗎", names: { n: 2, apply } });
    await act(async () => void media().dispatchEvent(new Event("error")));
    await click(main());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(now()).toBe("吃飯然後回去");
  });

  it("用 Tab 選到按鈕時，空白鍵是按那顆鈕，不會又被當成播放", async () => {
    await show();
    await click(main());
    const e = await key(" ", container.querySelector(".chip-btn")!);
    expect(e.defaultPrevented).toBe(false);
    expect(player.paused).toBe(false);
  });
});

describe("做好時跳通知", () => {
  const made: string[] = [];
  const fake = (permission: string) =>
    Object.assign(
      class {
        onclick = null;
        constructor(t: string) {
          made.push(t);
        }
        close() {}
      },
      { permission },
    );
  afterEach(() => {
    made.length = 0;
    delete (window as { Notification?: unknown }).Notification;
  });
  it("允許了而且人不在這頁才跳；沒允許、或正在看就不跳", () => {
    const w = window as { Notification?: unknown };
    expect(notify("好了", "")).toBe(false);
    w.Notification = fake("denied");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    expect(notify("好了", "")).toBe(false);
    w.Notification = fake("granted");
    expect(notify("好了", "")).toBe(true);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    expect(notify("好了", "")).toBe(false);
    expect(made).toEqual(["好了"]);
  });
});

describe("key 面板", () => {
  it("只攤開這次要的兩把，其他服務收起來；沒勾記住會說要重填", async () => {
    await act(async () => root.render(<KeyDrawer />));
    await act(async () => openKeys());
    const drawer = document.querySelector(".drawer")!;
    // 選填、預設關：打開之前不叫人填，說清楚打開後東西會送去哪裡
    expect(drawer.querySelectorAll(".key-label")).toHaveLength(0);
    expect(drawer.textContent).toContain("聲音和字幕都不會送出去");
    await act(async () => drawer.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    expect(drawer.textContent).toContain("聲音和字幕會送到你填了 key 的 AI 服務");
    const more = drawer.querySelector<HTMLDetailsElement>("details")!;
    const labels = [...drawer.querySelectorAll(".key-label strong")].filter((x) => !more.contains(x)).map((x) => x.textContent);
    expect(labels).toEqual(["ElevenLabs", "OpenAI"]);
    expect(more.open).toBe(false);
    expect(drawer.textContent).toContain("填這 2 把就能開始");
    expect(drawer.textContent).toContain("關掉分頁就要重填");
  });
});
