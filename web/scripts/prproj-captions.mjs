#!/usr/bin/env node
// 從 Premiere 專案檔抽字幕：node web/scripts/prproj-captions.mjs 專案檔或資料夾… --out 資料夾
// 每個有字幕的序列存一個 SRT。邏輯在 web/src/lib/prproj.ts，網站紀錄頁「放剪完的定稿」用的是同一套。
import { runTsMain } from "./lib/launch.mjs";

await runTsMain(import.meta.url, "../src/cli/projectCli.ts");
