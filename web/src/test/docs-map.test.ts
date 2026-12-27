// AI 和接手的人靠 AGENTS.md、MODULES.md 找檔：連結和檔名要都在，文件不能再長回讀不完的大小。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const SRC = join(ROOT, "web/src");
const DOCS = join(ROOT, "web/docs");
const notes = readdirSync(join(DOCS, "notes")).map((f) => `web/docs/notes/${f}`);
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

it("文件之間的連結都找得到", () => {
  const broken: string[] = [];
  for (const doc of ["AGENTS.md", "GEMINI.md", "README.md", "web/docs/HANDOFF.md", "web/docs/MODULES.md", ...notes]) {
    for (const [, link] of read(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|#|mailto:)/.test(link)) continue;
      if (!existsSync(resolve(ROOT, dirname(doc), link.split("#")[0]))) broken.push(`${doc} → ${link}`);
    }
  }
  expect(broken).toEqual([]);
});

it("MODULES.md 寫的程式和測試都還在", () => {
  const names = [...read("web/docs/MODULES.md").matchAll(/`([\w./-]+\.(?:tsx?|mjs|css))`/g)].map((m) => m[1]);
  expect(names.length).toBeGreaterThan(100);
  const gone = names.filter((n) => !existsSync(join(SRC, /\.test\.tsx?$/.test(n) ? "test" : ".", n)));
  expect(gone).toEqual([]);
});

it("每一份 notes 都從 HANDOFF.md 找得到", () => {
  const handoff = read("web/docs/HANDOFF.md");
  expect(notes.filter((n) => !handoff.includes(n.replace("web/docs/", "")))).toEqual([]);
});

it("三個工具讀同一份規則，入口和現況夠短", () => {
  expect(read("CLAUDE.md").trim()).toBe("@AGENTS.md");
  expect(read("GEMINI.md")).toContain("AGENTS.md");
  expect(statSync(join(ROOT, "AGENTS.md")).size).toBeLessThanOrEqual(5120);
  expect(statSync(join(DOCS, "HANDOFF.md")).size).toBeLessThanOrEqual(10240);
});
