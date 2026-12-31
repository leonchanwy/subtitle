// Transcribe 第 2 步「看一遍／整份清單」區塊
import type { ComponentProps, Dispatch, MutableRefObject, ReactNode, SetStateAction } from "react";
import { Advanced, Alert, Progress, Segmented, openKeys } from "../components";
import { IconArrowLeft, IconArrowRight, IconEye, IconList } from "../icons";
import CheckPanel from "../CheckPanel";
import type { Issue } from "../lib/checks";
import { aboutUsd } from "../lib/cost";
import { encodeWav } from "../lib/audio";
import { type Glossary, mergeEntries, saveGlossary } from "../lib/glossary";
import type { Output } from "../lib/output";
import { PASTED, type FreeEars, type FreeInput, freeAsk, promptCode } from "../lib/pipeline/freeCompose";
import type { Suspect } from "../lib/pipeline/suspect";
import type { Episode } from "../lib/pipeline/types";
import { type Preset, type PresetId, type SegmentOptions, autoCutAlignOf } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { formatClock, type TimeRange } from "../lib/ranges";
import type { Card } from "../lib/cards";
import type { ChunkResult } from "../lib/transcribe";
import type { CutScanView } from "../lib/useCutScan";
import type { WatchLog } from "../lib/watchLog";
import { hasAsked } from "./AskClaude";
import FreeFix from "./FreeFix";
import FreeMalay from "./FreeMalay";
import { withoutMalay } from "../lib/pipeline/freeMalay";
import HereNote, { onlyLooks } from "./HereNote";
import { fileKey } from "./HighlightsPanel";
import type { PendingNames } from "./NamesPanel";
import type { Premiere } from "./PremiereBack";
import SubtitlePreview, { type PreviewLook } from "./SubtitlePreview";
import { type ProofView, type SegMode, LOST_WARNING, earOf, freeAsked, keepFreeAsked } from "./transcribeParts";

type BetterEar = NonNullable<ComponentProps<typeof FreeFix>["better"]>;
type FullWay = NonNullable<ComponentProps<typeof FreeFix>["full"]>;

export function TranscribeProofStep({
  premiere, making, twoRows, view, setView, cues, watchDone, setWatchDone,
  sawAll, nextFromProof, running, newFlow, judged, pending, preset, presetId,
  testRanges, edits, downloadRunResult, unwritten, unwrittenWhy, fillUsd, fillMissing,
  runWarnings, runStale, aiName, effectiveMode, rerunClaude, result, episode,
  setJump, mode, oldSave, canFix, isDraft, freeSaid, composedBy, file, second,
  setSecond, betterEar, fullWay, setPayError, setFullError,  freeJob, canNote, freeOutput,
  takeFree, handEdited, fixing, setTurnedOn, turnedOn, canAskSuspects, suspectBox,
  freeWarn, seen, setSeen, namesPanel, progress, stage, leaveNote, abortRef,
  error, issues, checkTimes, take, okCues, setOkCues, watched, setWatched,
  suspects, nameGroupsLen, canUndoRename, askLang, pendingNames, proofNext, translating, canMalay,
  malayNext, onCues, samples, segOpt, look, setLook, kind, jump, shortCards,
  usesRoles, cutScan, cutAligned, setCutAligned, renamed, glossary, setGlossaryState,
  overCount, openRules, changeSeg, okToResegment, episodePeople, malaySaid, malayGo,
  takeMalay, go,
}: {
  premiere: Premiere | null; making: boolean; twoRows: boolean; view: ProofView; setView: (v: ProofView) => void;
  cues: ProofCue[]; watchDone: boolean; setWatchDone: (v: boolean) => void; sawAll: boolean;
  nextFromProof: () => void; running: boolean; newFlow: boolean; judged: number; pending: number;
  preset: Preset; presetId: PresetId; testRanges: TimeRange[] | null; edits: ProofCue[] | null;
  downloadRunResult: () => void; unwritten: string[]; unwrittenWhy: string; fillUsd: number | null;
  fillMissing: () => Promise<void>; runWarnings: string[]; runStale: boolean; aiName: string;
  effectiveMode: SegMode; rerunClaude: () => Promise<void>; result: ChunkResult; episode: Episode | null;
  setJump: Dispatch<SetStateAction<{ i: number; n: number } | undefined>>; mode: SegMode;
  oldSave: MutableRefObject<boolean>; canFix: boolean; isDraft: boolean; freeSaid: string | null;
  composedBy: { model: string } | undefined; file: File; second: ChunkResult | null;
  setSecond: Dispatch<SetStateAction<ChunkResult | null>>; betterEar: BetterEar | false | null;
  fullWay: FullWay | false | null; setPayError: (v: string) => void; setFullError: (v: string) => void;
  freeJob: (two: ChunkResult) => Promise<{ input: FreeInput; ears: FreeEars; output: Output }>;
  canNote: (o: Output) => boolean; freeOutput: Output; takeFree: (text: string, all: boolean) => Promise<void>;
  handEdited: boolean; fixing: boolean; setTurnedOn: (v: boolean) => void; turnedOn: boolean | null;
  canAskSuspects: boolean; suspectBox: (later: boolean) => ReactNode; freeWarn: string;
  seen: number; setSeen: (t: number) => void; namesPanel: (flat: boolean) => ReactNode;
  progress: number; stage: string | null; leaveNote: ReactNode; abortRef: MutableRefObject<AbortController | null>;
  error: ReactNode; issues: Issue[]; checkTimes: number[]; take: number;
  okCues: ReadonlySet<string>; setOkCues: Dispatch<SetStateAction<ReadonlySet<string>>>;
  watched: WatchLog; setWatched: Dispatch<SetStateAction<WatchLog>>; suspects: Suspect[];
  nameGroupsLen: number; canUndoRename: boolean; askLang: boolean; pendingNames: PendingNames;
  proofNext: { label: string; icon: ReactNode; hint?: string };
  translating: boolean; canMalay: boolean; malayNext: () => void;
  onCues: (next: ProofCue[]) => void; samples: MutableRefObject<Float32Array | null>;
  segOpt: SegmentOptions; look: PreviewLook; setLook: (l: PreviewLook) => void;
  kind: "long" | "short"; jump: { i: number; n: number } | undefined;
  shortCards: Card[]; usesRoles: boolean; cutScan: CutScanView; cutAligned: number | null;
  setCutAligned: (n: number | null) => void; renamed: { cues: ProofCue[] } | undefined;
  glossary: Glossary; setGlossaryState: (g: Glossary) => void; overCount: number;
  openRules: () => void; changeSeg: (p: Partial<SegmentOptions>) => void; okToResegment: () => boolean;
  episodePeople: string[]; malaySaid: string | null; malayGo: boolean;
  takeMalay: (next: ProofCue[], said: string | null) => void; go: (n: number) => void;
}) {
  return (
    <section className={`card wizard-card wide ${premiere ? "from-premiere" : ""} ${making ? "narrow" : ""}`} aria-label="看一遍">
      {premiere && !making && (
        <div className="premiere-head">
          {twoRows ? (
            <h2 className="wizard-title">整份清單</h2>
          ) : (
            <Segmented
              label="怎麼看"
              value={view}
              options={[
                { value: "watch", label: "邊播邊看" },
                { value: "list", label: "整份清單" },
              ]}
              onChange={(v) => {
                (document.activeElement as HTMLElement | null)?.blur?.();
                setView(v);
              }}
            />
          )}
          <span className="result-note">{cues.length} 句</span>
          {!(view === "watch" && watchDone) && (
            <button
              type="button"
              className={view === "list" ? "btn primary" : "btn watch-quiet"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                (document.activeElement as HTMLElement | null)?.blur?.();
                nextFromProof();
              }}
              disabled={running}
            >
              {view === "list" || sawAll ? "放回 Premiere" : "沒看完，先放回"}
            </button>
          )}
        </div>
      )}
      {!premiere && (
        <div className="wizard-head">
          <h2 className="wizard-title">{view === "watch" ? "看一遍" : "整份清單"}</h2>
          <span className="result-note">
            {view === "watch"
              ? `${cues.length} 句`
              : newFlow && judged
                ? `AI 已經處理好 ${cues.length} 句，${pending ? `剩 ${pending} 句沒把握，請你聽一下` : "沒有要看的句子"}`
                : `${cues.length} 句${pending ? `，${pending} 句要你看` : ""}`}
            {" · "}
            {preset.label}
            {testRanges ? ` · 只跑了 ${testRanges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}` : ""}
            {edits && view === "list" ? " · 有修改" : ""}
          </span>
          {!twoRows && (
            <button
              type="button"
              className="btn small view-switch"
              onClick={(e) => {
                e.currentTarget.blur();
                setView(view === "watch" ? "list" : "watch");
              }}
            >
              {view === "watch" ? <IconList size={16} /> : <IconEye size={16} />}
              {view === "watch" ? "整份清單" : "看一遍"}
            </button>
          )}
        </div>
      )}
      {testRanges && (
        <div className="test-result" role="status">
          <p>
            <strong>測試模式</strong>：只跑了 {testRanges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}。下載測試結果檔交給 Claude 看，裡面有各家聽到的、哪裡不一樣、最後每句怎麼寫、為什麼，和實際花費（不含任何 API key）。
          </p>
          <button className="btn primary" onClick={downloadRunResult}>下載測試結果檔</button>
        </div>
      )}
      {unwritten.length > 0 && !running && (
        <Alert kind="warn">
          有 {unwritten.length} 句還沒寫成，現在先放轉錄的原文{unwrittenWhy ? `（${unwrittenWhy}）` : ""}。可以只補這幾句{fillUsd != null ? `，${aboutUsd(fillUsd)}` : ""}，其他句和你改過的都不動。
          <button className="btn small" style={{ marginLeft: 8 }} onClick={fillMissing}>補寫這 {unwritten.length} 句</button>
        </Alert>
      )}
      {runWarnings.filter((w) => !(unwritten.length && LOST_WARNING.test(w))).map((w) => <Alert key={w} kind="warn">{w}</Alert>)}
      {runStale && (
        <Alert kind="info">
          你改了斷句設定，要重新交給 {aiName} 才會照新的設定斷句（用已經轉錄好的結果，不用重新轉錄）。
          <button className="btn small" style={{ marginLeft: 8 }} disabled={running || effectiveMode !== "opus"} onClick={rerunClaude}>重新交給 {aiName}</button>
        </Alert>
      )}
      {result.here && !episode && <HereNote here={result.here} cues={cues} onJump={(i) => (setView("list"), setJump((j) => ({ i, n: (j?.n ?? 0) + 1 })))} onOwn={() => openKeys()} />}
      {mode === "opus" && !episode && !result.here && !running && (
        <Alert kind="info">
          {oldSave.current && edits ? "這是舊版存的字幕，沒有各家版本和判斷理由的資料；想用新流程就重新交給 AI。" : "現在是依停頓斷句的結果。"}
          {effectiveMode !== "opus" && "填好 Claude 的 key 就可以交給 Claude 判斷。"}
          <button className="btn small" style={{ marginLeft: 8 }} disabled={effectiveMode !== "opus"} onClick={rerunClaude}>重新交給 {aiName}</button>
        </Alert>
      )}
      {canFix && premiere && (making || isDraft || freeSaid || composedBy?.model === PASTED) && (
        <FreeFix
          key={`free${fileKey(file)}`}
          id={`free:${fileKey(file)}`}
          file={file}
          cues={cues}
          second={second}
          onSecond={(r) => setSecond((now) => (now?.by ? now : r))}
          mac={premiere.session.from === "local" || premiere.session.second ? premiere.session : null}
          {...(premiere.session.second ? { macBy: premiere.session.second } : {})}
          panel={premiere.session}
          {...(betterEar ? { better: betterEar } : {})}
          {...(fullWay ? { full: fullWay } : {})}
          onStart={() => {
            setPayError("");
            setFullError("");
          }}
          ask={async () => {
            const job = await freeJob(second!);
            const p = await freeAsk(job.input, job.ears);
            const { terms, names, brands, replacements, show, topic } = job.input;
            keepFreeAsked(promptCode(p), { ear: earOf(second!), set: { terms, names, brands, replacements, show, topic } });
            return p;
          }}
          {...(canNote(freeOutput) ? { notes: premiere.session.notes, onNotes: premiere.setNotes } : {})}
          knows={(code) => !!second && freeAsked.get(code)?.ear === earOf(second)}
          take={takeFree}
          edited={handEdited}
          paidFirst={premiere.session.way}
          onPaidFirst={(how) => premiere.note({ way: undefined, tried: how === "free" ? undefined : how })}
          tried={premiere.session.tried === true ? "paid" : premiere.session.tried || undefined}
          on={fixing}
          onTurn={(on) => {
            setTurnedOn(on);
            premiere.note({ self: !on });
          }}
          extra={canAskSuspects && (view === "list" || !hasAsked(`suspect:${fileKey(file)}`)) ? suspectBox(false) : undefined}
          warn={freeWarn}
          offer={view === "list" || seen > 30}
          done={isDraft || (fixing && turnedOn) ? null : (freeSaid ?? "")}
        />
      )}
      {view === "list" && !making && namesPanel(false)}
      {running && !(fullWay && fullWay.running) && (
        <div className="rerun-progress">
          <Progress value={progress} label={stage ?? ""} />
          {leaveNote}
          <button className="btn small" onClick={() => abortRef.current?.abort()}>停止</button>
        </div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {!making && (
        <>
          {view === "list" && <CheckPanel issues={issues} times={checkTimes} manual={!!preset.malay} clear={episode ? undefined : onlyLooks(result.here)} onJump={(i) => setJump((j) => ({ i, n: (j?.n ?? 0) + 1 }))} />}
          <SubtitlePreview
            key={take}
            watch={view === "watch" ? { onFinished: setWatchDone, raw: !newFlow && (premiere ? premiere.session.from !== "timeline" : !!result.here), issues, seen, onSeen: setSeen, intro: nameGroupsLen || canUndoRename ? namesPanel(true) : null, names: nameGroupsLen ? pendingNames : undefined, ok: okCues, onOk: (k) => setOkCues((s) => new Set(s).add(k)), askLang, log: watched, onLog: setWatched, ...(canAskSuspects ? { suspects, ...(premiere && !hasAsked(`suspect:${fileKey(file)}`) ? {} : { helper: suspectBox(false) }), later: suspectBox(true) } : {}), next: { ...proofNext, onClick: nextFromProof, disabled: running || translating, ...(canMalay ? { also: { label: "做成雙語，再放回", onClick: malayNext } } : {}), noSkip: !!premiere } } : undefined}
            file={file}
            cues={cues}
            words={result.words}
            onChange={onCues}
            frames={premiere?.session ?? null}
            fallbackAudio={() => (samples.current ? encodeWav(samples.current) : null)}
            minDuration={segOpt.minDuration}
            look={look}
            onLook={setLook}
            kind={kind}
            maxChars={segOpt.maxChars}
            jumpTo={jump}
            overlay={preset.look && !twoRows ? { look: preset.look, cards: shortCards, roles: usesRoles, name: preset.label } : undefined}
            cutScan={cutScan}
            autoAlign={autoCutAlignOf(preset)}
            aligned={cutAligned !== null}
            onAligned={setCutAligned}
            changed={renamed}
            glossary={glossary}
            onAddGlossary={(g) => {
              const next = mergeEntries(glossary, [{ group: g.group, zh: g.right, ms: "", misheard: [g.wrong] }], "merge").glossary;
              setGlossaryState(next);
              saveGlossary(presetId, next);
            }}
          />
          {view === "list" && !twoRows && (
            <Advanced title="斷句設定" summary={`每句最多 ${segOpt.maxChars} 字、${segOpt.maxDuration} 秒${overCount ? ` · ${overCount} 句超過字數` : ""}`}>
              {newFlow ? (
                <p className="hint">
                  這份字幕已經寫好了。想讓每句短一點、長一點：先改字幕規則，再按「只重寫字幕」。
                  <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={openRules} disabled={running}>去改字幕規則</button>
                </p>
              ) : (
                <div className="seg-controls">
                  <label className="mini"><span>每句最多 {segOpt.maxChars} 字</span><input type="range" min={kind === "short" ? 4 : 8} max={kind === "short" ? 16 : 30} value={segOpt.maxChars} onChange={(e) => changeSeg({ maxChars: +e.target.value, idealChars: Math.max(3, Math.round(+e.target.value * 0.5)) })} aria-label="每句最多字數" /></label>
                  <label className="mini"><span>每句最長 {segOpt.maxDuration} 秒</span><input type="range" min={1} max={8} step={0.5} value={segOpt.maxDuration} onChange={(e) => changeSeg({ maxDuration: +e.target.value })} aria-label="每句最長秒數" /></label>
                  <label className="check inline"><input type="checkbox" checked={segOpt.fillGap > 0} onChange={(e) => changeSeg({ fillGap: e.target.checked ? 0.6 : 0 })} /><span>字幕一句接一句</span></label>
                  <label className="check inline"><input type="checkbox" checked={segOpt.punct !== "keep"} onChange={(e) => changeSeg({ punct: e.target.checked ? (preset.punct === "keep" ? "ccy" : preset.punct) : "keep" })} /><span>拿掉標點</span></label>
                  {edits && !newFlow && <button className="btn small" onClick={() => okToResegment()}>恢復自動斷句</button>}
                </div>
              )}
            </Advanced>
          )}
          {canMalay && view === "list" && (
            <FreeMalay key={`malay${fileKey(file)}`} id={`malay:${fileKey(file)}`} cues={cues} presetId={presetId} glossary={glossary} people={episodePeople} said={malaySaid} start={malayGo} onTake={takeMalay} onRemove={() => takeMalay(withoutMalay(cues), null)} disabled={running} />
          )}
          {!premiere && (
            <div className="wizard-nav">
              <button className="btn" onClick={() => go(1)} disabled={running}><IconArrowLeft size={18} />回到準備</button>
              {view === "list" ? (
                <button className="btn primary" onMouseDown={(e) => e.preventDefault()} onClick={() => { (document.activeElement as HTMLElement | null)?.blur?.(); nextFromProof(); }} disabled={running}>
                  {proofNext.label}<IconArrowRight size={18} />
                </button>
              ) : (
                <span />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
