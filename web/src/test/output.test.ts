// 字幕要什麼語言：每個風格各記一個、AI 要怎麼寫、舊設定認得出是同一份
import { beforeEach, describe, expect, it } from "vitest";
import { defaultOutput, isOutput, loadOutput, outputName, presetFor, saveOutput, writingFor } from "../lib/output";
import { composeSystemPrompt } from "../lib/pipeline/compose";
import { getPreset } from "../lib/presets";

beforeEach(() => localStorage.clear());

describe("字幕要什麼語言", () => {
  it("沒選過：CCY 長影片是中文加馬來文，其他照原文；選了每個風格各記各的", () => {
    expect(loadOutput("ccy-long")).toEqual({ kind: "to", lang: "ms", withZh: true });
    expect(loadOutput("long")).toEqual({ kind: "source" });
    saveOutput("long", { kind: "to", lang: "en", withZh: false });
    expect(loadOutput("long")).toEqual({ kind: "to", lang: "en", withZh: false });
    expect(loadOutput("ccy-long")).toEqual(defaultOutput("ccy-long"));
    localStorage.setItem("atsub.output.long", '{"kind":"to","lang":"xx","withZh":true}');
    expect(loadOutput("long")).toEqual({ kind: "source" });
    expect(isOutput(null)).toBe(false);
    expect([{ kind: "source" }, { kind: "zh" }, { kind: "to", lang: "ja", withZh: true }, { kind: "to", lang: "ms", withZh: false }].map((o) => outputName(o as never))).toEqual(["原文", "中文", "雙語（日文）", "馬來文"]);
  });
  it("AI 怎麼寫：要原文就照講的語言；要中文或翻譯先寫成中文，CCY 用自己的規則、其他不套 CCY 的規則", () => {
    const ccy = getPreset("ccy-long");
    const long = getPreset("long");
    expect(writingFor(ccy, { kind: "source" })).toBe("general");
    expect(writingFor(ccy, { kind: "zh" })).toBe("ccy");
    expect(writingFor(long, { kind: "zh" })).toBe("zh");
    expect(writingFor(long, { kind: "to", lang: "en", withZh: true })).toBe("zh");
    // 照預設選的時候風格原封不動：昨天送出去的設定才認得出是同一份
    expect(presetFor(ccy, defaultOutput("ccy-long"))).toBe(ccy);
    expect(presetFor(long, defaultOutput("long"))).toBe(long);
    expect(presetFor(long, { kind: "zh" }).writing).toBe("zh");
  });
  it("一般風格的中文寫法：全部寫成中文，但不帶 CCY 的用詞規則", () => {
    const zh = composeSystemPrompt({ writing: "zh", terms: [], punct: "basic" } as never);
    expect(zh).toContain("全部寫成中文");
    expect(zh).not.toMatch(/人寫「他」|RM8|巴剎/);
    expect(composeSystemPrompt({ writing: "general", terms: [], punct: "basic" } as never)).toContain("講什麼語言就寫什麼語言");
    expect(composeSystemPrompt({ writing: "ccy", terms: [] } as never)).toContain("人寫「他」");
  });
});
