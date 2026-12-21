import { describe, expect, it } from "vitest";
import { MISSING, canTranslate, editSource, exportIssues, linesToSrt, lockLines, rowsMode, setTranslation, staleRows, lockNew } from "../lib/pipeline/lock";
import { STAGE_ORDER, computeStageHashes, hashString, markStage, planRerun, stableStringify } from "../lib/pipeline/stages";
import { buildRunResult, runSummary, stripSecrets, validateRunResult } from "../lib/pipeline/runResult";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { emptyLine } from "../lib/pipeline/types";

function line(id: string, start: number, end: number, source: string, lang: LineRecord["lang"], extra: Partial<LineRecord> = {}): LineRecord {
  return { ...emptyLine(id, start, end), source, lang, speaker: "S1", ...extra };
}

const sample = () => [line("l0001", 0, 1.5, "你要去哪裡？", "zh"), line("l0002", 1.5, 3, "Saya nak balik rumah", "ms"), line("l0003", 3.2, 4.4, "OK see you", "en")];

describe("鎖定原文", () => {
  it("鎖定時講的語言那一行等於原文；沒鎖定不能翻譯", () => {
    const before = sample();
    expect(canTranslate(before[0])).toBe(false);
    expect(setTranslation(before[1], "zh", { text: "我要回家" })).toBe(before[1]);
    const [zh, ms, en] = lockLines(before);
    expect(zh.zh?.text).toBe("你要去哪裡？");
    expect(ms.ms?.text).toBe("Saya nak balik rumah");
    expect(en.zh).toBeUndefined();
    expect(canTranslate(ms)).toBe(true);
  });

  it("講的語言那一行不收翻譯", () => {
    const [zh] = lockLines(sample());
    expect(setTranslation(zh, "zh", { text: "別的" }).zh?.text).toBe("你要去哪裡？");
  });

  it("鎖定後改原文：講的語言那一行跟著改，另一行標成要更新，舊原文存進 before", () => {
    let [zh] = lockLines(sample());
    zh = setTranslation(zh, "ms", { text: "Awak nak pergi mana?" });
    const edited = editSource(zh, "你要去哪裡吃？");
    expect(edited.zh).toEqual({ text: "你要去哪裡吃？" });
    expect(edited.ms).toMatchObject({ text: "Awak nak pergi mana?", stale: true });
    expect(edited.before).toBe("你要去哪裡？");
    expect(edited.decision?.by).toBe("human");
    expect(edited.status).toBe("reviewed");
    expect([edited.start, edited.end]).toEqual([0, 1.5]);
    expect(staleRows([edited])).toEqual([{ id: "l0001", row: "ms" }]);
    // 再寫入新翻譯就不是 stale
    expect(setTranslation(edited, "ms", { text: "Awak nak makan di mana?" }).ms?.stale).toBe(false);
  });

  it("沒鎖定時改原文不標 stale", () => {
    const e = editSource(sample()[0], "改過了");
    expect(e.zh).toBeUndefined();
  });
});

describe("三種 SRT 從同一份資料產生", () => {
  const locked = (() => {
    const [a, b, c] = lockLines(sample());
    return [setTranslation(a, "ms", { text: "Awak nak pergi mana?" }), setTranslation(b, "zh", { text: "我要回家" }), setTranslation(c, "zh", { text: "好 再見" })];
  })();

  it("原話版", () => {
    expect(linesToSrt(locked, "source")).toBe("1\n00:00:00,000 --> 00:00:01,500\n你要去哪裡？\n\n2\n00:00:01,500 --> 00:00:03,000\nSaya nak balik rumah\n\n3\n00:00:03,200 --> 00:00:04,400\nOK see you\n");
  });

  it("全中文版：外語句用中文翻譯", () => {
    const srt = linesToSrt(locked, "zh");
    expect(srt).toContain("我要回家");
    expect(srt).toContain("好 再見");
    expect(srt).not.toContain("Saya");
  });

  it("雙語：中文在上、馬來文在下；沒翻譯的寫待翻譯；不寫說話者", () => {
    const srt = linesToSrt(locked, "bilingual");
    expect(srt).toContain("你要去哪裡？\nAwak nak pergi mana?");
    expect(srt).toContain("我要回家\nSaya nak balik rumah");
    expect(srt).toContain(`好 再見\n${MISSING}`);
    expect(srt).not.toContain("S1");
    expect(exportIssues(locked, "bilingual")).toEqual({ unlocked: 0, missing: 1, stale: 0, needsReview: 0 });
    expect(exportIssues(sample(), "source").unlocked).toBe(3);
  });

  it("自己排每行：上馬來文、下中文；原話配馬來文；只有中文行時和全中文版一樣", () => {
    expect(linesToSrt(locked, "bilingual", { rows: ["ms", "zh"] })).toContain("Saya nak balik rumah\n我要回家");
    expect(linesToSrt(locked, "bilingual", { rows: ["source", "ms"] })).toContain("OK see you\n" + MISSING);
    expect(linesToSrt(locked, "zh", { rows: ["zh"], zhRow: "source" })).toBe(linesToSrt(locked, "zh"));
    expect(rowsMode(["ms", "zh"])).toBe("bilingual");
    expect(rowsMode(["source", "zh"])).toBe("zh");
    expect(rowsMode(["source"])).toBe("source");
  });
});

describe("階段雜湊", () => {
  const inputs = { audio: { name: "ep1.mp4", size: 100 }, main: { model: "scribe_v3" }, second: { model: "gemini" }, segment: { maxChars: 14 }, replacements: [["阿華", "阿花"]] as [string, string][], terms: ["阿花"], judge: { effort: "medium" }, translateMs: { register: "formal" } };

  it("同樣的內容得到同樣的雜湊，key 順序不影響", () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(stableStringify({ a: [2, { c: 4, d: 3 }], b: 1 }));
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
  });

  it("上游一變，下游跟著變", () => {
    const a = computeStageHashes(inputs);
    const b = computeStageHashes({ ...inputs, segment: { maxChars: 12 } });
    expect(a["transcribe-main"]).toBe(b["transcribe-main"]);
    expect(a.align).not.toBe(b.align);
    expect(a.judge).not.toBe(b.judge);
    expect(a.qc).not.toBe(b.qc);
  });

  it("改名詞表：不重新轉錄、不重新斷句，judge 只重判受影響的句子", () => {
    const h = computeStageHashes(inputs);
    let ep: Episode = { v: 1, ranges: null, lines: [], terms: [] };
    for (const s of STAGE_ORDER) ep = markStage(ep, s, h[s], 1);
    expect(planRerun(ep.stages, inputs).stages).toEqual([]);
    const plan = planRerun(ep.stages, { ...inputs, replacements: [["阿華", "阿花"], ["Diana", "Dayana"]] }, ["l0007"]);
    expect(plan.stages).toEqual(["glossary", "judge", "lock", "translate-zh", "translate-ms", "qc"]);
    expect(plan.judgeOnly).toEqual(["l0007"]);
  });

  it("改 judge 的設定：整個 judge 重跑", () => {
    const h = computeStageHashes(inputs);
    let ep: Episode = { v: 1, ranges: null, lines: [], terms: [] };
    for (const s of STAGE_ORDER) ep = markStage(ep, s, h[s], 1);
    const plan = planRerun(ep.stages, { ...inputs, terms: ["阿花", "Ahua"] });
    expect(plan.stages[0]).toBe("judge");
    expect(plan.judgeOnly).toBeUndefined();
  });
});

describe("結果檔", () => {
  const episode: Episode = { v: 1, ranges: null, lines: sample(), terms: ["阿花"] };

  it("組結果檔時拿掉任何 key，用量的 token 數留著", () => {
    const r = buildRunResult({
      appVersion: "1.0.0",
      sourceName: "ep1.mp4",
      createdAt: "2026-12-20T00:00:00.000Z",
      episode,
      usage: [{ provider: "anthropic", model: "claude-opus-5-5", stage: "judge", inputTokens: 100, outputTokens: 10, costUsd: 0.1 }],
      settings: { apiKey: "sk-ant-abc", nested: { anthropicKey: "x", accessToken: "y", model: "scribe_v3", note: "AIzaSyFAKE" }, keys: { openai: "sk-proj-1" } },
    });
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/sk-ant|sk-proj|AIza|accessToken|anthropicKey|apiKey/);
    expect(r.settings).toEqual({ nested: { model: "scribe_v3" } });
    expect(r.usage[0].inputTokens).toBe(100);
    expect(validateRunResult(JSON.parse(json)).ok).toBe(true);
  });

  it("stripSecrets 回報拿掉了哪些路徑", () => {
    expect(stripSecrets({ a: { apiKey: "1" }, b: ["sk-x"] }).removed).toEqual(["a.apiKey", "b[0]"]);
  });

  it("壞掉的結果檔給看得懂的錯誤", () => {
    expect(validateRunResult("x")).toEqual({ ok: false, errors: ["檔案內容不是 JSON 物件"] });
    const good = buildRunResult({ appVersion: "1", sourceName: "a", episode });
    const dup = JSON.parse(JSON.stringify(good));
    dup.episode.lines[1].id = "l0001";
    dup.episode.lines[2].flags = ["奇怪"];
    const r = validateRunResult(dup);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.join("\n")).toContain("重複");
      expect(r.errors.join("\n")).toContain("旗標不認得");
    }
    const leaked = JSON.parse(JSON.stringify(good));
    leaked.settings.apiKey = "sk-ant-1";
    expect(validateRunResult(leaked).ok).toBe(false);
  });

  it("摘要", () => {
    const r = buildRunResult({ appVersion: "1", sourceName: "a", episode: { ...episode, lines: [{ ...sample()[0], flags: ["name"], status: "needs_review" }] } });
    expect(runSummary(r)).toEqual({ lines: 1, needsReview: 1, flags: { name: 1 } });
  });
});

describe("只鎖還沒鎖的句子", () => {
  it("已經翻好的中文行留著，新改的句子才重設成原文", () => {
    const base = { start: 0, end: 1, lang: "zh" as const, candidates: [], flags: [], status: "auto" as const };
    const done = { ...base, id: "l1", source: "去 pasar", locked: true, zh: { text: "去巴剎", model: "m", stale: false } };
    const changed = { ...base, id: "l2", source: "去買菜", locked: false };
    const out = lockNew([done, changed]);
    expect(out[0]).toEqual(done);
    expect(out[1]).toMatchObject({ locked: true, zh: { text: "去買菜" } });
  });
});
