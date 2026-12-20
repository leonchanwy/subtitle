# 交接文件（2026-12-20 收尾）

這份記錄字幕台目前的狀態、沒做完的項目，以及需要 Leon 自己處理的事。之後不論是人或 Claude 接手，先讀這份。

## 現在的狀態

- 網站：https://subtitle.leonc.jp（Cloudflare Workers，main 合併後自動部署）
- 最後一次上線：PR #25（2026-12-20）。所有 PR 都已合併，沒有開著的 PR，`next` 和 `main` 一致。
- 測試：`cd web && npm ci && npx tsc --noEmit && npx vitest run && npx vite build`，目前 700 個測試全過。
  不要用 `tsc -b`。
- 舊版 Streamlit（`app.py`）保留當後備，頁面上有「即將關閉」提示。

### 已上線的主要功能

- 影音轉字幕五步流程、CCY 長影片／創作短片／節目短片三種預設
- 新框架（`web/src/lib/pipeline/`）：每句一筆資料；Scribe v3 主轉錄、Gemini Transcribe 1 對照、
  有分歧的句子才送 GPT Transcribe 重聽；Claude Opus 只從候選裡選；原文鎖定後才翻譯
- 預設輸出原話版（混講照寫），全中文版是選項，雙語字幕以原話版為來源
- 校對：播放速度、A／S 跳句並播放、M 標記、只看標記、⌥⇧A／S 跳標記、1／2／3 選候選；
  支援匯入 Premiere 的 .kys
- 腳本上傳當這一集的名詞參考（只當背景，不覆蓋實際聽到的內容）
- 測試模式：只跑選定的時間段，產出結果 JSON；CLI 版在 `web/scripts/`（見 `web/scripts/README.md`）
- 背景分析鏡頭切換（上傳就開始），短片預設自動對齊鏡頭
- 紀錄頁（翻譯和字幕存在瀏覽器 IndexedDB）
- 短片字卡和 Premiere 匯出（zip）

## 需要 Leon 自己做的事

1. **用真的 API key 跑測試模式**：影音轉字幕第 3 步開「測試模式」，選一兩段（建議各 2～3 分鐘），
   跑完下載結果檔交給 Claude 評分。網站本身沒有 key，品質改進要靠這一步驗證。
2. **GitHub 設定**（Claude 沒有權限改）：封存 ExactSub repo；視需要更新 subtitle repo 的名稱和描述。
3. **Premiere 匯入測試**：短片字卡匯出的 zip 和 cards.xml 實際匯入 Premiere 看位置和樣式。
4. **分軌收音**：如果要用 Rode 原始收音判斷說話者，從成品序列匯出 FCP7 XML（Premiere：檔案 → 匯出 → Final Cut Pro XML），
   原始 WAV 留在本機。之後才能做「把原始收音對回成品時間」。
5. **專有名詞名單**：公司名單已整理好（不在 repo），用網站的匯入功能匯入（格式見 `glossary-format.md`）。

## 沒做完的項目（之後可以接著做）

- **分軌收音對回成品**：`web/src/lib/premiereXml.ts` 已能解析 FCP7 XML；還沒做讀 WAV 片段和用音量判斷說話者。
  建議只用分軌判斷誰在講、和重聽有爭議的句子，不要全部分軌轉錄（成本高）。
- **改專有名詞後重跑**：目前只部分沿用上次結果；第三家重聽和 Opus 判斷會整段重跑，可以改成只重跑受影響的句子。
- **第三家重聽的邊界句**：句子在片段邊緣時，偶爾拿到空的候選。
- **`corrector.ts` 的 `parseCues`**：最後一句後面沒有空行時會漏掉那一句。
- **費用估算**：還沒算進 prompt caching 的折扣，估算會偏高。

## 開發規則（Leon 定的）

- PR 測試和建置通過就合併；測試沒過或會刪掉既有功能要先問。
- 正式站一批一批部署，不要一小時內連續換版（會讓開著的頁面失去校對成果）。功能先進 `next`，一批再合到 `main`。
- 客戶的字幕內容、受訪者名字、評估用 SRT、公司專有名詞名單、有真人的範例圖都不進 repo（repo 是公開的）。
- 網站不存任何 key；使用者用自己的 key，直接連 AI 服務。
