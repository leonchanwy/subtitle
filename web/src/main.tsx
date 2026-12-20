import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { hydrateWork } from "./lib/work";
import "./styles.css";

// 先把自動存檔從瀏覽器的資料庫讀出來（舊版存在 localStorage 的會順便搬過去），最多等 1.5 秒，不讓網站卡住
Promise.race([hydrateWork().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]).finally(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
