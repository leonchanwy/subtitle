#!/usr/bin/env node
// 字幕品質評分：node web/scripts/score-srt.mjs 產出.srt 定稿.srt [--names 名單.csv 或 名字1,名字2] [--pairs 對照表.csv 或 小胖=Lim Li] [--input 翻譯前.srt] [--json] [--worst 數量]
// 計算邏輯在 web/src/lib/score.ts（Node 22.18 以上可以直接讀 .ts），說明見 web/scripts/README.md。
// 評結果檔（RunResult）：node web/scripts/score-srt.mjs --run 結果檔.json 定稿.srt [--names …] [--out 報告.md] [--json]，交給 judge-run.mjs。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCORE_WEIGHTS, clock, compareZhLines, parseBilingual, parseCues, parseNameList, parsePairList, scoreMalay, scoreSubtitles } from "../src/lib/score.ts";

function usage(msg) {
  if (msg) console.error(`錯誤：${msg}\n`);
  console.error("用法：node web/scripts/score-srt.mjs 產出.srt 定稿.srt [--names 名單.csv 或 名字1,名字2] [--pairs 對照表.csv 或 小胖=Lim Li] [--input 翻譯前.srt] [--json] [--worst 數量]");
  console.error("評結果檔：node web/scripts/score-srt.mjs --run 結果檔.json 定稿.srt [--names 名單.csv] [--out 報告.md] [--json [檔名]]");
  process.exit(msg ? 1 : 0);
}

const args = process.argv.slice(2);
if (args.includes("--run")) {
  const rest = args.filter((a) => a !== "--run");
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("./judge-run.mjs", import.meta.url)), ...rest], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
const files = [];
let namesArg = null;
let pairsArg = null;
let inputArg = null;
let json = false;
let worst = 30;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--json") json = true;
  else if (a === "--names") namesArg = args[++i] ?? usage("--names 後面要接名單檔或名字");
  else if (a === "--pairs") pairsArg = args[++i] ?? usage("--pairs 後面要接對照表檔或「中文=馬來文」");
  else if (a === "--input") inputArg = args[++i] ?? usage("--input 後面要接翻譯前的 SRT");
  else if (a === "--worst") worst = Number(args[++i] ?? usage("--worst 後面要接數字"));
  else if (a === "-h" || a === "--help") usage();
  else if (a.startsWith("--")) usage(`不認得的選項 ${a}`);
  else files.push(a);
}
if (files.length !== 2) usage("要給兩個檔案：先產出，再定稿");
for (const f of files) if (!existsSync(f)) usage(`找不到檔案 ${f}`);
if (inputArg && !existsSync(inputArg)) usage(`找不到檔案 ${inputArg}`);

const read = (f) => new TextDecoder("utf-8").decode(readFileSync(f));
const hyp = parseCues(read(files[0]));
const ref = parseCues(read(files[1]));
let names = [];
if (namesArg) names = parseNameList(existsSync(namesArg) ? read(namesArg) : namesArg);

const report = scoreSubtitles(hyp, ref, { names, worst });

// 雙語：兩份都有馬來文行時另外評馬來文；給了翻譯前的中文就比對中文行有沒有被改
const hypBi = parseBilingual(read(files[0]));
const refBi = parseBilingual(read(files[1]));
const hasMs = (cs) => cs.filter((c) => c.ms).length > cs.length / 2;
let pairs = [];
if (pairsArg) pairs = parsePairList(existsSync(pairsArg) ? read(pairsArg) : pairsArg);
const malay = hasMs(hypBi) && hasMs(refBi) ? scoreMalay(hypBi, refBi, { pairs }) : null;
const zhChange = inputArg ? compareZhLines(parseCues(read(inputArg)), hypBi) : null;

if (json) {
  console.log(JSON.stringify({ hypFile: files[0], refFile: files[1], weights: SCORE_WEIGHTS, ...report, malay, zhChange }, null, 2));
  process.exit(0);
}

const pct = (x) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(1)}%`);
const sec = (x) => (x === null ? "—" : `${x.toFixed(2)} 秒`);
const t = report.text;
const f = report.format;
const lines = [];
lines.push(`綜合分數：${report.score} / 100（只用來比較改動前後）`);
lines.push("");
lines.push("各項得分（0–1，乘上權重）：");
for (const [k, w] of Object.entries(SCORE_WEIGHTS)) {
  const v = report.components[k];
  lines.push(`  ${k.padEnd(8)} 權重 ${String(w).padStart(2)}  得分 ${v === null ? "算不出來，不計" : v.toFixed(3)}`);
}
lines.push("");
lines.push(`句數：產出 ${report.hyp.cues}，定稿 ${report.ref.cues}`);
lines.push(`字數（一個英文單字或一組數字算一個字）：產出 ${t.hypTokens}，定稿 ${t.refTokens}`);
lines.push(`字差異率：${pct(t.cer)}；去掉語助詞後 ${pct(t.cerNoFillers)}；逐段比較 ${pct(t.groupedCer)}`);
lines.push(`  替換 ${t.substitutions}、漏字 ${t.deletions}、多字 ${t.insertions}（逐段比較的數字）`);
lines.push(`  定稿有、產出整段沒有的句子 ${t.missingRefCues}；產出多出來、定稿沒有的句子 ${t.extraHypCues}`);
lines.push(`  最常見的替換：${t.topSubstitutions.slice(0, 10).map((o) => `${o.text}×${o.count}`).join("、") || "無"}`);
lines.push(`  最常多出來的字：${t.topInsertions.slice(0, 10).map((o) => `${o.text}×${o.count}`).join("、") || "無"}`);
lines.push(`  最常漏掉的字：${t.topDeletions.slice(0, 10).map((o) => `${o.text}×${o.count}`).join("、") || "無"}`);
lines.push("");
const n = report.names;
if (n.checked) {
  lines.push(`人名：定稿出現 ${n.checked} 次，產出寫對 ${n.correct} 次（${pct(n.rate)}）`);
  for (const [name, s] of Object.entries(n.perName).sort((a, b) => b[1].checked - a[1].checked)) {
    const wrong = n.misses.filter((m) => m.name === name).map((m) => m.wroteAs);
    const tally = [...new Set(wrong)].map((w) => `${w}${wrong.filter((x) => x === w).length > 1 ? `×${wrong.filter((x) => x === w).length}` : ""}`);
    lines.push(`  ${name}：${s.correct}/${s.checked}${tally.length ? `，寫成 ${tally.join("、")}` : ""}`);
  }
} else {
  lines.push(names.length ? "人名：名單裡的名字在定稿都沒有出現" : "人名：沒有給名單（--names），這項不計");
}
lines.push("");
lines.push("格式（產出／定稿）：");
lines.push(`  中文行含英文或馬來文：${f.hyp.latin}／${f.ref.latin} 句`);
lines.push(`  短於 0.8 秒：${f.hyp.under08}／${f.ref.under08}；短於 0.1 秒：${f.hyp.under01}／${f.ref.under01}`);
lines.push(`  超過 14 字：${f.hyp.over14}／${f.ref.over14}；只有語助詞：${f.hyp.fillerOnly}／${f.ref.fillerOnly}；時間重疊：${f.hyp.overlap}／${f.ref.overlap}`);
lines.push(`  平均每句字數：${f.hyp.avgChars.toFixed(1)}／${f.ref.avgChars.toFixed(1)}`);
lines.push("");
const tm = report.timing;
lines.push(`時間：對得上的段落 ${tm.matched} 段，開始時間差中位數 ${sec(tm.medianShift)}（正數是產出較晚），絕對值中位數 ${sec(tm.medianAbs)}，第 90 百分位 ${sec(tm.p90Abs)}`);
lines.push("");
const tr = report.trailer;
lines.push(`片頭預告：產出找到 ${tr.hyp.pairs} 句在後面重播，其中 ${tr.hyp.same} 句兩處一樣；定稿 ${tr.ref.pairs} 句，${tr.ref.same} 句一樣`);
for (const d of tr.hyp.details.filter((x) => !x.same).slice(0, 10)) {
  lines.push(`  #${d.trailerIndex}「${d.trailerText}」 ↔ #${d.bodyIndex}「${d.bodyText}」`);
}
lines.push("");
lines.push(`差最多的段落（前 ${Math.min(10, report.worstGroups.length)} 段）：`);
for (const g of report.worstGroups.slice(0, 10)) {
  lines.push(`  ${clock(g.start)} 差 ${g.distance} 字`);
  lines.push(`    定稿：${g.refText || "（無）"}`);
  lines.push(`    產出：${g.hypText || "（無）"}`);
}
if (malay) {
  const h = malay.hyp;
  const r = malay.ref;
  const coll = (x) => Object.entries(x.colloquial).map(([w, k]) => `${w}×${k}`).join("、") || "無";
  lines.push("");
  lines.push("馬來文（產出／定稿）：");
  lines.push(`  詞差異率：整份比對 ${pct(malay.wer)}；逐段比較 ${pct(malay.groupedWer)}；逐段字元差異率 ${pct(malay.groupedCer)}`);
  lines.push(`  有馬來文的句數：${h.lines}／${r.lines}；平均每句 ${h.avgChars.toFixed(1)}／${r.avgChars.toFixed(1)} 個字元`);
  lines.push(`  超過 42 個字元：${h.overMax}／${r.overMax}；超過停留時間的上限（每秒 20 個字元）：${h.overBudget}／${r.overBudget}`);
  lines.push(`  句子中間有逗號、句號：${h.midPunct}／${r.midPunct}；句尾有句號：${h.endPeriod}／${r.endPeriod}`);
  lines.push(`  用了很口語的人稱和用詞的句數：${h.colloquialLines}／${r.colloquialLines}（產出：${coll(h)}；定稿：${coll(r)}）`);
  const g = malay.glossary;
  if (g.hyp.checked || g.ref.checked) {
    lines.push(`  對照表：產出 ${g.hyp.hit}/${g.hyp.checked}（${pct(g.hyp.rate)}）；定稿 ${g.ref.hit}/${g.ref.checked}（${pct(g.ref.rate)}）`);
    for (const m of g.hyp.misses.slice(0, 10)) lines.push(`    #${m.index}「${m.term}」要寫 ${m.want}：${m.ms}`);
  } else lines.push(pairs.length ? "  對照表：表上的詞在中文行都沒有出現" : "  對照表：沒有給（--pairs），這項不算");
}
if (zhChange) {
  const z = zhChange;
  lines.push("");
  lines.push(`中文行被改動（和 --input 比）：比對 ${z.compared} 句，改了 ${z.changed} 句`);
  lines.push(`  加了逗號、句號這類標點 ${z.punctAdded}；開頭英文改成大寫 ${z.caseChanged}；改了用字 ${z.wording}；只差空格 ${z.spaceOnly}`);
  for (const e of z.examples.slice(0, 10)) lines.push(`  #${e.index}「${e.input}」→「${e.output}」`);
}
console.log(lines.join("\n"));
