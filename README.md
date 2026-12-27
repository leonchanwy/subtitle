# Audit 網頁版

在瀏覽器裡做字幕的工具：影片轉字幕、在影片上預覽斷句、雙語翻譯、錯字修正、時間軸同步。

**網站：https://subtitle.leonc.jp**

接手開發（人或 AI）請先讀 [AGENTS.md](AGENTS.md)。

- **免安裝、免費：** 網站只是靜態檔案，放在 Cloudflare 免費方案。
- **不用 API key 也能把影片轉成字幕：** 你的電腦自己聽（第一次下載 149 MB 的聽寫模型），影片和聲音不會上傳。聽得懂華語、粵語、英語、日語、韓語；**馬來語還聽不懂**，人名和同音字也常會錯，要自己看一遍。
- **想更準、要翻譯或 AI 校對，再用你自己的 API key（選填，預設關）：** key 只存在你的瀏覽器，檔案直接送到你選的 AI 服務，不經過任何我們的伺服器。你只付自己 AI 服務的用量。

## 工具

| 工具 | 做什麼 |
|------|--------|
| 🎙️ 影音轉字幕 | 上傳影片 → 選長影片或短影片、選斷句風格 → 轉錄 → **在影片上預覽字幕**、逐句修改 → 下載 SRT |
| 🌐 雙語字幕翻譯 | 用 Claude（預設 Opus 5.5）或 OpenAI 把 SRT 翻成兩種語言，可下載原文＋譯文、雙譯文、單一語言，或 CCY 雙語格式 |
| 📝 錯字修正 | 用 Claude（預設 Sonnet 5.5）或 OpenAI 依自訂詞彙表修正人名、地名和錯字，每一處都可以再手動改 |
| ⏱️ 時間軸同步 | 把字幕起訖時間對齊到 Premiere／Final Cut XML 的剪接點 |
| 📏 雙語字幕大小 | 上下兩行不同字級，輸出 TTML |

### 影音轉字幕

一次一個畫面，五個步驟：

1. **上傳影片或音檔**：檔案先在你的電腦上轉成 16 kHz 音訊、在停頓處自動切段，只送到你選的轉錄服務。
2. **影片類型和斷句風格**：
   - 長影片：**CCY 長影片**（訪談、節目正片）或**一般長影片**（YouTube、課程）
   - 短影片：**短影片**（Reels、Shorts、TikTok）
3. **轉錄**：
   - 轉錄服務：推薦 ElevenLabs Scribe v3、Google Gemini Transcribe 1、Groq（Whisper large-v3）；另有 xAI Grok Voice Transcribe 2.0、Microsoft MAI-Transcribe-2.5、OpenAI whisper-1（2027/2/26 停用）
   - 斷句和校對：**依停頓**（免費、即時，不用 Claude key）或 **Claude Opus**（先依停頓斷好，再請 Claude Opus 5.5 校對：只回傳要改的句子——改字、合併、切開——由網頁套用，聽錯的字直接改、不確定的標出來）。選 Claude Opus 時可以再請一家轉錄當參考，兩家說法不同的地方更容易抓到。
   - 按下開始前會顯示這次大概要花多少錢（依影片長度和選的服務估算，價格查於 2026-12-20）
   - 專有名詞表：每個風格各一份（主持人和固定來賓、公司和品牌、馬來西亞專有名詞、其他），在「風格」步驟裡編輯，存在瀏覽器；開始前可以再填這一集的人名。會交給轉錄服務辨認，也交給 Claude 校對
   - 進階：轉錄模型、OpenCC 轉繁體、給 Claude 的額外指令
4. **在影片上校對**：影片上直接顯示字幕。點一句就能改字，像文字編輯器一樣：Enter 從游標處切成下一句，在句首按刪除併到上一句，句尾按 Enter 到下一句並播出來，Tab 播這一句，Esc 回到播放鍵。可以用 Premiere 的快捷鍵（上傳 .kys，沒上傳就用 Premiere 預設鍵）播放、跳上下一句、切開、合併、設起訖點、復原。Claude 改過的句子可以還原，要確認的句子可以只看它們、一句一句處理。字幕大小、位置、樣式和短影片遮擋區收在「字幕樣式」。瀏覽器播不了影片畫面時（例如 HEVC 或 ProRes 的 .mov），會說明原因並改播聲音。「對齊鏡頭」會在每個斷點前後（預設 3 秒）逐格比對畫面找鏡頭切換，把斷點貼到切換的那一格（預設最多移動 0.5 秒，可以調整；不會讓字幕重疊或太短，可以復原）。影片不會上傳。
5. **下載**：SRT、純文字，或接著到「錯字修正」「雙語字幕翻譯」（字幕會自動帶過去）。

### CCY 長影片的字幕規則

從 CCY 定稿字幕（27 分鐘、1,233 句）歸納：

- 一行字，每句大多 4–11 字，最多 13 字
- 每句通常 1–2 秒，最長 3.5 秒
- 逗號換成空格，不加句號和驚嘆號；問句句尾用全形「？」
- 英文詞（人名、LRT、OK）和中文之間空一格；金額寫 RM18
- 停頓不到 0.6 秒，字幕一句接一句；停比較久才留空檔

CCY 的流程是**先修好中文 → 再翻馬來文 → 合併成雙語**：轉好字幕後在預覽裡修中文，接著到「雙語字幕翻譯」，會自動選馬來文；下載「CCY 雙語」就是上中文、下馬來文、兩行都包深藍色（`#32347CFF`）的 SRT。套用「CCY 長影片標準」時，已經修好的中文行照原樣保留，模型只寫馬來文（講馬來文或英文的句子才補中文意思）；馬來文照設定的人稱語體（預設正式：saya／awak／kamu semua）、每句停留時間的字元上限和中馬對照表，太長的再縮短一次，還是太長、沒照對照表或可能是轉錄錯的句子會列在交片前檢查的「翻譯要確認」。

## 本機開發

```bash
cd web
npm install
npm run dev      # http://localhost:5173
npm test         # 單元測試、和原本 Python 版的比對、介面測試
npm run check    # 型別、測試、打包一次跑完（不下載辨識模型）
npm run build    # 輸出到 web/dist
```

程式結構：

| 位置 | 內容 |
|------|------|
| `web/src/pages/` | 每個工具一頁；`Transcribe.tsx` 是影音轉字幕，`SubtitlePreview.tsx` 是影片預覽 |
| `web/src/lib/transcribe.ts` | 六家轉錄服務的請求和回應格式 |
| `web/src/lib/presets.ts` | 斷句風格（CCY 長影片、一般長影片、短影片）和依停頓斷句 |
| `web/src/lib/review.ts` | Claude Opus 斷句加校對 |
| `web/src/lib/exactsub.ts` | 逐字對齊、詞彙表 |
| `web/src/lib/shortcuts.ts` | Premiere 快捷鍵（.kys） |
| `web/src/lib/cost.ts` | 成本估算和各家價格 |
| `web/src/lib/translator.ts` | 雙語翻譯 |
| `web/src/lib/zhms.ts` | CCY 長影片標準的中文 → 馬來文：分組、提示詞、標點大小寫整理、對照表、縮短請求 |
| `web/src/test/` | 測試 |

## 部署（Cloudflare，免費）

網站用 Cloudflare Workers 的靜態資源功能，沒有伺服器程式，不會產生運算費用。

Cloudflare 後台已經連到這個 repo（Workers Builds）：

- Root directory：`web`
- Build command：`npm run build`
- Deploy command：`npx wrangler deploy`
- 正式分支：`main`（push 到 main 就會更新網站；其他分支和 PR 會建預覽版）
- 自訂網域：`subtitle.leonc.jp`

也可以用指令部署：

```bash
cd web
npx wrangler login
npm run deploy
```

設定在 `web/wrangler.jsonc`；安全標頭（只允許連到用得到的 AI 服務）在 `web/public/_headers`。

## 舊網址

| 網址 | 現在 |
|------|------|
| subtitle.streamlit.app | 搬家提示，指向 subtitle.leonc.jp（這個 repo 根目錄的 `app.py`） |
| subtitlex.streamlit.app | Streamlit 備用版（[leonchanwy/SubtitleX](https://github.com/leonchanwy/SubtitleX)），之後會關閉 |
| exactsub.streamlit.app | 搬家提示；ExactSub 已經併進「影音轉字幕」的 Claude Opus 斷句 |

原本的 Python／Streamlit 程式都留在 git 歷史裡。

## 授權

MIT
