# 要改什麼，看哪裡

路徑都從 `web/src/` 開始算，測試在 `web/src/test/`。「為什麼」連到 `notes/`，要改那一塊才讀。檔案搬家要一起改這張表（`docs-map.test.ts` 會檢查每個檔都在）。

## 畫面

| 功能 | 程式 | 測試 | 為什麼 |
| --- | --- | --- | --- |
| 外框、選單、分頁 | `App.tsx` `main.tsx` `components.tsx` `styles.css` | `ui.test.tsx` | [ui](notes/ui.md) |
| 首頁 | `pages/Home.tsx` | `ui.test.tsx` `first-time.test.tsx` | [ui](notes/ui.md) |
| 影音轉字幕：整頁 | `pages/Transcribe.tsx` `pages/transcribeParts.tsx` | `transcribe-flow.test.tsx` `journey.test.tsx` | [ui](notes/ui.md) |
| 　準備（選檔、語言、風格、進階） | `pages/TranscribeSetupSection.tsx` `pages/TranscribeProviderSection.tsx` `pages/OutputPick.tsx` `pages/ScriptPanel.tsx` | `first-time.test.tsx` `script-ui.test.tsx` `output.test.ts` | [ui](notes/ui.md) |
| 　跑的時候 | `pages/useTranscribePipeline.ts` `pages/useTranscribeRun.ts` `pages/useTranscribeFreeFlow.ts` `pages/RunSteps.tsx` | `transcribe-flow.test.tsx` | [accuracy-cost](notes/accuracy-cost.md) |
| 　看一遍、校對、快捷鍵 | `pages/TranscribeProofStep.tsx` `pages/SubtitlePreview.tsx` `pages/WatchPanel.tsx` `pages/useWatchMode.ts` `pages/usePreviewKeys.ts` `lib/watch.ts` `lib/proofread.ts` `lib/shortcuts.ts` | `watch-ui.test.tsx` `watch.test.ts` `proofread-ui.test.tsx` `shortcuts.test.ts` | [ui](notes/ui.md) |
| 　下載 | `pages/TranscribeDownloadStep.tsx` `pages/transcribeExport.ts` `pages/MalayPanel.tsx` | `malay-panel.test.tsx` `journey.test.tsx` | [ui](notes/ui.md) |
| 對齊鏡頭 | `lib/cutscan.ts` `lib/shotcut.ts` `pages/useCutAlign.ts` | `cutscan.test.ts` `shotcut.test.ts` `cut-align-ui.test.tsx` `cut-flow.test.tsx` | [ui](notes/ui.md) |
| 雙語字幕翻譯 | `pages/Translate.tsx` `pages/TranslateEpisode.tsx` `lib/translator.ts` `lib/twoRows.ts` | `translator.test.ts` `translate-locked.test.tsx` `two-rows.test.ts` | [ui](notes/ui.md) |
| 錯字修正 | `pages/Correct.tsx` `lib/corrector.ts` | `corrector-claude.test.ts` `paid-pages.test.tsx` | [ui](notes/ui.md) |
| 時間軸同步、雙語字級 | `pages/TimeSync.tsx` `lib/timesync.ts` `pages/Resize.tsx` `lib/ttml.ts` | `golden.test.ts` `ui.test.tsx` | |
| 紀錄、自動存檔 | `pages/History.tsx` `lib/history.ts` `lib/work.ts` `lib/store.ts` `lib/pending.ts` | `history.test.tsx` `work.test.tsx` `work-tabs.test.ts` `cut-flow.test.tsx` | |
| API key | `KeyDrawer.tsx` `lib/keys.ts` `lib/keycheck.ts` `NeedAiKey.tsx` | `keycheck.test.ts` | [local-ear](notes/local-ear.md) |
| 出錯時的說明 | `errorNote.tsx` `ErrorScreen.tsx` `lib/problemText.ts` | `paid-pages.test.tsx` `work.test.tsx` `problem-text.test.tsx` | |

## 字幕核心（不能碰畫面）

| 功能 | 程式 | 測試 | 為什麼 |
| --- | --- | --- | --- |
| 整條流程的順序 | `lib/pipeline/run.ts` `lib/pipeline/deps.ts` `lib/pipeline/types.ts` | `pipeline-run.test.ts` `pipeline-flow.test.ts` `run-deps.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 各家轉錄 | `lib/transcribe.ts` `lib/services.ts` `lib/deadline.ts` `lib/thirdListen.ts` `lib/relisten.ts` | `transcribe.test.ts` `deadline.test.ts` `providers.test.ts` `services.test.ts` `relisten.test.ts` | [providers](providers.md) [relisten](relisten.md) |
| 一次寫定稿（CCY 長片預設） | `lib/pipeline/compose.ts` | `pipeline-compose.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 分步流程：對齊、分歧、判斷、通讀 | `lib/pipeline/align.ts` `lib/pipeline/diverge.ts` `lib/pipeline/judge.ts` `lib/pipeline/readthrough.ts` | `pipeline-align.test.ts` `pipeline-diverge-flags.test.ts` `pipeline-judge.test.ts` `pipeline-readthrough.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 斷句、風格 | `lib/presets.ts` `lib/pipeline/breaks.ts` `lib/splitTime.ts` | `presets.test.ts` `breaks.test.ts` `split-time.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 簡轉繁、用字 | `lib/zhConvert.ts` `lib/zhms.ts` | `zhms.test.ts` `pipeline-listen.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 翻譯行（馬來文、其他語言） | `lib/pipeline/translate.ts` `lib/pipeline/translateOther.ts` `lib/pipeline/translateSetup.ts` | `translate-locked.test.tsx` `malay-panel.test.tsx` `pipeline-listen.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 名詞表、這集的名字、文字稿 | `lib/glossary.ts` `lib/nameCheck.ts` `lib/script.ts` `lib/notes.ts` | `glossary.test.ts` `glossary-io.test.tsx` `name-check.test.ts` `script.test.ts` `free-compose.test.ts` | [learn-finals](notes/learn-finals.md) [格式](glossary-format.md) |
| 價錢 | `lib/cost.ts` | `cost.test.ts` | [accuracy-cost](notes/accuracy-cost.md) |
| 免費流程（訂閱的 Claude） | `lib/pipeline/freeCompose.ts` `lib/pipeline/freeMalay.ts` `pages/FreeFix.tsx` `pages/FreeMalay.tsx` | `free-compose.test.ts` `free-malay.test.ts` | [premiere-return](notes/premiere-return.md) |
| 這台電腦自己聽 | `lib/localEar.ts` `lib/sense/listen.ts` `lib/sense/store.ts` | `local-ear.test.tsx` `sense.test.ts` `fetch-model.test.ts` | [local-ear](notes/local-ear.md) |
| 交片前檢查 | `lib/checks.ts` `CheckPanel.tsx` | `checks.test.ts` | [learn-finals](notes/learn-finals.md) |

## Premiere、短片、現場、學習

| 功能 | 程式 | 測試 | 為什麼 |
| --- | --- | --- | --- |
| 從 Premiere 來、放回去 | `pages/Premiere.tsx` `pages/PremiereBack.tsx` `lib/premiereLink.ts` `lib/leavePremiere.ts` `lib/panelAsk.ts` | `premiere-link.test.tsx` `premiere-contract.test.tsx` `rehearsal.test.ts` | [premiere-return](notes/premiere-return.md) |
| 請自己的 Claude 做（連接器） | `lib/claudeDoor.ts` `lib/doorAsk.ts` `pages/DoorAsk.tsx` `pages/AskClaude.tsx` | `claude-door.test.ts` `premiere-link.test.tsx` | [premiere-return](notes/premiere-return.md) |
| 匯出到 Premiere、讀專案檔 | `lib/premiere.ts` `lib/premiereXml.ts` `lib/prproj.ts` | `premiere.test.ts` `premiere-xml.test.ts` `prproj.test.ts` | [premiere-export](premiere-export.md) |
| 挑短片 | `pages/Clips.tsx` `pages/HighlightsPanel.tsx` `pages/ClipCut.tsx` `lib/pipeline/highlights.ts` `lib/claudeClips.ts` | `clips.test.tsx` `highlights.test.ts` | [shorts](notes/shorts.md) |
| 短片字卡 | `pages/CardsStep.tsx` `lib/cards.ts` `lib/cardsAi.ts` `lib/shortCards.ts` `lib/shortStyle.ts` | `cards.test.ts` `cards-ai.test.ts` `short-presets.test.ts` `short-cards-ui.test.tsx` | [shorts](notes/shorts.md) |
| 片頭預告 | `pages/TeaserPanel.tsx` `lib/pipeline/teaser.ts` | `claude-door.test.ts` `rehearsal.test.ts` | [shorts](notes/shorts.md) |
| 現場筆記、對 1A、笑聲 | `pages/Live.tsx` `lib/live/notes.ts` `lib/live/sync.ts` `lib/live/recorder.ts` `lib/laugh/find.ts` | `live.test.ts` `live-ui.test.tsx` `live-hear.test.tsx` `laugh.test.ts` | [live](notes/live.md) |
| 從定稿學 | `pages/LearnSection.tsx` `lib/learn.ts` | `learn.test.tsx` | [learn-finals](notes/learn-finals.md) |
| 可疑的句子 | `pages/SuspectHelper.tsx` `lib/pipeline/suspect.ts` | `watch-ui.test.tsx` | [learn-finals](notes/learn-finals.md) |

## 命令列和評分

| 做什麼 | 程式 | 測試 |
| --- | --- | --- |
| 自己電腦上跑一段 | `../scripts/run-pipeline.mjs` `cli/runCli.ts` | `run-cli.test.ts` |
| 和定稿比、評分 | `../scripts/score-srt.mjs` `../scripts/judge-run.mjs` `lib/score.ts` `lib/runScore.ts` | `score-srt.test.ts` `run-score.test.ts` |
| 從專案檔抽字幕 | `../scripts/prproj-captions.mjs` `cli/projectCli.ts` | `project-cli.test.ts` |

用法在 [scripts/README.md](../scripts/README.md)。
