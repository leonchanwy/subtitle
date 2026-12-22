import { describe, expect, it } from "vitest";
import { parsePastShorts } from "../lib/pastShorts";
import { forecast, nearest, similar } from "../lib/pipeline/forecast";

/** 三維的假向量：每個方向是一種題材 */
const file = (rows: [string, number, number[], string?][], x: object = {}) =>
  JSON.stringify({ format: "atsub-past-shorts", version: 1, name: "西西歪", until: "2026-12-10", model: "m", dims: 3, rows: rows.map(([t, s, , u]) => [t, "2026-01-01", s, u ?? null]), vectors: btoa(String.fromCharCode(...rows.flatMap((r) => r[2].map((v) => v & 255)))), ...x });
const ROWS: [string, number, number[], string?][] = [["移民官查護照", 80, [127, 0, 0], "https://y/1"], ["印度人的家", 97, [0, 127, 0]], ["過海關的技巧", 71, [120, 10, -5]], ["不會馬來文", 33, [0, 0, -127]]];
const past = parsePastShorts(file(ROWS));

describe("和以前的短片比", () => {
  it("讀成績檔：負的向量也對；不是成績檔、少一截的講清楚", () => {
    expect(past.list[0]).toEqual({ title: "移民官查護照", date: "2026-01-01", score: 80, url: "https://y/1" });
    expect(past.list[1]).not.toHaveProperty("url");
    expect([...past.vectors.slice(6)]).toEqual([120, 10, -5, 0, 0, -127]);
    for (const t of ["{", "[]", "null", JSON.stringify({ format: "atsub-history" })]) expect(() => parsePastShorts(t)).toThrow("不是頻道成績檔");
    expect(() => parsePastShorts(file(ROWS, { dims: 4 }))).toThrow("不完整");
  });

  it("找最像的：照方向，不看長度", () => {
    expect(nearest([1, 0, 0], past, 2).map((p) => p.title)).toEqual(["移民官查護照", "過海關的技巧"]);
    expect(nearest([0, 0, -0.01], past, 1)[0].title).toBe("不會馬來文");
    expect(nearest([1, 1, 1], past)).toHaveLength(3);
  });

  it("猜會不會紅：只送標題；回來照編號對，漏掉的是空的，分數夾在 0–100", async () => {
    let sent = "";
    const r = await forecast(["被移民官\n攔下", "去印度人家", "漏掉的"], { ask: async ({ system, user }) => ((sent = `${system}\n${user}`), { text: JSON.stringify({ scores: [{ id: 1, score: 140 }, { id: 0, score: 72.4 }] }) }) });
    expect(sent).toContain("0|被移民官 攔下\n1|去印度人家\n2|漏掉的");
    expect(sent).not.toContain("贏過同期");
    expect(r).toEqual([72, 100, null]);
    expect(await forecast([], { ask: async () => ({ text: "" }) })).toEqual([]);
  });

  it("以前類似的：照標題和講的話找，最多三支", async () => {
    const embedded: string[] = [];
    const r = await similar([{ title: "被移民官攔下", text: "我那天\n過關的時候" }], past, async (t) => (embedded.push(...t), [[1, 0, 0]]));
    expect(embedded).toEqual(["被移民官攔下\n我那天 過關的時候"]);
    expect(r[0]).toHaveLength(3);
    expect(r[0].slice(0, 2)).toEqual([{ title: "移民官查護照", score: 80, url: "https://y/1" }, { title: "過海關的技巧", score: 71 }]);
  });
});
