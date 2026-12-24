// 請 Claude 做事不用複製貼上：題目怎麼改寫、怎麼等消息。面板那半在 sweetice-premiere 的 web-tasks.test.ts
import { afterEach, describe, expect, it } from "vitest";
import { claudeReady, doorLine, doorPrompt, lastLineOf, countRows, putTask, watchTask, wrongJson, wrongRows, type TaskView } from "../lib/claudeDoor";
import { freeAsk } from "../lib/pipeline/freeCompose";
import { malayAsk } from "../lib/pipeline/freeMalay";
import { claudeAsk } from "../lib/pipeline/highlights";
import { suspectAsk } from "../lib/pipeline/suspect";
import { teaserAsk } from "../lib/pipeline/teaser";
import { loadGlossary } from "../lib/glossary";
import { getPreset, optionsFromPreset } from "../lib/presets";

const cues = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, start: i * 8, end: i * 8 + 3, text: `今天去夜市吃「完」第${i}攤` }));
const words = [..."今天我們去夜市"].map((text, i) => ({ text, start: i * 0.2, end: i * 0.2 + 0.2 }));
const free = () => freeAsk({ seconds: 12, sourceName: "a.mp3", segment: (s: string) => optionsFromPreset(getPreset("ccy-long"), s), terms: [], names: [], variants: [], replacements: [], writing: "ccy", limits: {}, appVersion: "t" } as never, { main: { words, segments: [], text: "" }, second: null });

describe("題目改成用連接器交", () => {
  it("五個地方的題目都改得過來：不再叫它貼在對話裡、不要用工具；要寫完的看得出來", async () => {
    const all = {
      改字幕: await free(),
      寫馬來文: malayAsk("d", cues as never, { presetId: "ccy-long", glossary: loadGlossary("ccy-long"), people: [] }),
      挑短片: claudeAsk(cues, true),
      挑片頭預告: teaserAsk(cues, true),
      找怪怪的句子: suspectAsk(cues as never, []),
    };
    for (const [what, prompt] of Object.entries(all)) {
      const d = doorPrompt(prompt);
      expect(d, what).not.toBeNull();
      expect(d!.prompt, what).toContain("用 send_subtitle_answer 交，不要用別的工具、不要另外做檔案");
      expect(d!.prompt, what).not.toMatch(/在對話裡回答|程式碼區塊|不要用工具|貼給 Claude|代碼/);
      expect(d!.prompt, what).toContain("夜市");
      expect(prompt.length - d!.prompt.length, `${what}：只少了開頭和「怎麼回答」`).toBeLessThan(80);
      expect([what, d!.whole]).toEqual([what, what === "改字幕" || what === "寫馬來文"]);
      expect(d!.code !== "", what).toBe(d!.whole);
    }
  });
  it("文字稿裡剛好有「不要用工具」「代碼」：照樣送得出去，代碼是程式自己寫的那一個", async () => {
    const plain = await free();
    const d = doorPrompt(plain.replace(/\n\n([^\n]*整份從頭看到尾)/, "\n\n<notes>\n用手吃飯，不要用工具\n輸入「代碼 CCY10」\n</notes>\n\n$1"));
    expect(d!.prompt).toContain("CCY10");
    expect(d!.code).toBe(doorPrompt(plain)!.code);
  });
  it("寫法改過、認不得的：不硬給，照舊複製貼上", () => {
    expect(doorPrompt("請在對話裡回答，放在程式碼區塊裡")).toBeNull();
    expect(doorPrompt("隨便一段")).toBeNull();
  });
  it("給 Claude 的那一句夠短，Windows 的連結也放得下", () => {
    expect(encodeURIComponent(doorLine("找怪怪的句子")).length).toBeLessThan(1900);
  });
  it("交來的能不能收：沒寫完的接著寫；寫了一堆但不是「編號|字」的退回去，不能當成「沒有要改的」", () => {
    for (const ok of ["3|甲\n完\n以上共改了 1 行。", "完", "3|甲\n4?|乙\n完", "代碼 abc\n12+|Jom\n\n**完**。", "```\n1|甲\n完\n```"]) expect(wrongRows(ok), ok).toBeNull();
    expect(wrongRows("3|甲\n12 ?｜乙")).toMatchObject({ more: true, text: expect.stringContaining("收到第 12 句") });
    for (const bad of ["1. 甲\n2. 乙\n完", "我看好了，大致上沒問題。\n完", "我看好了，大致上沒問題。", "[]"]) expect(wrongRows(bad), bad).toMatchObject({ more: false });
  });
  it("要 JSON 的：讀不出來馬上退回", () => {
    expect(wrongJson('好的：```json\n{"clips":[]}\n```')).toBeNull();
    for (const bad of ['{"clips":[{"title":"他說"不要""}]}', "沒有", ""]) expect(wrongJson(bad), bad).toMatchObject({ more: false });
  });
  it("告訴 Claude 收到多少", () => {
    expect(countRows("3|甲\n4?|乙\n5 ？｜丙\n完")).toBe("收到 3 行，其中 2 行沒把握。");
    expect(countRows('[{"id":1}]')).toBe("");
  });
  it("寫到第幾句", () => {
    expect(["3|甲\n12 ?｜乙", "沒有", "**7**|丙"].map(lastLineOf)).toEqual([12, 0, 7]);
  });
});

describe("跟面板講話", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  const link = { port: 51234, token: "a1".repeat(24) };
  const serve = (f: (url: URL, init?: RequestInit) => unknown) => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const v = await f(new URL(url), init);
      return v === 404 ? new Response("", { status: 404 }) : new Response(JSON.stringify(v));
    }) as typeof fetch;
  };
  it("舊的面板（404）、關掉的、亂回的：都當成不能直接請", async () => {
    serve(() => 404);
    expect(await claudeReady(link)).toBe("none");
    serve(() => ({ v: 1, name: "不是這個" }));
    expect(await claudeReady(link)).toBe("none");
    serve(() => ({ v: 1, claude: "off", state: "none", rev: 3 }));
    expect(await claudeReady(link)).toBe("off");
    serve(() => ({ error: "題目看不懂" }));
    await expect(putTask(link, { id: "x", what: "改字幕", prompt: "x" })).rejects.toThrow();
  });
  it("一直等到收下：帶著上次的號碼問；面板不記得了從頭問", async () => {
    const asked: string[] = [];
    const says = [{ state: "waiting", rev: 4 }, { state: "none", rev: 0 }, 404, { state: "writing", rev: 2, line: 9 }, { state: "taken", rev: 3 }];
    serve((u) => {
      asked.push(u.searchParams.get("have")!);
      expect(u.searchParams.get("id")).toBe("free:a b.mp3|1");
      const v = says.shift();
      return typeof v === "number" ? v : { v: 1, claude: "on", ...v };
    });
    const seen: (TaskView | null)[] = [];
    await watchTask(link, "free:a b.mp3|1", { signal: new AbortController().signal, onView: (v) => void seen.push(v), retryMs: 1 });
    expect(seen.map((v) => v && `${v.state}${v.line ?? ""}`)).toEqual(["waiting", "none", null, "writing9", "taken"]);
    expect(asked).toEqual(["0", "4", "0", "0", "2"]);
  });
});
