// 校對頁的鍵盤快速校對：速度、A／S 跳句、M 標記、只看標記、.kys 覆蓋、打字時單鍵不觸發、1／2／3 選版本、名詞表提示、修正紀錄。
// 句子都是自己編的。
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SubtitlePreview, { defaultLook } from "../pages/SubtitlePreview";
import type { Glossary } from "../lib/glossary";
import { memoryBackend, setBackend, kvGet } from "../lib/store";
import { clearWork, loadWork, saveWork, workSaved, WORK_KEY, type SavedWork } from "../lib/work";
import { parseKys, saveShortcuts } from "../lib/shortcuts";
import {
  type GlossarySuggestion,
  type ProofCue,
  correctionKey,
  correctionsCsv,
  correctionsSaved,
  loadCorrections,
  loadSpeed,
  markedIndexes,
  stepCue,
  stepSpeed,
  suggestGlossary,
  versionsOf,
} from "../lib/proofread";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let last: ProofCue[] | null;
let added: GlossarySuggestion[];
let plays: number;

beforeEach(() => {
  localStorage.clear();
  setBackend(memoryBackend());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  last = null;
  added = [];
  plays = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () {
    plays++;
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  clearWork();
  setBackend(null);
});

const base: ProofCue[] = [
  { start: 1.0, end: 3.0, text: "今天我們去海邊" },
  { start: 3.0, end: 5.0, text: "我見到 Lim Lee 了" },
  { start: 5.0, end: 7.0, text: "小棒說風很大" },
  {
    start: 8.0,
    end: 10.0,
    text: "吃飯然後回去",
    review: { status: "unsure", suggestion: "吃飯然後回去", original: "吃飯然後回家", alt: "吃飯然後回處", reason: "兩家聽到的不同" },
  },
];
const GLOSSARY: Glossary = { people: "小胖 | Lim Li", brands: "", malaysia: "", other: "" };
const video = new File([new Uint8Array(4)], "海邊.mp4", { type: "video/mp4" });

function Harness({ start = base }: { start?: ProofCue[] }) {
  const [cues, setCues] = useState(start);
  return (
    <SubtitlePreview
      file={video}
      cues={cues}
      onChange={(c) => {
        last = c;
        setCues(c);
      }}
      look={defaultLook("long")}
      onLook={() => {}}
      kind="long"
      maxChars={20}
      glossary={GLOSSARY}
      onAddGlossary={(g) => added.push(g)}
    />
  );
}
const show = (start?: ProofCue[]) => act(() => root.render(<Harness start={start} />));
const key = (code: string, m: { shift?: boolean; ctrl?: boolean } = {}) =>
  act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { code, key: code, shiftKey: !!m.shift, ctrlKey: !!m.ctrl, bubbles: true })));
const rows = () => Array.from(container.querySelectorAll<HTMLElement>(".cue-row"));
const texts = () => Array.from(container.querySelectorAll<HTMLInputElement>(".cue-text")).map((i) => i.value);
const selectedIndex = () => rows().findIndex((r) => r.className.includes("selected"));
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === label);
const click = (el: HTMLElement | undefined) => act(async () => el!.click());
const media = () => container.querySelector("video")!;
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("播放速度", () => {
  it("影片旁有 1、1.25、1.5、2 倍可以選，快捷鍵加減速，下次沿用", async () => {
    show();
    const group = container.querySelector('[aria-label="播放速度"]')!;
    expect(Array.from(group.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["1×", "1.25×", "1.5×", "2×"]);
    await click(button("1.5×"));
    expect(media().playbackRate).toBe(1.5);
    expect(loadSpeed()).toBe(1.5);
    await key("Period", { shift: true });
    expect(media().playbackRate).toBe(2);
    await key("Period", { shift: true }); // 到頭了停在 2 倍
    expect(media().playbackRate).toBe(2);
    await key("Comma", { shift: true });
    await key("Comma", { shift: true });
    expect(media().playbackRate).toBe(1.25);
    // 重新打開：記得上次的速度
    act(() => root.unmount());
    root = createRoot(container);
    show();
    expect(container.querySelector('[aria-label="播放速度"] [aria-checked="true"]')!.textContent).toBe("1.25×");
    expect(media().playbackRate).toBe(1.25);
  });

  it("換檔的規則", () => {
    expect(stepSpeed(1, 1)).toBe(1.25);
    expect(stepSpeed(1, -1)).toBe(1);
    expect(stepSpeed(2, 1)).toBe(2);
    expect(stepSpeed(1.5, -1)).toBe(1.25);
  });
});

describe("A／S 跳句", () => {
  it("S 到下一句、A 到上一句，跳過去就從那句開頭播放", async () => {
    show();
    await key("KeyS");
    expect(selectedIndex()).toBe(0);
    expect(plays).toBe(1);
    await key("KeyS");
    expect(selectedIndex()).toBe(1);
    expect(media().currentTime).toBeCloseTo(3.01, 2);
    expect(plays).toBe(2);
    await key("KeyA");
    expect(selectedIndex()).toBe(0);
    expect(plays).toBe(3);
  });

  it("在一句裡播超過 1 秒按 A，先回到這句開頭；空白處也找得到上下句", () => {
    const cues = [
      { start: 1, end: 3 },
      { start: 3, end: 5 },
      { start: 8, end: 9 },
    ];
    expect(stepCue(cues, 3.2, -1)).toBe(0);
    expect(stepCue(cues, 4.5, -1)).toBe(1);
    expect(stepCue(cues, 6, -1)).toBe(1);
    expect(stepCue(cues, 6, 1)).toBe(2);
    expect(stepCue(cues, 0, 1)).toBe(0);
    expect(stepCue(cues, 8.5, 1)).toBe(-1);
  });
});

describe("M 標記之後回來看", () => {
  it("按 M 標記、再按一次取消；清單和時間軸都看得到，和 AI 的要確認分開", async () => {
    show();
    await key("KeyS");
    await key("KeyS");
    await key("KeyM");
    expect(last![1].marked).toBe(true);
    expect(rows()[1].className).toContain("marked");
    expect(rows()[1].textContent).toContain("回來看");
    expect(container.querySelectorAll(".mark-timeline .tick.mark")).toHaveLength(1);
    // AI 要確認的那句在時間軸上是另一種記號，不算標記
    expect(container.querySelectorAll(".mark-timeline .tick.flag")).toHaveLength(1);
    expect(rows()[3].className).not.toContain("marked");
    expect(container.textContent).toContain("已標記第 2 句");
    await key("KeyM");
    expect(last![1].marked).toBeUndefined();
    expect(container.querySelectorAll(".mark-timeline .tick.mark")).toHaveLength(0);
  });

  it("標記跟著自動存檔存起來，舊的存檔沒有標記也讀得進來", async () => {
    show();
    await key("KeyS");
    await key("KeyM");
    const work = { fileName: "海邊.mp4", fileSize: 4, fileModified: 0, step: 4, presetId: "general", language: "zh", mode: "rule", cues: last!, downloaded: false };
    saveWork(work);
    await workSaved();
    const stored = await kvGet<SavedWork>(WORK_KEY);
    expect(stored!.cues[0].marked).toBe(true);
    expect(markedIndexes(loadWork()!.cues)).toEqual([0]);
    // 舊存檔：句子沒有 marked
    saveWork({ ...work, cues: base });
    await workSaved();
    expect(markedIndexes(loadWork()!.cues)).toEqual([]);
  });

  it("只看有標記的、跳到上一個／下一個標記、改好了清掉，顯示還剩幾個", async () => {
    show(base.map((c, i) => (i === 0 || i === 2 ? { ...c, marked: true } : c)));
    expect(button("只看標記的（還剩 2）")).toBeTruthy();
    await click(button("只看標記的（還剩 2）"));
    expect(texts()).toEqual(["今天我們去海邊", "小棒說風很大"]);
    await key("KeyS", { shift: true }); // 下一個標記
    expect(rows().find((r) => r.className.includes("selected"))!.dataset.i).toBe("0");
    await key("KeyS", { shift: true });
    expect(rows().find((r) => r.className.includes("selected"))!.dataset.i).toBe("2");
    await key("KeyA", { shift: true }); // 上一個標記
    expect(rows().find((r) => r.className.includes("selected"))!.dataset.i).toBe("0");
    // 改好了：按這句的按鈕拿掉標記，這句先留在畫面上
    await click(rows()[0].querySelector<HTMLButtonElement>(".mark-btn")!);
    expect(last![0].marked).toBeUndefined();
    expect(button("只看標記的（還剩 1）")).toBeTruthy();
    expect(texts()).toContain("今天我們去海邊");
    await key("KeyS", { shift: true });
    await key("KeyM");
    expect(button("標記都處理完了 ✓")).toBeTruthy();
  });
});

describe("快捷鍵", () => {
  it("提示列只放最常用的鍵", () => {
    show();
    const hints = container.querySelector(".key-hints")!.textContent!;
    for (const t of ["播放", "上／下一句", "標記回來看", "速度", "選版本"]) expect(hints).toContain(t);
    expect(hints).not.toContain("在播放點切開");
    expect(container.querySelector(".key-hints")!.textContent).toMatch(/A.*S/);
  });

  it("打字時 A、S、M、1、2、3 不會觸發", async () => {
    show();
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[3];
    await act(async () => input.focus());
    for (const code of ["KeyA", "KeyS", "KeyM", "Digit1", "Digit2"]) {
      await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { code, key: code.slice(-1).toLowerCase(), bubbles: true })));
    }
    expect(last).toBeNull();
    expect(plays).toBe(0);
    expect(container.querySelector(".mode-tag")!.textContent).toBe("改字中");
  });

  it(".kys 把 M 用在別的動作時以檔案為準；Premiere 的加標記對到這裡的標記", async () => {
    const ch = (c: string) => String(0x80000000 + c.charCodeAt(0));
    const kys = `<?xml version="1.0"?><PremiereData Version="3"><shortcuts><platform>windows</platform><context.global>
<item.0><commandname>cmd.tlnav.next.edit</commandname><virtualkey>${ch("m")}</virtualkey></item.0>
<item.1><commandname>cmd.marker.add</commandname><virtualkey>${ch("b")}</virtualkey></item.1>
</context.global></shortcuts></PremiereData>`;
    const parsed = parseKys(kys);
    saveShortcuts({ name: "我的設定.kys", bindings: parsed.bindings, found: parsed.found });
    show();
    expect(container.querySelector(".key-hints")!.textContent).toContain("B");
    await key("KeyM"); // 現在 M 是下一句（不播放），不是標記
    expect(selectedIndex()).toBe(0);
    expect(last).toBeNull();
    await key("KeyB");
    expect(last![0].marked).toBe(true);
    // 面板顯示實際的鍵
    await click(button("⌨︎ 快捷鍵"));
    const row = Array.from(container.querySelectorAll(".keys-row")).find((r) => r.textContent!.startsWith("標記之後回來看"))!;
    expect(row.querySelector("kbd")!.textContent).toBe("B");
    expect(row.querySelector(".from-file")).toBeTruthy();
  });
});

describe("各家版本", () => {
  it("列出主稿、對照、AI 建議，按 1／2／3 取代這句，可以復原", async () => {
    show();
    await click(rows()[3]);
    const labels = Array.from(rows()[3].querySelectorAll(".version-label")).map((e) => e.textContent);
    expect(labels).toEqual(["主稿", "對照", "AI 建議"]);
    await key("Digit2");
    expect(texts()[3]).toBe("吃飯然後回處");
    expect(last![3].review!.resolved).toBe("kept");
    expect(container.textContent).toContain("第 4 句換成對照的版本");
    await click(button("復原"));
    expect(texts()[3]).toBe("吃飯然後回去");
    await key("Digit1");
    expect(texts()[3]).toBe("吃飯然後回家");
    await key("KeyZ", { ctrl: true });
    expect(texts()[3]).toBe("吃飯然後回去");
    // 聽前後 2 秒
    await key("KeyD");
    expect(media().currentTime).toBeCloseTo(6, 2);
    expect(plays).toBeGreaterThan(0);
  });

  it("有核心資料的 candidates 時，1 主稿、2 對照、3 第三家", () => {
    const v = versionsOf({
      start: 0,
      end: 1,
      text: "x",
      candidates: [
        { source: "third", provider: "openai", model: "m", text: "三" },
        { source: "main", provider: "elevenlabs", model: "scribe_v3", text: "一" },
        { source: "second", provider: "gemini", model: "g", text: "" },
      ],
    });
    expect(v.map((x) => [x.n, x.text])).toEqual([
      [1, "一"],
      [3, "三"],
    ]);
    expect(v[0].label).toBe("主稿（elevenlabs）");
  });
});

describe("人手修正：名詞表提示和錯誤紀錄", () => {
  it("改了拉丁字母的人名：提示一行，一鍵加進名詞表，修正也記下來", async () => {
    show();
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[1];
    await act(async () => input.focus());
    await act(async () => typeInto(input, "我見到 Lim Li 了"));
    expect(container.querySelector(".gloss-hint")).toBeNull(); // 打字途中不跳
    await act(async () => input.blur());
    expect(container.querySelector(".gloss-hint")!.textContent).toContain("Lim Lee=Lim Li");
    await click(button("加入"));
    expect(added).toEqual([{ wrong: "Lim Lee", right: "Lim Li", group: "people", line: "Lim Lee=Lim Li" }]);
    expect(container.textContent).toContain("已加進名詞表");
    await correctionsSaved();
    const list = await loadCorrections();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ file: "海邊.mp4", from: "我見到 Lim Lee 了", to: "我見到 Lim Li 了", how: "typed", start: 3 });
    const all = await kvGet<unknown[]>(correctionKey());
    expect(all).toHaveLength(1);
    expect(container.textContent).toContain("匯出修正紀錄");
  });

  it("改一般的字不跳提示，但一樣記進錯誤紀錄", async () => {
    show();
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[0];
    await act(async () => input.focus());
    await act(async () => typeInto(input, "今天我們去河邊"));
    await act(async () => input.blur());
    expect(container.querySelector(".gloss-hint")).toBeNull();
    await correctionsSaved();
    expect((await loadCorrections()).map((c) => c.to)).toEqual(["今天我們去河邊"]);
  });

  it("選版本也記一筆", async () => {
    show();
    await click(rows()[3]);
    await key("Digit1");
    await correctionsSaved();
    expect(await loadCorrections()).toMatchObject([{ from: "吃飯然後回去", to: "吃飯然後回家", how: "picked", pick: "main" }]);
  });

  it("什麼時候算名詞", () => {
    expect(suggestGlossary("我見到 Lim Lee 了", "我見到 Lim Li 了", GLOSSARY)?.line).toBe("Lim Lee=Lim Li");
    // 名詞表附近：多出名詞表裡的詞
    expect(suggestGlossary("小棒說風很大", "小胖說風很大", GLOSSARY)).toMatchObject({ wrong: "小棒", right: "小胖", group: "people" });
    // 一般的中文改字、句首大寫都不算
    expect(suggestGlossary("風很大", "風好大", GLOSSARY)).toBeNull();
    expect(suggestGlossary("saya pergi ke kedai", "Saya pergi ke kedai", GLOSSARY)).toBeNull();
    // 名詞表已經有這組就不再提示
    expect(suggestGlossary("我見到 Lim Lee", "我見到 Lim Li", { ...GLOSSARY, people: "Lim Lee=Lim Li" })).toBeNull();
  });

  it("修正紀錄匯出成 CSV", () => {
    const csv = correctionsCsv([{ at: "2026-12-20T01:00:00.000Z", file: "a.mp4", start: 3, from: "回家", to: "回去, 吧", how: "picked", pick: "second" }]);
    expect(csv.startsWith("\uFEFF時間,檔案")).toBe(true);
    expect(csv).toContain('回家,"回去, 吧",選了對照');
  });
});

describe("說話者篩選", () => {
  it("句子有說話者才顯示篩選", async () => {
    show();
    expect(container.querySelector('[aria-label="依說話者篩選"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    show(base.map((c, i) => ({ ...c, speaker: i % 2 ? "S2" : "S1" })));
    const sel = container.querySelector<HTMLSelectElement>('[aria-label="依說話者篩選"]')!;
    await act(async () => {
      sel.value = "S2";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(texts()).toEqual(["我見到 Lim Lee 了", "吃飯然後回去"]);
  });
});
