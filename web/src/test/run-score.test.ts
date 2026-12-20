// 結果檔評分：用編的結果檔和編的雙語定稿，確認每一項數字照定義算。句子和名字都是編的。
import { describe, expect, it } from "vitest";
import type { Candidate, CandidateSource, LineFlag, LineRecord, RunResult } from "../lib/pipeline/types";
import { compTokens, guessLang, isWrong, runReportMarkdown, scoreRun } from "../lib/runScore";
import { parseBilingual } from "../lib/score";
import { judgeFiles, main as judgeMain, parseJudgeArgs } from "../cli/judgeCli";

const c = (source: CandidateSource, text: string, extra: Partial<Candidate> = {}): Candidate => ({ source, provider: source === "main" ? "elevenlabs" : source === "second" ? "gemini" : "openai", model: source === "main" ? "scribe_v3" : source === "second" ? "gemini-transcribe-1" : "gpt-transcribe", text, ...extra });

function line(n: number, start: number, cands: Candidate[], final: string, o: Partial<LineRecord> & { flags?: LineFlag[] } = {}): LineRecord {
  return { id: `l${String(n).padStart(4, "0")}`, start, end: start + 2, candidates: cands, source: final, lang: "zh", flags: [], status: "auto", decision: { by: "main", picked: "main", confidence: "high" }, ...o };
}

const opus = (picked: CandidateSource | null, extra: Record<string, unknown> = {}) => ({ decision: { by: "opus" as const, picked, confidence: "high" as const, reason: "測試", ...extra } });

/** 編的一集：每句的情況見旁邊的說明 */
const LINES: LineRecord[] = [
  // A：兩家都對
  line(1, 0, [c("main", "大家好我是阿明"), c("second", "大家好我是阿明")], "大家好我是阿明"),
  // B：主稿錯 3 字、對照對，有分歧，Opus 選對照
  line(2, 2, [c("main", "今天你們去也是"), c("second", "今天我們去夜市")], "今天我們去夜市", { flags: ["diverge"], ...opus("second") }),
  // C：講馬來文，主稿寫成諧音中文，對照和第三家寫對，Opus 選對照
  line(3, 4, [c("main", "高那媽看阿爸"), c("second", "kau nak makan apa"), c("third", "kau nak makan apa")], "kau nak makan apa", { lang: "ms", flags: ["diverge", "foreign"], ...opus("second") }),
  // D：數字聽錯（只錯一個字，不算錯句，但算數字錯）
  line(4, 6, [c("main", "我們明天十點見"), c("second", "我們明天十點見")], "我們明天十點見"),
  // E：兩家錯得一樣，沒有分歧，自動定案（漏抓）
  line(5, 8, [c("main", "這個正的很好此"), c("second", "這個正的很好此")], "這個正的很好此"),
  // F：主稿對、對照錯，有分歧（誤報），Opus 選主稿
  line(6, 10, [c("main", "謝謝大家"), c("second", "謝謝打架")], "謝謝大家", { flags: ["diverge"], ...opus("main") }),
  // G：人名兩家都寫錯，Opus 自己寫出名字（novel）
  line(7, 12, [c("main", "Sarah 來了喔"), c("second", "Fara 來了喔")], "Farah 來了喔", { flags: ["diverge", "name", "novel"], flagNotes: { novel: "候選裡沒有：farah" }, ...opus(null) }),
  // H：人名寫錯，沒人發現
  line(8, 14, [c("main", "Rajen 你好"), c("second", "Rajen 你好")], "Rajen 你好"),
  // I：第三家用了提示裡的名字（hint-only），程式沒有直接套用，留給人看
  line(9, 16, [c("main", "我叫阿名"), c("second", "我叫阿銘"), c("third", "我叫阿明", { hintOnly: ["阿明"] })], "我叫阿名", {
    flags: ["diverge", "hint-only"],
    status: "needs_review",
    ...opus("main", { proposed: "我叫阿明" }),
  }),
  // J：定稿沒有的句子
  line(10, 20, [c("main", "多出來的")], "多出來的"),
];

const REF_SRT = [
  ["00:00:00,000", "00:00:02,000", "大家好我是阿明", "Hai semua saya Ahmin"],
  ["00:00:02,000", "00:00:04,000", "今天我們去夜市", "Hari ini kita pergi pasar malam"],
  ["00:00:04,000", "00:00:06,000", "你要吃什麼？", "Kau nak makan apa?"],
  ["00:00:06,000", "00:00:08,000", "我們明天三點見", "Jumpa esok pukul tiga"],
  ["00:00:08,000", "00:00:10,000", "這個真的很好吃", "Ini memang sedap"],
  ["00:00:10,000", "00:00:12,000", "謝謝大家", "Terima kasih semua"],
  ["00:00:12,000", "00:00:14,000", "Farah 來了喔", "Farah dah sampai"],
  ["00:00:14,000", "00:00:16,000", "Rajan 你好", "Hai Rajan"],
  ["00:00:16,000", "00:00:18,000", "我叫阿明", "Nama saya Ahmin"],
  ["00:00:30,000", "00:00:32,000", "這句沒有人聽到", "Tiada siapa dengar"],
]
  .map((r, i) => `${i + 1}\n${r[0]} --> ${r[1]}\n${r[2]}\n${r[3]}\n`)
  .join("\n");

function run(lines = LINES, ranges: RunResult["episode"]["ranges"] = null): RunResult {
  return {
    format: "subtitle-run",
    version: 1,
    appVersion: "test",
    createdAt: "2026-12-20T00:00:00Z",
    sourceName: "測試.wav",
    episode: { v: 1, ranges, lines, terms: [] },
    usage: [
      { provider: "elevenlabs", model: "scribe_v3", stage: "transcribe-main", seconds: 20, costUsd: 0.01 },
      { provider: "anthropic", model: "claude-opus-5-5", stage: "judge", inputTokens: 1000, outputTokens: 100, costUsd: null },
    ],
    settings: { services: { main: "elevenlabs:scribe_v3", second: "gemini:gemini-transcribe-1", third: "openai:gpt-transcribe", judge: "claude-opus-5-5" } },
  };
}

const NAMES = [{ forms: ["Farah"] }, { forms: ["Rajan"] }];

describe("比較的單位和算錯的規則", () => {
  it("華語句只比中文字和數字，夾雜的英文不算；中文數字和阿拉伯數字一樣", () => {
    expect(compTokens("我去 shopping mall 買三個", "zh")).toEqual(["我", "去", "買", "3", "個"]);
    expect(compTokens("Kau nak makan apa?", "ms")).toEqual(["kau", "nak", "makan", "apa"]);
  });

  it("短句錯一個字就算錯，長句要錯兩個字以上", () => {
    expect(isWrong(1, 4)).toBe(true);
    expect(isWrong(1, 7)).toBe(false);
    expect(isWrong(2, 7)).toBe(true);
    expect(isWrong(2, 20)).toBe(false);
  });

  it("照字面猜語言", () => {
    expect(guessLang("今天我們去夜市")).toBe("zh");
    expect(guessLang("kau nak makan apa")).toBe("ms");
  });
});

describe("結果檔評分", () => {
  const r = scoreRun(run(), parseBilingual(REF_SRT), { names: NAMES });

  it("原話版：華語句比中文行、馬來語句比馬來文行；定稿沒有的句子和沒人聽到的句子另外算", () => {
    expect(r.source.zh).toMatchObject({ lines: 8, refTokens: 40, dist: 4, wrong: 2 });
    expect(r.source.zh.rate).toBeCloseTo(0.1);
    expect(r.source.ms).toMatchObject({ lines: 1, dist: 0, wrong: 0 });
    expect(r.coverage).toMatchObject({ refCues: 10, uncoveredRefCues: 1, extraLines: 1 });
  });

  it("三家各自的分數，第三家只算它聽過的句子", () => {
    const by = Object.fromEntries(r.providers.map((p) => [p.source, p.all]));
    expect(by.main).toMatchObject({ lines: 9, wrong: 4 });
    expect(by.second).toMatchObject({ lines: 9, wrong: 3 });
    expect(by.third).toMatchObject({ lines: 2, wrong: 0 });
    expect(r.thirdSubset?.lines).toBe(2);
    expect(r.rescue.second).toEqual({ mainWrong: 4, better: 2, right: 2 });
    expect(r.rescue.third).toEqual({ mainWrong: 2, better: 2, right: 2 });
    expect(r.verdict).toContain("樣本太少");
    expect(r.verdict).toContain("第三家比較準");
  });

  it("分歧的準確率和抓到率", () => {
    expect(r.diverge).toMatchObject({ evaluated: 9, flagged: 5, mainWrong: 4, hit: 3, precision: 0.6, recall: 0.75 });
  });

  it("Opus 選得對不對、自己寫的字、只出現在提示裡的詞", () => {
    expect(r.opus).toMatchObject({ judged: 5, picks: { main: 2, second: 2, third: 0, none: 1 }, best: 4, improved: 2, same: 3, worse: 0 });
    expect(r.opus?.none).toEqual({ count: 1, best: 1, beatAll: 0, worse: 0 });
    expect(r.opus?.novel).toMatchObject({ lines: 1, tokens: 1, tokensRight: 1 });
    expect(r.opus?.hintOnly).toEqual({ lines: 1, hintsRight: 1, proposedBetter: 1, proposedWorse: 0 });
    expect(r.opus?.byConfidence.high).toEqual({ lines: 5, wrong: 1 });
  });

  it("要人看的句子和自動定案卻錯的句子", () => {
    expect(r.review).toMatchObject({ needsReview: 1, needsReviewWrong: 1, auto: 8, autoWrong: 1 });
    expect(r.review.autoWrongExamples[0].ref).toBe("這個真的很好吃");
  });

  it("錯誤分類：人名、數字、小錯、漏聽，各有例子；照扣分排優先順序", () => {
    const cat = Object.fromEntries(r.categories.map((x) => [x.key, x]));
    expect(cat.names.lines).toBe(1);
    expect(cat.names.examples[0].note).toContain("Rajan");
    expect(cat.numbers.lines).toBe(1);
    expect(cat.minor.lines).toBe(2);
    expect(cat.missing.lines).toBe(1);
    expect(cat.segmentation.lines).toBe(0);
    // 這份編的資料很短：漏聽的一句（7 個字）扣最多，人名錯一半排第二
    expect(r.priorities.map((p) => p.key).slice(0, 2)).toEqual(["missing", "names"]);
    expect(r.priorities[1].suggestion).toContain("Rajen=Rajan");
    const pts = r.priorities.map((p) => p.points);
    expect(pts).toEqual([...pts].sort((a, b) => b - a));
  });

  it("用量：加總費用，價格未知的另外算", () => {
    expect(r.usage).toMatchObject({ total: 0.01, unknown: 1 });
  });

  it("只對結果檔的時間範圍比", () => {
    const part = scoreRun(run(LINES, [{ start: 0, end: 10 }]), parseBilingual(REF_SRT), { names: NAMES });
    expect(part.meta.refCues).toBe(5);
    expect(part.meta.lines).toBe(5);
    expect(part.coverage.uncoveredRefCues).toBe(0);
  });

  it("報告是中文 Markdown，有每一段；不要例句時不出現定稿的句子", () => {
    const md = runReportMarkdown(r, { refName: "定稿.srt" });
    for (const h of ["## 重點", "## 原話版聽得準不準", "## 三家各自的表現", "## 分歧抓到多少真正的錯", "## Opus 判斷", "## 要人看的句子準不準", "## 還錯在哪幾類", "## 最值得改的前幾項", "## 用量和費用"]) expect(md).toContain(h);
    expect(md).toContain("這個真的很好吃");
    const bare = runReportMarkdown(r, { examples: false });
    expect(bare).not.toContain("這個真的很好吃");
  });

  it("網站 runPipeline 寫的結果檔：服務是 { provider, model }，停下的原因和警告也列進報告", () => {
    const web = run();
    web.settings = {
      services: { main: { provider: "elevenlabs", model: "scribe_v3" }, second: null, third: { provider: "openai", model: "gpt-transcribe" }, judge: { model: "claude-opus-5-5" } },
      warnings: ["對照沒有完成，這次只用主稿。"],
      stopped: { stage: "judge", message: "判斷會超過預算，所以停在這裡。" },
    };
    const md = runReportMarkdown(scoreRun(web, parseBilingual(REF_SRT), { names: NAMES }), {});
    expect(md).toContain("主稿 elevenlabs:scribe_v3、對照 沒有、第三家 openai:gpt-transcribe、判斷 claude-opus-5-5");
    expect(md).not.toContain("[object Object]");
    expect(md).toContain("判斷會超過預算");
    expect(md).toContain("對照沒有完成");
  });

  it("切開的句子算斷句不同", () => {
    const split = [line(1, 0, [c("main", "大家好")], "大家好", { end: 1 }), line(2, 1, [c("main", "我是阿明")], "我是阿明", { end: 2 })];
    const s = scoreRun(run(split), parseBilingual(REF_SRT).slice(0, 1));
    expect(s.segmentation.splits).toBe(1);
  });
});

describe("命令列", () => {
  it("參數", () => {
    const p = parseJudgeArgs(["r.json", "f.srt", "--names", "Rajan", "--json", "out.json", "--out", "rep.md"]);
    expect(p.ok && p.args).toMatchObject({ run: "r.json", ref: "f.srt", names: "Rajan", json: "out.json", out: "rep.md" });
    const q = parseJudgeArgs(["r.json", "f.srt", "--json"]);
    expect(q.ok && q.args.json).toBe(true);
    expect(parseJudgeArgs(["r.json"]).ok).toBe(false);
  });

  it("壞掉的結果檔給看得懂的錯誤", () => {
    expect(() => judgeFiles("r.json", "f.srt", { read: (p) => (p === "r.json" ? "{}" : REF_SRT) }, {})).toThrow("格式不對");
    expect(() => judgeFiles("r.json", "f.srt", { read: (p) => (p === "r.json" ? "不是 JSON" : REF_SRT) }, {})).toThrow("不是正確的 JSON");
  });

  it("跑一次：寫出 Markdown 報告和 JSON", async () => {
    const files: Record<string, string> = { "r.json": JSON.stringify(run()), "f.srt": REF_SRT };
    const written: Record<string, string> = {};
    const errs: string[] = [];
    const code = await judgeMain(["r.json", "f.srt", "--names", "Farah,Rajan", "--out", "rep.md", "--json", "rep.json"], {
      read: (p) => files[p],
      exists: (p) => p in files,
      write: (p, s) => (written[p] = s),
      out: () => {},
      err: (s) => errs.push(s),
      toTraditional: (s) => s,
    });
    expect(code).toBe(0);
    expect(written["rep.md"]).toContain("# 測試結果判斷");
    const j = JSON.parse(written["rep.json"]);
    expect(j.diverge.precision).toBe(0.6);
    expect(j.units).toBeUndefined();
  });
});
