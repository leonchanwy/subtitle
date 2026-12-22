// @vitest-environment node
import { describe, expect, it } from "vitest";
import { biggest, findLaughs } from "../lib/laugh/find";
import { BINS, frameCount, levelGain, logMel } from "../lib/laugh/mel";
import { type Session, backupJson, editPrompt, editorNotes, needsBackup, newSession, readSheet, sheetWithMarks } from "../lib/live/notes";

const RATE = 16000;
/** Google 原版模型檔裡那一段算出來的 */
const REF: [number, number, number][] = [
  [0, 0, 1.419], [0, 5, -0.001], [0, 20, -6.111], [0, 40, -6.803], [0, 63, -6.905],
  [1, 0, 0.336], [1, 5, 0.455], [1, 20, -6.37], [1, 40, -6.772], [1, 63, -6.902],
  [50, 0, -6.117], [50, 5, -5.969], [50, 20, 3.842], [50, 40, -6.666], [50, 63, -6.895],
  [97, 0, -6.77], [97, 5, -6.675], [97, 20, -5.511], [97, 40, -5.905], [97, 63, -6.881],
];

describe("聲音 → 音高圖", () => {
  it("和原版算的一樣", () => {
    const x = Float32Array.from({ length: RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * (200 + i * 0.05) * i) / RATE) + 0.1 * Math.sin((2 * Math.PI * 1800 * i) / RATE) * (Math.floor(i / 3000) % 2 ? 1 : 0.2));
    expect(frameCount(x.length)).toBe(98);
    const m = logMel(x, 1, 0, 98);
    for (const [t, b, v] of REF) expect(m[t * BINS + b]).toBeCloseTo(v, 2);
    // 分段算和整條算一樣
    expect(logMel(x, 1, 50, 1)[20]).toBeCloseTo(3.842, 2);
  });
  it("大小聲調成一樣；沒聲音、太短不會出錯", () => {
    const loud = new Float32Array(RATE).map((_, i) => 0.5 * Math.sin(i / 5));
    const quiet = loud.map((v) => v / 10);
    expect(levelGain(quiet) / levelGain(loud)).toBeCloseTo(10, 1);
    expect(levelGain(new Float32Array(RATE))).toBe(1);
    expect(levelGain(new Float32Array(0))).toBe(1);
    expect(frameCount(100)).toBe(0);
  });
});

describe("分數 → 一次一次的笑", () => {
  it("連著的算一次，低於門檻的不算；壞掉的數字不算", () => {
    const s = new Float32Array(40);
    s.set([0.1, 0.4, 0.2], 10);
    s[20] = 0.05;
    s[30] = NaN;
    s[31] = 0.02;
    expect(findLaughs(s)).toEqual([
      { at: 5, sec: 2, power: 0.7 },
      { at: 10, sec: 1, power: 0.05 },
    ]);
  });
  it("最大的幾次，照時間排", () => {
    const l = [3, 9, 1, 7].map((power, i) => ({ at: i * 10, sec: 1, power }));
    expect(biggest(l, 2).map((x) => x.at)).toEqual([10, 30]);
  });
});

describe("笑聲放進筆記", () => {
  const s: Session = {
    ...newSession("社交規則", "2026-12-22", "小明", 1, "RW_MY_0021"),
    backupAt: 5,
    sync: { fullName: "1A.mp3", fullSec: 600, at: 4, takes: [], laughs: [{ at: 65, sec: 4.2, power: 3 }, { at: 200, sec: 1, power: 0.1 }], laughsAt: 9 },
  };
  it("文字稿：插在笑的那一刻正在講的那句後面", () => {
    const out = sheetWithMarks([{ at: 60, text: "他遲到兩小時" }, { at: 70, text: "所以呢" }, { at: 300, text: "結束" }] as Parameters<typeof sheetWithMarks>[0], [], s.sync!.laughs);
    expect(out.split("\n").map((l) => l.trim()).filter((l) => !/^〔\d/.test(l))).toEqual(["他遲到兩小時", "〔笑 4 秒〕", "所以呢", "〔笑〕", "結束"]);
  });
  it("手打的文字稿時間寫得少，位置只是大約，要寫出幾分幾秒", () => {
    const { lines } = readSheet("0100\n他遲到兩小時\n真的嗎\n0500\n結束", 600);
    expect(sheetWithMarks(lines, [], s.sync!.laughs)).toContain("〔笑 4 秒，大約在 0:01:05〕");
  });
  it("整份沒寫時間的文字稿：笑聲不放（不知道是哪一句），星星放最後", () => {
    const { lines } = readSheet("歡迎來到節目\n他遲到兩小時\n結束", 600);
    const star = { mark: { id: "a", kind: "star" as const, at: 0, take: 1, t: 1, text: "好笑" }, full: 60, guess: false };
    const out = sheetWithMarks(lines, [star], s.sync!.laughs);
    expect(out).not.toContain("〔笑");
    expect(out.split("\n").at(-1)).toContain("★");
  });
  it("給剪輯師的：說清楚是電腦聽的、不代表要留", () => {
    const t = editorNotes(s);
    expect(t).toContain("0:01:05　笑 4 秒");
    expect(t).toContain("全場 2 次");
    expect(t).toContain("不代表一定要留");
    // 沒有現場記號，就不要說是企劃按的
    expect(t).toContain("沒有在現場按記號");
    expect(t).not.toContain("★ 前面那幾句");
    // 沒有笑聲就一個字都不提
    expect(editorNotes({ ...s, sync: { ...s.sync!, laughs: [] } })).not.toContain("笑的地方");
    expect(editorNotes({ ...s, sync: { ...s.sync!, laughs: undefined } })).not.toContain("大家在笑");
  });
  it("給 Claude 的指令：有笑聲才解釋；沒有時間的文字稿不提", () => {
    expect(editPrompt(s, "x")).toContain("〔笑〕是電腦從聲音聽出來的");
    expect(editPrompt(s, "x", false)).not.toContain("〔笑〕");
    expect(editPrompt({ ...s, sync: undefined }, "x")).not.toContain("〔笑〕");
  });
  it("備份帶笑聲的時間；備份之後才找到的要提醒再備份", () => {
    expect(JSON.parse(backupJson(s)).laughs1A).toEqual([[65, 4.2, 3], [200, 1, 0.1]]);
    // 只放 1A 來聽的，不見了重放就好，不叫人備份；有星星的才要
    expect(needsBackup(s)).toBe(false);
    const starred = { ...s, marks: [{ id: "a", kind: "star" as const, at: 1, take: null, t: null, text: "" }] };
    expect(needsBackup(starred)).toBe(true);
    expect(needsBackup({ ...starred, backupAt: 10 })).toBe(false);
  });
});
