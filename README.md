# AT字幕神器 · AI Subtitle Toolkit

一站式 AI 字幕工具箱（Streamlit）：轉字幕、斷句、翻譯、校正、時間軸同步，一個網頁全部搞定。

> 本 repo 已整合 **ExactSub** 與 **SubtitleX**，之後只在這裡更新。

## 功能

| 頁面 | 說明 |
|------|------|
| 🎯 **ExactSub 精準字幕**（推薦） | ElevenLabs Scribe 字元級時間戳 + OpenAI 語意斷句，產出時間精準、斷句自然的 SRT。支援 YouTube／TikTok 字幕風格、多語言、講者辨識、關鍵字規則、錯字修正、翻譯、簡轉繁、即時費用估算 |
| 🚀 AI 字幕生成 (Whisper) | 上傳影音或貼 Google Drive 連結，用 OpenAI Whisper 轉字幕，可翻成英文 |
| 🌐 雙語翻譯 | 用 OpenAI 或 Claude 把 SRT 翻成雙語字幕 |
| ⏱️ 時間軸同步 | 修正與畫面對不上的字幕時間 |
| 📝 錯字修正 | 用 LLM 加自訂詞表（`correction_terms.json`）修正錯字 |
| 📏 字幕大小調整 | 調整雙語字幕上下兩行的字級 |
| 🎙️ Whisper 測試工具 | 直接測試 Whisper API 參數 |

## 開啟方法

### 網頁

https://subtitle.streamlit.app/

### 本機

```bash
git clone https://github.com/leonchanwy/subtitle.git
cd subtitle
pip install -r requirements.txt
streamlit run app.py
```

需要 Python 3.9+ 與 ffmpeg。

### Docker

```bash
docker build -t subtitle .
docker run -p 8080:8080 subtitle
```

## API 金鑰

金鑰都是在網頁左側欄自行輸入，不會存進程式碼：

- **OpenAI**：Whisper、斷句、翻譯、校正
- **ElevenLabs**：ExactSub 轉錄
- **Claude**（選用）：雙語翻譯

## ExactSub 運作方式

```
音訊 → ElevenLabs Scribe（字元級時間戳）
     → OpenAI LLM（語意斷句）
     → 對齊引擎（把每行字幕對回精準時間）
     → 後處理（校正／翻譯／簡轉繁／清理標點）
     → SRT
```

關鍵字規則格式：

```
# 取代（一行一條）
王小明=>小明
# 保留詞（沒有箭頭，原樣保留，也會送給 ElevenLabs 提高辨識率）
Hokage
```

## 舊版

最早的單檔版本與相關小腳本（SRT 轉 XML、剪接點對齊等）放在 `legacy/`。

## 授權

MIT
