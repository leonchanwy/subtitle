# AT字幕神器 · AI 字幕工具

在瀏覽器裡執行的 AI 字幕工具箱：影音轉字幕、雙語字幕翻譯、時間軸同步、雙語字幕大小、錯字修正。

- **網站：** https://subtitle.leonc.jp
- **API key 只留在你的瀏覽器**，直接送到你選的 AI 服務，不經過任何我們的伺服器。網站本身只是靜態檔案，放在 Cloudflare 免費方案。

## 功能

| 工具 | 說明 | 狀態 |
|------|------|------|
| 🎙️ 影音轉字幕 | 影片或音檔在瀏覽器裡轉成 16kHz 音訊、自動切段，送到你選的服務：Groq（Whisper large-v3）、ElevenLabs Scribe v3、Google Gemini Transcribe 1、xAI Grok Voice Transcribe 2.0、Microsoft MAI-Transcribe-2.5，或 OpenAI whisper-1（2027/2/26 停用） | ✅ |
| 🌐 雙語字幕翻譯 | 用 OpenAI 或 Claude 把 SRT 同時翻成兩種語言；連續上下文或並行、自動重試、5 種下載格式 | ✅ |
| ⏱️ 時間軸同步 | 把字幕起訖時間對齊到 Premiere／Final Cut XML 的剪接點 | ✅ |
| 📏 雙語字幕大小 | 上下兩行不同字級，轉成 TTML（XML） | ✅ |
| 🎯 ExactSub 精準字幕 | ElevenLabs Scribe 逐字時間 + OpenAI 語意斷句再對齊；YouTube／TikTok 風格、詞彙表、校正、翻譯或 OpenCC 轉繁體、只重新斷句 | 🧪 實驗功能 |
| 📝 錯字修正 | 依自訂詞彙表修正地名、人名與錯字 | ✅ |

翻譯、ExactSub、時間軸同步、字幕大小、錯字修正的輸出，都用自動測試和原本 Python 版逐字比對過（`web/src/test/`）。

## 本機開發

```bash
cd web
npm install
npm run dev      # http://localhost:5173
npm test         # 單元測試、和 Python 版的比對、介面測試
npm run build    # 輸出到 web/dist
```

## 部署到 Cloudflare（免費）

網站是純靜態檔案，用 Cloudflare Workers 的靜態資源功能，免費方案就夠用，沒有伺服器程式、不會產生運算費用。

**用 Cloudflare 後台連 GitHub（推薦，之後 push 到 main 會自動更新）：**

1. Cloudflare 後台 → Workers & Pages → Create → Import a repository，連接 `leonchanwy/subtitle`。
2. 設定：
   - Project name：`subtitle`
   - Root directory：`web`
   - Build command：`npm run build`
   - Deploy command：`npx wrangler deploy`
3. 部署完成後，到這個 Worker 的 Settings → Domains & Routes → Add → Custom domain，填 `subtitle.leonc.jp`。Cloudflare 會自動建立 DNS 紀錄和憑證。
   - 如果 subtitle.leonc.jp 之前加過轉址（AAAA 100:: 和 Redirect Rule），要先刪掉那筆 DNS 紀錄和那條 Redirect Rule。

**或用指令部署：**

```bash
cd web
npx wrangler login
npm run deploy
```

設定在 `web/wrangler.jsonc`，安全標頭（只允許連到用得到的 AI 服務）在 `web/public/_headers`。

## 舊網址

| 網址 | 狀態 |
|------|------|
| subtitle.streamlit.app | 這個 repo 根目錄的 `app.py` 只剩搬家提示，指向新網站和備用版 |
| subtitlex.streamlit.app | Streamlit 備用版（[leonchanwy/SubtitleX](https://github.com/leonchanwy/SubtitleX)），保留所有舊工具，頁面上提示即將關閉 |
| exactsub.streamlit.app | 提示即將關閉，指向新網站和備用版的 ExactSub 頁 |

原本的 Python／Streamlit 程式都保留在這個 repo 的 git 歷史裡。

## 授權

MIT
