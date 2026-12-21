// 用 --import 載入：登記 ts-hooks.mjs 的載入規則。
// 有 module.registerHooks 就用它（同步、在同一個執行緒）；Node 26 起 module.register 已經淘汰，只在沒有 registerHooks 時才用。
import * as mod from "node:module";
import { resolveSync } from "./ts-hooks.mjs";

if (typeof mod.registerHooks === "function") mod.registerHooks({ resolve: resolveSync });
else mod.register("./ts-hooks.mjs", import.meta.url);
