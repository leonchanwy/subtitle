// 和 SubtitleX（Python 版）的輸出逐字比對。golden.json 由 Python 原始程式產生。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import golden from "./fixtures/golden.json";
import { cleanText, decodeFile, formatSrt, parseSrt, type Translation } from "../lib/srt";
import { srtToTtml } from "../lib/ttml";
import { syncSubtitles } from "../lib/timesync";
import { parseCues } from "../lib/corrector";

const fixture = (name: string) => resolve(process.cwd(), "src/test/fixtures", name);
const raw = new Uint8Array(readFileSync(fixture("sample.srt")));
const lf = new TextDecoder().decode(raw.subarray(3)).replace(/\r\n/g, "\n");

describe("SRT 解析與輸出", () => {
  const subs = parseSrt(cleanText(decodeFile(raw)));
  it("解析結果和 Python 版相同", () => {
    expect(subs.map((s) => [s.id, s.timestamp, s.text])).toEqual(golden.subs);
  });
  const trans: Translation[] = subs.map((s) => ({ original: s.text, 廣東話口語: "粵:" + s.text, 英文: "EN:" + s.text }) as Translation);
  it.each([
    ["bilingual_l1", "bilingual", "廣東話口語", undefined],
    ["bilingual_l2", "bilingual", "英文", undefined],
    ["dual", "dual_lang", "廣東話口語", "英文"],
    ["single_l1", "single", "廣東話口語", undefined],
    ["single_l2", "single", "英文", undefined],
  ] as const)("%s 格式和 Python 版相同", (key, type, l1, l2) => {
    expect(formatSrt(subs, trans, type, l1, l2)).toBe(golden.formats[key]);
  });
  it("缺少的翻譯標示和 Python 版相同", () => {
    expect(formatSrt(subs, trans.slice(0, 10), "dual_lang", "廣東話口語", "英文")).toBe(golden.formats.missing);
  });
  it("Big5 檔案能正確解碼", () => {
    // 「字幕」的 Big5 編碼
    expect(decodeFile(new Uint8Array([0xa6, 0x72, 0xb9, 0xf5]))).toBe("字幕");
  });
});

describe("其他工具", () => {
  it("TTML 輸出和 Python 版相同", () => {
    expect(srtToTtml(lf, 71, 45)).toBe(golden.ttml);
  });
  it("時間軸同步和 Python 版相同", () => {
    const xml = readFileSync(fixture("edit.xml"), "utf-8");
    const r = syncSubtitles(xml, lf, 0.5);
    expect(r.srt).toBe(golden.synced);
    expect(r.frameRate).toBeCloseTo(golden.frameRate, 9);
  });
  it("錯字修正的 SRT 解析和 Python 版相同", () => {
    expect(parseCues(lf + "\n\n").map((c) => [c.index, c.start, c.end, c.content])).toEqual(golden.cues);
  });
});
