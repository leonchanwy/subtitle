// 從定稿學：找出一直重複改的詞、預設勾選、加進名詞表、紀錄頁操作
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { glossaryRules, loadGlossary } from "../lib/glossary";
import { clearHistory, exportAll, getEntry, importAll, learnTexts, recordHistory, recordTranscribe, setFinalSrt } from "../lib/history";
import { learnPairOf } from "../pages/LearnSection";
import { projectFile } from "./helpers/prprojKit";
import { mergeEntries } from "../lib/glossary";
import { replaceTerms } from "../lib/pipeline/glossaryLayer";
import type { SavedWork } from "../lib/work";
import { isSafe, learnFrom } from "../lib/learn";
import { fixTerms } from "../lib/pipeline/run";
import type { LineRecord } from "../lib/pipeline/types";
import { parseCues } from "../lib/score";
import { memoryBackend, setBackend } from "../lib/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const srt = (rows: string[]) => rows.map((t, i) => `${i + 1}\n00:00:${String(i * 2).padStart(2, "0")},000 --> 00:00:${String(i * 2 + 1).padStart(2, "0")},500\n${t}\n`).join("\n");
const pair = (name: string, ai: string[], final: string[]) => ({ name, ai: parseCues(srt(ai)), final: parseCues(srt(final)) });

describe("從定稿學", () => {
  const ai = ["Diana 你會幾點出門", "我覺得 Diana 很準時", "去咖啡館坐一下", "這間咖啡館很漂亮", "他戴帽子來的", "完全不一樣的一句話在這裡"];
  const fin = ["Dayana 你會幾點出門", "我覺得 Dayana 很準時", "去咖啡廳坐一下", "這間咖啡廳很漂亮", "他戴帽子來的", "整句換了別的講法喔對啊"];
  it("重複改的才列；只差一個字時帶上旁邊的字；整句換說法的不學", () => {
    const r = learnFrom([pair("一", ai, fin)]);
    expect(r.learned.map((x) => [x.from, x.to, x.count, x.kept])).toEqual([
      ["咖啡館", "咖啡廳", 2, 0],
      ["Diana", "Dayana", 2, 0],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  });
  it("預設只勾英文人名；中文的改法就算兩集都這樣改也要自己勾", () => {
    const one = learnFrom([pair("一", ai, fin)]).learned;
    expect(one.filter(isSafe).map((x) => x.to)).toEqual(["Dayana"]);
    const two = learnFrom([pair("一", ai, fin), pair("二", ai, fin)]).learned;
    expect(two.map((x) => x.to)).toContain("咖啡廳");
    expect(two.filter(isSafe).map((x) => x.to)).toEqual(["Dayana"]);
  });
  it("定稿常常照樣留著的不列；已經有的規則、和規則相反的（定稿的錯字）不列", () => {
    expect(learnFrom([pair("一", ["他很好", "他很好", "他走了", "他來了", "他笑了"], ["她很好", "她很好", "他很好", "他很好", "他很好"])]).learned).toEqual([]);
    expect(learnFrom([pair("一", ai, fin)], { known: [["Diana", "Dayana"]] }).learned.map((x) => x.to)).toEqual(["咖啡廳"]);
    const typo = pair("一", ["送他禮券", "有禮券"], ["送他禮劵", "有禮劵"]);
    expect(learnFrom([typo]).learned).toHaveLength(1);
    expect(learnFrom([typo], { known: [["禮劵", "禮券"]] }).learned).toEqual([]);
  });
  it("價錢、集數、中文數字不學；看上下文的字（他／她、的／得）不學", () => {
    const no = (a: string[], b: string[]) => expect(learnFrom([pair("一", a, b), pair("二", a, b)]).learned).toEqual([]);
    no(["這個 RM8 很便宜", "只要 RM8 就有了"], ["這個 RM18 很便宜", "只要 RM18 就有了"]);
    no(["EP1 開始", "看 EP1 吧"], ["EP2 開始", "看 EP2 吧"]);
    no(["有三個人來", "三個人走了"], ["有四個人來", "四個人走了"]);
    no(["他說要去", "他說不要"], ["她說要去", "她說不要"]);
    no(["昨天她們打電話過來問", "後來她們自己開了一間店"], ["昨天他打電話過來問", "後來他自己開了一間店"]);
    no(["它很大一間", "它很好看"], ["他們很大一間", "他們很好看"]);
  });
  it("名詞表裡本來就對的名字，不會學成別人的名字", () => {
    expect(learnFrom([pair("一", ai, fin)], { terms: ["Diana"] }).learned.map((x) => x.to)).toEqual(["咖啡廳"]);
  });
  it("OK啦→OK的 這種不是人名，不預設勾；兩個字的中文也不預設勾", () => {
    const a = ["我 OK 啦", "他 OK 啦", "我參與了", "你參與了"];
    const b = ["我 OK 的", "他 OK 的", "我參加了", "你參加了"];
    const r = learnFrom([pair("一", a, b), pair("二", a, b)]).learned;
    expect(r.length).toBeGreaterThan(0);
    expect(r.filter((x) => isSafe(x) && [...x.from].length < 3)).toEqual([]);
    expect(learnFrom([pair("一", a, b)]).learned.filter(isSafe)).toEqual([]);
  });
  it("沒放定稿、沒改過字、最後下載原話版：沒有東西可以學，不會把 Dayana 學回 Diana", async () => {
    setBackend(memoryBackend());
    const l = (id: string, start: number, source: string, zh: string) => ({ id, start, end: start + 1.5, candidates: [], source, zh: { text: zh }, flags: [], status: "auto", decision: { by: "opus", confidence: "high" } }) as LineRecord;
    const episode = { v: 1 as const, ranges: null, terms: [], lines: [l("l1", 0, "Diana weekend 開店", "Dayana 週末開店"), l("l2", 2, "Diana 的 weekend", "Dayana 的週末")] };
    const w = { id: "z", fileName: "a.mp4", fileSize: 1, fileModified: 1, presetId: "ccy-long", language: "zh", mode: "opus", cues: [], episode } as unknown as SavedWork;
    const e = await recordTranscribe(w, { srt: srt(["Diana weekend 開店", "Diana 的 weekend"]) });
    expect(e.aiSrt).toContain("Dayana");
    expect(learnPairOf(e)).toBeNull();
    // 在網站上改過字，就拿同一行的前後來比
    episode.lines[0] = { ...episode.lines[0], before: "Dayana 週末開店", zh: { text: "Dayana 周日開店" }, decision: { by: "human", confidence: "high" } };
    const p = learnPairOf(await recordTranscribe(w))!;
    expect([p.ai[0].text, p.final[0].text]).toEqual(["Dayana 週末開店", "Dayana 周日開店"]);
    // 匯入比較新、但沒有定稿的備份：定稿留著
    await setFinalSrt(e.id, srt(fin));
    const backup = await exportAll();
    const { finalSrt: _, ...rest } = backup.entries[0];
    await importAll(JSON.stringify({ ...backup, entries: [{ ...rest, updatedAt: rest.updatedAt + 1000 }] }));
    expect((await getEntry(e.id))!.finalSrt).toBe(srt(fin));
    await clearHistory();
    setBackend(null);
  });
  it("套名詞表：正確寫法包含錯的寫法時，套兩次也一樣；RM8 不會換到 RM80", () => {
    const t = (s: string, r: [string, string][]) => replaceTerms(s, r).text;
    expect(t("今天是種族奇事和種族奇", [["種族奇", "種族奇事"]])).toBe("今天是種族奇事和種族奇事");
    expect(t("Siti Nurhaliza 和 Siti", [["Siti", "Siti Nurhaliza"]])).toBe("Siti Nurhaliza 和 Siti Nurhaliza");
    expect(t("RM80 RM8.50 RM8", [["RM8", "RM18"]])).toBe("RM80 RM8.50 RM18");
  });
  it("只差大小寫的寫法也改得到；換過的中文行，中英文之間照樣有空格", () => {
    const g = { people: "", brands: "Youtube", malaysia: "", other: "" };
    const m = mergeEntries(g, [{ group: "brands", zh: "YouTube", ms: "", misheard: ["Youtube"] }], "merge").glossary;
    expect(glossaryRules(m).replacements).toContainEqual(["Youtube", "YouTube"]);
    const l = { id: "l1", start: 0, end: 1, candidates: [], source: "我叫戴安娜啦", zh: { text: "我叫戴安娜啦" }, flags: [], status: "auto", decision: { by: "opus", confidence: "high" } } as LineRecord;
    expect(fixTerms([l], [["戴安娜", "Dayana"]], "ccy")[0].zh!.text).toBe("我叫 Dayana 啦");
  });
  it("AI 原稿：人改過的句子用改之前的字", () => {
    const l = (o: Partial<LineRecord>) => ({ id: "l1", start: 0, end: 1, candidates: [], source: "", flags: [], status: "auto", ...o }) as LineRecord;
    const out = learnTexts({ v: 1, ranges: null, terms: [], lines: [l({ source: "Dayana 好", before: "Diana 好", decision: { by: "human", confidence: "high" } }), l({ id: "l2", start: 1, end: 2, source: "weekend", zh: { text: "週末" } })] });
    expect(parseCues(out.aiSrt).map((c) => c.text)).toEqual(["Diana 好", "週末"]);
    expect(parseCues(out.editedSrt!).map((c) => c.text)).toEqual(["Dayana 好", "週末"]);
  });
  it("模型寫完再套一次名詞表；英文要整個字對上；人改過的不動", () => {
    const l = (text: string, by: "opus" | "human" = "opus") => ({ id: "l1", start: 0, end: 1, candidates: [], source: text, zh: { text }, flags: [], status: "auto", decision: { by, confidence: "high" } }) as LineRecord;
    const r = fixTerms([l("Diana 和 Dianabelle"), l("Diana", "human")], [["Diana", "Dayana"]], "ccy");
    expect(r.map((x) => x.zh?.text)).toEqual(["Dayana 和 Dianabelle", "Diana"]);
    expect(r[0].source).toBe("Dayana 和 Dianabelle");
  });

  describe("紀錄頁", () => {
    let box: HTMLDivElement;
    beforeEach(() => {
      setBackend(memoryBackend());
      localStorage.removeItem("atsub.glossary.ccy-long");
      box = document.createElement("div");
      document.body.appendChild(box);
    });
    afterEach(async () => {
      await clearHistory();
      setBackend(null);
      box.remove();
      localStorage.clear();
      window.location.hash = "";
    });
    it("放定稿 → 列出改法 → 加進名詞表；重新下載不會弄丟定稿", async () => {
      const entry = { id: "transcribe-a", tool: "transcribe" as const, sourceName: "ep1.mp4", preset: "ccy-long", lines: 6, files: [{ label: "SRT", name: "ep1.srt", content: srt(ai) }], aiSrt: srt(ai) };
      await recordHistory(entry);
      const root = createRoot(box);
      window.location.hash = "#/history";
      await act(async () => root.render(<App />));
      const wait = async (f: () => boolean) => {
        for (let i = 0; i < 100 && !f(); i++) await act(async () => new Promise((r) => setTimeout(r, 20)));
        expect(f()).toBe(true);
      };
      await wait(() => !!box.querySelector('[aria-label="ep1 的定稿"]'));
      expect(box.textContent).toContain("先放一集定稿");
      const input = box.querySelector<HTMLInputElement>('[aria-label="ep1 的定稿"]')!;
      await act(async () => {
        Object.defineProperty(input, "files", { value: [new File([srt(fin)], "final.srt")], configurable: true });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await wait(() => box.textContent!.includes("Diana → Dayana"));
      const add = Array.from(box.querySelectorAll("button")).find((b) => b.textContent!.includes("加進名詞表"))!;
      expect(add.textContent).toContain("1 個");
      await act(async () => add.click());
      expect(glossaryRules(loadGlossary("ccy-long")).replacements).toContainEqual(["Diana", "Dayana"]);
      expect(box.querySelector(".learn-list")!.textContent).not.toContain("Diana → Dayana");
      await recordHistory(entry);
      expect((await getEntry("transcribe-a"))!.finalSrt).toBe(srt(fin));
      act(() => root.unmount());
    });
    it("直接放 Premiere 專案檔：一個版本就直接用；有兩個版本讓人選；放錯專案會說", async () => {
      await recordHistory({ id: "transcribe-b", tool: "transcribe" as const, sourceName: "ep2.mp4", preset: "ccy-long", lines: 6, files: [{ label: "SRT", name: "ep2.srt", content: srt(ai) }], aiSrt: srt(ai) });
      const root = createRoot(box);
      window.location.hash = "#/history";
      await act(async () => root.render(<App />));
      const wait = async (f: () => boolean) => {
        for (let i = 0; i < 150 && !f(); i++) await act(async () => new Promise((r) => setTimeout(r, 20)));
        expect(f()).toBe(true);
      };
      await wait(() => !!box.querySelector('[aria-label="ep2 的定稿"]'));
      const drop = async (f: File) => {
        const input = box.querySelector<HTMLInputElement>('[aria-label="ep2 的定稿"]')!;
        await act(async () => {
          Object.defineProperty(input, "files", { value: [f], configurable: true });
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      };
      const cues = parseCues(srt(fin)).map((c) => [c.start, c.end, c.text] as [number, number, string]);
      const other: [number, number, string][] = [[0, 1, "這是另一個節目"], [1, 2, "內容完全不同"]];
      await drop(projectFile({ 別的節目: [{ cues: other }] }));
      await wait(() => !!box.textContent?.includes("沒有和這一集一樣的字幕"));
      expect((await getEntry("transcribe-b"))!.finalSrt).toBeUndefined();

      await drop(projectFile({ 別的節目: [{ cues: other }], 定稿: [{ cues }] }));
      await wait(() => !!box.textContent?.includes("Diana → Dayana"));
      expect(parseCues((await getEntry("transcribe-b"))!.finalSrt!).map((c) => c.text)).toEqual(cues.map((c) => c[2]));

      await drop(projectFile({ 第一版: [{ cues: cues.slice(0, -1) }], 第二版: [{ cues }] }));
      await wait(() => !!box.querySelector('[aria-label="選一個版本"]'));
      // 選版本時換頁再回來，選項還在；都不是就關掉，原本的定稿不動
      const before = (await getEntry("transcribe-b"))!.finalSrt;
      await act(async () => {
        window.location.hash = "#/";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await wait(() => !box.querySelector('[aria-label="ep2 的定稿"]'));
      await act(async () => {
        window.location.hash = "#/history";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await wait(() => !!box.querySelector('[aria-label="選一個版本"]'));
      await act(async () => Array.from(box.querySelectorAll("button")).find((b) => b.textContent === "都不是")!.click());
      expect(box.querySelector('[aria-label="選一個版本"]')).toBeNull();
      expect((await getEntry("transcribe-b"))!.finalSrt).toBe(before);
      await drop(projectFile({ 第一版: [{ cues: cues.slice(0, -1) }], 第二版: [{ cues }] }));
      await wait(() => !!box.querySelector('[aria-label="選一個版本"]'));
      const pick = Array.from(box.querySelectorAll<HTMLButtonElement>('[aria-label="選一個版本"] button')).find((b) => b.textContent!.includes("第一版"))!;
      expect(pick.textContent).toContain(`${cues.length - 1} 句`);
      await act(async () => pick.click());
      await wait(() => !box.querySelector('[aria-label="選一個版本"]'));
      expect(parseCues((await getEntry("transcribe-b"))!.finalSrt!)).toHaveLength(cues.length - 1);
      act(() => root.unmount());
    });
  });
});
