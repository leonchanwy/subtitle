import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Alert, PageHeader, useLeaveWarning } from "../components";
import { IconDownload, IconFilm, IconGlobe, IconMic, IconPause, IconSparkle } from "../icons";
import { NO_WATCH, type WatchLog } from "../lib/watchLog";
import { formatClock, parseRanges, rangesSeconds } from "../lib/ranges";
import { GPT_TRANSCRIBE_MODEL } from "../lib/thirdListen";
import { MIXED, defaultLanguage } from "../lib/lang";
import { type PendingRun, type RunSetup, type WaitChoice, loadPendings } from "../lib/pending";
import { getRunState, setRunState } from "../lib/busy";
import { type SavedWork, getKeptFile, keepFile, loadWork, sameFile, saveWork, workSaved, workState, workStoredFor } from "../lib/work";
import { LINES_PER_MINUTE, aboutUsd, composeCostFor, estimate, judgeCost, listenCost, sttCost } from "../lib/cost";
import { LISTEN_MODELS, listenerFor } from "../lib/pipeline/listen";
import { COMPOSE_PLANS, unwrittenLines } from "../lib/pipeline/compose";
import { type FlowPlan, PLAN_LABEL, pickPlan } from "../lib/pipeline/deps";
import { exportIssues, linesToSrt } from "../lib/pipeline/lock";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type CueRow, linesToCues, syncLinesFromCues } from "../lib/lineCues";
import { type ProofCue, needsCheck } from "../lib/proofread";
import { type Glossary, episodeNames, glossaryEntries, glossaryRules, loadGlossary } from "../lib/glossary";
import { SCRIPT_CLAUDE_MODEL, type ScriptState, confirmedPeople, mergeTerms, scriptForSave, scriptFromSave } from "../lib/script";
import { setRemember, useKeys } from "../lib/keys";
import { stopsFor } from "../lib/watch";
import { readyFor, snapWithTable } from "../lib/cutscan";
import { type CutScanView, useCutScan } from "../lib/useCutScan";
import { type PresetId, DEFAULT_PRESET, PRESET_KEY, kindKey, pickedKey, type SegmentOptions, type VideoKind, type PresetEdits, type MalayRules, autoCutAlignOf, displayLength, getPreset, loadPresetEdits, normalizePresetId, optionsFromPreset, presetsFor, savePresetEdits, isCcy } from "../lib/presets";
import type { Card } from "../lib/cards";
import { type ShortLook } from "../lib/shortStyle";
import { type ShortCue, loadExtras, resolveCards, saveExtras } from "../lib/shortCards";
import { FPS_LIST, type Fps } from "../lib/timecode";
import WorkAlert from "./WorkAlert";
import { bringNotes } from "../lib/reopen";
import { type HistoryEntry } from "../lib/history";
import { fileKey, useHighlightJob } from "./HighlightsPanel";
import { runChecks } from "../lib/checks";
import { useToTraditional } from "../CheckPanel";
import { baseName } from "../lib/srt";
import { type ChunkResult, type ProviderDef, type ProviderId, PROVIDERS, WHISPER1_ENDED, WHISPER1_ENDING, isRetired, getProvider, isJapanese, cuesToSrt } from "../lib/transcribe";
import { hasRows, isBlank } from "../lib/twoRows";
import { thirdAgain } from "../lib/pipeline/breaks";
import { type Highlight } from "../lib/pipeline/highlights";
import { speechTimes } from "../lib/pipeline/speechTimes";
import { type Output, defaultOutput, isOutput, loadOutput, makeName, rowName, saveOutput } from "../lib/output";
import { AskClaudeNote, useAsksOf } from "./AskClaude";
import { ClaudeDoor } from "./DoorAsk";
import SuspectHelper from "./SuspectHelper";
import { usePremiere } from "./PremiereBack";
import { hashString } from "../lib/pipeline/stages";
import { usePanelSay } from "../lib/panelSay";
import { onSaveNow } from "../lib/oneTab";
import { setPremierePath } from "../lib/premiereTab";
import { PASTED } from "../lib/pipeline/freeCompose";
import { cutTableOf, loadSession } from "../lib/premiereLink";
import { loadSuspects } from "../lib/pipeline/suspect";
import { type RunStage, useRunSignals } from "./RunSteps";
import { onlyLooks, runLocalEar, useEarReady } from "./HereNote";
import { type PreviewLook, loadLook, saveLook } from "./SubtitlePreview";
import { linesFor, malayCost, malayStatus } from "./MalayPanel";
import NamesPanel, { type PendingNames } from "./NamesPanel";
import { type Prior, type ProofView, type RunMeta, type SegMode, AUTO_CUT_MOVE, buildSttOptions, FLEX_KEY, FPS_KEY, lastPresetOf, LISTEN_KEY, metaSegment, metaStopped, metaWarnings, onThisPage, PICK_ORDER, PLAN_KEY, PROOF, PROVIDER_KEY, runTranscribeWith, SETUP_KEY, SHORT_PICKED_KEY, showKey, Stepper, stepFromHash, stepsFor, store, stored, THIRD_KEY, VIEW_KEY, WAIT_KEY, WAIT_SHORT_KEY, WAITS } from "./transcribeParts";
import { RECOMMENDED_ORDER, chooseServices } from "../lib/services";
import { TranscribeCardsStep, TranscribeDownloadStep } from "./TranscribeDownloadStep";
import { createTranscribeExporter } from "./transcribeExport";
import { TranscribeProofStep } from "./TranscribeProofStep";
import { TranscribeProviderSection } from "./TranscribeProviderSection";
import { type ModeCardItem, TranscribeSetupSection } from "./TranscribeSetupSection";
import { useTranscribeFreeFlow } from "./useTranscribeFreeFlow";
import { useTranscribeNames } from "./useTranscribeNames";
import { useTranscribePipeline } from "./useTranscribePipeline";
import { buildCuesFor, useTranscribeRun } from "./useTranscribeRun";

const SOURCE: Output = { kind: "source" };

export default function Transcribe() {
  const { keys, remember, own } = useKeys();
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const scanned = useCutScan(file);
  const premiere = usePremiere(file);
  const [resume, setResume] = useState<SavedWork | null>(() => loadWork());
  const [downloaded, setDownloaded] = useState(false);
  const [made, setMade] = useState<HistoryEntry | null>(null);
  const [gotFile, setGotFile] = useState(false);
  const reachableRef = useRef(1);
  const initialPreset = normalizePresetId(stored<string>(PRESET_KEY, (v) => normalizePresetId(v) !== null, DEFAULT_PRESET)) ?? DEFAULT_PRESET;
  const [presetId, setPresetId] = useState<PresetId>(initialPreset);
  const [presetVersion, setPresetVersion] = useState(0);
  const preset = useMemo(() => getPreset(presetId), [presetId, presetVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const [rulesReset, setRulesReset] = useState(0);
  const [jump, setJump] = useState<{ i: number; n: number } | undefined>(undefined);
  const toTrad = useToTraditional();
  const kind: VideoKind = preset.kind;
  const [providerId, setProviderId] = useState<ProviderId>(() => stored<ProviderId>(PROVIDER_KEY, (v) => PROVIDERS.some((p) => p.id === v && !isRetired(p)), "elevenlabs"));
  const chosenProvider = getProvider(providerId);
  const [chosenModel, setModel] = useState(chosenProvider.models[0].id);
  const [language, setLanguage] = useState<string>(() => defaultLanguage(initialPreset));
  const mixed = language === MIXED || isCcy(presetId);
  const [prompt, setPrompt] = useState("繁體！");
  const [glossary, setGlossaryState] = useState<Glossary>(() => loadGlossary(initialPreset));
  const [names, setNames] = useState("");
  const [topic, setTopic] = useState("");
  const [script, setScript] = useState<ScriptState | null>(null);
  const [show, setShowState] = useState<string>(() => stored<string>(showKey(initialPreset), () => true, ""));
  const [toTraditional, setToTraditional] = useState(true);
  const [mode, setMode] = useState<SegMode>("opus");
  const [wantPlan, setWantPlanState] = useState<FlowPlan>(() => stored<FlowPlan>(PLAN_KEY, (v) => v in PLAN_LABEL, "best"));
  const [flex, setFlexState] = useState<boolean>(() => stored<string>(FLEX_KEY, (v) => v === "on" || v === "off", "off") === "on");
  const [waits, setWaits] = useState<Record<VideoKind, WaitChoice>>(() => {
    const ok = (v: string) => WAITS.some((w) => w.value === v);
    return { long: stored<WaitChoice>(WAIT_KEY, ok, "2h"), short: stored<WaitChoice>(WAIT_SHORT_KEY, ok, "now") };
  });
  const wait = waits[getPreset(presetId).kind];
  const [askStyle] = useState(() => stored<string>(SHORT_PICKED_KEY, () => true, "") !== "on");
  const [askLong] = useState(() => stored<string>(pickedKey("long"), () => true, "") === "" && lastPresetOf("long") === "long" && presetId !== "ccy-long");
  const [extraPrompt, setExtraPrompt] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [wantOut, setOutState] = useState<Output>(() => loadOutput(initialPreset));
  const [setupOpen, setSetupOpenState] = useState<boolean>(() => stored<string>(SETUP_KEY, () => true, "off") === "on");
  const [wantView, setViewState] = useState<ProofView>(() => stored<ProofView>(VIEW_KEY, (v) => v === "watch" || v === "list", "watch"));
  const [backView, setBackView] = useState<ProofView>("watch");
  const [seen, setSeen] = useState(0);
  const [okCues, setOkCues] = useState<ReadonlySet<string>>(() => new Set());
  const [watched, setWatched] = useState<WatchLog>(NO_WATCH);
  const [pendingNames, setPendingNames] = useState<PendingNames>({ n: 0, apply: () => {} });
  const [cutAligned, setCutAligned] = useState<number | null>(null);
  const [highlights, setHighlights] = useState<Highlight[] | null>(null);
  useHighlightJob(file ? fileKey(file) : "", setHighlights);
  const removed = useRef(new Map<string, LineRecord>());
  const [redo, setRedo] = useState(false);
  const [take, setTake] = useState(0);
  const autoMalay = useRef(false);
  const [malayLeft, setMalayLeft] = useState(0);
  const writingMalay = useRef(false);
  const [dual, setDual] = useState(true);
  const [secondId, setSecondId] = useState<ProviderId>("gemini");
  const [listen, setListenState] = useState<boolean>(() => stored<string>(LISTEN_KEY, (v) => v === "on" || v === "off", "on") === "on");
  const [third, setThirdState] = useState<boolean>(() => stored<string>(THIRD_KEY, (v) => v === "on" || v === "off", "on") === "on");
  const [diarize, setDiarize] = useState(true);
  const [rangesText, setRangesText] = useState("");
  const [budgetText, setBudgetText] = useState("");
  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [vague, setVague] = useState(false);
  const [runStage, setRunStage] = useState<RunStage>("prepare");
  const [error, setError] = useState<ReactNode>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [second, setSecond] = useState<ChunkResult | null>(null);
  const [paying, setPaying] = useState<number | null>(null);
  const [segOpt, setSegOpt] = useState<SegmentOptions>(() => optionsFromPreset(getPreset(initialPreset)));
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [runMeta, setRunMeta] = useState<RunMeta | null>(null);
  const [edits, setEdits] = useState<ProofCue[] | null>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  const cutScan = useMemo<CutScanView>(() => (premiere?.session.cuts.length && file ? { ...scanned, status: "done", progress: 1, etaSec: 0, note: undefined, table: cutTableOf(premiere.session, file, (minutes ?? 0) * 60 || 1e6) } : scanned), [scanned, premiere?.session, file, minutes]);
  const [shape, setShape] = useState<"tall" | "wide" | null>(null);
  const [look, setLookState] = useState<PreviewLook>(() => loadLook(getPreset(initialPreset).kind));
  const [extras, setExtrasState] = useState<Card[]>([]);
  const [fps, setFps] = useState<Fps>(() => Number(stored<string>(FPS_KEY, (x) => FPS_LIST.includes(Number(x) as Fps), "30")) as Fps);
  const [handEdited, setHandEdited] = useState(false);
  const [watchDone, setWatchDone] = useState(false);
  const [sentNow, setSentNow] = useState<string | null>(null);
  const [paidNote, setPaidNote] = useState(false);
  const [parked, setParked] = useState(false);
  const [trouble, setTrouble] = useState<"offline" | "busy" | null>(null);
  const [kept, setKept] = useState(true);
  const [halfway, setHalfway] = useState<PendingRun[]>([]);
  const abort = useRef<AbortController | null>(null);
  const usedFor = useRef<{ file: File; names: string; topic: string; script: ScriptState | null } | null>(null);
  const oldSave = useRef(false);
  const samples = useRef<Float32Array | null>(null);
  const paid = useRef<PendingRun | null>(null);
  const finished = useRef<File | null>(null);
  const gone = useRef(false);
  const rewriting = useRef(false);
  const autoKind = useRef(false);
  const autoSend = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  const saveNow = useRef<(() => void) | null>(null);
  const costForRef = useRef<(mins: number) => ReturnType<typeof estimate>>(() => estimate({ minutes: 0, main: { id: "elevenlabs", model: "", label: "" }, opus: false }));
  const clearRenameRef = useRef<() => void>(() => {});
  const startRef = useRef<(f: File, s: RunSetup | null, prior: Prior | null) => Promise<void>>(async () => {});

  useEffect(() => {
    let alive = true;
    void loadPendings().then((p) => alive && setHalfway(p));
    return () => { alive = false; };
  }, []);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  useEffect(() => { setExtrasState(file ? loadExtras(file) : []); }, [file]);
  useEffect(() => {
    setMinutes(null); setShape(null); samples.current = null;
    if (!file) return;
    let url = "";
    try { url = URL.createObjectURL(file); } catch { return; }
    const el = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setMinutes(el.duration / 60);
      const v = el as HTMLVideoElement;
      if (v.videoWidth > 0 && v.videoHeight > 0) setShape(v.videoHeight > v.videoWidth ? "tall" : "wide");
      if (autoKind.current && v.videoWidth > 0 && v.videoHeight > 0) {
        const want: VideoKind = v.videoHeight > v.videoWidth ? "short" : "long";
        if (want !== kind) pickPreset(lastPresetOf(want));
      }
      autoKind.current = false;
      URL.revokeObjectURL(url);
    };
    el.onerror = () => URL.revokeObjectURL(url);
    el.src = url;
    return () => { el.onloadedmetadata = null; el.removeAttribute("src"); URL.revokeObjectURL(url); };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const endpoint = keys.azureEndpoint;
  const { mainId, autoSecondId, hasKeyFor } = chooseServices({ keys, main: providerId, second: secondId, thirdOn: third });
  const provider = getProvider(mainId);
  const model = mainId === providerId ? chosenModel : provider.models[0].id;
  const canTranscribe = hasKeyFor(provider);
  const local = !own && !premiere;
  const out: Output = local && !episode ? SOURCE : wantOut;
  const ear = useEarReady(local && step === 1 && stage === null);
  const ccyStyle = isCcy(presetId);
  const colored = presetId === "ccy-long";
  const picked = pickPlan({ openai: keys.openai, google: keys.google }, { want: premiere ? "best" : wantPlan });
  const plan = picked.plan;
  const composing = mode === "opus" && plan !== "steps";
  const effectiveMode: SegMode = mode === "opus" && !composing && !keys.anthropic ? "rule" : mode;
  const composeWith = plan === "steps" ? null : COMPOSE_PLANS[plan];
  const lackAi = !local && mode === "opus" && plan === "steps" && wantPlan !== "steps" && !keys.anthropic;
  const shownPlan: FlowPlan = lackAi ? wantPlan : plan;
  const planKey = (p: FlowPlan) => (p === "best" ? ("openai" as const) : p === "saver" ? ("google" as const) : ("anthropic" as const));
  const compare = effectiveMode === "opus" && !(composing && plan === "saver");
  const secondProvider = getProvider(autoSecondId ?? secondId);
  const useDual = compare && !composing && dual && !!autoSecondId;
  const useThird = compare && third && !!keys.openai;
  const listenBy = effectiveMode === "opus" && !composing && listen ? listenerFor(keys) : null;
  const listenName = (p: "openai" | "gemini") => (p === "openai" ? "GPT-6.3 Astra" : "Gemini Flash");
  const judgeWith = { second: dual && !!autoSecondId, third: third && !!keys.openai, thirdAll: true, listener: listen && !!listenerFor(keys) };
  const useFlex = composing && plan === "saver" && flex;
  const useWait = composing && plan === "best" && wait !== "now" ? wait : null;
  const budget = budgetText.trim() && Number.isFinite(+budgetText) && +budgetText > 0 ? +budgetText : null;
  const parsedRanges = useMemo(() => parseRanges(rangesText, minutes != null ? minutes * 60 : null), [rangesText, minutes]);
  const ranges = parsedRanges.ranges.length && !parsedRanges.errors.length ? parsedRanges.ranges : null;
  const runMinutes = minutes == null ? null : ranges ? Math.min(minutes, rangesSeconds(ranges) / 60) : minutes;
  const fallbackNotes = local ? [] : ([
    canTranscribe && mainId !== providerId
      ? mainId === "openai" && plan === "best" && composing ? "只有 OpenAI 的 key 也可以：這次轉錄、斷句、校對都用它。" : `${chosenProvider.short} 還沒填 key，這次改用 ${provider.short} 轉錄${providerId === "elevenlabs" ? "，錯字會多一些；填了 ElevenLabs 的 key 最準" : ""}。`
      : null,
    mainId === "openai" && canTranscribe ? WHISPER1_ENDING : null,
    !canTranscribe && !!keys.openai && isRetired(getProvider("openai")) ? WHISPER1_ENDED : null,
    mode === "opus" && !lackAi ? (picked.note ?? null) : null,
    lackAi && canTranscribe ? "先不填也可以開始：這次只轉錄、依停頓斷句，沒有 AI 幫你校對。" : null,
    mode === "opus" && effectiveMode === "rule" && !lackAi ? "還沒填 Claude 的 key，這次先用依停頓斷句；填了就會交給 Claude Opus 校對。" : null,
    effectiveMode === "opus" && !composing && dual && !autoSecondId ? "還沒有第二家轉錄服務的 key，這次只用一家；只有一家時 Claude 只能從這一家的寫法裡選，主要是標出人名、數字這些要看的句子。填 Gemini 或 Groq 的 key 就會自動加上比對。" : null,
    useDual && autoSecondId !== secondId ? `${getProvider(secondId).short} 還沒填 key，這次改用 ${secondProvider.short} 當第二家。` : null,
    effectiveMode === "opus" && !composing && third && !keys.openai ? `${useDual ? "還沒填 OpenAI 的 key，這次用兩家加 Claude Opus" : "還沒填 OpenAI 的 key，這次用一家加 Claude Opus"}；填了就會多一家 GPT Transcribe 交叉比對，並請 GPT-6.3 Astra 重聽有疑問的句子。` : null,
  ].filter((n) => !!n && (canTranscribe || !lackAi)) as string[]);
  const ready = !!file && (local || hasKeyFor(provider)) && !parsedRanges.errors.length && paying === null;
  const running = stage !== null;
  const scriptTerms = useMemo(() => script?.terms ?? [], [script]);
  const rules = useMemo(() => glossaryRules(glossary, mergeTerms(episodeNames(names), scriptTerms)), [glossary, names, scriptTerms]);
  const sttTerms = useMemo(() => mergeTerms([...episodeNames(names), ...scriptTerms], rules.terms), [names, scriptTerms, rules]);
  const brandNames = useMemo(() => [...new Set(glossaryEntries(glossary).filter((e) => e.group === "brands").map((e) => e.zh))], [glossary]);

  const setOut = (o: Output) => { setOutState(o); saveOutput(presetId, o); };
  const setSetupOpen = (on: boolean) => { setSetupOpenState(on); store(SETUP_KEY, on ? "on" : "off"); };
  const setView = (v: ProofView) => { if (premiere) return setBackView(v); setViewState(v); store(VIEW_KEY, v); };
  const setWait = (v: WaitChoice) => { setWaits((w) => ({ ...w, [kind]: v })); store(kind === "short" ? WAIT_SHORT_KEY : WAIT_KEY, v); };
  const setShow = (v: string) => { setShowState(v); store(showKey(presetId), v); };
  const steps = stepsFor(kind, kind === "short" && step === 3).filter((s) => !premiere || s.n !== 1).map((s) => (premiere && s.label === "下載" ? { ...s, label: "放回 Premiere", icon: <IconFilm size={18} /> } : s));
  const lastStep = steps[steps.length - 1].n;
  const cardsStep = kind === "short" ? 3 : -1;
  const downloadStep = lastStep;
  const reachable = result ? lastStep : 1;
  const rank = (id: PresetId) => (PICK_ORDER.includes(id) ? PICK_ORDER.indexOf(id) : PICK_ORDER.length);
  const pickable = useMemo(() => presetsFor(kind).sort((a, b) => rank(a.id) - rank(b.id)), [presetVersion, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  reachableRef.current = Math.max(reachableRef.current, reachable);

  useEffect(() => { if (step > lastStep) go(lastStep); }, [step, lastStep]); // eslint-disable-line react-hooks/exhaustive-deps
  function go(n: number) {
    if (step === PROOF && n > PROOF && cues.some(isBlank) && !cues.every(isBlank)) nm.onCues(cues.filter((c) => !isBlank(c)));
    reachableRef.current = Math.max(reachableRef.current, n);
    setStep(n);
    const h = n > 1 ? `#/transcribe/${n}` : "#/transcribe";
    if (window.location.hash !== h && onThisPage()) window.location.hash = h;
    top.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }
  useEffect(() => {
    const on = (e: HashChangeEvent) => {
      if (!onThisPage()) return;
      if (rewriting.current) return window.history.replaceState(null, "", "#/transcribe");
      if (writingMalay.current) return window.history.replaceState(null, "", `#/transcribe/${reachableRef.current}`);
      const n = stepFromHash();
      if (n === 1 && reachableRef.current >= PROOF && loadSession() && !/#\/?(transcribe|exactsub|whisper)/.test(e.oldURL)) {
        window.history.replaceState(null, "", `#/transcribe/${PROOF}`); setStep(PROOF); return;
      }
      if (n <= reachableRef.current) setStep(n);
      else window.history.replaceState(null, "", n > 1 ? `#/transcribe/${Math.min(n, reachableRef.current)}` : "#/transcribe");
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const sttOptions = (p: ProviderDef, mdl: string, s: Pick<RunSetup, "terms" | "language" | "prompt" | "diarize"> = { terms: sttTerms, language, prompt, diarize }) => buildSttOptions(p, mdl, s, keys[p.keyId], endpoint);
  const transcribeWith = (p: ProviderDef, mdl: string, pcm: Float32Array, signal: AbortSignal, onProgress: (f: number) => void) => runTranscribeWith(p, sttOptions(p, mdl), pcm, ranges, toTraditional, language, signal, onProgress);
  const transcribeHere = (pcm: Float32Array, signal: AbortSignal) => runLocalEar(pcm, { signal, traditional: toTraditional, ranges, ear, setRunStage, setStage, setVague, setProgress });

  function okToResegment(): boolean {
    if (mode === "opus" && episode) return true;
    if (edits && !window.confirm("重新斷句會蓋掉你改過的字幕，要繼續嗎？")) return false;
    setEdits(null); setCutAligned(null); return true;
  }
  function pickPreset(id: PresetId) {
    setOutState(loadOutput(id));
    if (id === presetId || !okToResegment()) return;
    const p = getPreset(id);
    setPresetId(id); store(PRESET_KEY, id); store(kindKey(p.kind), id);
    setGlossaryState(loadGlossary(id)); setLanguage(defaultLanguage(id)); setShowState(stored<string>(showKey(id), () => true, ""));
    setSegOpt(optionsFromPreset(p, result?.text ?? ""));
    if (p.kind !== kind) setLookState(loadLook(p.kind));
  }
  function editPreset(patch: PresetEdits | null) {
    const next = patch === null ? null : { ...loadPresetEdits(presetId), ...patch };
    savePresetEdits(presetId, next); setPresetVersion((v) => v + 1);
    if (!edits || (mode === "opus" && episode)) setSegOpt(optionsFromPreset(getPreset(presetId), result?.text ?? ""));
  }
  const editLook = (patch: Partial<Omit<ShortLook, "style">>) => editPreset({ look: { ...loadPresetEdits(presetId).look, ...patch } });
  const editMalay = (patch: Partial<MalayRules>) => editPreset({ malay: { ...loadPresetEdits(presetId).malay, ...patch } });
  const pickMode = (m: SegMode, p?: FlowPlan) => { setMode(m); if (p) { setWantPlanState(p); store(PLAN_KEY, p); } };
  const pickProvider = (id: ProviderId) => { setProviderId(id); setModel(getProvider(id).models[0].id); store(PROVIDER_KEY, id); if (id === secondId) setSecondId(RECOMMENDED_ORDER.find((x) => x !== id && getProvider(x).recommended) ?? "gemini"); };
  const setListen = (on: boolean) => { setListenState(on); store(LISTEN_KEY, on ? "on" : "off"); };
  const setFlex = (on: boolean) => { setFlexState(on); store(FLEX_KEY, on ? "on" : "off"); };
  const setThird = (on: boolean) => { setThirdState(on); store(THIRD_KEY, on ? "on" : "off"); };
  const setExtras = (next: Card[]) => { setExtrasState(next); if (file) saveExtras(file, next); };
  const setLook = (l: PreviewLook) => { setLookState(l); saveLook(kind, l); };
  const openRules = () => {
    setSetupOpen(true); go(1);
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(".rules-panel");
      for (let d = el?.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
      el?.scrollIntoView?.({ block: "center" });
    }, 60);
  };
  const changeSeg = (p: Partial<SegmentOptions>) => { if (okToResegment()) setSegOpt((o) => ({ ...o, ...p })); };

  const newFlow = mode === "opus" && !!episode;
  const composedBy = newFlow ? (runMeta?.settings.services as { composer?: { model: string } } | undefined)?.composer : undefined;
  const zhMain = !!composedBy && (episode!.zhMain ?? (runMeta?.settings.writing ? runMeta.settings.writing !== "general" : (normalizePresetId(runMeta?.settings.preset) ?? presetId) === "ccy-long"));
  const row: CueRow = zhMain ? "zh" : "source";
  const runSeg = metaSegment(runMeta);
  const unwritten = composedBy && composedBy.model !== PASTED && composing ? unwrittenLines(episode!.lines) : [];
  const costFor = (mins: number) => estimate({
    minutes: mins, main: { id: provider.id, model, label: provider.short }, second: useDual ? { id: secondProvider.id, model: secondProvider.models[0].id, label: secondProvider.short } : null,
    third: useThird ? { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: 1 } : null, listener: listenBy ? { model: LISTEN_MODELS[listenBy], label: `重聽（${listenName(listenBy)}）` } : null,
    opus: false, judge: effectiveMode === "opus" && !composing,
    composer: composing && composeWith ? { model: composeWith.model, label: `邊聽邊寫（${composeWith.label}${useFlex ? "，半價慢速" : useWait ? `，打 ${useWait === "2h" ? 7 : 6} 折` : ""}）`, flex: useFlex, window: useWait ?? undefined, notesChars: pipe.paidNotes(plan, out)?.length } : null,
    mixed, terms: provider.supportsTerms && sttTerms.length > 0, script: effectiveMode === "opus" && script?.text && script.summaryBy === "program" ? { model: SCRIPT_CLAUDE_MODEL, label: "腳本摘要（Claude Haiku）", chars: script.text.length } : null,
  });
  costForRef.current = costFor;

  const pipe = useTranscribePipeline({
    keys, file, script, setScript, glossary, names, presetId, preset, out, composing, plan, wait, useFlex, budget, language, mixed, diarize, toTraditional, prompt, show, topic, extraPrompt, sttTerms, rulesReplacements: rules.replacements, ranges, rangesText, provider, model, useDual, secondProvider, useThird, listenBy, sttOptions, premiere, episode, samples, paid, gone, finished, rewriting, oldSave, costForRef, clearRenameRef, setStage, setRunStage, setProgress, setMinutes, setError, setKept, setParked, setTrouble, setResult, setSecond, setSegOpt, setEpisode, setRunMeta, setEdits,
  });
  const autoCues = useMemo<ProofCue[]>(() => (newFlow ? linesToCues(episode!.lines, { mixed, row }) : result ? buildCuesFor(result, segOpt, preset, rules, mixed) : []), [newFlow, episode, mixed, row, result, segOpt, rules, preset]); // eslint-disable-line react-hooks/exhaustive-deps
  const cues: ProofCue[] = edits ?? autoCues;
  const twoRows = hasRows(cues);
  const view: ProofView = twoRows ? "list" : premiere ? backView : wantView;
  const nm = useTranscribeNames({ step, running, file, cues, edits, setEdits, episode, setEpisode, glossary, setGlossaryState, presetId, names, newFlow, row, removed, setOkCues, setHandEdited });
  clearRenameRef.current = nm.clearRename;
  const ff = useTranscribeFreeFlow({
    keys, file, setFile, minutes, kind, presetId, setPresetId, preset, out, setOutState, setGlossaryState, setLookState, setLanguage, setNames, setShowState, setTopic, setExtraPrompt, setRangesText, setPrompt, setDiarize, setToTraditional, setBudgetText, setProviderId, setModel, setWantPlanState, setWaits, setScript, setMode, setResume, autoKind, script, result, setResult, second, setSecond, episode, setEpisode, runMeta, setRunMeta, cues, setEdits, segOpt, setSegOpt, mixed, toTraditional, show, topic, extraPrompt, sttTerms, rulesReplacements: rules.replacements, running, stage, progress, paying, setPaying, setStage, setRunStage, setProgress, setError, setParked, setDownloaded, setHandEdited, handEdited, setOkCues, setSuspects: nm.setSuspects, setSeen, setWatched, setTake, setBackView, removed, oldSave, abort, paid, gone, halfway, setHalfway, resume, cutScan, premiere, hasKeyFor, makeSetup: pipe.makeSetup, sttOptions, pipelineInput: pipe.pipelineInput, makeComposer: pipe.makeComposer, decode: pipe.decode, runNew: pipe.runNew, freeOutput: pipe.freeOutput, notesFor: pipe.notesFor, paidNotes: pipe.paidNotes, clearRename: nm.clearRename, setRenamed: nm.setRenamed, onCues: nm.onCues, startRef, composeWith, unwritten, zhMain, runSeg: runSeg ?? null, keepFile,
  });
  const runHook = useTranscribeRun({
    file, ready, local, made, names, topic, script, preset, mixed, rules, provider, model, effectiveMode, paying, result, second, episode, runMeta, edits, samples, abort, paid, rewriting, reachableRef, removed, usedFor, makeSetup: pipe.makeSetup, decode: pipe.decode, runNew: pipe.runNew, transcribeHere, transcribeWith, resumePending: ff.resumePending, discard: ff.discard, refreshHalfway: ff.refreshHalfway, clearRename: nm.clearRename, go, setMade, setGotFile, setPaidNote, setDownloaded, setError, setResult, setSecond, setEpisode, setRunMeta, setEdits, setSeen, setOkCues, setWatched, setHighlights, setCutAligned, setTrouble, setJump, setTake, setProgress, setRunStage, setStage, setSegOpt, setParked,
  });
  startRef.current = runHook.start;

  function restore(w: SavedWork, f: File, at = PROOF) {
    if (abort.current && running) return;
    nm.clearRename(); setMade(null); setGotFile(false); bringNotes(w, f, loadSuspects); setFile(f); keepFile(f);
    const pid = normalizePresetId(w.presetId);
    if (pid) { setPresetId(pid); setGlossaryState(loadGlossary(pid)); setShowState(stored<string>(showKey(pid), () => true, "")); setSegOpt(metaSegment(w.runMeta ?? null) ?? optionsFromPreset(getPreset(pid), w.result?.text ?? "")); if (getPreset(pid).kind !== kind) setLookState(loadLook(getPreset(pid).kind)); }
    setLanguage(w.language); if (w.mode === "rule" || w.mode === "opus") setMode(w.mode);
    setResult(w.result ?? { words: [], segments: [], text: "" }); setSecond(w.second ?? null); setScript(scriptFromSave(w.script)); setEpisode(w.episode ?? null);
    oldSave.current = w.mode === "opus" && !w.episode; setRunMeta(w.runMeta ?? null); setRangesText(w.rangesText ?? "");
    const was = w.runMeta?.settings;
    if (Array.isArray(was?.names)) setNames((was.names as string[]).join("、")); if (typeof was?.topic === "string") setTopic(was.topic);
    if (w.names !== undefined) setNames(w.names); if (w.topic !== undefined) setTopic(w.topic);
    ff.setFreeSaid(null); ff.setTurnedOn(null); ff.setMalayGo(false); ff.setMalaySaid(null); setHandEdited(!!w.touched);
    if (typeof was?.toTraditional === "boolean") setToTraditional(was.toTraditional);
    setEdits(w.cues); setSeen(w.seen ?? 0); setOkCues(new Set(w.okCues ?? [])); setWatched(w.watched ?? NO_WATCH); setHighlights(w.highlights ?? null); removed.current.clear();
    setCutAligned(w.cutAligned || w.downloaded ? 0 : null); setRedo(false);
    setOutState(isOutput(w.output) ? w.output : w.episode?.zhMain === false ? { kind: "source" } : defaultOutput(pid ?? presetId));
    setJump(undefined); setTake((n) => n + 1); setDownloaded(w.downloaded); setResume(null);
    reachableRef.current = getPreset(pid ?? presetId).kind === "short" ? 4 : 3;
    go(Math.min(Math.max(at, PROOF), reachableRef.current));
  }

  const canAskSuspects = ccyStyle && kind === "long" && zhMain && !!file && cues.some((c) => c.candidates?.length);
  const suspectBox = (later: boolean) => file && <SuspectHelper id={fileKey(file)} cues={cues} names={pipe.flagNames.filter((n) => !rules.replacements.some(([wrong]) => wrong === n))} list={nm.suspects} ok={okCues} onList={nm.keepSuspects} later={later} />;
  const canFix = !!premiere && !twoRows && premiere.session.from !== "timeline" && !!result && (result.words.length > 0 || result.segments.length > 0);
  const isDraft = mode === "rule" && !episode;
  const fixing = canFix && (ff.turnedOn ?? (isDraft && !premiere?.session.self && !handEdited));
  useEffect(() => { if (premiere) setBackView(premiere.session.from === "timeline" ? "list" : "watch"); }, [premiere?.session.token]); // eslint-disable-line react-hooks/exhaustive-deps
  const sawAll = !!cues.length && seen >= cues[cues.length - 1].end - 0.5;
  const making = canFix && (fixing || paying !== null || ff.fulling);
  useEffect(() => {
    if (step === PROOF || !result || !cues.length || running || translating || cutAligned !== null || !autoCutAlignOf(preset)) return;
    if (!readyFor(cutScan.table, cues, AUTO_CUT_MOVE)) return;
    const r = snapWithTable(cues, cutScan.table!, { maxMove: AUTO_CUT_MOVE, minDuration: segOpt.minDuration });
    setCutAligned(r.changed); if (!r.changed) return; if (downloaded) setRedo(true); nm.onCues(r.cues);
  }, [step, result, cues, running, translating, cutAligned, preset, cutScan.table]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportLines = useMemo<LineRecord[]>(() => (newFlow ? episode!.lines : syncLinesFromCues([], cues, { newBy: "main" }).map((l) => (mixed ? l : { ...l, lang: "zh" as const }))), [newFlow, episode, cues, mixed]);
  const srt = useMemo(() => (twoRows ? cuesToSrt(cues.filter((c) => !isBlank(c))) : linesToSrt(exportLines, row)), [twoRows, cues, exportLines, row]);
  const issues = useMemo(() => (step >= PROOF ? runChecks(row === "zh" ? cues.map((c) => ({ ...c, lang: "zh" as const })) : cues, preset, { toTraditional: isJapanese(cues.map((c) => c.text).join("")) ? undefined : toTrad }) : []), [cues, row, preset, toTrad, step >= PROOF]); // eslint-disable-line react-hooks/exhaustive-deps
  const checkTimes = useMemo(() => cues.map((c) => c.start), [cues]);
  useEffect(() => void (step !== PROOF && setJump(undefined)), [step]);
  useEffect(() => setDownloaded(false), [edits]);

  useEffect(() => {
    if (!file || !result || !cues.length) return;
    const save = () => {
      saveNow.current = null;
      saveWork({
        fileName: file.name, fileSize: file.size, fileModified: file.lastModified, step, presetId, language, mode, cues, result, second, downloaded, script: scriptForSave(script),
        ...(episode ? { episode } : {}), ...(runMeta ? { runMeta } : {}), ...(rangesText.trim() ? { rangesText } : {}), ...(names.trim() ? { names } : {}), ...(topic.trim() ? { topic } : {}), ...(handEdited ? { touched: true } : {}), ...(seen > 0 ? { seen } : {}), ...(okCues.size ? { okCues: [...okCues] } : {}), ...(watched !== NO_WATCH ? { watched } : {}), ...(cutAligned !== null ? { cutAligned: true } : {}), ...(highlights?.length ? { highlights } : {}), output: out,
      });
      keepFile(file);
      if (finished.current && sameFile(finished.current, { fileName: file.name, fileSize: file.size, fileModified: file.lastModified })) {
        finished.current = null;
        void workStoredFor(file).then(async (ok) => {
          if (!ok && workState().newer) return;
          if (!ok) return setError("字幕做好了，但瀏覽器存不下（空間可能滿了）。請先下載，再到「紀錄」刪掉用不到的。");
          for (const p of await loadPendings()) if (sameFile(file, p)) await ff.discard(p);
          ff.refreshHalfway();
        });
      }
    };
    saveNow.current = save;
    const t = setTimeout(save, 500);
    return () => clearTimeout(t);
  }, [file, result, second, cues, step, presetId, language, mode, downloaded, script, episode, runMeta, rangesText, names, topic, seen, okCues, watched, cutAligned, highlights, out]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => saveNow.current?.(), []);
  useEffect(() => { onSaveNow(() => saveNow.current?.()); return () => onSaveNow(null); }, []);
  useEffect(() => {
    const k = getKeptFile();
    if (resume && k && sameFile(k, resume)) restore(resume, k, stepFromHash());
    else if (!k && loadSession()) window.location.replace("#/premiere");
    else if (stepFromHash() > 1) window.history.replaceState(null, "", "#/transcribe");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const canLeave = running && parked && kept;
  const leaveNote = canLeave ? (
    <Alert kind="info">已經全部送出去了，{wait === "8h" ? "最久 8 小時寫好" : "通常 15–25 分鐘寫好，最久 2 小時"}。可以放著，也可以關掉分頁：回來選同一支影片就會接著拿，不用再付錢。{!remember && (<label className="check inline"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>回來時要用同一把 API key，這台電腦還沒記住。勾這裡記住，就不用再填（別人也會用的電腦不要勾）。</span></label>)}</Alert>
  ) : running && parked && !kept ? <Alert kind="warn">已經送出去了，但這個瀏覽器存不下進度（可能是無痕模式或空間滿了）：請不要關掉分頁，關掉就接不回來。</Alert> : null;
  const busy = running || translating || paying !== null;
  useEffect(() => {
    if (busy) return setRunState("running");
    if (getRunState() !== "running") return;
    if ((error || ff.fullError || ff.payError) && !onThisPage()) return setRunState("failed");
    const t = setTimeout(() => void workSaved().then(() => getRunState() === "running" && setRunState(onThisPage() ? "off" : "done")), 1500);
    return () => clearTimeout(t);
  }, [busy, error, ff.fullError, ff.payError]);
  useEffect(() => () => { if (getRunState() === "running") setRunState("off"); }, []);
  useEffect(() => {
    const on = () => { if (!onThisPage()) top.current?.parentElement?.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => m.pause()); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const claudeOn = useAsksOf(premiere?.session.token ?? "-")[0]?.name ?? "";
  useLeaveWarning((running && !canLeave) || translating || paying !== null || !!claudeOn || (!!result && cues.length > 0 && !downloaded));
  useRunSignals(running, vague ? null : stage ? progress : 0, stage, !!error || !!ff.fullError, premiere ? "#/transcribe/2" : undefined);

  const name = file ? baseName(file.name) : "subtitle";
  const bilingualFlow = newFlow && out.kind === "to";
  const to = out.kind === "to" ? out.lang : "ms";
  const pair = out.kind === "to" && out.withZh, toName = rowName(to, pair);
  const trLines = useMemo(() => (episode ? linesFor(episode, to) : []), [episode, to]);
  const needZh = out.kind === "to" && to !== "ms" && out.withZh && !zhMain;
  const outStale = !!composedBy && zhMain !== (out.kind !== "source");
  const malay = useMemo(() => (bilingualFlow ? malayStatus(trLines, zhMain || to !== "ms", needZh) : { missing: 0, stale: 0 }), [bilingualFlow, trLines, zhMain, to, needZh]);
  const episodePeople = useMemo(() => [...new Set([...episodeNames(names), ...(script ? confirmedPeople(script) : [])])], [names, script]);
  const zhIssues = useMemo(() => exportIssues(exportLines, "zh"), [exportLines]);
  const biIssues = useMemo(() => exportIssues(newFlow ? linesFor({ ...episode!, lines: exportLines }, "ms") : exportLines, "bilingual"), [newFlow, episode, exportLines]);
  const shortCards = useMemo(() => (preset.look ? resolveCards(cues as ShortCue[], extras) : []), [preset.look, cues, extras]);
  const usesRoles = useMemo(() => new Set((cues as ShortCue[]).map((c) => c.role ?? "host")).size > 1, [cues]);
  const clipCues = useMemo(() => {
    const src = new Map(exportLines.map((l) => [l.id, l.source]));
    const said = step > PROOF ? speechTimes(cues.map((c) => ({ start: c.start, end: c.end, text: (c.id && src.get(c.id)) || c.text })), result?.words ?? []) : cues;
    return cues.map((c, i) => ({ id: c.id, text: c.text, start: said[i].start, end: said[i].end }));
  }, [cues, exportLines, result, step]);
  const exp = createTranscribeExporter({
    file, name, presetId, preset, newFlow, twoRows, bilingualFlow, ccyStyle, colored, mixed, zhMain, row, out, to, toName, cues, clipCues, exportLines, srt, episode, setEpisode, runMeta, composedBy, providerShort: provider.short, model, elevenShort: ff.eleven.short, premiere, saveNow: () => saveNow.current?.(), setSentNow, setDownloaded, setGotFile, setRedo, shortCards, fps,
  });
  const sentSrt = sentNow ?? premiere?.session.sent ?? null;
  const overCount = cues.filter((c) => displayLength(c.text) > segOpt.maxChars).length;
  const pending = cues.filter(needsCheck).length;
  const runStale = newFlow && !!runSeg && (runSeg.maxChars !== segOpt.maxChars || runSeg.maxDuration !== segOpt.maxDuration || runSeg.fillGap !== segOpt.fillGap || runSeg.punct !== segOpt.punct || runMeta?.settings.preset !== presetId);
  const unwrittenWhy = metaWarnings(runMeta).find((w) => /句沒有寫成/.test(w))?.split("標成要確認：")[1] ?? "";
  const fillUsd = composeWith && unwritten.length ? composeCostFor(unwritten.length, unwritten.length / LINES_PER_MINUTE, composeWith.model, { flex: useFlex, notesChars: pipe.paidNotes(plan, out)?.length }) : null;
  const oldNames = Array.isArray(runMeta?.settings.names) ? (runMeta!.settings.names as string[]) : null;
  const newNames = newFlow && oldNames ? episodeNames(names).filter((n) => !oldNames.includes(n)) : [];
  const canRewrite = newFlow && effectiveMode === "opus" && !!result && (result.words.length > 0 || result.segments.length > 0);
  const unknownShort = !!file && minutes !== null && minutes <= 3 && shape === null;
  const nextSeg = optionsFromPreset(preset, result?.text || result?.words.map((w) => w.text).join("") || "");
  const recut = newFlow && useThird && thirdAgain({ lines: episode!.lines, ran: runSeg, next: nextSeg, main: result, aiBreaks: !!preset.aiBreaks });
  const againUsd = recut ? sttCost("openai", GPT_TRANSCRIBE_MODEL, runMinutes ?? 0) : 0;
  const rewriteUsd = !newFlow ? null : composing && composeWith ? composeCostFor(episode!.lines.length, runMinutes ?? 0, composeWith.model, { flex: useFlex, window: useWait ?? undefined, notesChars: pipe.paidNotes(plan, out)?.length }) : runMinutes ? judgeCost(runMinutes, judgeWith) + (listenBy ? (listenCost(runMinutes, LISTEN_MODELS[listenBy]) ?? 0) : 0) : null;
  const judged = newFlow ? episode!.lines.filter((l) => l.decision?.by === "opus").length : 0;
  const runWarnings = newFlow ? [...metaWarnings(runMeta), ...(metaStopped(runMeta) ? [metaStopped(runMeta)!] : [])] : [];
  const testRanges = newFlow && episode!.ranges?.length ? episode!.ranges : null;
  const cost = runMinutes ? costFor(runMinutes) : null;
  const aiName = composing ? "AI" : "Claude";
  const per = (f: (mins: number) => number | null) => { const usd = f(runMinutes ?? 60) ?? 0; return runMinutes == null ? `每小時影片${aboutUsd(usd)}` : aboutUsd(usd); };
  const planPrice = (p: "best" | "saver") => per((m) => estimate({ minutes: m, main: { id: provider.id, model, label: provider.short }, second: null, third: p === "best" && third ? { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: 1 } : null, opus: false, composer: { model: COMPOSE_PLANS[p].model, label: COMPOSE_PLANS[p].label, flex: p === "saver" && flex, window: p === "best" && wait !== "now" ? wait : undefined }, terms: provider.supportsTerms && sttTerms.length > 0 }).total);
  const needMalay = bilingualFlow && (malay.missing > 0 || malay.stale > 0);
  const malayUsd = useMemo(() => (needMalay && step === PROOF ? malayCost(trLines, { presetId, glossary, people: episodePeople, keys, fromZh: zhMain, to }) : null), [needMalay, step, trLines, presetId, glossary, episodePeople, keys, zhMain, to]);
  const proofNext = needMalay ? { label: makeName(to, pair), icon: <IconGlobe size={22} />, hint: `下一步自動${makeName(to, pair)}${malayUsd ? `，${aboutUsd(malayUsd).trim()}` : ""}，一兩分鐘。` } : premiere ? { label: "放回 Premiere", icon: <IconFilm size={22} />, hint: "會放上時間軸，時間自己對好。" } : { label: "去下載", icon: <IconDownload size={22} /> };
  const sentThis = !!premiere && step === downloadStep && (premiere.state === "ok" || premiere.state === "todo") && sentSrt === hashString(exp.mainSrt(exportLines));
  useEffect(() => {
    if (!premiere) return;
    const drafted = premiere.session.from !== "timeline"; const back = step === downloadStep;
    setPremierePath([...(drafted ? [{ label: "AI 改字幕", state: making ? ("now" as const) : isDraft ? ("warn" as const) : ("done" as const), ...(isDraft && !making ? { note: "沒改" } : {}) }] : []), { label: drafted ? "你看一遍" : "改字", state: making ? "next" : !back ? "now" : !drafted || twoRows || sawAll ? "done" : "warn", ...(back && drafted && !twoRows && !sawAll ? { note: seen > 1 ? `看到 ${formatClock(seen)}` : "還沒看" } : {}) }, { label: "放回 Premiere", state: sentThis ? "done" : back ? "now" : "next" }]);
  });
  useEffect(() => () => setPremierePath([]), []);
  const stopsNow = useMemo(() => (premiere && !making && step === PROOF ? stopsFor(cues, issues, okCues, out.kind !== "source", canAskSuspects ? nm.suspects : []).size : 0), [premiere, making, step, cues, issues, okCues, out.kind, canAskSuspects, nm.suspects]);
  usePanelSay(premiere && !making && step === PROOF && result ? premiere.session : null, { ...(seen > 1 && minutes ? { stage: "watch" as const, value: Math.min(1, seen / (minutes * 60)) } : { stage: "ready" as const, note: `${cues.length} 句${stopsNow ? `，${stopsNow} 句要你看，播到會自動停` : ""}` }), ...(isDraft && premiere?.session.from !== "timeline" ? { raw: true as const } : {}) });
  const notBack = !!premiere && step === downloadStep && premiere.state === "failed" && !premiere.away;
  usePanelSay(notBack ? premiere.session : null, notBack ? { stage: "turn", note: "字幕還沒放回 Premiere，回網頁再按一次" } : null);
  const canMalay = !!premiere && !bilingualFlow && cues.some((c) => /\p{Script=Han}/u.test(c.text));
  const malayNext = () => { ff.setMalayGo(true); setBackView("list"); setTimeout(() => document.querySelector(".free-fix.below")?.scrollIntoView({ behavior: "smooth", block: "center" }), 60); };
  const nextFromProof = () => { autoMalay.current = bilingualFlow; autoSend.current = !!premiere && !needMalay && sentSrt !== hashString(exp.mainSrt(exportLines)); go(downloadStep); };
  useEffect(() => { if (step !== downloadStep || !autoSend.current) return; autoSend.current = false; void exp.backToPremiere(); }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const namesPanel = (flat: boolean) => <NamesPanel flat={flat} groups={nm.nameGroups} onRename={nm.renameEverywhere} canUndo={nm.canUndoRename} onUndo={() => nm.undoRename()} disabled={running} onPending={setPendingNames} />;
  const modeCards: ModeCardItem[] = [
    { m: "opus", plan: "best", icon: <IconSparkle size={18} />, label: PLAN_LABEL.best, tip: "錯字最少・AI 聽著聲音寫", price: `連轉錄${planPrice("best")}`, best: true },
    { m: "opus", plan: "saver", icon: <IconSparkle size={18} />, label: PLAN_LABEL.saver, tip: "更便宜，錯字多一些", price: `連轉錄${planPrice("saver")}` },
    { m: "opus", plan: "steps", icon: <IconSparkle size={18} />, label: "Claude Opus", tip: ccyStyle ? "分步：先定原話版，全中文版另外翻" : "只判斷有疑問的句子", price: `${per((m) => judgeCost(m, judgeWith))}，另加轉錄` },
    { m: "rule", icon: <IconPause size={18} />, label: "依停頓", tip: "不經過 AI，沒有人幫你改錯字", price: "只付轉錄的錢" },
  ];
  const otherCards = modeCards.filter((o) => o.plan !== "best" && o.plan !== "saver");
  const otherPicked = otherCards.some((o) => mode === o.m && (!o.plan || shownPlan === o.plan));
  const otherOpen = showOther || otherPicked;
  const shownCards = !otherOpen ? modeCards.filter((o) => !otherCards.includes(o)) : modeCards;
  const advSummary = [local ? "名詞表、字幕規則，平常不用改" : "名詞表、字幕規則、轉錄服務，平常不用改", ranges ? `只跑 ${ranges.length} 段` : null, !local && effectiveMode === "opus" && budget != null ? `最多 US$${budget}` : null, !local && mode === "opus" && extraPrompt.trim() ? "有額外指令" : null].filter(Boolean).join(" · ");
  const earNames = [...new Set([provider.short, ...(useDual ? [secondProvider.short] : []), ...(useThird ? ["OpenAI"] : []), ...(listenBy ? [listenBy === "openai" ? "OpenAI" : "Gemini"] : []), ...(composing ? [plan === "saver" ? "Gemini" : "OpenAI"] : effectiveMode === "opus" ? ["Claude"] : [])])].map((n) => n.split(" ")[0]);
  const recommended = PROVIDERS.filter((p) => p.recommended).sort((a, b) => RECOMMENDED_ORDER.indexOf(a.id) - RECOMMENDED_ORDER.indexOf(b.id));
  const others = PROVIDERS.filter((p) => !p.recommended && !isRetired(p));

  return (
    <ClaudeDoor link={premiere?.session ?? null}>
      <div ref={top} className={step === PROOF && !making ? "wide-page" : ""}>
        {!premiere && <PageHeader icon={<IconMic size={24} />} title="影音轉字幕" desc="放影片、看一遍、下載。" />}
        {!premiere && <Stepper steps={steps} step={step} reachable={running || translating ? 0 : reachable} doneUpTo={result ? 1 : 0} onGo={go} />}
        <WorkAlert />
        <AskClaudeNote />
        {running && trouble && <Alert kind="warn">{trouble === "offline" ? "現在連不上 AI 服務，請看一下網路。" : "AI 服務現在很忙。"}會自己一直再試（最多約 15 分鐘），不用重按，也不會重複收錢。</Alert>}
        {step === 1 && (
          <TranscribeSetupSection
            running={running} halfway={halfway} file={file} resume={resume} setResume={setResume} made={made} setMade={setMade} local={local} ear={ear} earNames={earNames} paying={paying} autoKind={autoKind} saveNowRef={saveNow} names={names} setNames={setNames} topic={topic} setTopic={setTopic} script={script} setScript={setScript} notes={pipe.ownNotes} onNotes={composing && plan === "best" && pipe.canNote(out) ? pipe.setOwnNotes : undefined} usedForRef={usedFor} setFile={setFile} reachableRef={reachableRef} setResult={setResult} setEdits={setEdits} setEpisode={setEpisode} setRunMeta={setRunMeta} setRangesText={setRangesText} restore={restore} resumePending={ff.resumePending} dropPending={ff.dropPending} askStyle={askStyle} askLong={askLong} unknownShort={unknownShort} kind={kind} presetId={presetId} preset={preset} pickPreset={pickPreset} pickable={pickable} out={out} setOut={setOut} effectiveMode={effectiveMode} mode={mode} composing={composing} canTranscribe={canTranscribe} glossary={glossary} keys={keys} premiere={premiere} setupOpen={setupOpen} setSetupOpen={setSetupOpen} shownPlan={shownPlan} wait={wait} setWait={setWait} cost={cost} planPrice={planPrice} ranges={ranges} parsedRangesErrors={parsedRanges.errors} budgetText={budgetText} budget={budget} shownCards={shownCards} otherPicked={otherPicked} otherOpen={otherOpen} setShowOther={setShowOther} pickMode={pickMode} planKey={planKey} plan={plan} flex={flex} setFlex={setFlex} provider={provider} lackAi={lackAi} wantPlan={wantPlan} fallbackNotes={fallbackNotes} canLeave={canLeave} runStage={runStage} vague={vague} progress={progress} stage={stage} useThird={useThird} listenBy={listenBy} leaveNote={leaveNote} error={error} paidNote={paidNote} canRewrite={canRewrite} outStale={outStale} newNames={newNames} recut={recut} rewriteUsd={rewriteUsd} runMinutes={runMinutes} againUsd={againUsd} rerunClaude={runHook.rerunClaude} result={result} go={go} abortRef={abort} ready={ready} run={runHook.run}
            providerSection={<TranscribeProviderSection advSummary={advSummary} local={local} glossary={glossary} setGlossaryState={setGlossaryState} presetId={presetId} preset={preset} editPreset={editPreset} editLook={editLook} editMalay={editMalay} rulesReset={rulesReset} setRulesReset={setRulesReset} recommended={recommended} others={others} showMore={showMore} setShowMore={setShowMore} providerId={providerId} pickProvider={pickProvider} chosenProvider={chosenProvider} chosenModel={chosenModel} setModel={setModel} hasKeyFor={hasKeyFor} running={running} runMinutes={runMinutes} minutes={minutes} language={language} setLanguage={setLanguage} show={show} setShow={setShow} brandNames={brandNames} topic={topic} setTopic={setTopic} compare={compare} composing={composing} dual={dual} setDual={setDual} useDual={useDual} secondProvider={secondProvider} setSecondId={setSecondId} third={third} setThird={setThird} effectiveMode={effectiveMode} listen={listen} setListen={setListen} listenName={listenName} listenBy={listenBy} keys={keys} provider={provider} diarize={diarize} setDiarize={setDiarize} useThird={useThird} composeWith={composeWith} out={out} prompt={prompt} setPrompt={setPrompt} toTraditional={toTraditional} setToTraditional={setToTraditional} parsedRangesErrors={parsedRanges.errors} ranges={ranges} rangesText={rangesText} setRangesText={setRangesText} mode={mode} extraPrompt={extraPrompt} setExtraPrompt={setExtraPrompt} budgetText={budgetText} setBudgetText={setBudgetText} budget={budget} cost={cost} />}
          />
        )}
        {step === PROOF && result && file && (
          <TranscribeProofStep
            premiere={premiere} making={making} twoRows={twoRows} view={view} setView={setView} cues={cues} watchDone={watchDone} setWatchDone={setWatchDone} sawAll={sawAll} nextFromProof={nextFromProof} running={running} newFlow={newFlow} judged={judged} pending={pending} preset={preset} presetId={presetId} testRanges={testRanges} edits={edits} downloadRunResult={exp.downloadRunResult} unwritten={unwritten} unwrittenWhy={unwrittenWhy} fillUsd={fillUsd} fillMissing={ff.fillMissing} runWarnings={runWarnings} runStale={runStale} aiName={aiName} effectiveMode={effectiveMode} rerunClaude={runHook.rerunClaude} result={result} episode={episode} setJump={setJump} mode={mode} oldSave={oldSave} canFix={canFix} isDraft={isDraft} freeSaid={ff.freeSaid} composedBy={composedBy} file={file} second={second} setSecond={setSecond} betterEar={ff.betterEar} fullWay={ff.fullWay} setPayError={ff.setPayError} setFullError={ff.setFullError} freeJob={ff.freeJob} canNote={pipe.canNote} freeOutput={pipe.freeOutput} takeFree={ff.takeFree} handEdited={handEdited} fixing={fixing} setTurnedOn={ff.setTurnedOn} turnedOn={ff.turnedOn} canAskSuspects={canAskSuspects} suspectBox={suspectBox} freeWarn={ff.freeWarn} seen={seen} setSeen={setSeen} namesPanel={namesPanel} progress={progress} stage={stage} leaveNote={leaveNote} abortRef={abort} error={error} issues={issues} checkTimes={checkTimes} take={take} okCues={okCues} setOkCues={setOkCues} watched={watched} setWatched={setWatched} suspects={nm.suspects} nameGroupsLen={nm.nameGroups.length} canUndoRename={nm.canUndoRename} askLang={out.kind !== "source"} pendingNames={pendingNames} proofNext={proofNext} translating={translating} canMalay={canMalay} malayNext={malayNext} onCues={nm.onCues} samples={samples} segOpt={segOpt} look={look} setLook={setLook} kind={kind} jump={jump} shortCards={shortCards} usesRoles={usesRoles} cutScan={cutScan} cutAligned={cutAligned} setCutAligned={setCutAligned} renamed={nm.renamed} glossary={glossary} setGlossaryState={setGlossaryState} overCount={overCount} openRules={openRules} changeSeg={changeSeg} okToResegment={okToResegment} episodePeople={episodePeople} malaySaid={ff.malaySaid} malayGo={ff.malayGo} takeMalay={ff.takeMalay} go={go}
          />
        )}
        {step === cardsStep && result && file && (
          <TranscribeCardsStep file={file} preset={preset} cues={cues} onCues={nm.onCues} extras={extras} setExtras={setExtras} anthropicKey={keys.anthropic} terms={rules.terms} go={go} downloadStep={downloadStep} />
        )}
        {step === downloadStep && result && (
          <TranscribeDownloadStep
            premiere={premiere} backToPremiere={exp.backToPremiere} downloadOwn={exp.downloadOwn} translating={translating} needMalay={needMalay} go={go} twoRows={twoRows} sawAll={sawAll} seen={seen} setBackView={setBackView} sentSrt={sentSrt} mainSrt={exp.mainSrt} exportLines={exportLines} paying={paying} fulling={ff.fulling} claudeOn={claudeOn} bilingualFlow={bilingualFlow} cues={cues} clipCues={clipCues} preset={preset} cutAligned={cutAligned} redo={redo} cutScan={cutScan} to={to} trLines={trLines} out={out} downloaded={downloaded} setDownloaded={setDownloaded} setEpisode={setEpisode} presetId={presetId} glossary={glossary} episodePeople={episodePeople} zhMain={zhMain} writingMalay={writingMalay} setTranslating={setTranslating} autoMalay={autoMalay} setMalayLeft={setMalayLeft} malayLeft={malayLeft} downloadSrt={exp.downloadSrt} colored={colored} malay={malay} toName={toName} ccyStyle={ccyStyle} needZh={needZh} kind={kind} gotFile={gotFile} zhIssues={zhIssues} exportLinesList={exportLines} name={name} srt={srt} runMeta={runMeta} testRanges={testRanges} downloadRunResult={exp.downloadRunResult} newFlow={newFlow} outStale={outStale} handToTranslate={exp.handToTranslate} ownSrt={exp.ownSrt} biIssues={biIssues} issues={issues} checkTimes={checkTimes} checkClear={episode ? undefined : onlyLooks(result?.here)} setJump={setJump} mixed={mixed} file={file} minutes={minutes} keys={{ anthropic: keys.anthropic, openai: keys.openai, google: keys.google }} highlights={highlights} mode={mode} highlightSrt={exp.highlightSrt} setHighlights={setHighlights} extras={extras} cardsStep={cardsStep} downloadPremiere={exp.downloadPremiere} shortCards={shortCards} fps={fps} setFps={setFps}
          />
        )}
      </div>
    </ClaudeDoor>
  );
}
