# 三家轉錄：分工和官方文件查證

Audit 網頁版預設這樣分工（使用者可以在第 3 步改）：

| 角色 | 服務 | 做什麼 |
|---|---|---|
| 主稿 | ElevenLabs Scribe v3（`scribe_v3`） | 文字、逐字時間碼、說話者、笑聲等聲音事件 |
| 對照 | Google Gemini Transcribe 1（`gemini-transcribe-1`） | 另一家獨立聽一次，按時間比對哪裡不同 |
| 第三家（可選） | OpenAI GPT Transcribe（`gpt-transcribe`） | 也獨立聽一整次，多一票交叉比對 |
| 重聽（可選） | OpenAI GPT-6.3 Astra（`gpt-6.3-astra`），沒有 OpenAI key 時用 Gemini 3.8 Flash | 只聽有疑問的句子；看得到各家寫法、前後文和人名，聽著聲音比對 |
| 定案 | Claude Opus | 只看有疑問的句子，決定每句寫法並直接套用，標出信心高／中／低 |

缺 key 時自動退回能用的組合，畫面上說明一行：

- 沒有 OpenAI key：兩家加 Claude Opus。
- 沒有第二家的 key：換一家有 key 的當對照（照 `SECOND_ORDER`）；都沒有就只用主稿。
- 沒有 Claude key：先用依停頓斷句。

拍攝只有混音、沒有分軌，所以說話者一律靠轉錄服務分辨（ElevenLabs `diarize`、Gemini `diarization_mode`），不用多聲道模式。

下面是 2026-12-20 查官方文件的結果。網站和這份文件都不寫沒查證的錯誤率數字。

## ElevenLabs Scribe v3（主稿）

- **模型名稱**：`scribe_v3`（API 參考的參數說明裡有寫；`secondary_language_codes`、`numbers_format` 只有 `scribe_v3` 支援）。
- **逐字時間碼**：`timestamps_granularity` = `word` 或 `character`。每個字有 `start`、`end`（秒）。
- **說話者**：`diarize=true`；`num_speakers` 最多 **32**，不填就用模型上限；`diarization_threshold` 只能在 `diarize=true` 且沒填 `num_speakers` 時用。回應每個字帶 `speaker_id`。官方沒寫說話者分辨另外收費，也沒寫長度限制。（`detect_speaker_roles` 會加收 10%，我們不用。）
- **聲音事件**：`tag_audio_events=true` 會標出 (laughter)、(footsteps) 這類事件，回應裡 `type` 是 `audio_event`（另外兩種是 `word`、`spacing`）。
- **提示**：只有名詞清單 `keyterms`，沒有自由文字背景。最多 1,000 個，每個最多 50 個字元、5 個字，不能有 `< > { } [ ] \`；超過 100 個時每次請求最少算 20 秒。
- **單檔上限**：5GB；能力說明頁寫標準模式最長 15 小時。超過 8 分鐘的檔案官方會在伺服器端切成 8 分鐘的小段、最多同時三段處理。
- **混講**：`language_code` 主要語言，加 `secondary_language_codes`（只有 `scribe_v3`）。
- **價格**：批次 Scribe v3／v2 每小時 US$0.20；keyterms 每小時另加 US$0.05。
  - 注意：API 參考寫 keyterms「加收 20%」，價格頁寫「每小時 US$0.05」（等於 25%）。費用估算照價格頁。
- **停用公告**：沒有看到。

我們的設定：`diarize=true`（可在進階關掉）、`tag_audio_events=true`、`timestamps_granularity=word`、混講時 `language_code=zh` 加 `secondary_language_codes=ms`、keyterms 送前 100 個（人名在前）。每段最長兩小時（`chunkSec` 7200，16kHz 單聲道 WAV 一小時約 115MB），一般一集整段送出，說話者編號整集一致。

來源：

- API 參考（speech-to-text convert）：https://elevenlabs.io/docs/api-reference/speech-to-text/convert.md
- 能力說明：https://elevenlabs.io/docs/capabilities/speech-to-text.md
- 價格：https://elevenlabs.io/pricing/api

## Google Gemini Transcribe 1（對照）

- **模型名稱**：`gemini-transcribe-1`（批次）、`gemini-transcribe-live-1`（即時）。2026-12-10 發表，接在 `gemini-3.5-transcribe` 之後，定價頁把 3.5 列為上一代、建議升級到 Transcribe 1。
- **端點**：`POST https://generativelanguage.googleapis.com/v1beta/interactions`，設定放在 `generation_config.transcription_config`。
- **逐字時間碼**：`mode: { type: "verbatim", timestamp_granularities: ["word"] }`；回應的 `word_info` 有 `text`、`speaker`、`start_offset`、`end_offset`（例如 `"0.100s"`）。
- **說話者**：`mode.diarization_mode = "speaker"`，標籤像 `spk_1`。官方部落格寫 Transcribe 1「15 分鐘以內的錄音最多分辨 8 位」；3 位以上官方（3.5 的文件）標為實驗性。
- **聲音事件**：轉錄文件沒有提到能標笑聲等事件，所以我們不期待 Gemini 給事件；萬一文字裡出現 (laughter) 這類標記，解析時一樣移到 events。
- **提示**：只有名詞清單 `custom_vocabulary`（最多 1,000 個，100 個以內效果最好），**不能和逐字時間碼、說話者分辨一起用**，會被拒絕。字幕一定要逐字時間碼，所以不送名詞；Claude 定案時照名詞表改。沒有自由文字背景。
- **長度**：部落格寫最長 8 小時。我能讀到的 Gemini API 轉錄頁還是 3.5 版本，寫「一般請求最長 1 小時；開逐字時間碼或說話者分辨時 30 分鐘」。Transcribe 1 開這兩個功能時的長度上限，我沒在 API 文件找到明確數字，以部落格的「說話者 15 分鐘以內」為準。
- **單檔上限**：聲音直接放在請求裡（base64）時，一次請求最大 20MB（音訊理解文件）；更長的要用 Files API。
- **價格**：輸入音訊每百萬 token US$1.25（約每分鐘 US$0.0019），輸出文字每百萬 token US$7.50（約每分鐘 US$0.0013），官方估算合計約每分鐘 US$0.0032、每小時 US$0.19（照每秒 25 個音訊 token、每分鐘輸出 175 個 token 估）。有免費額度，但**免費額度的資料會被 Google 拿去改進產品**，付費方案不會。
- **停用公告**：沒有看到。
- **網址**：`ai.google.dev/gemini-api/docs/...` 現在會轉到 `aistudio.google.com/docs/...`。

我們的設定：verbatim、逐字時間碼、說話者分辨（可在進階關掉）、混講時 `language_codes` 列華語和馬來文。每段 7 分鐘（`chunkSec` 420）：16kHz WAV 七分鐘約 13.4MB，base64 後約 17.9MB，在 20MB 內，也在說話者分辨的 15 分鐘內。切成好幾段時，每段的說話者編號各自獨立，結果裡會加段號（例如 `2/spk_1`），不會把不同段的 spk_1 當成同一人。

來源：

- 雲端文件（模型名稱、8 小時、功能）：https://docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1
- 官方部落格（發表日、8 位說話者／15 分鐘、1,000 個名詞）：https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-transcribe-1/
- 轉錄說明（參數、名詞不能和時間碼一起用；目前讀到的是 3.5 版本）：https://ai.google.dev/gemini-api/docs/transcribe
- 音訊理解（20MB 請求上限）：https://ai.google.dev/gemini-api/docs/audio
- 價格：https://aistudio.google.com/docs/pricing

## OpenAI GPT Transcribe（第三家）

- **模型名稱**：`gpt-transcribe`，端點 `POST https://api.openai.com/v1/audio/transcriptions`。
- **逐字時間碼**：**沒有**。官方說明只有 `whisper-1` 支援 `timestamp_granularities[]`（要配 `verbose_json`）；GPT Transcribe 回 `text` 和 `languages`。
- **說話者**：**沒有**。有說話者的是另一個模型 `gpt-4o-transcribe-diarize`，已公告停用。
- **聲音事件**：文件沒有提到。
- **提示**：可以收自由文字背景 `prompt`（官方沒寫長度上限，只說太長會整個請求被拒），加上關鍵詞 `keywords[]`（每個一行，不能有 `<`、`>`、換行，官方沒寫數量上限），和可能的語言 `languages[]`（ISO-639-1，不要和單一的 `language` 一起送）。官方提醒：關鍵詞只是提示，要檢查有沒有讓模型寫出沒人講過的字。
- **單檔上限**：25MB；沒寫長度上限。
- **價格**：每分鐘 US$0.0045（模型頁）。
- **停用公告**：`whisper-1`、`gpt-4o-transcribe`、`gpt-4o-mini-transcribe`、`gpt-4o-transcribe-diarize` 都公告 **2027-02-26** 停用。`gpt-transcribe` 沒有停用公告。

我們的用法：沒有時間碼，不能做主稿。預設整段都聽：照主稿的句子切成最長 25 秒的片段（`coverWindows`），回來的字再照文字對齊分給每一句；命令列加 `--third-diverge` 才只聽分歧片段（每段 5–12 秒，`buildClips`）。`prompt` 只放節目背景、這集主題、這段主題、來賓名和腳本摘要（不放整份腳本，也不放前兩家寫的字，免得照抄），保守抓 600 字以內；`keywords[]` 只放人名和名詞，最多 50 個；`languages[]` 預設 `zh`、`ms`、`en`。同時送 2 段，失敗重試一次，key 錯誤時剩下的段不再送，一段失敗不影響其他段。

來源：

- 語音轉文字說明：https://developers.openai.com/api/docs/guides/speech-to-text
- 建立轉錄的 API 參考：https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create.md
- 模型頁（價格）：https://developers.openai.com/api/docs/models/gpt-transcribe

## 和之前說法不同的地方

| 說法 | 官方文件 |
|---|---|
| Scribe 最多 32 位說話者 | 一致（`num_speakers` 最大 32）。 |
| Gemini 最多 8 人、每段 15 分鐘內 | 一致（Transcribe 1 部落格）。舊的 3.5 文件寫開說話者或時間碼時是 30 分鐘，Transcribe 1 的 API 文件我沒讀到新數字。 |
| GPT Transcribe 沒有逐字時間碼、沒有說話者 | 一致。 |
| GPT Transcribe 可以收自由文字背景加關鍵詞 | 一致（`prompt`、`keywords[]`、`languages[]`），但官方沒寫長度和數量上限。 |
| ElevenLabs keyterms 加收 20% | API 參考寫 20%，價格頁寫每小時 US$0.05（25%）。 |
| whisper-1 明年二月停用 | 一致：2027-02-26。 |

## 程式在哪裡

- 各家請求和解析、說話者、聲音事件：`web/src/lib/transcribe.ts`
- 第三家：`web/src/lib/thirdListen.ts`（`transcribeClips`、`buildClips`、`thirdListenCost`），切段在 `web/src/lib/pipeline/diverge.ts`（`coverWindows`）
- 重聽：`web/src/lib/pipeline/listen.ts`（`audioListener`、`listenerFor`），請求在 `web/src/lib/relisten.ts`
- 對照和第三家的字分給每一句：`web/src/lib/pipeline/textAlign.ts`（照文字對齊，不是只看時間）
- 只跑幾段：`web/src/lib/ranges.ts`（`parseRanges`、`cutRanges`、`rangeChunks`）
- 費用：`web/src/lib/cost.ts`（`estimate` 的 `third`、`THIRD_SHARE`）
- 測試：`web/src/test/providers.test.ts`
