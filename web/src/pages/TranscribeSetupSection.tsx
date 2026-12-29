// Transcribe 第 1 步「準備」上半部與底部按鈕區（待續卡片、檔案選取、片種／風格／做法、NeedKeys、開始按鈕）
import { type MutableRefObject, type ReactNode, useState } from "react";
import { Alert, FileDrop, NeedKeys, Segmented, openKeys } from "../components";
import { IconClock, IconEye, IconFilm, IconGear, IconGlobe, IconPerson, IconPlay, IconPortrait, IconReplay, IconSparkle, IconStyle } from "../icons";
import { aboutUsd } from "../lib/cost";
import { type Glossary, episodeNames } from "../lib/glossary";
import type { HistoryEntry } from "../lib/history";
import { panelInstead, setOwn } from "../lib/keys";
import type { EpisodeNotes } from "../lib/notes";
import { type Output, lastTranslation, outputName } from "../lib/output";
import type { PendingRun } from "../lib/pending";
import { type FlowPlan, PLAN_LABEL } from "../lib/pipeline/deps";
import { type Preset, type PresetId, getPreset, pickedKey } from "../lib/presets";
import type { ProviderDef } from "../lib/transcribe";
import type { ScriptState } from "../lib/script";
import type { SavedWork } from "../lib/work";
import { clearWork, formatTime, loadWork, sameFile, savedSrt, savedTime, workName } from "../lib/work";
import { downloadText } from "../lib/srt";
import { formatClock, type TimeRange } from "../lib/ranges";
import type { EarReady } from "../lib/localEar";
import { madeBefore, openEntry } from "../lib/reopen";
import EpNotes from "./EpNotes";
import OutputPick from "./OutputPick";
import RunSteps, { type RunStage } from "./RunSteps";
import ScriptPanel from "./ScriptPanel";
import { LocalEarErrorHint } from "./HereNote";
import { EarLine, KEY_NAME, KINDS, LONG_CARDS, PROOF, SHORT_CARDS, SHORT_PICKED_KEY, WAITS, lastPresetOf, store, type SegMode } from "./transcribeParts";
import type { WaitChoice } from "../lib/pending";

export type ModeCardItem = { m: SegMode; plan?: FlowPlan; icon: ReactNode; label: string; tip: string; price: string; best?: boolean };

export function TranscribeSetupSection({
  running, halfway, file, resume, setResume, made, setMade, local, ear, earNames,
  paying, autoKind, saveNowRef, names, setNames, topic, setTopic, script, setScript, notes, onNotes,
  usedForRef, setFile, reachableRef, setResult, setEdits, setEpisode, setRunMeta, setRangesText,
  restore, resumePending, dropPending, askStyle, askLong, unknownShort, kind, presetId, preset,
  pickPreset, pickable, out, setOut, effectiveMode, mode, composing, canTranscribe, glossary,
  keys, premiere, setupOpen, setSetupOpen, shownPlan, wait, setWait, cost, planPrice,
  ranges, parsedRangesErrors, budgetText, budget, shownCards, otherPicked, otherOpen,
  setShowOther, pickMode, planKey, plan, flex, setFlex, providerSection,
  provider, lackAi, wantPlan, fallbackNotes, canLeave, runStage, vague, progress, stage,
  useThird, listenBy, leaveNote, error, paidNote, canRewrite, outStale, newNames, recut,
  rewriteUsd, runMinutes, againUsd, rerunClaude, result, go, abortRef, ready, run,
}: {
  running: boolean; halfway: PendingRun[]; file: File | null; resume: SavedWork | null;
  setResume: (w: SavedWork | null) => void; made: HistoryEntry | null; setMade: (h: HistoryEntry | null) => void;
  local: boolean; ear: EarReady | null; earNames: string[]; paying: number | null;
  autoKind: MutableRefObject<boolean>; saveNowRef: MutableRefObject<(() => void) | null>;
  names: string; setNames: (v: string) => void; topic: string; setTopic: (v: string) => void;
  script: ScriptState | null; setScript: (s: ScriptState | null) => void;
  /** 這集的剪輯腳本或現場文字稿；這個做法用不到就沒有 onNotes */
  notes?: EpisodeNotes; onNotes?: (n: EpisodeNotes | undefined) => void;
  usedForRef: MutableRefObject<{ file: File; names: string; topic: string; script: ScriptState | null } | null>;
  setFile: (f: File | null) => void; reachableRef: MutableRefObject<number>;
  setResult: (v: null) => void; setEdits: (v: null) => void; setEpisode: (v: null) => void; setRunMeta: (v: null) => void;
  setRangesText: (v: string) => void;
  restore: (w: SavedWork, f: File) => void; resumePending: (p: PendingRun, f: File) => void; dropPending: (p: PendingRun) => Promise<void>;
  askStyle: boolean; askLong: boolean; unknownShort: boolean; kind: "long" | "short"; presetId: PresetId; preset: Preset;
  pickPreset: (id: PresetId) => void; pickable: Preset[]; out: Output; setOut: (o: Output) => void;
  effectiveMode: SegMode; mode: SegMode; composing: boolean; canTranscribe: boolean; glossary: Glossary;
  keys: import("../lib/keys").Keys; premiere: unknown; setupOpen: boolean; setSetupOpen: (v: boolean) => void;
  shownPlan: FlowPlan; wait: WaitChoice; setWait: (v: WaitChoice) => void;
  cost: { total: number } | null; planPrice: (p: "best" | "saver") => string;
  ranges: TimeRange[] | null; parsedRangesErrors: string[]; budgetText: string; budget: number | null;
  shownCards: ModeCardItem[]; otherPicked: boolean; otherOpen: boolean;
  setShowOther: (v: boolean) => void; pickMode: (m: SegMode, p?: FlowPlan) => void;
  planKey: (p: FlowPlan) => "openai" | "google" | "anthropic"; plan: FlowPlan; flex: boolean; setFlex: (v: boolean) => void;
  providerSection: ReactNode;
  provider: ProviderDef; lackAi: boolean; wantPlan: FlowPlan; fallbackNotes: string[];
  canLeave: boolean; runStage: RunStage; vague: boolean; progress: number; stage: string | null;
  useThird: boolean; listenBy: "openai" | "gemini" | null; leaveNote: ReactNode; error: ReactNode; paidNote: boolean;
  canRewrite: boolean; outStale: boolean; newNames: string[]; recut: boolean;
  rewriteUsd: number | null; runMinutes: number | null; againUsd: number | null;
  rerunClaude: () => Promise<void>; result: unknown; go: (n: number) => void;
  abortRef: MutableRefObject<AbortController | null>; ready: boolean; run: () => Promise<void>;
}) {
  const [pasting, setPasting] = useState<string | null>(null);
  return (
    <section className="card wizard-card" aria-label="準備">
      {!running &&
        halfway
          .filter((p) => !p.premiere && (!file || sameFile(file, p)))
          .map((p) => {
            const jobs = Object.values(p.jobs);
            const rdy = p.parked && jobs.length > 0 && jobs.every((j) => j.text !== undefined);
            return (
              <div className="resume-card" role="status" key={p.key}>
                <p>
                  <strong>{rdy ? "AI 已經寫好了，要拿回來嗎？" : "上次做到一半，要接著做嗎？"}</strong>
                  <br />
                  {p.fileName}・{p.parked ? "已經送去給 AI 寫了，接著做不用再付錢" : jobs.length ? "已經轉錄好、AI 寫了一部分，接著做只付剩下的" : "已經轉錄好，接著做不用再付轉錄的錢"}
                </p>
                <div className="actions">
                  {file ? (
                    <button className="btn primary" onClick={() => resumePending(p, file)}>接著做</button>
                  ) : (
                    <label className="btn primary">
                      選同一支影片，接著做
                      <input type="file" hidden aria-label="選同一支影片，接著做" accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) resumePending(p, f); }} />
                    </label>
                  )}
                  <button className="btn" onClick={() => void dropPending(p)}>不用了</button>
                </div>
              </div>
            );
          })}
      {made && file && !running && (
        <div className="resume-card" role="status">
          <p><strong>這支影片做過了，要接著那一份嗎？</strong><br />{made.title}・{made.lines} 句・{formatTime(made.updatedAt)} 改的</p>
          <div className="actions">
            <button className="btn primary big" onClick={async () => { if (!(await openEntry(made).catch((x: Error) => window.alert(x.message)))) return; const w = loadWork(); if (w) restore(w, file); }}>
              <IconPlay size={20} />接著那一份{local ? "" : "，不用再付錢"}
            </button>
          </div>
        </div>
      )}
      {resume && !(made && file) && !running && (
        <div className="resume-card" role="status">
          <p><strong>要接著上次的工作嗎？</strong><br />{resume.fileName}・{resume.cues.length} 句・{savedTime(resume)} 自動存的{resume.downloaded ? "" : "（還沒下載）"}</p>
          <div className="actions">
            {file && sameFile(file, resume) ? (
              <button className="btn primary big" onClick={() => restore(resume, file)}><IconPlay size={20} />接著上次的字幕</button>
            ) : (
              <label className="btn primary">
                選同一支影片，接著校對
                <input type="file" hidden accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; if (!sameFile(f, resume) && !window.confirm(`這支檔案和上次的「${resume.fileName}」不一樣，還是要用它接著校對嗎？`)) return; restore(resume, f); }} />
              </label>
            )}
            <button className="btn" onClick={() => downloadText(savedSrt(resume), `${workName(resume)}.srt`)}>下載那份字幕</button>
            <button className="btn" onClick={() => { if (!window.confirm("確定不要上次的字幕了嗎？刪掉就找不回來。")) return; if (loadWork()?.id === resume.id) clearWork(); setResume(null); }}>不用了</button>
          </div>
        </div>
      )}
      <div className="prep">
        <FileDrop
          accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
          label="選擇剪好的影片或音檔" hint="拖進來或點一下" file={file} compact={!!file}
          onFile={(f) => {
            if (running || paying !== null) return;
            autoKind.current = !!f;
            saveNowRef.current?.();
            const w = loadWork();
            setResume(f && w && sameFile(f, w) ? w : resume);
            setMade(null);
            if (f && !(w && sameFile(f, w))) void madeBefore(f).then(setMade);
            const last = usedForRef.current;
            if (f && last && !(f.name === last.file.name && f.size === last.file.size)) {
              if (names === last.names) setNames("");
              if (topic === last.topic) setTopic("");
              if (script === last.script) setScript(null);
            }
            setFile(f);
            reachableRef.current = 1;
            setResult(null); setEdits(null); setEpisode(null); setRunMeta(null); setRangesText("");
          }}
        />
        {file && ((askStyle && kind === "short") || unknownShort) && (
          <div className="names-field">
            <span className="names-label"><IconPortrait size={20} /><span>這支短片是？</span></span>
            <div className={`output-cards ${unknownShort ? "" : "two"}`} role="radiogroup" aria-label="這支短片是哪一種">
              {SHORT_CARDS.filter((c) => c.id !== "long" || unknownShort).map((c) => (
                <button key={c.id} type="button" role="radio" aria-checked={c.id === "long" ? kind === "long" : presetId === c.id} className={`output-card ${(c.id === "long" ? kind === "long" : presetId === c.id) ? "selected" : ""}`} disabled={running} onClick={() => { pickPreset(c.id === "long" ? lastPresetOf("long") : c.id); if (c.id !== "long") store(SHORT_PICKED_KEY, "on"); }}>
                  {c.icon}<strong>{c.label}</strong><small>{c.tip}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        {file && !local && askLong && kind === "long" && !unknownShort && (
          <div className="names-field">
            <span className="names-label"><IconFilm size={20} /><span>這支長片是？</span></span>
            <div className="output-cards two" role="radiogroup" aria-label="這支長片是哪一種">
              {LONG_CARDS.map((c) => (
                <button key={c.id} type="button" role="radio" aria-checked={presetId === c.id} className={`output-card ${presetId === c.id ? "selected" : ""}`} disabled={running} onClick={() => { store(pickedKey("long"), "1"); pickPreset(c.id); }}>
                  {c.icon}<strong>{c.label}</strong><small>{c.tip}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="names-field">
          <span className="names-label"><IconGlobe size={20} /><span>字幕要什麼語言？</span></span>
          <OutputPick value={out} last={() => lastTranslation(presetId)} onChange={setOut} disabled={running} {...(local ? { onlySource: true } : {})} />
          {!local && (mode === "rule" || (effectiveMode === "rule" && canTranscribe)) && out.kind !== "source" && <p className="fallback-note">「依停頓斷句」不經過 AI，只能出原文。要中文或翻譯，請到「改設定」選別的做法。</p>}
          {effectiveMode === "opus" && !composing && out.kind === "zh" && <p className="fallback-note">Claude 分步寫的是原文，外語句的中文要到下載頁再翻一次。要一次寫成中文，請到「改設定」選「最準確」。</p>}
        </div>
        <div className="names-field">
          <label className="names-label"><IconPerson size={20} /><span>誰在片裡？</span></label>
          <input value={names} onChange={(e) => setNames(e.target.value)} disabled={running} placeholder="來賓的名字，用逗號分開（最常被聽錯）" aria-label="這一集的人名" />
          {episodeNames(names).length > 2 && <p className="name-chips" aria-label={`填了 ${episodeNames(names).length} 個名字`}>{episodeNames(names).map((n) => <span key={n}>{n}</span>)}</p>}
          <ScriptPanel script={script} onScript={setScript} glossary={glossary} keys={keys} names={names} onNames={setNames} disabled={running} />
          {file && !local && !running && onNotes && <EpNotes who="OpenAI" notes={notes} onNotes={onNotes} pasting={pasting} setPasting={setPasting} />}
        </div>
        {!premiere && <EarLine local={local} ear={ear} running={running} to={earNames} onOwn={() => openKeys()} onLocal={() => setOwn(false)} />}
        <button type="button" className="setup-line" aria-expanded={setupOpen} onClick={() => setSetupOpen(!setupOpen)} disabled={running}>
          <span><IconStyle size={18} />{preset.label}</span>
          <span><IconSparkle size={18} />{local ? "這台電腦聽" : mode === "rule" ? "依停頓斷句" : shownPlan === "steps" ? "Claude 分步" : PLAN_LABEL[shownPlan]}</span>
          {!local && mode === "opus" && shownPlan === "best" && <span><IconClock size={18} />{WAITS.find((w) => w.value === wait)!.done}</span>}
          {local ? <strong>免費</strong> : cost && <strong>{!canTranscribe && !keys.openai && mode === "opus" && (shownPlan === "best" || shownPlan === "saver") ? planPrice(shownPlan).trim() : aboutUsd(cost.total).trim()}</strong>}
          <span className="setup-more"><IconGear size={18} />{setupOpen ? "收起" : "改設定"}</span>
        </button>
        {!setupOpen && (ranges || parsedRangesErrors.length > 0 || (!local && budgetText.trim())) && (
          <div className="setup-notes">
            {parsedRangesErrors.length > 0 ? <Alert kind="error">「只跑這幾段」：{parsedRangesErrors.join(" ")}</Alert> : ranges && <Alert kind="warn">只跑 {ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}，不是整集。</Alert>}
            {!local && budgetText.trim() !== "" && (budget == null ? <Alert kind="error">費用上限「{budgetText}」看不懂，這次沒有上限。請填數字，例如 2。</Alert> : <Alert kind="info">最多花 US${budget}。</Alert>)}
          </div>
        )}
        {setupOpen && (
          <div className="prep-setup">
            <div className="option-rows prep-rows">
              <div className="option-row"><span className="option-label">片種</span><div className="preset-pick"><Segmented label="片種" value={kind} onChange={(k) => pickPreset(lastPresetOf(k))} disabled={running} options={KINDS} /></div></div>
              <div className="option-row"><span className="option-label">風格</span><div className="preset-pick"><Segmented label="風格" value={presetId} onChange={(id) => (store(pickedKey(getPreset(id).kind), "1"), pickPreset(id))} disabled={running} options={pickable.map((p) => ({ value: p.id, label: p.label }))} /><small className="hint">{preset.desc}</small></div></div>
              {!local && (
                <div className="option-row">
                  <span className="option-label">做法</span>
                  <div>
                    <div className="mode-cards" role="radiogroup" aria-label="斷句方式">
                      {shownCards.map((o) => {
                        const on = mode === o.m && (!o.plan || shownPlan === o.plan);
                        const lack = o.plan && !on && !keys[planKey(o.plan)] ? KEY_NAME[planKey(o.plan)] : null;
                        return (
                          <button key={o.plan ?? o.m} type="button" role="radio" aria-checked={on} className={`mode-card ${on ? "selected" : ""}`} onClick={() => pickMode(o.m, o.plan)} disabled={running}>
                            {o.icon}<span><span className="mode-label">{o.label}{o.best && <span className="pill accent">推薦</span>}</span><small>{o.tip}{lack && `・要 ${lack} key`}</small><small className="price">{o.price}</small></span>
                          </button>
                        );
                      })}
                    </div>
                    {composing && plan === "saver" && (
                      <label className="switch-row flex-row">
                        <input type="checkbox" role="switch" checked={flex} onChange={(e) => setFlex(e.target.checked)} disabled={running} aria-label="不趕時間，AI 寫字幕半價" />
                        <span>不趕時間，寫字幕那段半價<small>同一個模型、一樣準，但要等比較久（每 4 分鐘影片可能等 1–15 分鐘）。要 Gemini 付費額度；太擠會自動改回原價。</small></span>
                      </label>
                    )}
                    {mode === "opus" && shownPlan === "best" && (
                      <div className="wait-pick">
                        <Segmented label="什麼時候要" value={wait} onChange={setWait} disabled={running} options={WAITS} />
                        <small className="hint">{WAITS.find((w) => w.value === wait)!.hint}</small>
                      </div>
                    )}
                    {!otherPicked && (
                      <button type="button" className="link-btn" aria-expanded={otherOpen} onClick={() => setShowOther(!otherOpen)} disabled={running}>
                        {otherOpen ? "收起其他做法" : "其他做法（Claude Opus 分步、依停頓）"}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            {providerSection}
          </div>
        )}
      </div>
      {!local && <NeedKeys ids={[...new Set([...(provider.needsEndpoint ? [provider.keyId, "azureEndpoint" as const] : [provider.keyId]), ...(lackAi ? [planKey(wantPlan)] : [])])]}>{!Object.values(keys).some(Boolean) && panelInstead()}</NeedKeys>}
      {fallbackNotes.map((n) => <p key={n} className="fallback-note">{n}</p>)}
      {running && <RunSteps canLeave={canLeave} stage={runStage} progress={vague ? null : progress} label={stage ?? ""} local={local} third={!local && (useThird || !!listenBy)} write={!local && effectiveMode === "opus" ? (composing ? "AI 寫字幕" : "Claude 判斷") : null} />}
      {leaveNote}
      {error && <Alert kind="error">{error}</Alert>}
      {error && local && !running && <LocalEarErrorHint onOwn={() => openKeys()} />}
      {paidNote && !running && <Alert kind="info">已經轉錄好的部分有留著。不改設定再按一次「開始做字幕」會接著做，那部分不用再付錢。</Alert>}
      {canRewrite && !running && (
        <div className="rewrite-card">
          <span>
            <strong>{outStale ? `輸出語言改成「${outputName(out)}」了？` : newNames.length ? `補了人名「${newNames.join("、")}」？` : "只想改人名或字幕寫法？"}</strong>
            <small>{recut ? "用已經轉錄好的結果重寫；做法或斷句和上次不同，第三家（GPT Transcribe）可能要再聽一次" : "用已經轉錄好的結果重寫就好，不再付轉錄費"}{rewriteUsd != null && runMinutes ? `，${recut ? "最多" : ""}${aboutUsd(rewriteUsd + (againUsd ?? 0)).trim()}` : ""}。</small>
          </span>
          <button className={newNames.length || outStale ? "btn primary" : "btn"} onClick={rerunClaude}>只重寫字幕</button>
        </div>
      )}
      <div className="wizard-nav">
        {result && !running ? <button className="btn" onClick={() => go(PROOF)}><IconEye size={18} />回去看字幕</button> : <span />}
        {!file && !running && <span className="run-need">先放影片或錄音</span>}
        {running ? (
          <button className="btn" onClick={() => abortRef.current?.abort()}>停止</button>
        ) : (
          <button className={canRewrite && (newNames.length || outStale) ? "btn" : "btn primary big"} disabled={!ready} onClick={run}>
            {result ? <IconReplay size={20} /> : <IconPlay size={20} />}
            {ranges && effectiveMode === "opus" ? "開始測試這幾段" : result ? "重新做一次" : "開始做字幕"}
          </button>
        )}
      </div>
    </section>
  );
}
