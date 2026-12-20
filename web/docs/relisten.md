# 針對性重聽（relisten）

只把有疑問的字幕句子那一小段聲音（前後各多留幾秒上下文）切出來，送給能直接聽音訊的模型重新逐字聽寫，回傳每句的新建議。結果不直接改字幕，而是標成「要確認」，交給 Opus 或使用者定案。

程式在 `web/src/lib/relisten.ts`，測試在 `web/src/test/relisten.test.ts`。

2026-12-21 起接進新流程（`web/src/lib/pipeline/listen.ts`）：各家不一致、或有人名數字的句子合成一段一段，請模型看著各家寫法再聽一次，結果當候選 D 交給 Opus 定案，不直接改字幕。預設用 OpenAI GPT-6.3 Astra（Responses API 的 `input_audio`，請求帶 `store: false`），沒有 OpenAI key 時用 Gemini 3.8 Flash。下面是 2026-12-20 先做 Gemini 版時的研究，仍然適用。

OpenAI 的官方文件：聲音輸入 https://developers.openai.com/api/docs/guides/audio-understanding ，價格 https://developers.openai.com/api/docs/pricing 。

## 研究結論（2026-12-20 查官方文件）

### Claude 能不能直接聽音訊？不能

Claude Messages API 使用者訊息可以放的內容只有文字、圖片（jpeg／png／gif／webp）、文件（PDF、純文字）、搜尋結果和工具相關的區塊，沒有音訊。

- 建立 Message 的 API 說明：https://platform.claude.com/docs/en/api/messages/create.md
- Messages API 參考：https://platform.claude.com/docs/en/api/messages

所以重聽改用 Gemini。

### Gemini 怎麼送音訊

- 端點和現在的文字呼叫一樣：`POST https://generativelanguage.googleapis.com/v1beta/models/{模型}:generateContent`，用 `x-goog-api-key` 帶 key。
- 聲音直接放在 `contents[].parts[]` 的 `inlineData: { mimeType, data }`，`data` 是 base64。我們送 `audio/wav`（16kHz 單聲道 16-bit，由 `audio.ts` 的 `encodeWav` 產生）。
- 支援的格式：WAV、MP3、AIFF、AAC、OGG、FLAC、MPEG、M4A、L16、Opus、ALAW、MULAW、WebM。
- 一次請求（提示、系統指示和所有內嵌檔案加起來）最大 20 MB，超過要改用 Files API。16kHz 的 WAV 一秒約 32 KB，base64 後約 43 KB，所以一段幾十秒的聲音遠低於上限；程式另外有檢查。
- 每秒聲音算 32 個 token（一分鐘 1,920 個）。聲音會被降到 16 Kbps，多聲道合成單聲道。
- 可以用「分:秒」指出聲音裡的某個位置，所以題目裡每句都附上它在這段聲音裡的大約時間。

來源：

- 音訊理解：https://ai.google.dev/gemini-api/docs/audio
- generateContent 的音訊理解：https://ai.google.dev/gemini-api/docs/generate-content/audio
- generateContent 的結構化輸出（`generationConfig.responseFormat.text` 底下放 `mimeType: "APPLICATION_JSON"` 和 JSON Schema）：https://ai.google.dev/gemini-api/docs/generate-content/structured-output
- generateContent 的思考設定（`generationConfig.thinkingConfig.thinkingLevel`，3.8 Flash 可以設 low、medium、high，預設 medium）：https://ai.google.dev/gemini-api/docs/generate-content/thinking

### 選的模型和價格

用 `gemini-3.8-flash`（就是 `llm.ts` 的 `DEFAULT_GEMINI_MODEL`）。官方模型頁寫明它的輸入可以是文字、圖片、影片、音訊和 PDF，支援結構化輸出：https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash

價格（付費方案、每百萬 token，官方定價頁 https://ai.google.dev/gemini-api/docs/pricing ）：

| | 到 2026-12-31 | 2027-01-01 起 |
|---|---|---|
| 輸入（文字、圖片、影片、音訊同價） | US$0.75 | US$1.50 |
| 輸出（含思考） | US$3.75 | US$7.50 |

其他 Gemini 模型（例如 3.5 Flash-Lite）的音訊價格我沒有在官方頁確認，`relistenCost` 對它們回傳 `null`，畫面要寫「價格未公布」。思考程度預設用 low：聽寫不需要長時間推理，思考 token 算輸出價，設低一點比較省。

## 挑句規則（`pickRelisten`）

每句符合下面的條件就加分，分數高的先挑：

| 條件 | 分數 | 說明 |
|---|---|---|
| Opus 沒把握（`review.status = unsure`） | 5 | |
| 兩家差很多 | 3 ＋差異比例 | 去掉空白和標點後的編輯距離比例 ≥ 0.4；第二家完全沒聽到、而這句有 3 個字以上也算 |
| 含人名 | 2 | 人名清單可以用 `relistenNames(名單, 這集人名)` 產生（包含馬來文和常聽錯的寫法） |
| 含外語 | 2 | 這句標成馬來文，或兩家任一家有英文字母單字 |
| Opus 改過（`review.status = fixed`） | 1 | 改過的字也可能改錯 |

- 使用者已經處理過（`review.resolved`）的句子不挑。
- 依分數由高到低加入，直到達到「最多句數」（預設 60）或「總秒數」（預設 600 秒，含每段前後的上下文）。
- 挑好的句子依時間排序，兩句間隔不超過 1.5 秒就合成同一段，但一段（不含上下文）最長 30 秒。
- 每個條件都能用 `reasons: { foreign: false }` 這樣關掉。
- 第二家如果是簡體，可以傳 `normalize`（例如用 opencc 轉繁體）再比較，不然繁簡不同的字會被算成差異。

## 送給模型的內容（`relisten`）

每段一個請求（預設同時 3 個）：

- 聲音：這幾句的時間，前後各多留 3 秒（`cutSegment`）。
- 系統指示：節目背景（馬來西亞華語節目，夾雜馬來文和英文）、聽寫規則（照實際聽到的逐字寫、華語用繁體、馬來文和英文照原話、人名照名單、聽不清楚就說聽不清楚、不要寫上下文）、名單（人名「中文｜馬來文」、其他專有名詞、常聽錯的寫法）。
- 題目：這段聲音在影片的哪裡、要聽寫的每句（編號、在這段聲音裡的時間、目前的寫法、主轉錄原本的寫法、第二家的寫法），以及前兩句、後兩句和中間沒被挑中的句子（標明不用聽寫）。
- 要求 JSON：每句 `id`、`heard`（聽到的原話）、`lang`（zh／ms／en）、`confident`、`unclear`、`meaning`（外語時的中文意思）。

錯誤處理：

| 情況 | 處理 |
|---|---|
| key 無效 | 「Gemini 的 API key 無效」，剩下的段不再送（每段都會一樣失敗） |
| 額度用完或請求太頻繁（429）、伺服器暫時出錯、連不上 | 等一下重試一次，還是失敗就記在這段 |
| 模型拒絕（`blockReason` 或因安全理由停下） | 「Gemini 拒絕處理這段聲音」，這幾句維持原本的寫法 |
| 回應不是 JSON、找不到 lines、編號對不上、沒有內容 | 「回傳的格式不對」，這段沒有結果 |
| 使用者按停止 | 直接中斷整個重聽 |

一段失敗不影響其他段；失敗的段在回傳的 `failures`，成功的在 `results`。

## 套用結果（`applyRelisten`）

不直接改字幕文字：

- 聽到的和目前一樣（不算空白和標點）：只在這句記下 `relisten`（`same: true`），原本的標記不動。
- 聽到的不一樣：`review` 標成 `unsure`，`suggestion` 是聽到的原話，`reason` 寫「重聽後聽到：…（中文意思），沒有把握」，`original` 和 `alt` 保留原本的。
- 聽不清楚：標成 `unsure`，建議維持目前的寫法，說明寫「重聽後還是聽不清楚」。
- 使用者處理過的句子只記下 `relisten`，不改標記。

注意：現有的 Opus 校對會先把建議套到字幕上（`text` 等於 `suggestion`），重聽則是 `text` 不變、`suggestion` 是新的寫法。接畫面時「用建議」要寫成把 `text` 換成 `suggestion`。

## 費用估算（`relistenCost`）

估法：聲音每秒 32 token；每段的系統指示和名單約 700 token 加上名單字數；每句的題目和上下文約 150 token；每句回答約 70 token，每段思考約 500 token。

例子：27 分鐘的片重聽 60 句，合成 40 段，送出的聲音大約 390 秒（每句約 2.5 秒，加上每段前後各 3 秒）：

- 輸入約 65,000 token，輸出約 24,000 token。
- 2026 年底前約 **US$0.14**；2027 年起價格變兩倍，約 US$0.28。
- 用滿預設上限（60 句、600 秒、每句一段）約 US$0.20（2027 年起約 US$0.40）。

聲音本身很便宜（整支 27 分鐘也只有約 52,000 token，約 US$0.04），大部分費用是每段的提示和思考，所以相鄰的句子合成一段比較省。實際用量以 Gemini 回報的 `usageMetadata` 為準，`relisten` 回傳的 `costUsd` 就是用它算的。

## 之後怎麼接進流程

建議放在 Opus 校對之後、使用者逐句確認之前：

```ts
import { pickRelisten, relisten, applyRelisten, relistenNames, relistenCost, segmentsSeconds } from "./lib/relisten";

const alts = altTextForCues(cues, secondTranscript); // 沒有第二家就不用給
const segments = pickRelisten(cues, { alts, names: relistenNames(glossary, episodeNamesRaw) });
const estimate = relistenCost(segmentsSeconds(segments), segments.reduce((n, s) => n + s.cues.length, 0), { segments: segments.length });
// 給使用者看估算，確認後再送
const out = await relisten(geminiKey, segments, { cues, samples, alts, glossary, episodeNames: episodeNamesRaw }, { signal, onProgress });
const next = applyRelisten(cues, out.results, { punct, alts });
// out.failures 列在畫面上，例如「第 3 段：Gemini 拒絕處理這段聲音」
```

- `samples` 是轉錄時 `decodeToMono16k` 解出來的聲音，要留著不要丟。
- 之後可以把 `relisten` 的結果再交給 Opus：把「目前寫法／第二家／重聽後聽到」三種說法一起給它定案，只改有把握的句子。

## 還沒驗證的部分

- GPT-6.3 Astra 用命令列版實際跑過；從瀏覽器直接呼叫還沒有用真的 key 試過。
- Gemini 版只用免費額度試過幾次就碰到每天 20 次的上限，沒有跑完一輪比較。`llm.ts` 的 `geminiText` 用的是舊寫法 `responseMimeType`；如果新寫法被拒絕，改成 `responseMimeType: "application/json"` 加 `responseJsonSchema` 試試。即使結構化輸出沒生效，解析也能讀一般 JSON 回覆。
- 聽寫品質（馬來文、人名、笑點）要用真的片段測過才知道。
