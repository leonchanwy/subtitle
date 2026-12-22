// 校對畫面的「對齊鏡頭」：查切點表、部分分析時的對齊、短片自動對齊和復原、音檔略過
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import SubtitlePreview, { defaultLook } from "../pages/SubtitlePreview";
import { CUT_TABLE_VERSION, type CutTable, type ScanState } from "../lib/cutscan";
import { autoCutAlignOf, getPreset, savePresetEdits } from "../lib/presets";
import type { ReviewedCue } from "../lib/review";
import type { CutScanView } from "../lib/useCutScan";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let last: ReviewedCue[] | null;

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  last = null;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const cues: ReviewedCue[] = [
  { start: 1.0, end: 2.9, text: "今天我們去海邊" },
  { start: 2.9, end: 5.0, text: "風很大" },
  { start: 20.2, end: 22.0, text: "最後吃了冰" },
];
const table = (scanned: [number, number][], cuts = [3.1, 20]): CutTable => ({ fileKey: "k", duration: 30, cuts, scanned, scannedUntil: scanned[0]?.[1] ?? 0, version: CUT_TABLE_VERSION });
const view = (s: Partial<ScanState>): CutScanView => ({ status: "done", progress: 1, etaSec: 0, table: null, pause: () => {}, resume: () => {}, ...s });
const video = new File([new Uint8Array(4)], "海邊.mp4", { type: "video/mp4" });
const audio = new File([new Uint8Array(4)], "海邊.mp3", { type: "audio/mpeg" });

function Harness({ scan, autoAlign, file = video }: { scan: CutScanView; autoAlign: boolean; file?: File }) {
  // 模擬看一遍：還沒改過時用程式產生的字幕，改過就用改過的；自動對齊過就不再做
  const [edits, setEdits] = useState<ReviewedCue[] | null>(null);
  const [done, setDone] = useState(false);
  return (
    <SubtitlePreview
      file={file}
      cues={edits ?? cues}
      onChange={(c) => {
        last = c;
        setEdits(c);
      }}
      look={defaultLook("short")}
      onLook={() => {}}
      kind="short"
      maxChars={16}
      cutScan={scan}
      autoAlign={autoAlign}
      aligned={done}
      onAligned={() => setDone(true)}
    />
  );
}
const show = (p: Parameters<typeof Harness>[0]) => act(() => root.render(<Harness {...p} />));
const text = () => container.textContent ?? "";
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes(label));

describe("短影片自動對齊鏡頭", () => {
  it("切點表好了就自動貼齊，按復原回到對齊前", async () => {
    await show({ scan: view({ table: table([[0, 30]]) }), autoAlign: true });
    expect(text()).toContain("已把 3 句貼齊鏡頭切換");
    expect(last?.[0].end).toBe(3.1);
    expect(last?.[1].start).toBe(3.1);
    expect(last?.[2].start).toBe(20);
    await act(async () => button("復原")!.click());
    expect(last?.map((c) => [c.start, c.end])).toEqual(cues.map((c) => [c.start, c.end]));
    expect(text()).toContain("已復原");
    expect(button("復原")).toBeUndefined();
  });

  it("進到校對時還在分析：等涵蓋字幕的範圍分析好再自動對齊", async () => {
    await show({ scan: view({ status: "scanning", progress: 0.3, table: table([[0, 10]]) }), autoAlign: true });
    expect(last).toBeNull();
    expect(text()).toContain("鏡頭分析好就會自動把字幕貼齊");
    expect(text()).toContain("分析鏡頭 30%");
    await show({ scan: view({ status: "scanning", progress: 0.8, table: table([[0, 25]]) }), autoAlign: true });
    expect(text()).toContain("已把 3 句貼齊鏡頭切換");
  });

  it("分析好之前改了字：時間照樣自動貼齊，改的字留著", async () => {
    await show({ scan: view({ status: "scanning", progress: 0.3, table: table([[0, 10]]) }), autoAlign: true });
    const input = container.querySelector<HTMLInputElement>('[aria-label="第 2 句"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "風好大");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(last?.[1].text).toBe("風好大");
    await show({ scan: view({ table: table([[0, 30]]) }), autoAlign: true });
    expect(last?.[1]).toMatchObject({ text: "風好大", start: 3.1 });
    expect(text()).toContain("貼齊鏡頭切換");
  });

  it("人自己調過時間：不自動套用，免得又移走；對齊過一次之後也不再動", async () => {
    await show({ scan: view({ status: "scanning", progress: 0.3, table: table([[0, 10]]) }), autoAlign: true });
    await act(async () => container.querySelectorAll<HTMLElement>(".cue-row")[1].click());
    const v = container.querySelector("video")!;
    Object.defineProperty(v, "currentTime", { configurable: true, writable: true, value: 3.4 });
    await act(async () => void v.dispatchEvent(new Event("seeked")));
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", code: "KeyI", bubbles: true })));
    const mine = last?.[1].start;
    expect(mine).toBe(3.4);
    await show({ scan: view({ table: table([[0, 30]]) }), autoAlign: true });
    expect(last?.[1].start).toBe(mine);
    expect(text()).toContain("你已經自己調過時間");
  });

  it("音檔：安靜略過，說明一行", async () => {
    await show({ scan: view({ status: "skipped", note: "這是音檔，沒有畫面可以分析鏡頭。" }), autoAlign: true, file: audio });
    expect(last).toBeNull();
    expect(text()).toContain("這是音檔，沒有畫面可以分析鏡頭。所以沒有自動對齊鏡頭");
  });

  it("影像解不開：略過自動對齊，說明一行", async () => {
    await show({ scan: view({ status: "failed", note: "這個瀏覽器解不開這支影片的畫面（hvc1），沒辦法分析鏡頭。" }), autoAlign: true });
    expect(last).toBeNull();
    expect(text()).toContain("沒有自動對齊鏡頭");
  });

  it("設定關掉自動對齊就不會自己動字幕", async () => {
    await show({ scan: view({ table: table([[0, 30]]) }), autoAlign: false });
    expect(last).toBeNull();
    expect(text()).not.toContain("貼齊鏡頭切換");
  });
});

describe("按「對齊鏡頭」查表", () => {
  it("整支分析好：按下去馬上完成", async () => {
    await show({ scan: view({ table: table([[0, 30]]) }), autoAlign: false });
    await act(async () => button("對齊鏡頭")!.click());
    expect(text()).toContain("已分析整支影片，找到 2 個鏡頭切換");
    await act(async () => button("開始對齊")!.click());
    expect(last?.[2].start).toBe(20);
    expect(text()).toContain("整支影片有 2 個鏡頭切換，把 3 句貼齊了");
  });

  it("還在分析：先對齊已分析範圍內的斷點，並說還要多久", async () => {
    await show({ scan: view({ status: "scanning", progress: 0.42, etaSec: 150, table: table([[0, 10]]) }), autoAlign: false });
    await act(async () => button("分析鏡頭 42%")!.click());
    await act(async () => button("開始對齊")!.click());
    expect(last?.[0].end).toBe(3.1);
    expect(last?.[2].start).toBe(20.2);
    expect(text()).toContain("還在分析，已完成 42%，約還要 3 分鐘");
  });
});

describe("自動對齊鏡頭的設定", () => {
  it("長片、短片都預設開，改了會記住", () => {
    expect(autoCutAlignOf(getPreset("short-creative"))).toBe(true);
    expect(autoCutAlignOf(getPreset("short-show"))).toBe(true);
    expect(autoCutAlignOf(getPreset("ccy-long"))).toBe(true);
    savePresetEdits("short-show", { autoCutAlign: false });
    expect(autoCutAlignOf(getPreset("short-show"))).toBe(false);
    savePresetEdits("ccy-long", { autoCutAlign: false });
    expect(autoCutAlignOf(getPreset("ccy-long"))).toBe(false);
  });
});
