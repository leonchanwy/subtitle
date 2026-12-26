// 出錯時的說明：先說人話，對方原本的訊息收起來，要查的人才打開。
// 會載入 AI SDK，所以不放在首頁也會用到的 components.tsx。
import type { ReactNode } from "react";
import { errorDetail, friendlyError } from "./lib/llm";

/** 放進 Alert 裡；who 是哪一家，after 接在說明後面 */
export function errorNote(e: unknown, who = "", after = ""): ReactNode {
  const raw = errorDetail(e, who);
  return (
    <>
      {friendlyError(e, who)}
      {after}
      {raw && (
        <details className="error-raw">
          <summary>原本的訊息</summary>
          {raw}
        </details>
      )}
    </>
  );
}
