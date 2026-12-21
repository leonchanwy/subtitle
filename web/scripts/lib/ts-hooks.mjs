// 讓 Node 直接讀 Audit 網頁版 src 裡的 TypeScript：網站的程式 import 時不寫副檔名（"./audio"），
// Node 預設找不到，這裡找不到時自動試 .ts、.tsx、/index.ts。只處理相對路徑，套件照 Node 原本的方式找。
const EXTS = [".ts", ".tsx", "/index.ts"];

const isRelative = (s) => s.startsWith("./") || s.startsWith("../") || s.startsWith("/") || s.startsWith("file:");

/** module.registerHooks 用的同步版本（Node 22.15 以上） */
export function resolveSync(specifier, context, next) {
  try {
    return next(specifier, context);
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND" || !isRelative(specifier)) throw e;
    for (const ext of EXTS) {
      try {
        return next(specifier + ext, context);
      } catch {
        // 試下一個
      }
    }
    throw e;
  }
}

/** module.register 用的非同步版本（沒有 registerHooks 的舊版 Node） */
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND" || !isRelative(specifier)) throw e;
    for (const ext of EXTS) {
      try {
        return await next(specifier + ext, context);
      } catch {
        // 試下一個
      }
    }
    throw e;
  }
}
