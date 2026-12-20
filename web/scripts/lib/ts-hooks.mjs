// 讓 Node 直接讀字幕台 src 裡的 TypeScript：網站的程式 import 時不寫副檔名（"./audio"），
// Node 預設找不到，這裡找不到時自動試 .ts、.tsx、/index.ts。只處理相對路徑，套件照 Node 原本的方式找。
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/") || specifier.startsWith("file:");
    if (e?.code !== "ERR_MODULE_NOT_FOUND" || !relative) throw e;
    for (const ext of [".ts", ".tsx", "/index.ts"]) {
      try {
        return await next(specifier + ext, context);
      } catch {
        // 試下一個
      }
    }
    throw e;
  }
}
