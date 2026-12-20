// 用 --import 載入：登記 ts-hooks.mjs
import { register } from "node:module";
register("./ts-hooks.mjs", import.meta.url);
