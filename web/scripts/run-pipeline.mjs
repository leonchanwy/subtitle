#!/usr/bin/env node
// 命令列版流程：在自己電腦上跑一段，輸出和網站測試模式一樣的結果檔。
// node web/scripts/run-pipeline.mjs 影片.mp4 --ranges "9:00-11:00,23:20-26:20" --budget 2 [--score 定稿.srt]
// 程式在 web/src/cli/runCli.ts，說明見 web/scripts/README.md。key 只從自己電腦的環境變數或 web/.env.local 讀。
import { runTsMain } from "./lib/launch.mjs";

await runTsMain(import.meta.url, "../src/cli/runCli.ts");
