import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { hydrateCuts } from "./lib/cutCache";
import { listHistory } from "./lib/history";
import { hydrateWork, loadWork } from "./lib/work";
import { hasSettings, settlePreset } from "./lib/presets";
import "./styles.css";

// 先把自動存檔和鏡頭切點表從瀏覽器的資料庫讀出來（舊版存在 localStorage 的會順便搬過去），最多等 1.5 秒，不讓網站卡住
const before = hasSettings();
/** 以前用過嗎（有存檔或紀錄）；還沒讀到就是 null */
let used: boolean | null = null;
const readUsed = async () => {
  const entries = await listHistory();
  used = !!loadWork() || entries.length > 0;
};
const reading = hydrateWork().catch(() => {}).then(readUsed).catch(() => {});
Promise.race([Promise.all([reading, hydrateCuts().catch(() => {})]), new Promise((r) => setTimeout(r, 1500))]).finally(() => {
  settlePreset(used, before);
  // 資料庫太慢、先開了頁面：讀到再決定，用打開當下的狀況判斷
  if (used === null) void reading.then(() => settlePreset(used, before));
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
