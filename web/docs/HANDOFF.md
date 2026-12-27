# 交接文件（2026-12-27 更新）

只放現在的狀態、沒做完的、要 Leon 做的事，永遠覆寫，不要往下堆（上限 10 KB，測試會擋）。開工規則在根目錄的 [AGENTS.md](../../AGENTS.md)，要改哪個檔查 [MODULES.md](MODULES.md)。

## 為什麼做成這樣（要改那一塊之前才讀）

| 要改 | 讀 |
| --- | --- |
| 首頁、準備、看一遍、下載的畫面 | [notes/ui.md](notes/ui.md) |
| 從 Premiere 拿字幕、改好放回去（還有沒做完的小改） | [notes/premiere-return.md](notes/premiere-return.md) |
| 準確度、斷句、簡轉繁、價錢 | [notes/accuracy-cost.md](notes/accuracy-cost.md) |
| 短片、挑短片、片頭預告 | [notes/shorts.md](notes/shorts.md) |
| 現場筆記、對 1A、笑聲 | [notes/live.md](notes/live.md) |
| 從定稿學、定稿資料庫、名字、可疑的句子 | [notes/learn-finals.md](notes/learn-finals.md) |
| 沒有 key、這台電腦自己聽 | [notes/local-ear.md](notes/local-ear.md) |
| 產線裡的位置、POC 要驗證什麼 | [notes/direction.md](notes/direction.md) |

新的決定寫進對應的那一份，不要寫回這裡。

## 現在的狀態

- 網站：https://subtitle.leonc.jp（Cloudflare Workers，main 合併後自動部署）
- 最後一次上線：看 `main` 最新一筆提交（合併後約 1 到 3 分鐘換版）。
- **剛換版的一分鐘內不要測正式站**：各地的機器新舊還沒同步，會把還沒收到的 JS、CSS 回成首頁的 HTML，看起來像壞掉。等一分鐘再測就正常（2026-12-23 遇過，之後 21 個檔都對）。
- Vercel 是沒在用的舊連結，以前每個 PR 的檢查都因為它失敗。根目錄的 `vercel.json` 把它的自動部署關掉了；在 Vercel 後台中斷連結之後就可以刪。
- 網站名稱：2026-12-21 Leon 決定從「字幕台」改成「Audit 網頁版」，左上角的圖示字也從「字」改成「A」。
  - Premiere 字卡包（cards.json）裡的 `generator` 還是寫「字幕台」：Premiere 面板可能靠它認檔，要改得兩邊一起改。
- 字卡是 Beta（2026-12-21 Leon 說的）：短影片的「字卡」步驟、加字卡標題、交片的「匯出給 Premiere」都標了 Beta。
- 雙語字幕翻譯下載時自己選「第一行」「第二行」放什麼（`RowPicker`），第二行可以不要。
- 2026-12-21 寫在 `next` 的「一次寫定稿」（`pipeline/compose.ts`）和新的校對頁已經在 `main`；遠端沒有 `next` 分支（2026-12-27 核對）。[notes/accuracy-cost.md](notes/accuracy-cost.md) 裡「還沒上線」那個標題是當時寫的。
- 測試：`cd web && npm ci && npx tsc --noEmit && npx vitest run && npx vite build`，全部要過。
  不要用 `tsc -b`。
- 舊版 Streamlit（`app.py`）還在，但網站已經沒有連結過去（2026-12-22）。
- **選填的外部模型鏡像與 CSP 設定**：
  - 建置期可設 `MODEL_BASE_URL=https://models.example.com`（由 `web/scripts/fetch-model.mjs` 讀取，只接受不含帳密、查詢字串或 `#` 的 `https://` 網址；抓取或校驗失敗會自動退回 GitHub Releases）。
  - 瀏覽器執行期可於建置時設 `VITE_MODEL_BASE_URL=https://models.example.com`（由 `web/src/lib/sense/store.ts` 讀取，同樣只接受乾淨的 `https://` 網址；失敗自動退回同源 `/listen/<version>/`，且快取鍵固定正規化為本地路徑以支援跨來源續傳）。
  - `web/public/_headers` 的 `Content-Security-Policy` `connect-src` 預設未放行外部鏡像網域。若真的啟用例如 `https://models.example.com`，需同步把該 origin 加進 `connect-src`（否則瀏覽器會擋下跨來源請求並自動退回同源 `/listen/<version>/`）。

## 需要 Leon 自己做的事

1. **上線前在網站上用真的 key 跑一小段**：實驗都用命令列版。網站的新流程用假的服務在瀏覽器走過一遍，還沒用真的 key 試過。
   影音轉字幕第 3 步開「測試模式」，選 1～2 分鐘就夠。
   另外 Gemini 的 key 如果是免費額度，Google 可能用送出去的內容改進產品；客戶的聲音建議改用付費額度。
2. **GitHub 設定**（Claude 沒有權限改）：封存 ExactSub repo；視需要更新 subtitle repo 的名稱和描述。
3. **Premiere 匯入測試**：短片字卡匯出的 zip 和 cards.xml 實際匯入 Premiere 看位置和樣式。
4. **分軌收音**：如果要用 Rode 原始收音判斷說話者，從成品序列匯出 FCP7 XML（Premiere：檔案 → 匯出 → Final Cut Pro XML），
   原始 WAV 留在本機。之後才能做「把原始收音對回成品時間」。
5. **專有名詞名單**：公司名單已整理好（不在 repo），用網站的匯入功能匯入（格式見 `glossary-format.md`）。

## 沒做完的項目（之後可以接著做）

### 其他

- **分軌收音對回成品**：`web/src/lib/premiereXml.ts` 已能解析 FCP7 XML；還沒做讀 WAV 片段和用音量判斷說話者。
  建議只用分軌判斷誰在講、和重聽有爭議的句子，不要全部分軌轉錄（成本高）。
- **改專有名詞後重跑**：目前只部分沿用上次結果；第三家重聽和 Opus 判斷會整段重跑，可以改成只重跑受影響的句子。
- **第三家重聽的邊界句**：句子在片段邊緣時，偶爾拿到空的候選。
- **費用估算**：還沒算進 prompt caching 的折扣，估算會偏高。雙語翻譯的估算是照句數推的，沒有實測。
- **測過的範圍**：兩集（27 和 33 分鐘，第三輪跑完整集），都是同一個節目。其他節目的效果還不知道；斷句習慣和用字也是從這兩集數出來的。
- **馬來文行**：便宜、能用就好，先不再調（見 [notes/accuracy-cost.md](notes/accuracy-cost.md) Leon 的說明）。等有懂馬來文的人再談品質。
- **定稿改寫的部分**：剩下的差異裡，不少是定稿換了說法或濃縮（意思一樣、字不同；比例沒有量過），這部分再聽幾次也不會變準。

## 開發規則（Leon 定的）

- **合併前先問 Leon**（2026-12-26 定的，蓋過下面「直接合併」的舊規則）：合併到 `main` 就上線。
- PR 測試和建置通過就合併；測試沒過或會刪掉既有功能要先問。
- 正式站一批一批部署，不要一小時內連續換版（會讓開著的頁面失去校對成果）。功能先進 `next`，一批再合到 `main`。
  - **POC 期間先不用等**（Leon 2026-12-22）：還沒有人在用網頁版，檢查通過就直接合併到 `main`，不用問、不用等一小時。有人開始用之後恢復上面的規則。
- 客戶的字幕內容、受訪者名字、評估用 SRT、公司專有名詞名單、有真人的範例圖都不進 repo（repo 是公開的）。
  - 2026-12-22 Leon 說「所有資料可以放去 repo，方便之後調用」。repo 目前是公開的、已經有人 fork，放上去收不回來，所以先只放**已經上架**的 9 集定稿（`docs/reference/finals/`）和名詞表（`docs/reference/ccy-glossary.json`）。沒播的片段、還沒上架的集數、客戶短片要等 repo 改成不公開再放。
  - 例外：`docs/reference/ccy-social-rules.srt`（CCY 社交規則那一集的人工定稿，即「第一集」），Leon 2026-12-22 同意放進來當參考。其他集照舊不放，聲音檔也不放。
- 網站不存任何 key。預設在使用者的電腦上做；自己打開「用自己的 AI key」才直接連 AI 服務。
