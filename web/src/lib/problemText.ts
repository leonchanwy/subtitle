// 出錯畫面「複製問題內容」帶走的字：哪一頁、錯誤訊息、網站版本、瀏覽器。人自己按才有，不會自動送出。
import { APP_VERSION } from "./version";

/** 引號裡的字和檔名可能是使用者的內容，拿掉 */
const clean = (s: string) =>
  s
    .replace(/(["'`「『“‘]).*?(["'`」』”’])/g, "「…」")
    .replace(/\S+\.(srt|vtt|ass|txt|docx|mp[34]|m4a|mov|wav|mkv|webm)\b/gi, "（檔名）")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

export function problemText(error: unknown, hash = window.location.hash, browser = navigator.userAgent): string {
  const e = error as Error;
  const page = /^#\/?([a-z-]{0,30})/i.exec(hash)?.[1] || "首頁";
  return ["字幕網站出了問題", `哪一頁：${page}`, `錯誤訊息：${e?.name ? `${e.name}：` : ""}${clean(String(e?.message ?? error))}`, `網站版本：${APP_VERSION}`, `瀏覽器：${browser.slice(0, 200)}`].join("\n");
}
