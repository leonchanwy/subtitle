// Transcribe 第 3 步「字卡」與最後一步「下載／放回 Premiere」區塊
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from "react";
import { Advanced, Alert, CopyButton } from "../components";
import { IconArrowLeft, IconArrowRight, IconDownload, IconSparkle } from "../icons";
import CheckPanel from "../CheckPanel";
import type { Card } from "../lib/cards";
import type { Issue } from "../lib/checks";
import type { Glossary } from "../lib/glossary";
import { type OutLang, type Output, outLang } from "../lib/output";
import { HIGHLIGHTS_FROM, type Highlight } from "../lib/pipeline/highlights";
import { MISSING, lineText } from "../lib/pipeline/lock";
import { hashString } from "../lib/pipeline/stages";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type Preset, type PresetId, autoCutAlignOf } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import type { ShortCue } from "../lib/shortCards";
import { downloadText } from "../lib/srt";
import { FPS_LIST, type Fps } from "../lib/timecode";
import { CCY_COLOR } from "../lib/translator";
import type { CutScanView } from "../lib/useCutScan";
import { saveHighlights } from "../lib/work";
import CardsStep from "./CardsStep";
import HighlightsPanel, { fileKey } from "./HighlightsPanel";
import MalayPanel, { withLines } from "./MalayPanel";
import PremiereBack, { type Premiere } from "./PremiereBack";
import { FPS_KEY, PROOF, type RunMeta, type SegMode, store } from "./transcribeParts";

export function TranscribeCardsStep({
  file, preset, cues, onCues, extras, setExtras, anthropicKey, terms, go, downloadStep,
}: {
  file: File; preset: Preset; cues: ProofCue[]; onCues: (next: ProofCue[]) => void;
  extras: Card[]; setExtras: (next: Card[]) => void; anthropicKey: string; terms: string[];
  go: (n: number) => void; downloadStep: number;
}) {
  return (
    <section className="card wizard-card wide" aria-label="字卡">
      <div className="wizard-head">
        <h2 className="wizard-title">加字卡 <span className="pill beta big">Beta</span></h2>
        <span className="result-note">{preset.label} · {extras.length} 張字卡</span>
      </div>
      <CardsStep file={file} preset={preset} cues={cues as ShortCue[]} onCues={(c) => onCues(c as ProofCue[])} extras={extras} onExtras={setExtras} apiKey={anthropicKey} terms={terms} />
      <div className="wizard-nav">
        <span />
        <button className="btn primary" onClick={() => go(downloadStep)}>回到下載<IconArrowRight size={18} /></button>
      </div>
    </section>
  );
}

export function TranscribeDownloadStep({
  premiere, backToPremiere, downloadOwn, translating, needMalay, go, twoRows, sawAll, seen,
  setBackView, sentSrt, mainSrt, exportLines, paying, fulling, claudeOn, bilingualFlow,
  cues, clipCues, preset, cutAligned, redo, cutScan, to, trLines, out, downloaded, setDownloaded,
  setEpisode, presetId, glossary, episodePeople, zhMain, writingMalay, setTranslating,
  autoMalay, setMalayLeft, malayLeft, downloadSrt, colored, malay, toName, ccyStyle,
  needZh, kind, gotFile, zhIssues, exportLinesList, name, srt, runMeta, testRanges,
  downloadRunResult, newFlow, outStale, handToTranslate, ownSrt, biIssues, issues,
  checkTimes, checkClear, setJump, mixed, file, minutes, keys, highlights, mode, highlightSrt,
  setHighlights, extras, cardsStep, downloadPremiere, shortCards, fps, setFps,
}: {
  premiere: Premiere | null; backToPremiere: () => Promise<void>; downloadOwn: () => void;
  translating: boolean; needMalay: boolean; go: (n: number) => void; twoRows: boolean;
  sawAll: boolean; seen: number; setBackView: (v: "watch" | "list") => void;
  sentSrt: string | null; mainSrt: (locked: LineRecord[]) => string; exportLines: LineRecord[];
  paying: number | null; fulling: boolean; claudeOn: string; bilingualFlow: boolean;
  cues: ProofCue[]; clipCues: { id?: string; text: string; start: number; end: number }[]; preset: Preset; cutAligned: number | null; redo: boolean; cutScan: CutScanView;
  to: OutLang; trLines: LineRecord[]; out: Output; downloaded: boolean;
  setDownloaded: (v: boolean) => void; setEpisode: Dispatch<SetStateAction<Episode | null>>;
  presetId: PresetId; glossary: Glossary; episodePeople: string[]; zhMain: boolean;
  writingMalay: MutableRefObject<boolean>; setTranslating: (v: boolean) => void;
  autoMalay: MutableRefObject<boolean>; setMalayLeft: (n: number) => void; malayLeft: number;
  downloadSrt: (m: "source" | "zh" | "bilingual", color?: string) => void; colored: boolean;
  malay: { missing: number; stale: number }; toName: string; ccyStyle: boolean; needZh: boolean;
  kind: "long" | "short"; gotFile: boolean; zhIssues: { missing: number; stale: number };
  exportLinesList: LineRecord[]; name: string; srt: string; runMeta: RunMeta | null;
  testRanges: unknown[] | null; downloadRunResult: () => void; newFlow: boolean; outStale: boolean;
  handToTranslate: () => void; ownSrt: (t: string) => string; biIssues: { missing: number; stale: number };
  issues: Issue[]; checkTimes: number[]; checkClear: string | undefined; setJump: Dispatch<SetStateAction<{ i: number; n: number } | undefined>>;
  mixed: boolean; file: File | null; minutes: number | null;
  keys: { anthropic: string; openai: string; google: string }; highlights: Highlight[] | null;
  mode: SegMode; highlightSrt: (h: Highlight, whole: boolean) => string;
  setHighlights: (h: Highlight[] | null) => void; extras: Card[]; cardsStep: number;
  downloadPremiere: () => void; shortCards: Card[]; fps: Fps; setFps: (f: Fps) => void;
}) {
  const afterwards = (children: ReactNode) =>
    premiere && !bilingualFlow ? <Advanced title="其他" summary="下載字幕檔、挑短片、字卡">{children}</Advanced> : children;
  const fold = (children: ReactNode) =>
    newFlow || premiere ? <Advanced title={newFlow && !twoRows ? "其他格式" : "自己下載"} summary={twoRows ? "雙語 SRT" : newFlow ? "原文、中文、純文字、接著翻譯" : "SRT、純文字、翻成雙語"}>{children}</Advanced> : children;

  return (
    <section className="card wizard-card" aria-label="下載">
      {!premiere && <h2 className="wizard-title">下載</h2>}
      {premiere && (
        <PremiereBack
          premiere={premiere}
          onSend={() => void backToPremiere()}
          onDownload={downloadOwn}
          disabled={translating || needMalay}
          onBack={() => go(PROOF)}
          unseen={premiere.session.from !== "timeline" && !twoRows && !sawAll ? (seen > 1 ? "part" : "none") : undefined}
          onWatch={() => { setBackView("watch"); go(PROOF); }}
          changed={sentSrt !== null && sentSrt !== hashString(mainSrt(exportLines))}
          waiting={paying !== null || fulling ? "付費的還在聽、還在寫" : claudeOn ? `Claude 還在做「${claudeOn}」` : ""}
        />
      )}
      {afterwards(
        <>
          <p className="result-note">
            {cues.length} 句 · {preset.label}
            {cutAligned ? ` · 已把 ${cutAligned} 句貼齊鏡頭切換${redo ? "。剛才下載的那份還沒貼齊，請再下載一次" : ""}` : cutAligned === null && autoCutAlignOf(preset) && (cutScan.status === "scanning" || cutScan.status === "probing") ? ` · 分析鏡頭 ${Math.floor(cutScan.progress * 100)}%，好了會自動貼齊` : ""}
          </p>
          {bilingualFlow ? (
            <>
              <MalayPanel
                key={to} to={to} lines={trLines} withZh={out.kind === "to" && out.withZh}
                onLines={(ls) => {
                  if (downloaded && ls.some((l, i) => l.ms?.text !== trLines[i]?.ms?.text)) setDownloaded(false);
                  setEpisode((ep) => (ep ? withLines(ep, to, ls) : ep));
                }}
                presetId={presetId} glossary={glossary} people={episodePeople} fromZh={zhMain}
                onBusy={(on) => { writingMalay.current = on; setTranslating(on); }}
                takeAuto={() => { const on = autoMalay.current; autoMalay.current = false; return on; }}
                onLeft={setMalayLeft}
              />
              <div className="final" aria-label="下載的字幕">
                <button className={malayLeft ? "btn big" : "btn primary big"} onClick={() => downloadSrt("bilingual", colored ? CCY_COLOR : undefined)} disabled={malay.missing > 0 || translating}>
                  <IconDownload size={24} />{out.kind === "to" && !out.withZh ? `下載${toName} SRT` : "下載雙語 SRT"}
                </button>
                <small>{malay.missing > 0 ? `${toName}寫好就能下載。` : malay.stale > 0 ? `有 ${malay.stale} 句改過中文，${toName}還沒更新。` : out.kind === "to" && !out.withZh ? `只有${toName}一行。` : ccyStyle && to === "ms" ? "上下兩行，和 CCY 定稿的格式一樣。" : `${zhMain || ccyStyle || needZh ? "中文" : "原文"}在上、${outLang(to).label}在下。`}</small>
              </div>
              {kind === "short" && zhMain && (
                <div className="final second">
                  <button className="btn" onClick={() => downloadSrt("zh")} disabled={translating}><IconDownload size={18} />下載中文 SRT</button>
                  <small>只有中文一行，給全華語版用。</small>
                </div>
              )}
              {gotFile && !downloaded && !translating && <Alert kind="warn">剛才下載的那份之後又改過，請再下載一次。</Alert>}
              <p className="hint">放進 Premiere：檔案 &gt; 讀入，選下載的 SRT，再拖到時間軸、套上字幕樣式。</p>
              <Advanced title="其他格式" summary="全中文、原話、不加顏色、純文字">
                <div className="srt-outputs">
                  <div className="srt-output"><div><strong>全中文 SRT</strong><small>{zhIssues.missing ? `有 ${zhIssues.missing} 句講馬來文或英文，還沒有中文意思；現在下載，這幾句會寫「${MISSING}原文」。` : "只有中文一行。"}</small></div><div className="actions"><button className="btn" onClick={() => downloadSrt("zh")} disabled={translating}>下載全中文 SRT</button></div></div>
                  <div className="srt-output"><div><strong>原話 SRT</strong><small>{zhMain ? "照實際講的話；外語句留轉錄服務聽到的原文，沒有逐句校對過。" : "照實際講的話，華文、馬來文、英文混著照寫。"}</small></div><div className="actions"><button className="btn" onClick={() => downloadSrt("source")} disabled={translating}>下載原話 SRT</button></div></div>
                  <div className="srt-output"><div><strong>雙語 SRT（不加顏色）</strong><small>給 Premiere 以外的軟體用。</small></div><div className="actions"><button className="btn" onClick={() => downloadSrt("bilingual")} disabled={malay.missing > 0 || translating}>下載不加顏色的雙語 SRT</button></div></div>
                  <div className="srt-output"><div><strong>純文字</strong><small>全中文版，一句一行，沒有時間。</small></div><div className="actions"><button className="btn" onClick={() => downloadText(exportLinesList.filter((l) => l.source.trim()).map((l) => lineText(l, "zh")[0]).join("\n"), `${name}.txt`)}>下載純文字</button><CopyButton text={srt} label="複製全中文 SRT" /></div></div>
                </div>
                {runMeta && <p className="hint"><button type="button" className="link-btn" onClick={downloadRunResult}>{testRanges ? "下載測試結果檔" : "下載結果檔（給 Claude 看各家寫法和判斷理由）"}</button></p>}
                <textarea readOnly rows={8} className="preview" value={srt} aria-label="SRT 原始文字" />
              </Advanced>
            </>
          ) : (
            <>
              {newFlow && !twoRows && (
                <div className="final" aria-label="下載的字幕">
                  <button className="btn primary big" onClick={() => downloadSrt(zhMain && out.kind === "zh" ? "zh" : "source")} disabled={translating}>
                    <IconDownload size={24} />{zhMain && out.kind === "zh" ? "下載中文 SRT" : "下載原文 SRT"}
                  </button>
                  {out.kind === "zh" && !zhMain && <p className="fallback-note">這份還是原文，沒有寫成中文。{outStale ? "回到準備按「只重寫字幕」就會寫成中文。" : <a href="#/translate" onClick={handToTranslate}>把外語句寫成中文 →</a>}</p>}
                  <small>{zhMain && out.kind === "zh" ? "就是你剛才看過的字幕。" : zhMain ? "這份原文是轉錄的，沒有逐句校對過。要校對過的原文，請回到準備按「只重寫字幕」。" : "照實際講的話，幾種語言混著也照寫。"}</small>
                </div>
              )}
              {twoRows && !premiere ? (
                <div className="final" aria-label="下載的字幕">
                  <button className="btn primary big" onClick={downloadOwn}><IconDownload size={24} />下載雙語 SRT</button>
                  <small>上下兩行都在裡面。</small>
                </div>
              ) : twoRows ? (
                fold(
                  <div className="srt-output"><div><strong>雙語 SRT</strong><small>上下兩行都在裡面。</small></div><div className="actions"><button className="btn" onClick={downloadOwn}>下載 SRT</button><CopyButton text={ownSrt(srt)} label="複製 SRT" /></div></div>,
                )
              ) : (
                fold(
                  <>
                    <div className="srt-outputs" aria-label="三種字幕">
                      {(zhMain ? (["zh", "source"] as const) : (["source", "zh"] as const)).map((m, i) => (
                        <div className="srt-output" key={m}>
                          <div>
                            <strong>{m === "zh" ? "全中文版" : "原話版"}</strong>{i === 0 && "（預設）"}
                            <small>
                              {m === "source" ? (zhMain ? "外語句留轉錄服務聽到的原文，沒有逐句校對過。" : "照實際講的話，華文、馬來文、英文混著照寫。") : zhIssues.missing ? `有 ${zhIssues.missing} 句講馬來文或英文，還沒有中文意思；現在下載，這幾句會寫「${MISSING}原文」。` : zhMain ? "就是你剛才校對的字幕。" : "講華文的照原文，講馬來文或英文的用中文意思。"}
                              {m === "zh" && zhIssues.stale ? ` 有 ${zhIssues.stale} 句改過原文，翻譯要更新。` : ""}
                            </small>
                          </div>
                          <div className="actions">
                            <button className={i === 0 ? "btn primary big" : "btn"} onClick={() => downloadSrt(m)} disabled={translating}>{m === "zh" ? "下載全中文 SRT" : i === 0 ? "下載 SRT" : "下載原話 SRT"}</button>
                            {i === 0 && (<><button className="btn" onClick={() => downloadText(exportLinesList.filter((l) => l.source.trim()).map((l) => lineText(l, m)[0]).join("\n"), `${name}.txt`)}>下載純文字</button><CopyButton text={ownSrt(srt)} label="複製 SRT" /></>)}
                          </div>
                        </div>
                      ))}
                      <div className="srt-output"><div><strong>雙語版</strong><small>{biIssues.missing ? `還沒翻譯（${biIssues.missing} 句還缺一行），先做翻譯才能下載完整的雙語字幕。` : "上下兩行都在裡面。"}{biIssues.stale ? ` 有 ${biIssues.stale} 句改過原文，翻譯要更新。` : ""}</small></div><div className="actions"><button className="btn" onClick={() => downloadSrt("bilingual")} disabled={biIssues.missing > 0}>下載雙語 SRT</button></div></div>
                      {(zhIssues.missing > 0 || biIssues.missing > 0) && <p className="hint">{zhIssues.missing > 0 ? "全中文和雙語要先翻譯：" : "雙語要先翻譯："}<a className="btn small" href="#/translate" onClick={handToTranslate}>{zhIssues.missing > 0 ? "做全中文／雙語 →" : "做雙語 →"}</a></p>}
                      {newFlow && runMeta && <p className="hint"><button type="button" className="link-btn" onClick={downloadRunResult}>{testRanges ? "下載測試結果檔" : "下載結果檔（給 Claude 看各家寫法和判斷理由）"}</button></p>}
                    </div>
                    <CheckPanel issues={issues} times={checkTimes} manual={!!preset.malay} clear={checkClear} onJump={(i) => { setJump((j) => ({ i, n: (j?.n ?? 0) + 1 })); go(PROOF); }} />
                    <div className="next-steps">
                      <p className="next-title">{mixed ? "接下來：每句補另一種語言，合併成雙語" : "接下來"}</p>
                      <div className="next-links">
                        <a className="btn" href="#/translate" onClick={handToTranslate}>{mixed ? "補另一種語言，做成雙語 →" : "翻成雙語 →"}</a>
                        <a className="btn" href="#/correct" onClick={handToTranslate}>用詞彙表修錯字 →</a>
                      </div>
                    </div>
                  </>,
                )
              )}
              <Advanced title="SRT 原始文字"><textarea readOnly rows={8} className="preview" value={srt} /></Advanced>
            </>
          )}
          {file && kind === "long" && !testRanges && (cues[cues.length - 1]?.end ?? 0) >= HIGHLIGHTS_FROM && (
            <HighlightsPanel
              key={fileKey(file)} id={fileKey(file)} name={name} file={file} cues={clipCues} ccy={ccyStyle} keys={keys} found={highlights}
              wait={bilingualFlow && (malay.missing > 0 || translating) ? `${toName}寫好就能下載字幕。` : null}
              note={bilingualFlow && malay.stale > 0 ? `有 ${malay.stale} 句改過中文，${toName}還沒跟著更新。要一樣的話，先在上面按更新再交。` : !newFlow && ccyStyle && mode === "opus" && out.kind === "to" ? "這份是從舊紀錄打開的，只存了中文，短片字幕也只會有中文。" : null}
              video={{ name: file.name, seconds: minutes == null ? null : minutes * 60 }}
              srtOf={highlightSrt} onChange={setHighlights} save={(list) => saveHighlights(file, list)}
            />
          )}
          {preset.look && !twoRows && (
            <Advanced title="字卡（Beta）" summary={extras.length ? `已加 ${extras.length} 張` : "黃色大字、人名標籤，匯出給 Premiere"}>
              <div className="premiere-export">
                <div className="actions">
                  <button className="btn" onClick={() => go(cardsStep)} disabled={translating}><IconSparkle size={18} />{extras.length ? "改字卡" : "加字卡"}</button>
                  <button className="btn" onClick={downloadPremiere} disabled={!shortCards.length}>下載 Premiere 字卡包（.zip）</button>
                  <label className="mini"><span>影格率</span><select value={fps} onChange={(e) => { setFps(+e.target.value as Fps); store(FPS_KEY, e.target.value); }} aria-label="影格率">{FPS_LIST.map((f) => <option key={f} value={f}>{f} fps</option>)}</select></label>
                </div>
                <p className="hint">一個 zip：每一層一份 SRT（01-、02- 開頭）、<code>cards.xml</code>（字卡已經照時間排好，畫面是 1080×1920）。</p>
                <ol>
                  <li>先試 cards.xml：在 Premiere 選「檔案 &gt; 讀入」，會多一個序列，每張字卡是一段文字。陰影、描邊和底框帶不過去，要自己補。</li>
                  <li>位置或字形不對，就用 SRT：每一層的 .srt 讀入後拖到時間軸，各層存一個字幕軌樣式，下一支片直接套。</li>
                </ol>
              </div>
            </Advanced>
          )}
        </>,
      )}
      {!premiere && <div className="wizard-nav"><button className="btn" onClick={() => go(PROOF)} disabled={translating}><IconArrowLeft size={18} />回去看字幕</button><span /></div>}
    </section>
  );
}
