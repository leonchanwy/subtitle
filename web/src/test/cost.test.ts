import { describe, expect, it } from "vitest";
import { estimate, formatUsd, opusCost, opusCostFullRewrite, sttCost } from "../lib/cost";

describe("成本估算", () => {
  it("轉錄依每小時價格算", () => {
    expect(sttCost("elevenlabs", "scribe_v3", 60)).toBeCloseTo(0.2);
    expect(sttCost("groq", "whisper-large-v3-turbo", 30)).toBeCloseTo(0.02);
    expect(sttCost("gemini", "gemini-transcribe-1", 60)).toBeCloseTo(0.19);
    expect(sttCost("openai", "gpt-transcribe", 60)).toBeCloseTo(0.27);
    expect(sttCost("azure", "沒有這個模型", 60)).toBeNull();
    // ElevenLabs 送專有名詞每小時多 US$0.05，其他家不加
    expect(sttCost("elevenlabs", "scribe_v3", 60, { terms: true })).toBeCloseTo(0.25);
    expect(sttCost("gemini", "gemini-transcribe-1", 60, { terms: true })).toBeCloseTo(0.19);
  });
  it("Claude Opus 只回傳修改，提示詞變長後仍比整份重寫便宜四成以上", () => {
    expect(opusCost(60, false)).toBeGreaterThan(0.5);
    expect(opusCost(60, false)).toBeLessThan(2);
    expect(opusCost(27, true)).toBeLessThan(opusCostFullRewrite(27, true) * 0.6);
    expect(opusCost(60, true)).toBeGreaterThan(opusCost(60, false));
  });
  it("加總，未知價格另外列出", () => {
    const c = estimate({ minutes: 27, main: { id: "elevenlabs", model: "scribe_v3", label: "ElevenLabs" }, second: { id: "gemini", model: "gemini-transcribe-1", label: "Gemini" }, opus: true });
    expect(c.unknown).toEqual([]);
    expect(c.total).toBeCloseTo(0.09 + 0.0855 + opusCost(27, true), 3);
    const u = estimate({ minutes: 27, main: { id: "azure", model: "不知道", label: "Microsoft" }, opus: false });
    expect(u.unknown).toEqual(["Microsoft"]);
    expect(formatUsd(0.004)).toBe("不到 US$0.01");
    expect(formatUsd(1.234)).toBe("US$1.23");
  });
});

import { LLM_PRICES, correctCost, per1000Chars, srtStats, sttPriceText, translateCost } from "../lib/cost";

describe("每個選項的費用", () => {
  const srt = "1\n00:00:01,000 --> 00:00:02,000\n今天天氣很好\n\n2\n00:00:02,500 --> 00:00:04,000\n我們去吃飯\n吧\n";
  it("算出條數和字數", () => {
    expect(srtStats(srt)).toEqual({ lines: 2, chars: 12 });
  });
  it("27 分鐘的字幕（約 6,500 字、1,080 條）用 Opus 翻譯大概一兩塊美金，Sonnet 便宜一半", () => {
    const s = { lines: 1080, chars: 6500 };
    const opus = translateCost("claude-opus-5-5", s)!;
    const sonnet = translateCost("claude-sonnet-5-5", s)!;
    expect(opus).toBeGreaterThan(0.2);
    expect(opus).toBeLessThan(2.5);
    expect(sonnet).toBeCloseTo(opus / 2, 5);
  });
  it("套用 CCY 長影片標準時多送規則和字數上限，估算跟著變多", () => {
    const st = { lines: 1080, chars: 6500 };
    const plain = translateCost("claude-opus-5-5", st)!;
    const std = translateCost("claude-opus-5-5", st, true, { systemChars: 500, perLine: true })!;
    expect(std).toBeGreaterThan(plain * 1.05);
    expect(std).toBeLessThan(plain * 1.6);
  });
  it("CCY 長影片的中文 → 馬來文：只回傳馬來文省下的和多送的提示詞、縮短請求差不多抵銷，和舊的估算在一倍半以內", () => {
    const st = { lines: 1218, chars: 8274 };
    const old = translateCost("claude-opus-5-5", st, true, { systemChars: 700, perLine: true })!;
    const zhms = translateCost("claude-opus-5-5", st, true, { systemChars: 2000, perLine: true, zhms: true })!;
    expect(zhms).toBeGreaterThan(0.2);
    expect(zhms).toBeLessThan(old * 1.5);
    expect(zhms).toBeGreaterThan(old * 0.5);
    // 提示詞越長越貴
    expect(translateCost("claude-opus-5-5", st, true, { systemChars: 3000, perLine: true, zhms: true })!).toBeGreaterThan(zhms);
    // 前 5 分鐘大約是全片的五分之一
    const five = translateCost("claude-opus-5-5", { lines: 225, chars: 1530 }, true, { systemChars: 2000, perLine: true, zhms: true })!;
    expect(five).toBeLessThan(zhms / 3);
  });
  it("查不到官方價的模型回傳 null", () => {
    expect(translateCost("gemini-4-argon", { lines: 10, chars: 60 })).toBeNull();
    expect(correctCost("some-new-model", { lines: 10, chars: 60 }, 500)).toBeNull();
  });
  it("錯字修正每條都送一次規則，條數越多越貴", () => {
    const a = correctCost("claude-sonnet-5-5", { lines: 100, chars: 600 }, 800)!;
    const b = correctCost("claude-sonnet-5-5", { lines: 200, chars: 600 }, 800)!;
    expect(b).toBeGreaterThan(a * 1.5);
  });
  it("沒檔案時給單價", () => {
    expect(per1000Chars((s) => translateCost("claude-opus-5-5", s))).toBeGreaterThan(0);
    expect(sttPriceText("elevenlabs", "scribe_v3", null)).toBe("每小時 US$0.20");
    expect(sttPriceText("gemini", "gemini-transcribe-1", null)).toBe("每小時 US$0.19");
    expect(sttPriceText("azure", "不知道", null)).toBe("價格未公布");
    expect(sttPriceText("elevenlabs", "scribe_v3", 27)).toBe("約 US$0.09");
  });
  it("清單上的 Claude 模型都有價格", () => {
    for (const m of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6-luna", "gemini-3.8-flash"]) expect(LLM_PRICES[m]).toBeTruthy();
  });
});
