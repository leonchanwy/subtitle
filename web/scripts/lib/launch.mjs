// 命令列工具的啟動器：用 Node 直接跑 src 裡的 TypeScript。
// Node 22.18 以上預設會拿掉 TypeScript 的型別直接執行；src 只用拿掉型別就能跑的寫法（tsconfig 的 erasableSyntaxOnly 會擋
// 建構子參數屬性、enum 這類要轉換的語法）。這裡重新啟動自己一次，登記讓不寫副檔名的 import 找得到 .ts 的載入規則，
// 再載入真正的程式（src/cli/*.ts）。不用 --experimental-transform-types：Node 26 已經拿掉這個選項。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MIN = [22, 18];

function nodeTooOld() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major < MIN[0] || (major === MIN[0] && minor < MIN[1]);
}

/**
 * scriptUrl：呼叫者的 import.meta.url；entry：要載入的 TypeScript 模組（相對於 scriptUrl），要有 main(argv) 回傳結束碼。
 */
export async function runTsMain(scriptUrl, entry) {
  if (nodeTooOld()) {
    console.error(`這個工具需要 Node ${MIN.join(".")} 以上，你的是 ${process.versions.node}。Mac 可以用 brew install node 更新（說明見 web/scripts/README.md）。`);
    process.exit(1);
  }
  if (process.env.SUBTITLE_TS_CHILD !== "1") {
    const r = spawnSync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", "--import", new URL("./ts-register.mjs", import.meta.url).href, fileURLToPath(scriptUrl), ...process.argv.slice(2)],
      { stdio: "inherit", env: { ...process.env, SUBTITLE_TS_CHILD: "1" } },
    );
    if (r.error) {
      console.error(`沒辦法啟動 Node：${r.error.message}`);
      process.exit(1);
    }
    process.exit(r.status ?? 1);
  }
  const mod = await import(new URL(entry, scriptUrl).href);
  process.exitCode = await mod.main(process.argv.slice(2));
}
