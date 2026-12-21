// 校對頁：只列要人確認的句子、信心高中低、沒問題到下一句；鍵盤快速校對（速度、A／S 跳句、M 標記、.kys 覆蓋、打字時單鍵不觸發）、名詞表提示、修正紀錄。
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
  confirmCue,
  isMedium,
  levelOf,
  lowerConfidence,
  needsCheck,
  otherHearings,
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
const tab = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>(".view-tab")).find((b) => b.textContent!.startsWith(label))!;
const showAll = () => click(tab("全部"));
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
    await showAll();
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
    await showAll();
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
    expect(tab("你標記的").textContent).toBe("你標記的2");
    await click(tab("你標記的"));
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
    expect(tab("你標記的").textContent).toBe("你標記的1");
    expect(texts()).toContain("今天我們去海邊");
    await key("KeyS", { shift: true });
    await key("KeyM");
    expect(tab("你標記的").textContent).toBe("你標記的0");
  });
});

describe("快捷鍵", () => {
  it("提示列只放最常用的鍵", () => {
    show();
    const hints = container.querySelector(".key-hints")!.textContent!;
    for (const t of ["播放", "上／下一句", "沒問題，下一句要確認的", "標記回來看"]) expect(hints).toContain(t);
    for (const t of ["在播放點切開", "選版本"]) expect(hints).not.toContain(t);
    expect(container.querySelector(".key-hints")!.textContent).toMatch(/A.*S/);
  });

  it("打字時 A、S、M、F 不會觸發", async () => {
    show();
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[0];
    await act(async () => input.focus());
    for (const code of ["KeyA", "KeyS", "KeyM", "KeyF"]) {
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
    await key("KeyM"); // 現在 M 是下一句，不是標記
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

describe("只看要確認的句子", () => {
  const unsure = (text: string, start: number, x: Partial<ProofCue> = {}): ProofCue => ({ start, end: start + 2, text, confidence: "low", review: { status: "unsure", suggestion: text, original: text, alt: "", reason: "各家聽到的不同" }, ...x });
  const queue: ProofCue[] = [
    { start: 0, end: 2, text: "大家好", confidence: "high", speaker: "S1" },
    unsure("我們去夜市", 2, {
      candidates: [
        { source: "main", provider: "a", model: "m", text: "我們去 夜市！" },
        { source: "second", provider: "b", model: "m", text: "我們去意識" },
        { source: "third", provider: "c", model: "m", text: "我們去意識。" },
        { source: "fourth", provider: "d", model: "m", text: "我們去業師" },
      ],
    }),
    { start: 4, end: 6, text: "好啊走吧", confidence: "medium", speaker: "S2" },
    unsure("三十塊太貴", 6, { confidence: "medium" }),
  ];

  it("一打開只列要確認的；顯示信心、原因和其他聽法，不用選版本，也沒有說話者", async () => {
    show(queue);
    expect(tab("要你確認").textContent).toBe("要你確認2");
    expect(tab("要你確認").getAttribute("aria-selected")).toBe("true");
    expect(texts()).toEqual(["我們去夜市", "三十塊太貴"]);
    expect(rows().map((r) => r.querySelector(".level-chip")!.textContent)).toEqual(["信心低", "信心中"]);
    expect(rows()[0].textContent).toContain("各家聽到的不同");
    // 和現在的字一樣的（只差標點、空格）不列，重複的只列一次
    expect(rows()[0].querySelector(".heard")!.textContent).toBe("其他聽法：「我們去意識」「我們去業師」");
    expect(rows()[0].querySelectorAll(".heard button")).toHaveLength(0);
    for (const t of ["主稿", "說話者", "S1", "保留原文"]) expect(container.textContent).not.toContain(t);
    await key("Digit1");
    expect(last).toBeNull();
  });

  it("按沒問題（或 F）留著現在的字、自動到下一句並播放，都確認完會說；可以復原", async () => {
    show(queue);
    await click(rows()[0].querySelector<HTMLButtonElement>(".btn.primary")!);
    expect(last![1]).toMatchObject({ text: "我們去夜市", review: { resolved: "accepted" } });
    expect(last![1].confidence).toBeUndefined();
    expect(texts()).toEqual(["三十塊太貴"]);
    expect(rows()[0].className).toContain("selected");
    expect(plays).toBe(1);
    expect(media().currentTime).toBeCloseTo(4, 2); // 下一句開頭往前 2 秒
    await key("KeyF");
    expect(last!.some(needsCheck)).toBe(false);
    expect(tab("要你確認").textContent).toBe("要你確認0");
    await key("KeyZ", { ctrl: true });
    expect(tab("要你確認").textContent).toBe("要你確認1");
  });

  it("自己切到「要你確認」而且都處理完時，直接說可以下一步", async () => {
    show(queue.filter((c) => !needsCheck(c)));
    // 沒有要確認的：自動看全部
    expect(tab("全部").getAttribute("aria-selected")).toBe("true");
    await click(tab("要你確認"));
    expect(container.querySelector(".queue-done")!.textContent).toContain("沒有要你確認的句子了");
  });

  it("直接改字就算確認過：離開那一格就從清單拿掉，也記進修正紀錄", async () => {
    show(queue);
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[0];
    await act(async () => input.focus());
    await act(async () => typeInto(input, "我們去夜市吧"));
    expect(texts()).toHaveLength(2); // 打字途中不會不見
    await act(async () => input.blur());
    expect(last![1]).toMatchObject({ text: "我們去夜市吧", review: { resolved: "accepted" } });
    expect(texts()).toEqual(["三十塊太貴"]);
    await correctionsSaved();
    expect((await loadCorrections()).map((c) => [c.from, c.to])).toEqual([["我們去夜市", "我們去夜市吧"]]);
  });

  it("改字時按 Enter：確認這句，游標到下一句要確認的", async () => {
    show(queue);
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[0];
    await act(async () => input.focus());
    input.setSelectionRange(input.value.length, input.value.length);
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })));
    expect(last![1].review!.resolved).toBe("accepted");
    expect((document.activeElement as HTMLInputElement).value).toBe("三十塊太貴");
  });

  it("「信心中等」列出 AI 沒要求確認、但不是很有把握的句子，也能一句一句過", async () => {
    show(queue);
    await click(tab("信心中等"));
    expect(texts()).toEqual(["好啊走吧"]);
    await click(rows()[0].querySelector<HTMLButtonElement>(".btn.primary")!);
    expect(last![2].confidence).toBeUndefined();
    expect(container.querySelector(".queue-done")!.textContent).toContain("沒有信心中等的句子");
  });

  it("「全部」只有選到的那句展開；AI 改過的句子選到才說原本聽成什麼", async () => {
    show([...queue, { start: 8, end: 10, text: "我們回家", confidence: "high", review: { status: "fixed", suggestion: "我們回家", original: "我們回加", alt: "", reason: "同音字" } }]);
    await showAll();
    expect(container.querySelectorAll(".check-box")).toHaveLength(0);
    expect(container.textContent).not.toContain("我們回加");
    await click(rows()[1]);
    expect(container.querySelectorAll(".check-box")).toHaveLength(1);
    await click(rows()[4]);
    expect(rows()[4].querySelector(".ai-note")!.textContent).toContain("原本聽成「我們回加」");
    expect(rows()[4].querySelector(".level-chip")!.textContent).toBe("信心高");
  });

  it("聽這句：從前 2 秒播到後 2 秒", async () => {
    show();
    await click(rows()[0].querySelector<HTMLButtonElement>(".check-actions .btn")!);
    expect(media().currentTime).toBeCloseTo(6, 2);
    expect(plays).toBe(1);
  });

  it("信心的規則", () => {
    expect(levelOf(queue[0])).toBe("high");
    expect(levelOf({ start: 0, end: 1, text: "x", langUnsure: true })).toBe("low"); // 舊存檔沒有信心
    expect(levelOf(unsure("x", 0, { confidence: "high" }))).toBe("medium"); // 要確認的不會標高
    expect([isMedium(queue[2]), isMedium(queue[3])]).toEqual([true, false]);
    expect(confirmCue({ start: 0, end: 1, text: "x", confidence: "low", langUnsure: true })).toEqual({ start: 0, end: 1, text: "x", langUnsure: false });
    expect([lowerConfidence("high", "low"), lowerConfidence("medium", "high"), lowerConfidence(undefined, "high")]).toEqual(["low", "medium", "high"]);
    expect(otherHearings({ start: 0, end: 1, text: "回家", review: { status: "unsure", suggestion: "回家", original: "回加", alt: "會家", reason: "" } })).toEqual(["回加", "會家"]);
  });
});

describe("人手修正：名詞表提示和錯誤紀錄", () => {
  it("改了拉丁字母的人名：提示一行，一鍵加進名詞表，修正也記下來", async () => {
    show();
    await showAll();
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
    await showAll();
    const input = container.querySelectorAll<HTMLInputElement>(".cue-text")[0];
    await act(async () => input.focus());
    await act(async () => typeInto(input, "今天我們去河邊"));
    await act(async () => input.blur());
    expect(container.querySelector(".gloss-hint")).toBeNull();
    await correctionsSaved();
    expect((await loadCorrections()).map((c) => c.to)).toEqual(["今天我們去河邊"]);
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

