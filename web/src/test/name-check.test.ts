// 這集的名字：同一個名字寫法不一致、名單裡沒有的，列出來一次改好；結尾的靜音不送去轉錄
import { describe, expect, it } from "vitest";
import { namesIn, renameLines, renameText, similarName } from "../lib/nameCheck";
import { trimTail } from "../lib/pipeline/run";
import type { LineRecord } from "../lib/pipeline/types";

const many = (t: string, n: number) => Array.from({ length: n }, () => t);

describe("這集的名字", () => {
  it("同一個名字的不同寫法放在一起，建議用最多的；名單裡有的就用名單的", () => {
    const t = [...many("Luqman 你講一下", 9), ...many("欸 Lokman", 6), ...many("喂 Lohman", 3), ...many("OK 這個 RM8 搭 LRT", 5)];
    expect(namesIn(t)).toEqual([{ forms: [{ text: "Luqman", count: 9 }, { text: "Lokman", count: 6 }, { text: "Lohman", count: 3 }], suggest: "Luqman", known: false }]);
    expect(namesIn(many("Diana 好", 3), ["Dayana"])).toMatchObject([{ suggest: "Dayana", known: true }]);
    expect(namesIn(many("Dayana 好", 3), ["Dayana"])).toEqual([]);
  });
  it("名單裡兩個很像的人不會併在一起；全名算進單獨的名字；整句英文不看", () => {
    expect(namesIn([...many("Carmen 好", 3), ...many("Carmon 好", 2)], ["Carmen", "Carmon"])).toEqual([]);
    expect(namesIn(["Kayden 好", "美食專家 Kayden Yong"])[0].forms).toEqual([{ text: "Kayden", count: 2 }]);
    expect(namesIn(many("This is a very long English line", 4))).toEqual([]);
    expect(similarName("Zaza", "Fatin")).toBe(false);
  });
  it("整集一起換：原文、中文行、馬來文行、人改過的句子都換；不會換到別的字裡面", () => {
    const l = (id: string, x: Partial<LineRecord>): LineRecord => ({ id, start: 0, end: 1, candidates: [], source: "", flags: [], status: "auto", ...x });
    const r = renameLines(
      [l("1", { source: "Lokman makan", zh: { text: "Lokman 吃飯" }, ms: { text: "Lokman makan" } }), l("2", { source: "Lokmania 好", zh: { text: "好" } }), l("3", { source: "找 Lohman", decision: { by: "human", confidence: "high" } })],
      [["Lokman", "Luqman"], ["Lohman", "Luqman"]],
    );
    expect(r.changed).toBe(2);
    expect([r.lines[0].source, r.lines[0].zh!.text, r.lines[0].ms!.text, r.lines[1].source, r.lines[2].source]).toEqual(["Luqman makan", "Luqman 吃飯", "Luqman makan", "Lokmania 好", "找 Luqman"]);
    expect(renameText("我跟 Kayden 說", [["Kayden", "阿凱"]])).toBe("我跟阿凱說");
  });
});

describe("結尾的靜音", () => {
  it("超過 10 秒就切掉，最後有聲音的地方再留 2 秒；全部靜音、尾巴很短的不動", () => {
    const pcm = new Float32Array(100 * 60);
    pcm.fill(0.1, 0, 100 * 20);
    expect(trimTail(pcm, 100).length).toBe(100 * 22);
    expect(trimTail(pcm.subarray(0, 100 * 28), 100).length).toBe(100 * 28);
    expect(trimTail(new Float32Array(100 * 60), 100).length).toBe(100 * 60);
  });
});
