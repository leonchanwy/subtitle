// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ProjectError, captionText, matchSequences, readProject, sequenceSrt } from "../lib/prproj";
import { captionBlob, projectFile, projectXml } from "./helpers/prprojKit";
import { gzipSync } from "node:zlib";

const EP: [number, number, string][] = [
  [0, 1.5, "你們中午都吃什麼\nTengah hari makan apa"],
  [1.5, 2.4, "我都帶便當"],
  [2.4, 3, "真的嗎"],
  [3, 4.2, "外面一餐要二十塊"],
];

/** 切成很小塊的檔案：物件、中文字都會剛好斷在兩塊中間 */
const drip = (xml: string, size: number) => {
  const bytes = new TextEncoder().encode(xml);
  return {
    size: bytes.length,
    slice: (a: number, b: number) => new Blob([bytes.slice(a, b)]),
    stream: () => new ReadableStream({ start: (c) => { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); } }),
  } as unknown as Blob;
};

describe("讀 Premiere 專案檔的字幕", () => {
  it("只拿字幕文字，不會混進字型名稱；一句有好幾段格式的接起來", () => {
    expect(captionText(captionBlob(["我是鼓鼓"]))).toBe("我是鼓鼓");
    expect(captionText(captionBlob(["我是", "鼓鼓"]))).toBe("我是鼓鼓");
    expect(captionText(captionBlob(["上面一行\r下面一行"]))).toBe("上面一行\n下面一行");
  });
  it("壞掉的、不認得的內容當作沒有字，不丟錯", () => {
    for (const x of ["", "AAAA", "不是 base64！", captionBlob(["好"]).slice(0, 80), Buffer.alloc(200, 0xff).toString("base64")]) expect(captionText(x)).toBe("");
  });
  it("時間、文字、順序都對；一樣的字 Premiere 只存一次，也讀得回來", async () => {
    const r = await readProject(projectFile({ "第一集 & 定稿": [{ cues: [...EP.slice().reverse(), [5, 6, "真的嗎"]] }] }));
    expect(r).toEqual([{ name: "第一集 & 定稿", cues: [...EP, [5, 6, "真的嗎"]].map(([start, end, text]) => ({ start, end, text })) }]);
    expect(sequenceSrt(r[0]).split("\n").slice(0, 5)).toEqual(["1", "00:00:00,000 --> 00:00:01,500", "你們中午都吃什麼", "Tengah hari makan apa", ""]);
  });
  it("檔案一小塊一小塊進來，結果一樣", async () => {
    const xml = projectXml({ A: [{ cues: EP }], B: [{ cues: [[0, 1, "另一支片"]] }] });
    const whole = await readProject(new Blob([gzipSync(xml)]));
    for (const n of [1, 7, 64, 333]) expect(await readProject(drip(xml, n))).toEqual(whole);
    expect(whole.map((s) => s.cues.length)).toEqual([4, 1]);
  });
  it("一個序列有好幾條字幕軌：關掉的不用，拿中文最多的；沒有字幕的序列不列", async () => {
    const ms: [number, number, string][] = [[0, 1, "Apa khabar"], [1, 2, "Baik"], [2, 3, "Jom"], [3, 4, "Okay"], [4, 5, "Ya"]];
    const r = await readProject(projectFile({ 正片: [{ muted: true, cues: [...EP, [9, 10, "舊版本多一句"]] }, { cues: ms }, { cues: EP }], 空的: [{ cues: [] }] }));
    expect(r.map((s) => [s.name, s.cues.length, s.cues[1].text])).toEqual([["正片", 4, "我都帶便當"]]);
  });
  it("不是專案檔、壓縮檔壞掉：說清楚，不當掉", async () => {
    await expect(readProject(new Blob(["1\n00:00:00,000 --> 00:00:01,000\n好\n"]))).rejects.toThrow(ProjectError);
    const gz = gzipSync(projectXml({ A: [{ cues: EP }] }));
    await expect(readProject(new Blob([gz.subarray(0, gz.length - 60)]))).rejects.toThrow("讀到一半壞掉");
  });
  it("進度從 0 走到 1；可以停", async () => {
    const seen: number[] = [];
    await readProject(projectFile({ A: [{ cues: EP }] }), { onProgress: (p) => seen.push(p) });
    expect(seen.at(-1)).toBe(1);
    const c = new AbortController();
    c.abort();
    await expect(readProject(projectFile({ A: [{ cues: EP }] }), { signal: c.signal })).rejects.toThrow("已停止");
  });
  it("找這一集：同一集的幾個版本都列，別支片不列；AI 寫錯幾個字也認得", async () => {
    const seqs = await readProject(projectFile({ 別支: [{ cues: [[0, 1, "今天去爬山好不好"], [1, 2, "山上很冷要帶外套"]] }], 初剪: [{ cues: EP.slice(0, 3) }], 定稿: [{ cues: EP }] }));
    const ai = "你們中午都吃什麼我都戴便當真的嗎外面一餐要二十塊";
    expect(matchSequences(seqs, ai)[0].name).toBe("定稿");
    expect(matchSequences(seqs, ai).map((s) => s.name)).not.toContain("別支");
    expect(matchSequences(seqs, "完全不一樣的內容在講電影和音樂")).toEqual([]);
    expect(matchSequences(seqs, "")).toEqual([]);
  });
});
