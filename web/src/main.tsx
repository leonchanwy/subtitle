import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { hydrateCuts } from "./lib/cutCache";
import { hydrateWork } from "./lib/work";
import { settlePreset } from "./lib/presets";
import "./styles.css";

settlePreset();

// 先把自動存檔和鏡頭切點表從瀏覽器的資料庫讀出來（舊版存在 localStorage 的會順便搬過去），最多等 1.5 秒，不讓網站卡住
Promise.race([Promise.all([hydrateWork().catch(() => {}), hydrateCuts().catch(() => {})]), new Promise((r) => setTimeout(r, 1500))]).finally(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
