// 字幕核心不能牽到畫面：命令列、研究用的程式直接載入這些檔，之後也要能搬進 Premiere 面板。
// 一路跟著 import 走，碰到 React 或畫面的檔就是越界；只借型別的（import type）不算。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { expect, it } from "vitest";

const SRC = resolve(import.meta.dirname, "..");
const tsFiles = (dir: string) => readdirSync(join(SRC, dir)).filter((f) => f.endsWith(".ts")).map((f) => join(dir, f));
const CORE = [...tsFiles("lib/pipeline"), ...tsFiles("cli"), ...["learn", "cost", "transcribe", "srt", "timesync", "ttml", "corrector", "presets", "services", "live/sync"].map((f) => `lib/${f}.ts`)];

/** 這個檔真的會載入的東西：import x from、export … from、import "x"、import("x") */
function importsOf(code: string): string[] {
  const out: string[] = [];
  const plain = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const m of plain.matchAll(/^\s*(?:import|export)\s+([^;"'`=()]*?)\s*from\s*["']([^"']+)["']/gm)) {
    const named = m[1].match(/^\{([\s\S]*)\}$/)?.[1].split(",").map((n) => n.trim()).filter(Boolean);
    if (/^type\s/.test(m[1]) || (named?.length && named.every((n) => n.startsWith("type ")))) continue;
    out.push(m[2]);
  }
  for (const m of plain.matchAll(/^\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm)) out.push(m[1] ?? m[2]);
  return out;
}

/** 從 start 走得到的越界路徑；沒有就是 null */
function leak(start: string): string | null {
  const seen = new Set([start]);
  const todo = [[start]];
  for (let path = todo.shift(); path; path = todo.shift()) {
    const file = path[path.length - 1];
    if (file.endsWith(".tsx")) return path.map((f) => relative(SRC, f)).join(" → ");
    for (const spec of importsOf(readFileSync(file, "utf8"))) {
      if (/^react(-dom)?(\/|$)/.test(spec)) return [...path.map((f) => relative(SRC, f)), spec].join(" → ");
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(file), spec);
      const next = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => /\.tsx?$/.test(f) && existsSync(f));
      if (next && !seen.has(next)) {
        seen.add(next);
        todo.push([...path, next]);
      }
    }
  }
  return null;
}

it("字幕核心沒有牽到 React 和畫面", () => {
  expect(CORE.length).toBeGreaterThan(30);
  expect(CORE.map((f) => leak(join(SRC, f))).filter(Boolean)).toEqual([]);
});

it("這個檢查真的抓得到越界", () => {
  expect(leak(join(SRC, "lib/history.ts"))).toContain("react");
  const code = `import { type A, b } from "./b";\nimport {\n  type C,\n  type D,\n} from "./types";\nimport type { E } from "./e";\nexport { f } from "./f";\nexport type { G } from "./g";\nimport "./h";\nconst i = await import("./i");\n// import j from "./j";`;
  expect(importsOf(code)).toEqual(["./b", "./f", "./h", "./i"]);
});
