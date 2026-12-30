// SubtitlePreview 下方的快捷鍵提示、提示訊息、字幕樣式、對齊鏡頭與快捷鍵設定面板
import { Segmented } from "../components";
import { etaText } from "../lib/cutscan";
import type { GlossarySuggestion, ProofCue } from "../lib/proofread";
import { ACTION_GROUPS, ACTION_LABELS, type Action, type Bindings, type StoredShortcuts, formatBinding, saveShortcuts } from "../lib/shortcuts";
import type { CutScanView } from "../lib/useCutScan";
import { type AutoAlignState, type CutOpt, LOOKS, type PreviewLook } from "./previewHelpers";

export function PreviewControls({
  watching,
  typing,
  typingSub,
  keyOf,
  queueLength,
  panel,
  setPanel,
  scanning,
  scanStatus,
  scanPct,
  cutScan,
  video,
  tableUsable,
  tableCutsLength,
  auto,
  cues,
  undoAuto,
  markMsg,
  glossHint,
  glossAdded,
  onAddGlossary,
  setGlossAdded,
  setGlossHint,
  overlayName,
  look,
  setLookPart,
  autoAlign,
  cutOpt,
  cutRun,
  cutMsg,
  updateCutOpt,
  alignToCuts,
  stored,
  setStored,
  kysError,
  loadKys,
  bindings,
}: {
  watching: boolean;
  typing: number | null;
  typingSub: boolean;
  keyOf: (a: Action) => string;
  queueLength: number;
  panel: "none" | "keys" | "look" | "cuts";
  setPanel: (p: "none" | "keys" | "look" | "cuts") => void;
  scanning: boolean;
  scanStatus: CutScanView["status"] | undefined;
  scanPct: number;
  cutScan?: CutScanView;
  video: boolean;
  tableUsable: boolean;
  tableCutsLength: number;
  auto: AutoAlignState;
  cues: ProofCue[];
  undoAuto: () => void;
  markMsg: string | null;
  glossHint: GlossarySuggestion | null;
  glossAdded: string | null;
  onAddGlossary?: (s: GlossarySuggestion) => void;
  setGlossAdded: (s: string | null) => void;
  setGlossHint: (s: GlossarySuggestion | null) => void;
  overlayName?: { name?: string };
  look: PreviewLook;
  setLookPart: (p: Partial<PreviewLook>) => void;
  autoAlign: boolean;
  cutOpt: CutOpt;
  cutRun: { progress: number; abort: AbortController } | null;
  cutMsg: string | null;
  updateCutOpt: (p: Partial<CutOpt>) => void;
  alignToCuts: () => void;
  stored: StoredShortcuts | null;
  setStored: (s: StoredShortcuts | null) => void;
  kysError: string | null;
  loadKys: (f: File) => void;
  bindings: Bindings;
}) {
  return (
    <>
      {!watching && (
        <div className="key-hints" aria-label="常用快捷鍵">
          {typing !== null ? (
            <>
              <span className="mode-tag">改字中</span>
              <span>
                <kbd>↩</kbd> {typingSub ? "後面的字推到下一句" : "從游標切開"}
              </span>
              <span>
                開頭按 <kbd>⌫</kbd> {typingSub ? "這行收回上一句" : "併到上一句"}
              </span>
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> 上／下一句（行首 ← 、行尾 → 也可以）
              </span>
              <span>
                <kbd>Tab</kbd> 播這一句
              </span>
              <span>
                <kbd>Esc</kbd> 回到播放鍵
              </span>
            </>
          ) : (
            <>
              <span>
                <kbd>{keyOf("togglePlay")}</kbd> 播放
              </span>
              <span>
                <kbd>{keyOf("prevCuePlay")}</kbd>
                <kbd>{keyOf("nextCuePlay")}</kbd> 上／下一句
              </span>
              {queueLength > 0 && (
                <span>
                  <kbd>{keyOf("acceptSuggestion")}</kbd> 沒問題，下一句要確認的
                </span>
              )}
              <span>
                <kbd>{keyOf("toggleMark")}</kbd> 標記回來看
              </span>
            </>
          )}
          <span className="key-hints-actions">
            <button type="button" className={`chip-btn needs-keys ${panel === "keys" ? "on" : ""}`} onClick={() => setPanel(panel === "keys" ? "none" : "keys")}>
              ⌨︎ 快捷鍵
            </button>
            {scanning && (
              <button
                type="button"
                className="scan-chip"
                title={scanStatus === "paused" ? "已暫停，按一下打開對齊鏡頭" : `在背景分析整支影片的鏡頭切換，${etaText(cutScan?.etaSec ?? null)}`}
                onClick={() => setPanel("cuts")}
              >
                {scanStatus === "probing" ? "準備分析鏡頭" : `分析鏡頭 ${scanPct}%${scanStatus === "paused" ? "（暫停）" : ""}`}
              </button>
            )}
            {(video || tableUsable) && (
              <button type="button" className={`chip-btn ${panel === "cuts" ? "on" : ""}`} onClick={() => setPanel(panel === "cuts" ? "none" : "cuts")}>
                對齊鏡頭
              </button>
            )}
            <button type="button" className={`chip-btn ${panel === "look" ? "on" : ""}`} onClick={() => setPanel(panel === "look" ? "none" : "look")}>
              Aa 字幕樣式
            </button>
          </span>
        </div>
      )}
      {auto && (
        <p className={`auto-cut-msg ${auto.phase}`} role="status">
          {auto.text}
          {auto.phase === "waiting" && scanning && `（${scanPct}%）`}
          {auto.phase === "applied" && cues === auto.after && (
            <>
              {" · "}
              <button type="button" className="link-btn" onClick={undoAuto}>
                復原
              </button>
            </>
          )}
        </p>
      )}
      {(markMsg || glossHint || glossAdded) && (
        <div className="proof-msgs" role="status">
          {markMsg && <p className="proof-msg">{markMsg}</p>}
          {glossHint && (
            <p className="proof-msg gloss-hint">
              加進名詞表：<strong>{glossHint.line}</strong>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  onAddGlossary?.(glossHint);
                  setGlossAdded(glossHint.line);
                  setGlossHint(null);
                }}
              >
                加入
              </button>
              <button type="button" className="link-btn" onClick={() => setGlossHint(null)}>
                不用
              </button>
            </p>
          )}
          {glossAdded && <p className="proof-msg">已加進名詞表：{glossAdded}。下一集轉錄和校對都會用到。</p>}
        </div>
      )}
      {panel === "look" && overlayName && (
        <div className="look-controls">
          <p className="hint">字幕照「{overlayName.name ?? "這個風格"}」的大小、位置和底框畫；要改數字，回第 2 步打開「斷句規則」。</p>
          <label className="check inline">
            <input type="checkbox" checked={look.safeArea} onChange={(e) => setLookPart({ safeArea: e.target.checked })} />
            <span>顯示短影片遮擋區</span>
          </label>
        </div>
      )}
      {panel === "look" && !overlayName && (
        <div className="look-controls">
          <label className="mini">
            <span>字幕大小</span>
            <input type="range" min={3} max={10} step={0.5} value={look.size} onChange={(e) => setLookPart({ size: +e.target.value })} aria-label="字幕大小" />
          </label>
          <label className="mini">
            <span>離底部</span>
            <input type="range" min={2} max={45} step={1} value={look.position} onChange={(e) => setLookPart({ position: +e.target.value })} aria-label="字幕位置" />
          </label>
          <Segmented label="字幕樣式" value={look.look} onChange={(v) => setLookPart({ look: v })} options={LOOKS} />
          <label className="check inline">
            <input type="checkbox" checked={look.safeArea} onChange={(e) => setLookPart({ safeArea: e.target.checked })} />
            <span>顯示短影片遮擋區</span>
          </label>
        </div>
      )}
      {panel === "cuts" && (video || tableUsable) && (
        <div className="keys-panel cuts-panel">
          <p className="hint">
            把字幕的開始或結束貼到鏡頭切換的那一格。
            {cutScan && scanStatus !== "skipped" && scanStatus !== "failed"
              ? "選好影片時就在背景分析整支影片的畫面（影片不會上傳），分析好的部分按下去馬上完成。"
              : "只分析斷點附近的畫面，影片不會上傳。"}
            {cutScan && (autoAlign ? "這個風格進到校對時會自動對齊，可以在第 2 步「斷句規則」關掉。" : "想每次自動對齊，可以在第 2 步「斷句規則」打開「自動對齊鏡頭」。")}
          </p>
          {cutScan && (
            <p className="scan-status" role="status">
              {scanStatus === "probing" && "準備分析鏡頭…"}
              {scanStatus === "scanning" && `正在背景分析鏡頭：已完成 ${scanPct}%，${etaText(cutScan.etaSec)}。`}
              {scanStatus === "paused" && `已暫停分析鏡頭（完成 ${scanPct}%）。`}
              {scanStatus === "done" && `已分析整支影片，找到 ${tableCutsLength} 個鏡頭切換。`}
              {scanStatus === "failed" && `${cutScan.note ?? "沒辦法在背景分析畫面。"}${tableUsable ? "已分析的部分還是可以用。" : "按「開始對齊」會改成只看斷點附近的畫面（比較慢）。"}`}
              {scanStatus === "skipped" && cutScan.note}
              {(scanStatus === "scanning" || scanStatus === "paused") && (
                <button type="button" className="link-btn" onClick={() => (scanStatus === "paused" ? cutScan.resume() : cutScan.pause())}>
                  {scanStatus === "paused" ? "繼續分析" : "暫停分析"}
                </button>
              )}
            </p>
          )}
          <div className="look-controls">
            {!(tableUsable && scanStatus !== "failed") && (
              <label className="mini">
                <span>搜尋範圍：前後 {cutOpt.window} 秒</span>
                <input type="range" min={0.5} max={3} step={0.5} value={cutOpt.window} disabled={!!cutRun} onChange={(e) => updateCutOpt({ window: +e.target.value })} aria-label="搜尋範圍" />
              </label>
            )}
            <label className="mini">
              <span>最多移動 {cutOpt.maxMove} 秒</span>
              <input type="range" min={0.1} max={3} step={0.1} value={cutOpt.maxMove} disabled={!!cutRun} onChange={(e) => updateCutOpt({ maxMove: +e.target.value })} aria-label="最多移動" />
            </label>
            {cutRun ? (
              <button type="button" className="btn small" onClick={() => cutRun.abort.abort()}>
                停止（{Math.round(cutRun.progress * 100)}%）
              </button>
            ) : (
              <button type="button" className="btn small primary" onClick={alignToCuts}>
                開始對齊
              </button>
            )}
          </div>
          {cutOpt.maxMove > 0.5 && <p className="hint">移動超過半秒，字幕可能會比聲音早或晚出現。</p>}
          {cutMsg && <p className="key-msg">{cutMsg}</p>}
        </div>
      )}
      {panel === "keys" && (
        <div className="keys-panel">
          <div className="keys-head">
            <span>{stored ? `用你的 Premiere 設定：${stored.name}` : "用 Premiere 的預設鍵"}</span>
            <label className="btn small">
              上傳 Premiere 快捷鍵（.kys）
              <input type="file" accept=".kys,.xml,text/xml" hidden onChange={(e) => e.target.files?.[0] && loadKys(e.target.files[0])} />
            </label>
            {stored && (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  saveShortcuts(null);
                  setStored(null);
                }}
              >
                恢復預設
              </button>
            )}
          </div>
          {kysError && <p className="key-msg bad">{kysError}</p>}
          <p className="hint">
            Premiere 的「鍵盤快速鍵」視窗可以匯出 .kys 檔。瀏覽器不能倒著播，倒退鍵改成每按一次往回 2 秒。快速校對的鍵（沒問題、上／下一句並播放、標記、速度）不是 Premiere 的鍵；你的 .kys 把同一個鍵用在別的動作時，以你的檔案為準，這裡顯示實際的鍵。Premiere 的「加標記」會對到這裡的標記。
          </p>
          <div className="keys-grid">
            {ACTION_GROUPS.map((g) => (
              <div key={g.title}>
                <strong>{g.title}</strong>
                {g.actions.map((a) => (
                  <div key={a} className="keys-row">
                    <span>{ACTION_LABELS[a]}</span>
                    <span>
                      {bindings[a].length ? bindings[a].slice(0, 3).map((b, i) => <kbd key={i}>{formatBinding(b)}</kbd>) : <em>沒有設定</em>}
                      {stored?.found.includes(a) && (
                        <span className="from-file" title="來自你的 .kys">
                          ●
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
