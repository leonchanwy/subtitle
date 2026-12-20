// 命令列：結果檔評分（web/scripts/judge-run.mjs 會載入這個檔案）。
// node web/scripts/judge-run.mjs 結果檔.json 定稿.srt [--names 名單.csv 或 名字1,名字2] [--out 報告.md] [--json [檔名]] [--examples 數量] [--no-examples] [--title 標題]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { validateRunResult } from "../lib/pipeline/runResult";
import { type RunScoreReport, runReportMarkdown, scoreRun } from "../lib/runScore";
import { type NameEntry, parseBilingual, parseNameList } from "../lib/score";

export const JUDGE_USAGE = "用法：node web/scripts/judge-run.mjs 結果檔.json 定稿.srt [--names 名單.csv 或 名字1,名字2] [--out 報告.md] [--json [檔名]] [--examples 數量] [--no-examples] [--title 標題]";

export type JudgeArgs = { run: string; ref: string; names: string | null; out: string | null; json: string | true | null; examples: number; withExamples: boolean; title: string | null };

export function parseJudgeArgs(argv: string[]): { ok: true; args: JudgeArgs } | { ok: false; error: string; help?: boolean } {
  const files: string[] = [];
  const a: Omit<JudgeArgs, "run" | "ref"> = { names: null, out: null, json: null, examples: 5, withExamples: true, title: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const val = (what: string) => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${x} 後面要接${what}`);
      i++;
      return v;
    };
    try {
      if (x === "-h" || x === "--help") return { ok: false, error: "", help: true };
      else if (x === "--names") a.names = val("名單檔或名字");
      else if (x === "--out") a.out = val("報告檔名");
      else if (x === "--json") a.json = argv[i + 1] && !argv[i + 1].startsWith("--") && argv[i + 1].endsWith(".json") ? argv[++i] : true;
      else if (x === "--examples") {
        a.examples = Number(val("數字"));
        if (!Number.isInteger(a.examples) || a.examples < 0) return { ok: false, error: "--examples 要是 0 以上的整數" };
      } else if (x === "--no-examples") a.withExamples = false;
      else if (x === "--title") a.title = val("標題");
      else if (x.startsWith("--")) return { ok: false, error: `不認得的選項 ${x}` };
      else files.push(x);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  if (files.length !== 2) return { ok: false, error: "要給兩個檔案：先結果檔（.json），再定稿（.srt）" };
  return { ok: true, args: { ...a, run: files[0], ref: files[1] } };
}

/** 讀名單：檔案就讀檔，不然當成逗號分開的名字 */
export function loadNames(arg: string | null, read: (p: string) => string, exists: (p: string) => boolean): NameEntry[] | undefined {
  if (!arg) return undefined;
  return parseNameList(exists(arg) ? read(arg) : arg);
}

export type JudgeIo = {
  read: (p: string) => string;
  exists: (p: string) => boolean;
  write: (p: string, s: string) => void;
  out: (s: string) => void;
  err: (s: string) => void;
  /** 簡轉繁；命令列用 OpenCC */
  toTraditional?: (s: string) => string;
};

const nodeIo: JudgeIo = {
  read: (p) => new TextDecoder("utf-8").decode(readFileSync(p)),
  exists: (p) => existsSync(p),
  write: (p, s) => writeFileSync(p, s),
  out: (s) => console.log(s),
  err: (s) => console.error(s),
};

/** 載入 OpenCC 做簡轉繁；載不到就不轉（簡體字會被算成錯字），印一行說明 */
export async function loadOpenCc(err: (s: string) => string | void): Promise<((s: string) => string) | undefined> {
  try {
    const { loadToTraditional } = await import("../lib/checks");
    return await loadToTraditional();
  } catch {
    err("（沒有載入簡轉繁的 OpenCC，簡體字會被算成錯字。在 web 資料夾跑 npm install 可以解決。）");
    return undefined;
  }
}

/** 跑評分，回傳報告（給 run-pipeline 的 --score 共用） */
export function judgeFiles(runPath: string, refPath: string, io: Pick<JudgeIo, "read">, o: { names?: NameEntry[]; examples?: number; toTraditional?: (s: string) => string }): RunScoreReport {
  let raw: unknown;
  try {
    raw = JSON.parse(io.read(runPath));
  } catch (e) {
    throw new Error(`結果檔 ${basename(runPath)} 不是正確的 JSON：${(e as Error).message}`);
  }
  const v = validateRunResult(raw);
  if (!v.ok) throw new Error(`結果檔 ${basename(runPath)} 的格式不對：\n- ${v.errors.join("\n- ")}`);
  const ref = parseBilingual(io.read(refPath));
  if (!ref.length) throw new Error(`定稿 ${basename(refPath)} 讀不到任何字幕，請確認是 SRT 檔。`);
  return scoreRun(v.value, ref, { names: o.names, examples: o.examples, toTraditional: o.toTraditional });
}

export async function main(argv: string[], io: JudgeIo = nodeIo): Promise<number> {
  const p = parseJudgeArgs(argv);
  if (!p.ok) {
    if (p.help) {
      io.out(JUDGE_USAGE);
      return 0;
    }
    io.err(`錯誤：${p.error}\n\n${JUDGE_USAGE}`);
    return 1;
  }
  const a = p.args;
  for (const f of [a.run, a.ref]) if (!io.exists(f)) {
    io.err(`錯誤：找不到檔案 ${f}`);
    return 1;
  }
  try {
    const toTraditional = io.toTraditional ?? (await loadOpenCc(io.err));
    const report = judgeFiles(a.run, a.ref, io, { names: loadNames(a.names, io.read, io.exists), examples: a.examples, toTraditional });
    const md = runReportMarkdown(report, { examples: a.withExamples, refName: basename(a.ref), ...(a.title ? { title: a.title } : {}) });
    const { units: _drop, ...forJson } = report;
    void _drop;
    if (a.json === true) io.out(JSON.stringify(forJson, null, 2));
    else if (a.json) io.write(a.json, JSON.stringify(forJson, null, 2) + "\n");
    if (a.out) {
      io.write(a.out, md + "\n");
      io.err(`報告寫到 ${a.out}`);
    } else if (a.json !== true) io.out(md);
    return 0;
  } catch (e) {
    io.err(`錯誤：${(e as Error).message}`);
    return 1;
  }
}
