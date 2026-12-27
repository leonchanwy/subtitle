// Transcribe 免費草稿流程、付費補強、排隊續跑、取消與補寫缺漏句 hook
import { type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction, useRef, useState } from "react";
import { openKeys } from "../components";
import { errorNote } from "../errorNote";
import { decodeToMono16k } from "../lib/audio";
import { aboutUsd, estimate, sttCost } from "../lib/cost";
import { loadTraditionalConverter } from "../lib/exactsub";
import { loadGlossary } from "../lib/glossary";
import { defaultLanguage } from "../lib/lang";
import { friendlyError, getClientOverrides } from "../lib/llm";
import { askNotify } from "../lib/notify";
import { type Output, defaultOutput, presetFor } from "../lib/output";
import { type PendingRun, type RunSetup, type RunSummary, type WaitChoice, clearPending, loadPendings, transcriptKey, withRunLock } from "../lib/pending";
import { backgroundJobs } from "../lib/pipeline/background";
import { COMPOSE_PLANS, type ComposePlan, createComposer, unwrittenLines } from "../lib/pipeline/compose";
import { type FlowPlan } from "../lib/pipeline/deps";
import { type FreeEars, type FreeInput, askCode, freeTake } from "../lib/pipeline/freeCompose";
import type { PipelineInput } from "../lib/pipeline/run";
import { finishLines, fixTerms, judgeBackground, providerTranscriber } from "../lib/pipeline/run";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type Preset, type PresetId, type SegmentOptions, getPreset, normalizePresetId, variantPairs, wordingRules } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { scriptFromSave, type ScriptState } from "../lib/script";
import { snapWithTable } from "../lib/cutscan";
import type { CutScanView } from "../lib/useCutScan";
import { GPT_TRANSCRIBE_MODEL } from "../lib/thirdListen";
import { type ChunkResult, type ProviderDef, type ProviderId, TranscribeError, canTraditional, getProvider } from "../lib/transcribe";
import { type SavedWork, paidEar, sameFile, staleHere, workSaved } from "../lib/work";
import { loadTranscriptTraditional } from "../lib/zhConvert";
import { forgetAsked } from "./AskClaude";
import { fileKey } from "./HighlightsPanel";
import type { Premiere } from "./PremiereBack";
import type { RunStage } from "./RunSteps";
import { type PreviewLook, loadLook } from "./SubtitlePreview";
import { AUTO_CUT_MOVE, type KeepDraft, type Prior, type ProofView, type RunMeta, type SegMode, LOST_WARNING, freeAsked, metaSegment, metaWarnings, writtenJobs } from "./transcribeParts";

type Composer = ReturnType<typeof createComposer>;

export type FreeFlowArgs = {
  keys: Record<string, string>;
  file: File | null;
  setFile: Dispatch<SetStateAction<File | null>>;
  minutes: number | null;
  kind: "long" | "short";
  presetId: PresetId;
  setPresetId: Dispatch<SetStateAction<PresetId>>;
  preset: Preset;
  out: Output;
  setOutState: Dispatch<SetStateAction<Output>>;
  setGlossaryState: Dispatch<SetStateAction<import("../lib/glossary").Glossary>>;
  setLookState: Dispatch<SetStateAction<PreviewLook>>;
  setLanguage: Dispatch<SetStateAction<string>>;
  setNames: Dispatch<SetStateAction<string>>;
  setShowState: Dispatch<SetStateAction<string>>;
  setTopic: Dispatch<SetStateAction<string>>;
  setExtraPrompt: Dispatch<SetStateAction<string>>;
  setRangesText: Dispatch<SetStateAction<string>>;
  setPrompt: Dispatch<SetStateAction<string>>;
  setDiarize: Dispatch<SetStateAction<boolean>>;
  setToTraditional: Dispatch<SetStateAction<boolean>>;
  setBudgetText: Dispatch<SetStateAction<string>>;
  setProviderId: Dispatch<SetStateAction<ProviderId>>;
  setModel: Dispatch<SetStateAction<string>>;
  setWantPlanState: Dispatch<SetStateAction<FlowPlan>>;
  setWaits: Dispatch<SetStateAction<Record<"long" | "short", WaitChoice>>>;
  setScript: Dispatch<SetStateAction<ScriptState | null>>;
  setMode: Dispatch<SetStateAction<SegMode>>;
  setResume: Dispatch<SetStateAction<SavedWork | null>>;
  autoKind: MutableRefObject<boolean>;
  script: ScriptState | null;
  result: ChunkResult | null;
  setResult: Dispatch<SetStateAction<ChunkResult | null>>;
  second: ChunkResult | null;
  setSecond: Dispatch<SetStateAction<ChunkResult | null>>;
  episode: Episode | null;
  setEpisode: Dispatch<SetStateAction<Episode | null>>;
  runMeta: RunMeta | null;
  setRunMeta: Dispatch<SetStateAction<RunMeta | null>>;
  cues: ProofCue[];
  setEdits: Dispatch<SetStateAction<ProofCue[] | null>>;
  segOpt: SegmentOptions;
  setSegOpt: Dispatch<SetStateAction<SegmentOptions>>;
  mixed: boolean;
  toTraditional: boolean;
  show: string;
  topic: string;
  extraPrompt: string;
  sttTerms: string[];
  rulesReplacements: [string, string][];
  running: boolean;
  stage: string | null;
  progress: number;
  paying: number | null;
  setPaying: Dispatch<SetStateAction<number | null>>;
  setStage: Dispatch<SetStateAction<string | null>>;
  setRunStage: Dispatch<SetStateAction<RunStage>>;
  setProgress: Dispatch<SetStateAction<number>>;
  setError: Dispatch<SetStateAction<ReactNode>>;
  setParked: Dispatch<SetStateAction<boolean>>;
  setDownloaded: Dispatch<SetStateAction<boolean>>;
  setHandEdited: Dispatch<SetStateAction<boolean>>;
  handEdited: boolean;
  setOkCues: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setSuspects: Dispatch<SetStateAction<import("../lib/pipeline/suspect").Suspect[]>>;
  setSeen: Dispatch<SetStateAction<number>>;
  setWatched: Dispatch<SetStateAction<import("../lib/watchLog").WatchLog>>;
  setTake: Dispatch<SetStateAction<number>>;
  setBackView: Dispatch<SetStateAction<ProofView>>;
  removed: MutableRefObject<Map<string, LineRecord>>;
  oldSave: MutableRefObject<boolean>;
  abort: MutableRefObject<AbortController | null>;
  paid: MutableRefObject<PendingRun | null>;
  gone: MutableRefObject<boolean>;
  halfway: PendingRun[];
  setHalfway: Dispatch<SetStateAction<PendingRun[]>>;
  resume: SavedWork | null;
  cutScan: CutScanView;
  premiere: Premiere | null;
  hasKeyFor: (p: ProviderDef) => boolean;
  makeSetup: () => RunSetup;
  sttOptions: (p: ProviderDef, mdl: string, s?: Pick<RunSetup, "terms" | "language" | "prompt" | "diarize">) => ReturnType<typeof import("./transcribeParts").buildSttOptions>;
  pipelineInput: (f: File, s: RunSetup, summary: RunSummary) => Omit<PipelineInput, "pcm">;
  makeComposer: (p: ComposePlan, s: RunSetup | null, keepWritten?: boolean) => Composer;
  decode: (f?: File | null) => Promise<Float32Array>;
  runNew: (f: File, pcm: Float32Array, ctrl: AbortController, s: RunSetup, prior: Prior | null, keep?: KeepDraft) => Promise<boolean>;
  freeOutput: Output;
  notesFor: (output: Output) => Premiere["session"]["notes"] | undefined;
  paidNotes: (p: FlowPlan, output: Output) => string | undefined;
  clearRename: () => void;
  setRenamed: Dispatch<SetStateAction<{ cues: ProofCue[] } | undefined>>;
  onCues: (next: ProofCue[]) => void;
  startRef: MutableRefObject<(f: File, s: RunSetup | null, prior: Prior | null) => Promise<void>>;
  composeWith: { plan: ComposePlan; model: string; label: string } | null;
  unwritten: string[];
  zhMain: boolean;
  runSeg: SegmentOptions | null;
  keepFile: (f: File) => void;
};

export function useTranscribeFreeFlow(a: FreeFlowArgs) {
  const { keys, file, premiere, result, second, setSecond, setEpisode, setRunMeta, setEdits, setSegOpt, setResult, setError, setStage, setRunStage, setProgress, setParked, setPaying, setHalfway, setHandEdited, setDownloaded, setOkCues, setSuspects, setSeen, setWatched, setTake, setBackView, removed, oldSave, abort, paid, gone, halfway, cutScan, segOpt, rulesReplacements, clearRename, setRenamed, onCues } = a;

  const refreshHalfway = () => void loadPendings().then((p) => !gone.current && setHalfway(p));

  /** 免費的：這台 Mac 聽的（面板給的）加瀏覽器再聽的一份，請訂閱的 Claude 寫。設定照畫面，走付費版同一條路。 */
  async function freeJob(two: ChunkResult): Promise<{ input: FreeInput; ears: FreeEars; output: Output }> {
    const output = a.freeOutput;
    const s: RunSetup = { ...a.makeSetup(), output, preset: presetFor(a.preset, output), second: null, third: false, listenBy: null, ranges: null, rangesText: "", notes: undefined };
    const [toTrad, transcriptTraditional] = await Promise.all([loadTraditionalConverter().catch(() => undefined), s.toTraditional ? loadTranscriptTraditional().catch(() => undefined) : undefined]);
    const summary: RunSummary = { text: a.script?.summary ?? "", by: a.script?.summaryBy ?? "program" };
    return {
      input: { ...a.pipelineInput(file!, s, summary), seconds: (a.minutes ?? 0) * 60 || (result!.words.at(-1)?.end ?? result!.segments.at(-1)?.end ?? 1), ...(a.notesFor(output) ? { notes: a.notesFor(output)!.text } : {}) },
      ears: { main: result!, second: two, ...(two.more ? { more: two.more } : {}), toTraditional: toTrad, ...(transcriptTraditional ? { transcriptTraditional } : {}) },
      output,
    };
  }

  /** 從 Premiere 來的免費草稿，想更準：花一點錢請 ElevenLabs 聽（寫的還是訂閱的 Claude）。 */
  const eleven = getProvider("elevenlabs");
  const elevenModel = eleven.models[0].id;
  const [payError, setPayError] = useState("");
  const payCtrl = useRef<AbortController | null>(null);
  async function paidBefore(f: File, lang: string): Promise<ChunkResult | null> {
    await workSaved();
    const half = (await loadPendings()).find((p) => sameFile(f, p) && p.got.main && p.setup.main.id === "elevenlabs" && p.setup.language === lang && !p.setup.ranges);
    return (await paidEar(f)) ?? (half ? { ...half.got.main!, by: { provider: "elevenlabs", model: half.setup.main.model } } : null);
  }
  async function mine() {
    await workSaved();
    if (await staleHere()) throw new Error("這一份在另一個分頁改過，這一頁是舊的，所以沒有開始、沒有花錢。請到另一個分頁繼續，或重新整理這一頁。");
  }
  async function hearPaid(f: File) {
    if (payCtrl.current) return;
    const me = (payCtrl.current = new AbortController());
    let sent = false;
    setPaying(0);
    try {
      const s = a.makeSetup();
      // 面板只分得出「中文」；CCY 的節目會夾馬來文，要照這個風格平常的設定（華馬混講）送
      const o = a.sttOptions(eleven, elevenModel, { ...s, language: s.language === "zh" ? defaultLanguage(a.presetId) : s.language });
      const r = await withRunLock(f, async () => {
        const had = await paidBefore(f, o.language);
        if (had) return had;
        await mine();
        const pcm = await decodeToMono16k(f);
        me.signal.throwIfAborted();
        sent = true;
        return { ...(await providerTranscriber(eleven, o).run(pcm, null, { signal: me.signal, onProgress: setPaying })), by: { provider: "elevenlabs" as const, model: elevenModel } };
      });
      if (!r.words.length) throw new Error("沒有聽到有人講話。");
      forgetAsked(`free:${fileKey(f)}`);
      setSecond(r);
      setDownloaded(false);
    } catch (e) {
      setPayError(!me.signal.aborted ? ((e as Error)?.message ?? String(e)) : sent ? "已停止。聲音已經送出去，ElevenLabs 可能還是會算錢；再按一次會再送一次。" : "");
    } finally {
      payCtrl.current = null;
      setPaying(null);
    }
  }
  const halfDone = file ? halfway.find((p) => sameFile(file, p) && !!p.got.main && p.setup.main.id === "elevenlabs" && !p.setup.ranges) : undefined;
  const paidFor = { main: !!second?.by || !!halfDone, third: !!halfDone?.got.thirdDone, written: writtenJobs(halfDone?.jobs) > 0 };
  const betterEar = premiere?.session.from === "local" && file && {
    name: eleven.short,
    price: `${a.minutes == null ? "一小時" : ""}${aboutUsd(sttCost("elevenlabs", elevenModel, a.minutes ?? 60, { terms: a.sttTerms.length > 0 })!)}`,
    getKey: () => openKeys("elevenlabs"),
    hear: a.hasKeyFor(eleven) || halfDone ? () => void hearPaid(file) : null,
    kept: !!halfDone,
    paying: a.paying,
    stop: () => payCtrl.current?.abort(),
    error: payError,
  };

  /** 全部交給付費 AI（網站「最準確」那一種）。從 Premiere 來沒有「準備」那一頁，所以設定固定；寫好才整份換掉 */
  const [fulling, setFulling] = useState(false);
  const [fullError, setFullError] = useState("");
  const fullCost = (mins: number) => {
    const e = estimate({
      minutes: mins,
      main: { id: "elevenlabs", model: elevenModel, label: eleven.short },
      third: { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: 1 },
      opus: false,
      composer: { model: COMPOSE_PLANS.best.model, label: `邊聽邊寫（${COMPOSE_PLANS.best.label}）`, notesChars: a.paidNotes("best", a.freeOutput)?.length },
      terms: a.sttTerms.length > 0,
    });
    const parts = e.parts.filter((_, i) => !(i === 0 && paidFor.main) && !(i === 1 && paidFor.third));
    return { ...e, parts, total: parts.reduce((s, p) => s + (p.usd ?? 0), 0) };
  };
  function onCuts(lines: LineRecord[]): LineRecord[] {
    const table = cutScan.table;
    if (!table?.cuts.length) return lines;
    const { cues: at } = snapWithTable(lines.map((l) => ({ start: l.start, end: l.end, text: l.zh?.text ?? l.source })), table, { maxMove: AUTO_CUT_MOVE, minDuration: segOpt.minDuration });
    return lines.map((l, i) => ({ ...l, start: at[i].start, end: at[i].end }));
  }
  const [freeSaid, setFreeSaid] = useState<string | null>(null);
  const [freeWarn, setFreeWarn] = useState("");
  const [turnedOn, setTurnedOn] = useState<boolean | null>(null);
  const [malaySaid, setMalaySaid] = useState<string | null>(null);
  const [malayGo, setMalayGo] = useState(false);
  function landed(output: Output, said: string, warn = "") {
    if (file) forgetAsked(`free:${fileKey(file)}`);
    a.setMode("opus");
    a.setOutState(output);
    setHandEdited(false);
    setOkCues(new Set());
    setSuspects([]);
    setDownloaded(false);
    setSeen(0);
    setWatched((l) => ({ ...l, lines: [] }));
    removed.current.clear();
    setTake((n) => n + 1);
    setFreeSaid(said);
    setFreeWarn(warn);
    setTurnedOn(null);
    setBackView("watch");
  }
  async function writeFull(f: File) {
    if (a.running || a.paying !== null) return;
    if (a.handEdited && !window.confirm("寫好會整份換掉，你剛才自己改過的字也會換掉。要繼續嗎？")) return;
    void askNotify();
    const output: Output = a.out.kind === "to" ? { kind: "zh" } : a.out;
    const base = a.makeSetup();
    const s: RunSetup = { ...base, output, preset: presetFor(a.preset, output), plan: "best", wait: "now", flex: false, budget: null, language: base.language === "zh" ? defaultLanguage(a.presetId) : base.language, main: { id: "elevenlabs", model: elevenModel }, second: null, third: true, listenBy: null, ranges: null, rangesText: "", notes: a.paidNotes("best", output) };
    const ctrl = new AbortController();
    abort.current = ctrl;
    setFulling(true);
    const keep: KeepDraft = { cost: fullCost };
    let ok = false;
    try {
      const key = transcriptKey(f, s);
      ok = await withRunLock(f, async () => {
        await mine();
        const pcm = await a.decode(f);
        const olds = (await loadPendings()).filter((p) => sameFile(f, p));
        const same = olds.find((p) => p.key === key) ?? (paid.current?.key === key ? paid.current : null);
        const near = same?.got.main ? same : olds.find((p) => p.got.main && p.setup.main.id === "elevenlabs" && p.setup.language === s.language && !p.setup.ranges);
        const main = near?.got.main ?? (second?.by ? second : null) ?? (await paidEar(f));
        return a.runNew(f, pcm, ctrl, s, same || main ? { ...same, key, got: { ...near?.got, ...same?.got, ...(main ? { main } : {}) } } : null, keep);
      });
    } catch (e) {
      const stopped = ctrl.signal.aborted || (e as Error)?.name === "AbortError";
      setFullError(stopped ? "已停止，字幕沒有變。聽好的、寫好的留著了，再按一次會接著做；正在聽、正在寫的那一段可能還是會算錢。" : /字幕沒有變|沒有開始/.test((e as Error)?.message ?? "") ? (e as Error).message : e instanceof TranscribeError ? `沒有做成，字幕沒有變：${e.message}` : friendlyError(e));
    } finally {
      setParked(false);
      setStage(null);
      setFulling(false);
      refreshHalfway();
    }
    if (!ok) return;
    setEpisode((ep) => (ep ? { ...ep, lines: onCuts(ep.lines) } : ep));
    landed(output, "付費 AI 寫好了。");
  }
  const lackFull = [...(keys.elevenlabs ? [] : (["elevenlabs"] as const)), ...(keys.openai ? [] : (["openai"] as const))];
  const fullWay = premiere?.session.from === "local" && file && {
    price: `${a.minutes == null ? "一小時" : ""}${paidFor.written ? "最多" : ""}${aboutUsd(fullCost(a.minutes ?? 60).total)}`,
    kept: paidFor.main,
    start: lackFull.length ? null : () => void writeFull(file),
    lack: lackFull.map((k) => getProvider(k).short),
    getKey: () => openKeys(lackFull[0], ["elevenlabs", "openai"]),
    running: fulling ? { label: a.stage ?? "正在準備…", value: a.progress } : null,
    stop: () => abort.current?.abort(),
    error: fullError,
  };
  function takeMalay(next: ProofCue[], said: string | null) {
    onCues(next);
    setRenamed({ cues: a.cues });
    setMalaySaid(said);
  }
  async function takeFree(text: string, all: boolean) {
    if (!second || !file || !result) return;
    const { input: now, ears, output } = await freeJob(second);
    const input = { ...now, ...freeAsked.get(askCode(text))?.set };
    const run = await freeTake(input, ears, text);
    const { episode: made, ...meta } = run.result;
    const added = rulesReplacements.filter(([x0, y0]) => !input.replacements?.some(([x, y]) => x === x0 && y === y0));
    const lines = fixTerms(onCuts(made.lines), added, segOpt.punct);
    setSegOpt(metaSegment(meta) ?? segOpt);
    if (second.by && run.main) setResult(run.main);
    setEpisode({ ...made, lines });
    setRunMeta(meta);
    setEdits(null);
    clearRename();
    oldSave.current = false;
    landed(output, "Claude 改好了。", all ? "" : "Claude 沒有寫完，後面的還是草稿，要慢慢聽。");
  }
  function resumePending(p: PendingRun, f: File) {
    if (a.running) return;
    if (!sameFile(f, p)) return setError(`這支檔案和上次的「${p.fileName}」不一樣，接不上。請選同一支影片。`);
    const s = p.setup;
    const need = [...(p.got.main ? [] : [getProvider(s.main.id).keyId]), ...(s.third && !p.got.heard ? (["openai"] as const) : []), ...(s.plan === "steps" ? (["anthropic"] as const) : [COMPOSE_PLANS[s.plan].provider === "openai" ? ("openai" as const) : ("google" as const)])].find((k) => !keys[k]);
    if (need) {
      setError("要先填好上次用的 key，才能接著做。填好再選一次影片，已經付過錢的都還在。");
      openKeys(need);
      return;
    }
    if (((a.resume && sameFile(f, a.resume)) || (result && file && sameFile(file, p))) && !window.confirm("這支影片已經有一份校對過的字幕，接著做會換成新的，要繼續嗎？")) return;
    if (s.presetId !== a.presetId) {
      a.setPresetId(s.presetId);
      a.setGlossaryState(loadGlossary(s.presetId));
      if (s.preset.kind !== a.kind) a.setLookState(loadLook(s.preset.kind));
    }
    a.setLanguage(s.language);
    a.setNames(s.names);
    a.setShowState(s.show);
    a.setTopic(s.topic);
    a.setExtraPrompt(s.extraPrompt);
    a.setRangesText(s.rangesText);
    a.setPrompt(s.prompt);
    a.setDiarize(s.diarize);
    a.setToTraditional(s.toTraditional);
    a.setBudgetText(s.budget == null ? "" : String(s.budget));
    a.setProviderId(s.main.id);
    a.setModel(s.main.model);
    a.setWantPlanState(s.plan);
    if (s.plan === "best") a.setWaits((w) => ({ ...w, [getPreset(s.presetId).kind]: s.wait }));
    a.setOutState(s.output ?? defaultOutput(s.presetId));
    a.setScript(scriptFromSave(p.script ?? undefined));
    a.setMode("opus");
    a.setResume(null);
    a.autoKind.current = false;
    a.setFile(f);
    a.keepFile(f);
    void a.startRef.current(f, s, p);
  }
  async function discard(p: PendingRun) {
    if (keys.openai) {
      const bg = backgroundJobs({ apiKey: keys.openai, fetchImpl: () => getClientOverrides().fetch ?? fetch });
      await Promise.all(Object.values(p.jobs).map((j) => (j.text === undefined ? bg.cancel(j.id) : undefined)));
    }
    await clearPending(p.key);
  }
  async function dropPending(p: PendingRun) {
    if (!window.confirm(`確定不要「${p.fileName}」做到一半的字幕了嗎？已經付過錢的轉錄和 AI 寫好的都會刪掉。`)) return;
    try {
      await withRunLock({ name: p.fileName, size: p.fileSize, lastModified: p.fileModified }, () => discard(p));
      setHalfway((all) => all.filter((x) => x.key !== p.key));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function fillMissing() {
    if (!a.episode || !a.composeWith || !a.unwritten.length) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    try {
      const pcm = await a.decode();
      setRunStage("judge");
      setStage(`${a.composeWith.label} 補寫 ${a.unwritten.length} 句…`);
      setProgress(0);
      const tt = await loadTraditionalConverter().catch(() => undefined);
      const composer = a.makeComposer(a.composeWith.plan, null);
      const ran = getPreset(normalizePresetId(a.runMeta?.settings.preset) ?? a.presetId);
      const pairs = variantPairs(ran.variants);
      const writing = a.zhMain ? ((a.runMeta?.settings.writing as "ccy" | "zh" | undefined) ?? "ccy") : "general";
      const outRes = await composer.run(a.episode.lines, {
        pcm, only: a.unwritten, terms: a.sttTerms, scriptSummary: a.script?.summary || a.episode.scriptSummary, notes: a.paidNotes(a.composeWith.plan, a.out),
        background: judgeBackground({ show: a.show, topic: a.topic, extraPrompt: a.extraPrompt, writing }),
        toTraditional: writing === "ccy" || (a.toTraditional && (a.mixed || canTraditional(a.episode.lines.map((l) => l.source).join("")))) ? tt : undefined,
        ...(writing !== "ccy" ? { writing, punct: a.runSeg?.punct ?? ran.punct, style: wordingRules(ran) } : {}),
        variants: pairs, signal: ctrl.signal, onProgress: (d, t) => setProgress(t ? d / t : 1),
      });
      const left = unwrittenLines(outRes.lines).length;
      const why = outRes.failures.find((f) => f.ids.length)?.message;
      const wrote = new Map((writing !== "general" ? fixTerms(outRes.lines, rulesReplacements, a.runSeg?.punct ?? ran.punct) : finishLines(fixTerms(outRes.lines, rulesReplacements, a.runSeg?.punct ?? ran.punct), { punct: a.runSeg?.punct ?? ran.punct, mixed: a.mixed, collapse: ran.collapseRepeats, variants: pairs })).map((l) => [l.id, l]));
      setEpisode((ep) => {
        if (!ep) return ep;
        const still = new Set(unwrittenLines(ep.lines));
        return { ...ep, lines: ep.lines.map((l) => (still.has(l.id) && wrote.has(l.id) ? { ...wrote.get(l.id)!, start: l.start, end: l.end } : l)) };
      });
      setRunMeta((m) => m && { ...m, usage: [...m.usage, { provider: composer.provider, model: composer.model, stage: "judge", inputTokens: outRes.usage.inputTokens, outputTokens: outRes.usage.outputTokens, costUsd: outRes.usage.costUsd }], settings: { ...m.settings, costUsd: ((m.settings.costUsd as number) ?? 0) + (outRes.usage.costUsd ?? 0), warnings: metaWarnings(m).filter((w) => !LOST_WARNING.test(w)) } });
      setEdits(null);
      clearRename();
      if (left) setError(`還有 ${left} 句沒寫成${why ? `：${why}` : "。"}`);
    } catch (e) {
      setError((e as Error)?.name === "AbortError" ? "已停止，原本的字幕沒有變。" : errorNote(e));
    } finally {
      setStage(null);
    }
  }

  return { refreshHalfway, freeJob, eleven, payError, setPayError, betterEar, fulling, fullError, setFullError, fullWay, landed, freeSaid, setFreeSaid, freeWarn, turnedOn, setTurnedOn, malaySaid, setMalaySaid, malayGo, setMalayGo, takeMalay, takeFree, resumePending, discard, dropPending, fillMissing };
}
