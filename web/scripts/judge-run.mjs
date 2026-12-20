#!/usr/bin/env node
// 結果檔評分：node web/scripts/judge-run.mjs 結果檔.json 定稿.srt [--names 名單.csv] [--out 報告.md] [--json [檔名]]
// 程式在 web/src/lib/runScore.ts 和 web/src/cli/judgeCli.ts，說明見 web/scripts/README.md。
import { runTsMain } from "./lib/launch.mjs";

await runTsMain(import.meta.url, "../src/cli/judgeCli.ts");
