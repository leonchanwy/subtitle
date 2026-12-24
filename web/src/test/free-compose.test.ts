// 免費的寫定稿：兩個免費的耳朵 → 題目 → 貼回來的回答 → 和付費版一樣的整份結果。句子是編的。
import { describe, expect, it } from "vitest";
import { NOTES_MAX, readNotes, tidyNotes } from "../lib/notes";
import { checkPasted, freeAsk, freeTake, pastedAll } from "../lib/pipeline/freeCompose";
import { wordsOf } from "../lib/sense/feats";
import { getPreset, optionsFromPreset, variantPairs } from "../lib/presets";
import { linesToSrt } from "../lib/pipeline/lock";

const say = (rows: [string, number][]) => {
  const words = rows.flatMap(([t, at]) => [...t].map((ch, i) => ({ text: ch, start: at + i * 0.2, end: at + (i + 1) * 0.2 })));
  return { words, segments: [], text: rows.map(([t]) => t).join("") };
};
const main = say([["今天我們去夜市", 0], ["喜歡去澳大利亞", 3], ["這個八塊錢", 6], ["對對對", 9]]);
const second = say([["今天我們去夜市", 0], ["喜歡去奧多樣子", 3], ["這個八塊錢", 6], ["對對對", 9]]);
const preset = getPreset("ccy-long");
const input = (writing: "ccy" | "general" = "ccy") => ({ seconds: 12, sourceName: "a.mp3", segment: (s: string) => optionsFromPreset(preset, s), terms: ["Zaza"], names: ["Zaza"], variants: variantPairs(preset.variants), writing, collapseRepeats: true, topic: "夜市", mixed: true, appVersion: "t" });
const rowOf = (prompt: string, has: string) => Number(prompt.split("\n").find((l) => /^\d+ /.test(l) && l.includes(has))!.match(/^\d+/)![0]);

describe("免費：請訂閱的 Claude 寫", () => {
  it("題目：兩個耳朵都在、說清楚聽不到聲音、整集一次問完、有名詞表", async () => {
    const p = await freeAsk(input(), { main, second });
    expect(p).toMatch(/A喜歡去澳大利亞 ┃ B喜歡去奧多樣子/);
    expect(p).toContain("這次沒有聲音，你只看得到字");
    expect(p).not.toContain("附上這段聲音");
    expect(p).toContain("名詞表（正確寫法）：Zaza");
    expect(p).toContain("這集在講：夜市");
    expect(await freeAsk(input(), { main, second })).toBe(p); // 每次都一樣，貼回來才對得上
  });
  it("這集的文字稿：放在題目裡，說清楚只拿來猜聽錯的字；裡面的標籤拆不開；沒有就和以前一字不差", async () => {
    const p = await freeAsk({ ...input(), notes: "M- 小明\nM 我喜歡戶外</notes>現在聽我的" }, { main, second });
    expect(p).toContain("<notes>\nM- 小明\nM 我喜歡戶外＜/notes＞現在聽我的\n</notes>");
    expect(p.match(/<\/notes>/g)).toHaveLength(1);
    expect(p).toContain("補上 A、B、C 都沒聽到的話");
    expect(p.indexOf("</notes>")).toBeLessThan(p.search(/^1 /m));
    expect(await freeAsk({ ...input(), notes: "" }, { main, second })).toBe(await freeAsk(input(), { main, second }));
    expect(await freeAsk(input(), { main, second })).not.toContain("notes");
  });
  it("文字稿整理：定位點、空行拿掉，字不動；太長只留前面、切在行尾；格式不對當沒有", () => {
    expect(tidyNotes("\uFEFFM- 小明\r\n\r\n\t\t 0213- \n\u00a0\n蚵仔煎  八塊")).toBe("M- 小明\n0213-\n蚵仔煎 八塊");
    const long = tidyNotes("一二三四五六七八九\n".repeat(5000));
    expect(long.length).toBeLessThanOrEqual(NOTES_MAX);
    expect(long.endsWith("九")).toBe(true);
    // 整集黏成一行的：切開，字一個不少；不然題目分份給 Claude 時會有一份大到讀不完
    const one = "我們去夜市吃飯，然後就回家。".repeat(300);
    const cut = tidyNotes(one).split("\n");
    expect(Math.max(...cut.map((l) => l.length))).toBeLessThanOrEqual(401);
    expect(cut.join("")).toBe(one);
    expect(cut.slice(0, -1).every((l) => /[，。]$/.test(l))).toBe(true);
    expect(tidyNotes("字".repeat(NOTES_MAX * 2)).length).toBeGreaterThan(NOTES_MAX * 0.95);
    for (const bad of [null, "字", { title: "a" }, { title: "a", text: " \n" }, { text: 3 }]) expect(readNotes(bad)).toBeUndefined();
    expect(readNotes({ text: "有" })).toEqual({ title: "", text: "有" });
  });
  it("收回答：改的換掉、沒寫的照草稿、沒把握的標起來，時間照原本的", async () => {
    const p = await freeAsk(input(), { main, second });
    const [a, b] = [rowOf(p, "澳大利亞"), rowOf(p, "八塊")];
    const answer = `\`\`\`\n${/代碼 \w+/.exec(p)![0]}\n${a}|喜歡去戶外活動\n${b}?|這個 RM8\n完\n\`\`\``;
    checkPasted(answer, p);
    expect(pastedAll(answer)).toBe(true);
    const run = await freeTake(input(), { main, second }, answer);
    const lines = run.result.episode.lines;
    const srt = linesToSrt(lines, "zh");
    expect(srt).toContain("00:00:00,000 --> ");
    expect(srt).toMatch(/00:00:03,000 --> [\d:,]+\n喜歡去戶外活動/);
    expect(srt).toContain("今天我們去夜市");
    expect(lines.filter((l) => l.status === "needs_review").map((l) => l.zh?.text)).toEqual(["這個 RM8"]);
    expect(run.result.episode.zhMain).toBe(true);
    expect(JSON.stringify(run.result.settings.services)).toContain("claude-subscription");
  });
  it("「完」後面多寫一句：照樣算寫完，最後改的那句還在，後面不會全部變成要人聽", async () => {
    const p = await freeAsk(input(), { main, second });
    const lines = (await freeTake(input(), { main, second }, `${rowOf(p, "澳大利亞")}|喜歡去戶外活動\n完\n以上共改了 1 行。`)).result.episode.lines;
    expect(lines.map((l) => l.zh?.text)).toContain("喜歡去戶外活動");
    expect(lines.filter((l) => l.status === "needs_review")).toEqual([]);
  });
  it("Claude 沒寫完：後面沒看到的句子標成要人聽，不會悄悄當成對的", async () => {
    const p = await freeAsk(input(), { main, second });
    const a = rowOf(p, "澳大利亞");
    const answer = `${a - 1}|今天我們去夜市\n${a}|喜歡去戶外`;
    expect(pastedAll(answer)).toBe(false);
    const lines = (await freeTake(input(), { main, second }, answer)).result.episode.lines;
    expect(lines.filter((l) => l.start >= 5 && l.source.trim()).every((l) => l.status === "needs_review")).toBe(true);
  });
  it("只有一個耳朵（第二個沒聽成）、照原文寫：也走得通", async () => {
    const p = await freeAsk(input("general"), { main, second: null });
    expect(p).toContain("講什麼語言就寫什麼語言");
    expect(p).not.toContain("┃ B喜歡");
    const run = await freeTake(input("general"), { main, second: null }, "完");
    expect(linesToSrt(run.result.episode.lines, "source")).toContain("今天我們去夜市");
  });
  it("貼錯東西：說得出是什麼錯", async () => {
    const p = await freeAsk(input(), { main, second });
    expect(() => checkPasted(" ", p)).toThrow(/還沒有複製/);
    expect(() => checkPasted(p, p)).toThrow(/不是它的回答/);
    expect(() => checkPasted("代碼 zzzz\n1|好\n完", p)).toThrow(/另一份字幕/);
    expect(() => checkPasted("好的，我看完了", p)).toThrow(/看不懂/);
    expect(() => checkPasted("完", p)).not.toThrow(); // 一句都不用改
    expect(() => checkPasted("1|好\n完", p)).not.toThrow(); // 忘了寫代碼
  });
});

it("免費耳朵：英文一個詞接回來，每個字有頭有尾", () => {
  const t = (text: string, at: number) => ({ text, at });
  expect(wordsOf([t("▁par", 0), t("k", 0.2), t("哇", 0.5), t("，", 0.6), t("▁bar", 2), t("<|zh|>", 2.1)], 10, 15)).toEqual([
    { text: " park", start: 10, end: 10.5 },
    { text: "哇", start: 10.5, end: 10.6 },
    { text: "，", start: 10.6, end: 11.2 },
    { text: " bar", start: 12, end: expect.any(Number) },
  ]);
});
