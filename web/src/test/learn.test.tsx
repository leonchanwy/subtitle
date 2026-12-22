// 從定稿學：找出一直重複改的詞、預設勾選、加進名詞表、紀錄頁操作
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { glossaryRules, loadGlossary } from "../lib/glossary";
import { aiDraft, clearHistory, getEntry, recordHistory } from "../lib/history";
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
  it("預設只勾人名，或兩集以上都這樣改的", () => {
    const one = learnFrom([pair("一", ai, fin)]).learned;
    expect(one.filter(isSafe).map((x) => x.to)).toEqual(["Dayana"]);
    const two = learnFrom([pair("一", ai, fin), pair("二", ai, fin)]).learned;
    expect(two.filter(isSafe).map((x) => x.to).sort()).toEqual(["Dayana", "咖啡廳"]);
  });
  it("定稿常常照樣留著的不列；已經有的規則、和規則相反的（定稿的錯字）不列", () => {
    expect(learnFrom([pair("一", ["他很好", "他很好", "他走了", "他來了", "他笑了"], ["她很好", "她很好", "他很好", "他很好", "他很好"])]).learned).toEqual([]);
    expect(learnFrom([pair("一", ai, fin)], { known: [["Diana", "Dayana"]] }).learned.map((x) => x.to)).toEqual(["咖啡廳"]);
    const typo = pair("一", ["送他禮券", "有禮券"], ["送他禮劵", "有禮劵"]);
    expect(learnFrom([typo]).learned).toHaveLength(1);
    expect(learnFrom([typo], { known: [["禮劵", "禮券"]] }).learned).toEqual([]);
  });
  it("AI 原稿：人改過的句子用改之前的字", () => {
    const l = (o: Partial<LineRecord>) => ({ id: "l1", start: 0, end: 1, candidates: [], source: "", flags: [], status: "auto", ...o }) as LineRecord;
    const out = aiDraft({ v: 1, ranges: null, terms: [], lines: [l({ source: "Dayana 好", before: "Diana 好", decision: { by: "human", confidence: "high" } }), l({ id: "l2", start: 1, end: 2, source: "weekend", zh: { text: "週末" } })] });
    expect(parseCues(out).map((c) => c.text)).toEqual(["Diana 好", "週末"]);
  });
  it("模型寫完再套一次名詞表；英文要整個字對上；人改過的不動", () => {
    const l = (text: string, by: "opus" | "human" = "opus") => ({ id: "l1", start: 0, end: 1, candidates: [], source: text, zh: { text }, flags: [], status: "auto", decision: { by, confidence: "high" } }) as LineRecord;
    const r = fixTerms([l("Diana 和 Dianabelle"), l("Diana", "human")], [["Diana", "Dayana"]]);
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
  });
});
