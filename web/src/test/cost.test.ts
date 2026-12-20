import { describe, expect, it } from "vitest";
import { estimate, formatUsd, opusCost, opusCostFullRewrite, sttCost } from "../lib/cost";

describe("成本估算", () => {
  it("轉錄依每小時價格算", () => {
    expect(sttCost("elevenlabs", "scribe_v3", 60)).toBeCloseTo(0.2);
    expect(sttCost("groq", "whisper-large-v3-turbo", 30)).toBeCloseTo(0.02);
    expect(sttCost("gemini", "gemini-transcribe-1", 60)).toBeNull();
  });
  it("Claude Opus 只回傳修改，比整份重寫便宜一半以上", () => {
    expect(opusCost(60, false)).toBeGreaterThan(0.5);
    expect(opusCost(60, false)).toBeLessThan(2);
    expect(opusCost(27, true)).toBeLessThan(opusCostFullRewrite(27, true) / 2);
    expect(opusCost(60, true)).toBeGreaterThan(opusCost(60, false));
  });
  it("加總，未知價格另外列出", () => {
    const c = estimate({ minutes: 27, main: { id: "elevenlabs", model: "scribe_v3", label: "ElevenLabs" }, second: { id: "gemini", model: "gemini-transcribe-1", label: "Gemini" }, opus: true });
    expect(c.unknown).toEqual(["Gemini"]);
    expect(c.total).toBeCloseTo(0.09 + opusCost(27, true), 2);
    expect(formatUsd(0.004)).toBe("不到 US$0.01");
    expect(formatUsd(1.234)).toBe("US$1.23");
  });
});
