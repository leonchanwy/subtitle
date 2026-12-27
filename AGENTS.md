# Audit 網頁版：AI 和接手的人從這裡開始

瀏覽器裡的字幕工具（https://subtitle.leonc.jp）。React＋Vite＋TypeScript，全部在 `web/`，沒有後端。Claude、Gemini、Codex 共用這一份。用繁體中文回覆，先講結論，分清楚「實測過的」和「推測的」。

## 先找到要改的檔，不要從頭掃

1. 查 [web/docs/MODULES.md](web/docs/MODULES.md)：功能 → 程式 → 測試 → 為什麼這樣做。
2. 大部分的檔第一行註解就寫它做什麼，先看第一行再決定要不要打開：`head -qn1 web/src/lib/*.ts`。
3. 只有需要目前狀態、沒做完的事，才讀 [web/docs/HANDOFF.md](web/docs/HANDOFF.md)。`web/docs/notes/` 是各功能的決定和實驗，改到那一塊才讀那一份。

## 測試

```bash
cd web && npm ci
npx vitest run src/test/watch.test.ts   # 平常只跑改到的
npm run check                           # 開 PR 前：型別、全部測試、建置
```

不要用 `tsc -b`。只有失敗時才看完整輸出；修的時候只重跑失敗的。

## 紅線

- **合併到 `main` 就會上線**（Cloudflare，1 到 3 分鐘）。合併前先問 Leon。不要一小時內連續換版。
- **這個 repo 是公開的，已經有人 fork，放上去收不回來**。客戶字幕、受訪者名字、評估用 SRT、公司名詞名單、有真人的圖、任何 key 都不進 repo，也不要從公司其他 repo 搬內容過來。
- 不刪 `web/docs/reference/finals/`、`web/docs/reference/ccy-glossary.json`、`vercel.json`、`app.py`。
- 網站不存 key，也不經過我們的伺服器。沒打開「用自己的 AI key」就什麼都不送出去，這條規則只寫在 `web/src/lib/keys.ts`。
- 測試一律用假的服務，不花錢。要用真的 key 跑先問 Leon。

## 改程式時

- 字幕核心（`src/lib/pipeline/`、`src/cli/` 等）不能碰畫面或 React，之後要搬進 Premiere 面板；`core-boundary.test.ts` 會擋。邏輯放 `src/lib/`，`src/pages/` 只放畫面。
- 新檔最多 500 行，舊的大檔只准變小；`file-size-ratchet.test.ts` 會擋。新檔第一行寫它做什麼。
- 和 Premiere 面板講好的格式（`premiere-contract.test.tsx`）兩個 repo 各有一份，要一起改。同事手上的面板可能是舊版，合併前要用那一版跑過整條流程。

## 交接

一件工作一個分支、一張 PR。PR 寫：目標、改了什麼、測試指令和結果、沒驗證的、下一步。現況變了就覆寫 HANDOFF.md；新的決定寫進 `web/docs/notes/` 對應的那一份；檔案搬家就改 MODULES.md（測試會檢查連結）。
