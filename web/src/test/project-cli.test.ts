// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAutoSave, main } from "../cli/projectCli";
import { projectFile } from "./helpers/prprojKit";

describe("批次抽專案檔的字幕", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "prproj-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const cues = (n: number, t: string): [number, number, string][] => Array.from({ length: n }, (_, i) => [i, i + 1, `${t}${i}`]);
  const put = async (path: string, f: File) => writeFileSync(join(dir, path), new Uint8Array(await f.arrayBuffer()));

  it("自動存檔認得出來，正常檔名不會被誤認", () => {
    expect(isAutoSave("ep1--48127858-e202-6fe6-bbfd-0d81bd04b7df-2026-10-21_17-32-34.prproj")).toBe(true);
    expect(isAutoSave("第二波-2026-10-15_18-24-18.prproj")).toBe(true);
    expect(isAutoSave("social_0903_yx-1.prproj")).toBe(false);
  });
  it("資料夾裡每個序列一個 SRT；自動存檔、太短的跳過；同名的不互相蓋掉；壞檔不擋其他的", async () => {
    mkdirSync(join(dir, "in/子資料夾"), { recursive: true });
    await put("in/第一集.prproj", projectFile({ "正片/定稿": [{ cues: cues(10, "正") }], 太短: [{ cues: cues(3, "短") }] }));
    await put("in/第一集-2026-10-15_18-24-18.prproj", projectFile({ 舊的: [{ cues: cues(10, "舊") }] }));
    await put("in/子資料夾/短片.prproj", projectFile({ "A B": [{ cues: cues(9, "甲") }], "A_B": [{ cues: cues(8, "乙") }] }));
    writeFileSync(join(dir, "in/壞的.prproj"), "不是專案檔");
    expect(await main([join(dir, "in"), "--out", join(dir, "out")])).toBe(0);
    expect(readdirSync(join(dir, "out")).sort()).toEqual(["短片__A_B.srt", "短片__A_B_2.srt", "第一集__正片_定稿.srt"].sort());
    expect(readFileSync(join(dir, "out/第一集__正片_定稿.srt"), "utf8")).toContain("00:00:09,000 --> 00:00:10,000\n正9");
  });
  it("不同資料夾的同名專案不互相蓋掉；檔名很長的不會讓整批停下來", async () => {
    for (const d of ["in/甲", "in/乙"]) mkdirSync(join(dir, d), { recursive: true });
    await put("in/甲/final.prproj", projectFile({ full: [{ cues: cues(9, "甲") }] }));
    await put("in/乙/final.prproj", projectFile({ Full: [{ cues: cues(9, "乙") }] }));
    await put(`in/${"長".repeat(60)}.prproj`, projectFile({ ["名".repeat(90)]: [{ cues: cues(9, "丙") }] }));
    expect(await main([join(dir, "in"), "--out", join(dir, "out")])).toBe(0);
    const out = readdirSync(join(dir, "out"));
    expect(out).toHaveLength(3);
    expect(new Set(out.map((f) => readFileSync(join(dir, "out", f), "utf8").split("\n")[2][0]))).toEqual(new Set(["甲", "乙", "丙"]));
  });
  it("沒給資料夾：說明用法", async () => {
    expect(await main([])).toBe(1);
    expect(await main(["x"])).toBe(1);
  });
});
