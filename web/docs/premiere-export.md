# 字卡匯出到 Premiere Pro

這份文件說明 Audit 網頁版怎麼把短影片的「字卡」（小字對白、黃色大字、人物標籤、綜藝花字）交給 Adobe Premiere Pro 繼續剪，以及每一種做法的取捨。程式在：

- `web/src/lib/cards.ts`：字卡資料格式、《短影片字幕標準》的規格常數、自動檢查
- `web/src/lib/premiere.ts`：分層 SRT、FCP7 XML、面板 JSON、打包
- `web/src/lib/timecode.ts`：影格率與時間碼
- `web/src/lib/zip.ts`：不靠套件的 zip（store 模式）
- `web/docs/premiere-panel-example.json`：面板 JSON 的完整範例（由測試確認和程式輸出一致）

畫面上的入口：影音轉字幕選「短影片」（創作短片或節目短片），走到最後一步「下載」，按「下載 Premiere 字卡包（.zip）」。zip 裡的字卡是校對好的字幕（小字）加上「字卡」步驟加的大字、人物標籤、花字或開場標題、重點字。字級、位置、底框照第 2 步「斷句規則」裡的數字（`web/src/lib/shortStyle.ts`），改過也會帶過去。

## 結論先講

| 做法 | 在 Premiere 裡能不能改字 | 樣式帶過去多少 | 可靠度 | 這次 |
| --- | --- | --- | --- | --- |
| 每層一份 SRT | 可以，是字幕軌 | 幾乎沒有，要在 Premiere 用字幕軌樣式一次套 | 高，SRT 一定能匯入 | 做了 |
| FCP7 XML 文字產生器 | 應該可以（Adobe 說 FCP7 的字幕標題會轉過來） | 文字、時間、字形、字級、顏色、位置、角度；陰影描邊底框沒有 | 中，沒在真的 Premiere 驗證 | 做了 |
| 面板 JSON＋Motion Graphics 範本 | 可以，是圖形 | 全部（樣式做在範本裡） | 高，但要靠 sweetice-premiere 面板 | 定好格式 |
| TTML／IMSC 帶顏色位置 | 可以，是字幕軌 | 不確定 Premiere 匯入時保留多少 | 低到中 | 沒做 |
| 透明 PNG＋XML | 不行，是圖片 | 全部（畫在圖上） | 中，字形要瀏覽器裡有 | 沒做 |
| Premiere 的「資料驅動」範本 | 範本裡可以 | 範本決定 | 不適合字幕 | 沒做 |

建議的用法：

1. **馬上能用**：下載 zip，把每一層的 SRT 拖進 Premiere，各層存一個字幕軌樣式（小字一個、大字一個……），之後每支片直接套。
2. **想少做一點**：試 `cards.xml`。如果 Premiere 真的把它變成可改字的文字圖層，位置和顏色都會先擺好，只要補陰影、描邊和底框。
3. **長遠**：sweetice-premiere 面板讀 `cards.json`，用 `insertMogrtFromPath` 依卡的種類放對應的 .mogrt，再用 `MogrtText.setText` 填字。樣式全部做在範本裡，最接近交片標準。

## 研究過程和限制

只查 Adobe 官方來源（helpx.adobe.com、developer.adobe.com、blog.adobe.com、Adobe 官方 GitHub）。

**要先說明：helpx.adobe.com 新版說明頁（`/premiere/desktop/...`）用我的抓取工具只讀得到網站導覽，讀不到內文；有幾個舊網址被網站擋下（robots）；Adobe 官方 GitHub 範例檔也因為存取限制讀不到。** 所以下面每個結論都標了來源狀態：

- 「官方原文」：我讀到了官方頁面上的句子。
- 「未讀到原文」：這是我原本知道的情況，但這次沒辦法從官方頁面確認，請 Leon 在 Premiere 裡試過再相信。

### 1. Premiere 能匯入哪些字幕格式、保留哪些樣式

- 官方說明頁是〈Supported caption file formats in Premiere〉和〈Import caption files from third-party services in Premiere〉（網址在最後）。**未讀到原文。**
- 據我所知（未讀到原文）：新版字幕工作流程（Premiere 15 之後）可以匯入 SRT、SCC、MCC、EBU STL、DFXP／XML（TTML 系）。WebVTT 能不能直接匯入，我不確定。
- SRT 本身只有文字和時間。SRT 裡的 `<font color>`、`<b>`、`<i>` 在匯入時會不會被讀成樣式，我不確定（未讀到原文），所以程式**預設不在 SRT 裡放顏色標籤**，改成每一層、每一個角色各一份檔案，到 Premiere 裡各套各的樣式。這樣不管 Premiere 讀不讀標籤都不會出錯。
- 字幕軌可以存「字幕軌樣式」，一次套整條軌；也可以選單一句字幕改樣式（未讀到原文，憑使用經驗）。
- 開發者文件裡，UXP 的 `CaptionTrack` 只有讀名稱、靜音、取得片段等方法，`Sequence` 有 `getCaptionTrack`、`getCaptionTrackCount`，**沒有建立字幕軌或設定字幕樣式的 API**（官方原文）。所以面板沒辦法用程式把字幕軌樣式套好，字幕軌這條路的樣式只能在 Premiere 手動做。

### 2. FCP7 XML（xmeml）的文字會不會變成可改的文字圖層

- Adobe〈Migrate projects from Final Cut Pro to Premiere Pro〉：「Many effects migrate from FCP7 to Premiere Pro, including motion effects, titles, some keyframes」（官方原文）。也就是 FCP7 的字幕標題會轉過來。
- 〈Import XML files from Final Cut Pro 7 and Final Cut Pro X〉那一頁被網站擋下，**未讀到**轉過來之後是「舊版字幕」還是新的文字圖層、保留哪些參數。
- FCP7 的「Text」產生器只有文字、字形、字級、粗細、對齊、顏色、位置這些欄位，沒有陰影、描邊、底框（這是 FCP7 XML 格式本身的限制）。所以就算轉得過去，那三種效果也一定要在 Premiere 補。
- origin（位置）的單位：程式假設以畫面中心為 (0, 0)、往右往下為正、單位是畫面寬高。**這個假設沒驗證**，Premiere 裡位置跑掉的話，要回報實際位置讓程式改公式。

### 3. Motion Graphics 範本能不能用外部資料批次建立

- Premiere 的「資料驅動 Motion Graphics 範本」（官方說明頁〈Use data-driven Motion Graphics templates in Premiere〉，**未讀到內文**）。
- Adobe 官方部落格的教學：把 CSV 拖到時間軸上「一個」範本圖層的 Spreadsheet 區，用來做動態圖表（官方原文：「Create compelling data visualizations by adding data to animated charts」）。也就是**一份試算表餵給一個範本實例**，用途是圖表，不是一列一個片段地在時間軸上批次產生字幕。所以不適合拿來放幾十張字卡。
- 真正能批次建立的是 UXP 面板 API（官方原文）：
  - `SequenceEditor.insertMogrtFromPath(路徑, 時間, 視訊軌, 音訊軌)`：在指定時間、軌道放一個 .mogrt。
  - `SequenceEditor.insertMogrtFromLibrary(資料庫名, 元素名, 時間, 視訊軌, 音訊軌)`：從 CC Libraries 放。
  - `MogrtText`：`setText` 改文字，`setFontName`、`setFontSize`、`setFauxBold` 改字形字級（要範本作者允許；`MogrtText` 沒有顏色）。
  - `ComponentParam.createSetValueAction`：設定範本參數；`createKeyframe` 的值可以是數字、文字、`Color`、`PointF`、`MogrtText`，所以顏色和位置要做成範本的參數再設。
  - `TickTime.createWithSeconds`、`TickTime.createWithFrameAndFrameRate`：建立時間。
  - 這些 API 標示從 Premiere 25.6 開始有。

### 4. 透明 PNG＋XML

- 做法：在瀏覽器用 canvas 把每張卡畫成 1080×1920 的透明 PNG，XML 裡把圖片當片段排上時間軸。
- 好處：陰影、描邊、底框、傾斜都畫得出來，看起來就是成品。
- 壞處：在 Premiere 裡**不能改字**，改一個錯字就要回 Audit 網頁版重出；瀏覽器裡要有思源黑體（不然畫出來字形不對）；XML 裡的圖片路徑是絕對路徑，換電腦要重新連結；測試環境（jsdom）沒有 canvas，不好自動測。
- 這次沒做。如果之後確定 XML 文字產生器轉不過來，而且主要是「定稿後不改」的片，可以再做。

### 5. TTML／IMSC

- Audit 網頁版已經有 SRT 轉 TTML 的功能（`ttml.ts`，用在雙語字級）。TTML 可以寫顏色、位置、字級，但 Premiere 匯入 DFXP／TTML 時保留哪些屬性，**未讀到原文**；而且字幕軌上的字沒辦法做傾斜、粗描邊這類花字效果。所以沒有選它當主要格式。

## 我選的做法和原因

除了一定要做的分層 SRT，另外選了 **FCP7 XML 文字產生器**：

1. 一次匯入就把所有層排在不同視訊軌、時間對好，不用一份一份拖。
2. 文字、字形、字級、顏色、位置、傾斜角度都帶得過去（如果 Premiere 照 Adobe 說的轉 titles），是「不靠面板」的做法裡樣式保留最多、又能改字的。
3. 純文字檔，在瀏覽器就能產生，不用字形、不用 canvas，可以用 DOMParser 自動測。
4. 失敗的代價小：轉不過來就用 SRT 或面板，不影響其他功能。

風險：這條路沒在真的 Premiere 驗證過，可能會變成舊版字幕或位置不對，所以下面的試做步驟請先試它。

## 節目短片的樣式

節目短片（種族奇事 mamak 系列那種）只有一層對白字幕，加上開場標題和偶爾的重點字。數字是 Leon 從最近 10 支截圖量的，會有幾 px 誤差，全部可以在第 2 步改：

| 項目 | 對白 | 開場標題 | 重點字 |
| --- | --- | --- | --- |
| 字形 | Noto Sans TC Black（推測） | Noto Serif TC Black（推測） | Noto Sans TC Black |
| 字級 | 46 px（畫面寬 4.3%） | 76 px（未量測） | 92 px（未量測） |
| 位置 | 置中，中心 y 1229（64%） | 置中，中心 y 288（15%） | 中心 y 1060（未量測） |
| 效果 | 深色柔邊陰影，圓角黑底 25%，底框高約 77 px | 字距拉開，寬 864 px（80%）的深色底 55%（推測） | 黑色描邊 8 px（推測） |

匯出時，XML 和 JSON 用這些數字；面板 JSON 的 `template` 會是 `subtitle-show-dialog`、`subtitle-show-big-title`、`subtitle-show-big`，和創作短片的範本分開。

## 字卡資料格式（cards.ts）

```ts
type Card = {
  id: string;
  kind: "dialog" | "big" | "label" | "variety"; // 小字對白、黃色大字、人物標籤、綜藝花字
  start: number; end: number;                     // 秒
  text: string;
  role?: "host" | "second" | "third" | "other";   // 角色分色
  speaker?: string;                               // 人物標籤對照用
  bigUse?: "title" | "emotion" | "complete" | "summary" | "cta"; // 大字用法
  varietyType?: "reaction" | "aside" | "inner";   // 反應、旁白吐槽、內心話
  color?: string; position?: { x: number; y: number }; angle?: number; // 手動調整才填
  hideDialog?: boolean;                           // 大字出現時把同時間的小字收起（匯出前就剪掉）
};
```

- 規格數字都照《短影片字幕標準》（1080×1920）：小字 54px、中心 y 1400、最多 12 字；大字 120–170px、中心 y 1190–1305、最多 7 字（開場標題 11 字）；人物標籤約 100px、2–3 字；花字 120–160px、珊瑚紅、描邊 10px、傾斜 3–8 度、一支片最多 3 次、每次 0.8–1.5 秒；角色白、淺藍、淺粉。
- 文件沒寫、程式自己補的：大字預設 140px 和 y 1250（下緣 1320，不低於 1340）、花字預設 140px 和傾斜 5 度、人物標籤起始位置 y 640、字形名稱 `Source Han Sans TC`（Adobe 版思源黑體繁中）。都在程式裡標了「文件未寫明」。文件裡「產品名稱可用白色配黃綠」的黃綠沒有色碼，沒有放進常數。
- `cuesToDialogCards(cues, roleOf?)`：現有字幕轉小字卡。
- `checkCards(cards)`：回傳違規清單，每筆有規則代號、`error`／`warn`、說明、卡片 id、時間。檢查的項目：小字字數、一行、標點、最短 0.6 秒、位置不動；大字字數、標點、開場標題在前 2 秒、和小字重複、下緣壓到小字、同畫面最多兩種大字顏色；人物標籤字數；花字次數、停留時間、內心話加括號且小字收起；大字和花字不同時出現；小字最多兩行、兩行時不放大字；角色最多 3 色、同一人同色、每人第一次說話有人物標籤；簡體或異體字（文件列的那幾個）、全形標點、中英文之間的空格。
- 看不出來、要人看的：有沒有蓋住人臉或產品、大字有沒有提早露出答案、關掉聲音意思清不清楚。

## 匯出的檔案

`buildPremiereZip(cards, { frameRate, baseName })` 產生一個 zip，裡面有：

| 檔案 | 內容 |
| --- | --- |
| `01-dialog-host.srt`… | 每層一份 SRT。順序由下到上：小字（有兩個以上角色時依角色分檔）、內心話、大字、人物標籤、花字。同一層時間重疊的句子分到 `-2` 檔，因為一條字幕軌上的字幕不能疊在一起 |
| `cards.xml` | FCP7 XML，一個 1080×1920 的序列，每層一條（或幾條）視訊軌，每張卡一段文字 |
| `cards.json` | 給 sweetice-premiere 面板的資料 |
| `README.txt` | 簡短說明 |

- zip 用 store 模式（不壓縮），檔名是 UTF-8 並設好旗標。程式產生的檔名是英文；如果 `baseName` 用中文，macOS 和 Windows 11 的內建解壓縮看得懂，很舊的 Windows 10 可能顯示亂碼（沒有在 Windows 上實測）。測試裡用 Python 的 zipfile 和 unzip 都打得開。
- 時間碼支援 23.976、24、25、29.97（可選 drop frame）、30、50、59.94（可選 drop frame）、60。秒數換影格四捨五入到最近一格；drop frame 時間碼用分號（`00:01:00;02`）。

## 面板 JSON 格式（給 sweetice-premiere）

完整範例：[`premiere-panel-example.json`](./premiere-panel-example.json)。重點欄位：

```jsonc
{
  "format": "subtitle-cards",
  "version": 1,
  "generator": "字幕台",
  "canvas": { "width": 1080, "height": 1920 },
  "frameRate": { "fps": 29.97, "timebase": 30, "ntsc": true, "dropFrame": false, "num": 30000, "den": 1001 },
  "usesRoleColors": true,                 // 用了角色分色，小字底框 50%
  "tracks": [ { "index": 0, "layer": "dialog-host", "name": "小字對白（主持人或主角）" }, … ], // 由下往上
  "styles": {                             // 每種樣式一份，面板依 template 找 .mogrt
    "dialog-host": {
      "template": "subtitle-dialog",
      "fontFamily": "Source Han Sans TC", "fontStyle": "Bold", "postScriptName": "SourceHanSansTC-Bold", "fontWeight": 700,
      "fontSize": 54, "color": "#FFFFFF", "angle": 0, "position": { "x": 540, "y": 1400 },
      "effect": "輕微陰影，黑色圓角底框 50%（角色分色時加深）",
      "shadow": { "kind": "soft", "color": "#000000" },
      "box": { "color": "#000000", "opacity": 0.5, "rounded": true }
    },
    "variety": { "template": "subtitle-variety", …, "stroke": { "color": "#000000", "width": 10 }, "angle": -5 }
  },
  "cards": [
    {
      "id": "d1", "kind": "dialog", "text": "我每天早上都要喝",
      "start": 2, "end": 3.5,             // 原始秒數
      "startFrame": 60, "endFrame": 105,   // 對齊影格；endFrame 是第一個不顯示的格
      "startTimecode": "00:00:02:00", "endTimecode": "00:00:03:15",
      "track": 0, "style": "dialog-host", "role": "host",
      "color": "#FFFFFF", "fontSize": 54, "angle": 0,
      "position": { "x": 540, "y": 1400 }, "positionNormalized": { "x": 0.5, "y": 0.7292 }
    }
  ],
  "checks": [ { "rule": "…", "severity": "warn", "message": "…", "cardIds": ["…"], "at": 5.2 } ]
}
```

- 每張卡的 `color`、`fontSize`、`angle`、`position` 是「實際要用的值」（已套上預設和手動調整），面板直接用；`styles` 是同類卡共用的預設，用來選範本和設定範本參數。
- 範本代號：`subtitle-dialog`、`subtitle-big`、`subtitle-big-title`、`subtitle-label`、`subtitle-variety`、`subtitle-inner`。建議 Leon 在 After Effects 或 Premiere 做這幾個 .mogrt，把文字、顏色、位置、旋轉做成可編輯的參數。
- 面板放卡片的建議流程：用 `TickTime.createWithFrameAndFrameRate(startFrame, …)` 或 `createWithSeconds` 建時間 → `insertMogrtFromPath(範本路徑, 時間, track, …)` → 找到文字參數，用 `MogrtText.setText(text)` → 用 `ComponentParam.createSetValueAction` 設顏色和位置 → 把片段長度改成 `endFrame - startFrame`。
- 兩人同時說話時，先說的那句 `position.y` 會是 1290（上行），後說的維持 1400。
- `validatePanelDoc(doc)` 是格式檢查，面板讀檔時可以照同樣規則檢查。

## 沒辦法在真的 Premiere 驗證的部分

- FCP7 XML 匯入後是不是可改字的文字圖層、是舊版字幕還是新的文字圖層、字形字級顏色位置是否正確、旋轉有沒有帶過去。
- origin 的單位和方向（往下是正還是負）。
- SRT 裡的 `<font color>` 會不會被讀（程式沒有用到）。
- Premiere 匯入 SRT 時對 29.97 等影格率的對齊方式（程式給的是毫秒，Premiere 會自己對齊影格）。
- 面板 JSON 實際接 UXP API 的效果（sweetice-premiere 這次沒讀也沒動）。
- zip 在 Windows 檔案總管的解壓縮（只在 Linux 用 Python zipfile 和 unzip 驗證過）。
- 思源黑體在 Premiere 裡的家族名稱：電腦上裝的是 Adobe Fonts 的「Source Han Sans TC」還是 Google 的「Noto Sans CJK TC／Noto Sans TC」，名稱不同，字形可能會顯示成缺字形。

## 請 Leon 在 Premiere 裡試的步驟

版本不同選單位置可能略有差異；中文介面的名稱寫在括號裡。

**準備**

1. 在 Audit 網頁版影音轉字幕的最後一步（短影片是第 6 步「下載」）按「下載 Premiere 字卡包（.zip）」，選好影格率，解壓縮到一個資料夾。
2. 確認電腦裝了思源黑體繁中（Source Han Sans TC）的 Bold 和 Heavy。用 Adobe Fonts 的話，在 Creative Cloud 啟用即可。節目短片的 zip 用的是 Google 版的名稱 Noto Sans TC Black（對白）和 Noto Serif TC Black（開場標題），這兩個字形名是看畫面推測的。

**A. 試 FCP7 XML（最想知道結果）**

1. 開一個新專案。
2. File > Import（檔案 > 讀入），選 `cards.xml`。
3. 專案面板會多一個序列（名稱是影片名稱或「Audit 網頁版字卡」），雙擊打開。
4. 檢查並記下：
   - 序列設定是不是 1080×1920、影格率對不對（Sequence > Sequence Settings／序列 > 序列設定）。
   - 視訊軌是不是由下到上依序是小字、大字、人物標籤、花字，軌道名稱有沒有帶過來。
   - 點一段文字，看 Properties（內容）或 Essential Graphics（基本圖形）面板：能不能直接改字？字形、字級、顏色對不對？
   - 文字在畫面上的位置：小字應該在畫面下方約 73% 高的地方置中，大字在 65% 左右；花字有沒有傾斜。
   - 如果跳出「舊版字幕」或要升級成圖形的提示，請截圖或記下文字。
5. 把結果（可以改字嗎、哪些對、哪些不對、位置偏到哪）回報，程式再調整。

**B. 試分層 SRT**

1. 用你平常的 1080×1920 序列，File > Import（檔案 > 讀入）選所有 `.srt`。
2. 把 `01-dialog-host.srt` 拖到時間軸。如果跳出新增字幕軌的對話框，格式選 Subtitle（字幕）。
3. 選這條字幕軌的任一句，在 Properties（內容）或 Essential Graphics（基本圖形）面板設好小字樣式：思源黑體 Bold、54、白色、輕微陰影、黑色底框 27%、位置置中於 y 1400。
4. 在 Track Style（字幕軌樣式）選 Create Style（建立樣式），存成「小字白」。之後每支片的小字軌直接套這個樣式。
5. 其他層照做：大字（Heavy、140、#F7F30B、黑色硬陰影、y 約 1250）、人物標籤、花字（傾斜做不到的話就先不傾斜）、第二人小字（淺藍 #7FE0FF、底框 50%）。
6. 檢查：時間有沒有對上、中文有沒有亂碼、`-2` 的檔案放到另一條字幕軌會不會同時顯示。
7. 額外想知道：用文字編輯器在某一句前後加 `<font color="#7FE0FF">…</font>` 再匯入，顏色會不會出現。

**C. 面板（之後）**

1. 先做好 `subtitle-dialog`、`subtitle-big` 等 .mogrt，文字、顏色、位置、旋轉設成可編輯。
2. 面板讀 `cards.json`，照上面的流程放卡片。

## 官方來源

已讀到內文：

- Migrate projects from Final Cut Pro to Premiere Pro：https://helpx.adobe.com/si/premiere-pro/how-to/migrate-from-final-cut-pro.html
- Put your Data in Motion with Adobe Stock and Premiere Pro（Adobe 官方部落格）：https://blog.adobe.com/en/publish/2020/02/04/put-your-data-in-motion-with-adobe-stock-and-premiere-pro
- UXP SequenceEditor：https://developer.adobe.com/premiere/uxp/ppro-reference/classes/sequenceeditor
- UXP MogrtText：https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/mogrttext
- UXP ComponentParam：https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/componentparam
- UXP CaptionTrack：https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/captiontrack
- UXP Sequence：https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/sequence
- UXP TickTime：https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/ticktime

官方頁面，但這次讀不到內文（請直接在瀏覽器打開確認）：

- Supported caption file formats in Premiere：https://helpx.adobe.com/premiere/desktop/add-text-images/insert-captions/supported-file-formats-for-captions.html
- Import caption files from third-party services in Premiere：https://helpx.adobe.com/premiere/desktop/add-text-images/insert-captions/import-caption-file-from-third-party-service.html
- Create captions in Premiere：https://helpx.adobe.com/premiere-pro/using/working-with-captions.html
- Export caption tracks in Premiere：https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-caption-tracks.html
- Import XML files from Final Cut Pro 7 and Final Cut Pro X：https://helpx.adobe.com/ie/premiere-pro/using/importing-xml-project-files-final.html
- Export projects as Final Cut Pro XML in Premiere：https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-a-project-as-a-final-cut-pro-xml-file.html
- Use data-driven Motion Graphics templates in Premiere：https://helpx.adobe.com/premiere/desktop/add-text-images/use-motion-graphics-templates/use-data-driven-motion-graphics-templates.html
