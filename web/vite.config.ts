/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/** 網站版本：package.json 的版本加上建置時的 git commit（拿不到 commit 就只有版本），寫進測試結果檔 */
function appVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version?: string };
  let sha = "";
  try {
    sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    // 建置環境沒有 git 也沒關係
  }
  return sha ? `${pkg.version ?? "0"}+${sha}` : (pkg.version ?? "0");
}

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: "jsdom",
    // 四份同時跑、機器忙的時候，畫面測試會超過預設的 5 秒
    testTimeout: 15_000,
  },
});
