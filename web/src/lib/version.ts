// 網站版本（建置時由 vite.config.ts 注入：package.json 的版本加 git commit），寫進測試結果檔。
// Node 命令列沒有經過 Vite 時是 "dev"，命令列可以自己讀 package.json。
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
