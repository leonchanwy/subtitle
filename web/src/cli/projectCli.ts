// 命令列：把一個資料夾裡的 Premiere 專案檔（.prproj）全部抽成 SRT，做定稿資料庫用。
import { openAsBlob } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { type PrSequence, readProject, sequenceSrt } from "../lib/prproj";

const USAGE = "用法：node web/scripts/prproj-captions.mjs 專案檔或資料夾… --out 資料夾 [--min 最少幾句]";

/** Premiere 自動存檔的檔名：「片名--識別碼-日期」「片名-2026-10-15_18-24-18」。同一支片幾十份，跳過 */
export const isAutoSave = (name: string) => /--[0-9a-f]{8}-|-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.prproj$/i.test(name);
/** 檔名最多 255 個位元組，中文一個字 3 個：兩段各留 110 */
const safe = (s: string) => {
  let out = "";
  for (const c of s.replace(/[\x00-\x1f\x7f\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "")) {
    if (Buffer.byteLength(out + c) > 110) break;
    out += c;
  }
  return out && out !== "." && out !== ".." ? out : "未命名";
};

async function projectsIn(path: string): Promise<string[]> {
  if (!(await stat(path)).isDirectory()) return [path];
  const all = await readdir(path, { recursive: true });
  return all.filter((f) => /\.prproj$/i.test(f) && !basename(f).startsWith("._") && !isAutoSave(basename(f))).map((f) => join(path, f)).sort();
}

export async function main(argv: string[]): Promise<number> {
  const paths: string[] = [];
  let out = "";
  let min = 8;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i] ?? "";
    else if (argv[i] === "--min") min = Number(argv[++i]) || 1;
    else paths.push(argv[i]);
  }
  if (!paths.length || !out) {
    console.error(USAGE);
    return 1;
  }
  await mkdir(out, { recursive: true });
  let files = 0;
  let failed = 0;
  // 不同資料夾常有同名的專案（final.prproj）：整批一起記，不互相蓋掉；Mac 的檔名不分大小寫
  const used = new Set<string>();
  for (const f of (await Promise.all(paths.map(projectsIn))).flat()) {
    let seqs: PrSequence[];
    try {
      seqs = (await readProject(await openAsBlob(f))).filter((s) => s.cues.length >= min);
    } catch (e) {
      failed++;
      console.error(`${basename(f)}：${(e as Error).message}`);
      continue;
    }
    for (const s of seqs) {
      const base = `${safe(basename(f).replace(/\.prproj$/i, ""))}__${safe(s.name)}`;
      let name = base;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base}_${k}`;
      used.add(name.toLowerCase());
      await writeFile(join(out, `${name}.srt`), sequenceSrt(s));
      files++;
    }
    console.log(`${basename(f)}：${seqs.length ? seqs.map((s) => `${s.name}（${s.cues.length} 句）`).join("、") : "沒有字幕軌"}`);
  }
  console.log(`共存了 ${files} 個 SRT 到 ${out}${failed ? `；${failed} 個專案讀不了` : ""}`);
  return failed && !files ? 1 : 0;
}
