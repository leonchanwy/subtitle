import { useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, Segmented, useLeaveWarning } from "../components";
import { IconCheck, IconDownload, IconEye, IconLandscape, IconMic, IconPause, IconPortrait, IconSparkle, IconStyle, IconUpload } from "../icons";
import { AudioReadError, decodeToMono16k, encodeWav } from "../lib/audio";
import { formatClock, parseRanges, rangesSeconds } from "../lib/ranges";
import { GPT_TRANSCRIBE_MODEL } from "../lib/thirdListen";
import { FOREIGN_MODES, type ForeignMode, MIXED, cleanForLang, labelLangs, zhOnlyText } from "../lib/lang";
import { type SavedWork, clearWork, getKeptFile, keepFile, loadWork, markDownloaded, sameFile, saveWork, savedSrt, savedTime, workName } from "../lib/work";
import { PRICES_CHECKED, PRICE_NOTES, THIRD_SHARE, aboutUsd, estimate, formatUsd, opusCost, sttCost, sttPriceText } from "../lib/cost";
import { applyReplacementsToLines, convertLinesToTraditional } from "../lib/exactsub";
import { GROUPS, GROUP_LABELS, type Glossary, countTerms, defaultGlossary, episodeNames, glossaryEntries, glossaryRules, loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { SCRIPT_CLAUDE_MODEL, type ScriptState, mergeCandidates, mergeTerms, organizeScript, scriptContextBlock, scriptForSave, scriptFromSave } from "../lib/script";
import ScriptPanel from "./ScriptPanel";
import { GlossaryIO } from "../GlossaryIO";
import { useKeys } from "../lib/keys";
import { useCutScan } from "../lib/useCutScan";
import { friendlyError } from "../lib/llm";
import {
  type PresetId,
  type SegmentOptions,
  type VideoKind,
  type PresetEdits,
  type MalayRules,
  applyVariants,
  autoCutAlignOf,
  basePreset,
  buildPresetCues,
  loadPresetEdits,
  savePresetEdits,
  displayLength,
  finishTimes,
  getPreset,
  normalizePresetId,
  optionsFromPreset,
  presetsFor,
  variantPairs,
} from "../lib/presets";
import type { Card } from "../lib/cards";
import { type ShortLook } from "../lib/shortStyle";
import { type ShortCue, loadExtras, resolveCards, saveExtras } from "../lib/shortCards";
import { buildPremiereZip } from "../lib/premiere";
import { downloadZip } from "../lib/zip";
import { FPS_LIST, type Fps } from "../lib/timecode";
import CardsStep from "./CardsStep";
import { runChecks } from "../lib/checks";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type RelistenItem, type ReviewedCue, fixShortCues, opusReview } from "../lib/review";
import { baseName, downloadText, handOff } from "../lib/srt";
import {
  type ChunkResult,
  type ProviderDef,
  type ProviderId,
  LANGUAGES,
  PROVIDERS,
  TranscribeError,
  chunksFor,
  cuesToSrt,
  getProvider,
  isMostlyCjk,
  promptWithTerms,
  transcribeChunks,
} from "../lib/transcribe";
import SubtitlePreview, { type PreviewLook, loadLook, needsCheck, saveLook } from "./SubtitlePreview";

const PROVIDER_KEY = "atsub.transcribeProvider";
/** 第三家（GPT Transcribe 只聽分歧片段）開或關，記在瀏覽器 */
const THIRD_KEY = "atsub.thirdListen";
const PRESET_KEY = "atsub.preset";
/** 節目名：每個風格各記一個 */
const showKey = (id: string) => `atsub.showName.${id}`;
/** CCY 長影片常混講華文、馬來文和英文，預設用混講（ElevenLabs 會加馬來文當第二語言，Gemini 兩種語言都列） */
const defaultLanguage = (id: PresetId) => (id === "ccy-long" ? MIXED : "zh");
const RECOMMENDED_ORDER: ProviderId[] = ["elevenlabs", "gemini", "groq", "xai", "azure", "openai"];
/** 第二家的優先順序：和主服務不同引擎、費用低的排前面 */
const SECOND_ORDER: Record<ProviderId, ProviderId[]> = {
  elevenlabs: ["gemini", "groq", "xai", "azure", "openai"],
  gemini: ["elevenlabs", "groq", "xai", "azure", "openai"],
  groq: ["gemini", "elevenlabs", "xai", "azure", "openai"],
  xai: ["gemini", "elevenlabs", "groq", "azure", "openai"],
  azure: ["gemini", "elevenlabs", "groq", "xai", "openai"],
  openai: ["gemini", "elevenlabs", "groq", "xai", "azure"],
};
/** 各家服務用中性的字母方塊代表（不使用各家商標） */
const MARKS: Record<ProviderId, string> = { elevenlabs: "EL", gemini: "Ge", groq: "Gq", xai: "xA", azure: "Ms", openai: "OA" };

type StepDef = { n: number; label: string; icon: React.ReactNode };
/** 短影片在校對和下載之間多一個「字卡」步驟 */
function stepsFor(kind: VideoKind): StepDef[] {
  const head: StepDef[] = [
    { n: 1, label: "上傳", icon: <IconUpload size={18} /> },
    { n: 2, label: "風格", icon: <IconStyle size={18} /> },
    { n: 3, label: "轉錄", icon: <IconMic size={18} /> },
    { n: 4, label: "校對", icon: <IconEye size={18} /> },
  ];
  if (kind === "short") return [...head, { n: 5, label: "字卡", icon: <IconSparkle size={18} /> }, { n: 6, label: "下載", icon: <IconDownload size={18} /> }];
  return [...head, { n: 5, label: "下載", icon: <IconDownload size={18} /> }];
}
const MAX_STEP = 6;
const FPS_KEY = "atsub.premiereFps";

function Stepper({ steps, step, reachable, doneUpTo, onGo }: { steps: StepDef[]; step: number; reachable: number; doneUpTo: number; onGo: (n: number) => void }) {
  return (
    <ol className="stepper" aria-label="步驟">
      {steps.map((s) => {
        const state = s.n === step ? "active" : s.n < step || s.n <= doneUpTo ? "done" : "";
        const can = s.n !== step && s.n <= reachable;
        return (
          <li key={s.n} className={state} aria-current={s.n === step ? "step" : undefined}>
            <button type="button" disabled={!can} onClick={() => onGo(s.n)}>
              <span className="stepper-icon">{state === "done" ? <IconCheck size={16} /> : s.icon}</span>
              <span className="stepper-label">{s.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function stored<T extends string>(key: string, ok: (v: string) => boolean, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v && ok(v)) return v as T;
  } catch {
    /* ignore */
  }
  return fallback;
}
function store(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* ignore */
  }
}

function ProviderCard({ p, selected, hasKey, onPick, disabled, compact, price }: { p: ProviderDef; selected: boolean; hasKey: boolean; onPick: () => void; disabled?: boolean; compact?: boolean; price?: string }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`provider ${selected ? "selected" : ""} ${compact ? "compact" : ""}`} onClick={onPick} disabled={disabled}>
      <span className="provider-mark" aria-hidden>
        {MARKS[p.id]}
      </span>
      <span className="provider-body">
        <span className="provider-top">
          {p.short}
          {p.recommended && !compact && <span className="pill accent">推薦</span>}
        </span>
        {!compact && <small title={p.blurb}>{p.tag ?? p.blurb}</small>}
        {price && <small className="price">{price}</small>}
      </span>
      {hasKey && <span className="key-dot" title="已填 key" />}
    </button>
  );
}

function CostLine({ cost, providers }: { cost: ReturnType<typeof estimate> | null; providers: ProviderId[] }) {
  if (!cost) return <p className="cost-line">選好檔案後會顯示這次大概要花多少錢。</p>;
  const known = cost.parts.filter((p) => p.usd != null);
  const notes = providers.map((id) => PRICE_NOTES[id]).filter(Boolean);
  return (
    <div className="cost-line">
      <span>
        這次大概 <strong>{formatUsd(cost.total)}</strong>
        {known.length > 1 && <span className="cost-parts">（{known.map((p) => `${p.label} ${formatUsd(p.usd!)}`).join(" + ")}）</span>}
      </span>
      <small>
        估算，價格查於 {PRICES_CHECKED}，用你自己的 key 付費。{notes.join(" ")}
      </small>
    </div>
  );
}

type SegMode = "rule" | "opus";
/** relisten：Claude 校對後還沒把握的句子，之後的「針對性重聽」（relisten.ts）從這裡接 */
type AiOutcome = { cues: ReviewedCue[]; maxChars: number; presetId: PresetId; fixed: number; unsure: number; relisten: RelistenItem[] };

/** 網址裡的步驟：#/transcribe/4 */
function stepFromHash(): number {
  const m = window.location.hash.match(/^#\/?(?:transcribe|exactsub|whisper)\/(\d)/);
  return m ? Math.min(MAX_STEP, Math.max(1, +m[1])) : 1;
}

export default function Transcribe() {
  const { keys } = useKeys();
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  // 選好影片就在背景分析鏡頭切換（音檔跳過），校對時「對齊鏡頭」查表就好
  const cutScan = useCutScan(file);
  // 上次沒做完的工作（自動存在瀏覽器）
  const [resume, setResume] = useState<SavedWork | null>(() => loadWork());
  const [downloaded, setDownloaded] = useState(false);
  const reachableRef = useRef(1);
  // 舊版存的「short」會換成節目短片（見 presets.ts 的 LEGACY_PRESET_IDS）
  const initialPreset = normalizePresetId(stored<string>(PRESET_KEY, (v) => normalizePresetId(v) !== null, "ccy-long")) ?? "ccy-long";
  const [presetId, setPresetId] = useState<PresetId>(initialPreset);
  const [presetVersion, setPresetVersion] = useState(0);
  const preset = useMemo(() => getPreset(presetId), [presetId, presetVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showRules, setShowRules] = useState(false);
  // 按「恢復預設」時加一，讓語助詞欄位重新讀預設值
  const [rulesReset, setRulesReset] = useState(0);
  // 交片前檢查點一個問題：跳到那一句
  const [jump, setJump] = useState<{ i: number; n: number } | undefined>(undefined);
  const toTrad = useToTraditional();
  const kind: VideoKind = preset.kind;
  const [providerId, setProviderId] = useState<ProviderId>(() => stored<ProviderId>(PROVIDER_KEY, (v) => PROVIDERS.some((p) => p.id === v), "elevenlabs"));
  const provider = getProvider(providerId);
  const [model, setModel] = useState(provider.models[0].id);
  const [language, setLanguage] = useState<string>(() => defaultLanguage(initialPreset));
  // CCY 長影片：不管語言選什麼，都標出每句講的語言（講馬來文、英文的句子在翻譯步驟補中文意思）
  const mixed = language === MIXED || presetId === "ccy-long";
  const [prompt, setPrompt] = useState("繁體！");
  const [glossary, setGlossaryState] = useState<Glossary>(() => loadGlossary(initialPreset));
  const [showGlossary, setShowGlossary] = useState(false);
  const [names, setNames] = useState("");
  const [topic, setTopic] = useState("");
  // 這集的腳本（可不填）：勾選的名詞併進這集的名詞，摘要給 Claude 校對當背景
  const [script, setScript] = useState<ScriptState | null>(null);
  const [show, setShowState] = useState<string>(() => stored<string>(showKey(initialPreset), () => true, ""));
  const [toTraditional, setToTraditional] = useState(true);
  // 預設交給 Claude Opus 斷句校對，並請第二家轉錄給 Claude 比對；沒有 key 時會自動退回（見下面的 effectiveMode）
  const [mode, setMode] = useState<SegMode>("opus");
  const [extraPrompt, setExtraPrompt] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [dual, setDual] = useState(true);
  const [secondId, setSecondId] = useState<ProviderId>("gemini");
  // 第三家：前兩家有分歧的片段請 GPT Transcribe 再聽一次（預設開，缺 OpenAI key 時退回兩家）
  const [third, setThirdState] = useState<boolean>(() => stored<string>(THIRD_KEY, (v) => v === "on" || v === "off", "on") === "on");
  // 分辨說話者：只有混音、沒有分軌，說話者一律靠轉錄服務分
  const [diarize, setDiarize] = useState(true);
  // 只跑幾段：例如「9:00–11:00, 23:20–26:20」，空白就是整集
  const [rangesText, setRangesText] = useState("");

  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [second, setSecond] = useState<ChunkResult | null>(null);
  const [segOpt, setSegOpt] = useState<SegmentOptions>(() => optionsFromPreset(getPreset(initialPreset)));
  const [ai, setAi] = useState<AiOutcome | null>(null);
  const [edits, setEdits] = useState<ReviewedCue[] | null>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [look, setLookState] = useState<PreviewLook>(() => loadLook(getPreset(initialPreset).kind));
  // 短影片另外加的字卡（黃色大字、人物標籤、花字）；同一支影片會從瀏覽器拿回上次的
  const [extras, setExtrasState] = useState<Card[]>([]);
  const [fps, setFps] = useState<Fps>(() => {
    const v = Number(stored<string>(FPS_KEY, (x) => FPS_LIST.includes(Number(x) as Fps), "30"));
    return v as Fps;
  });
  const abort = useRef<AbortController | null>(null);
  const samples = useRef<Float32Array | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // 換了影片：拿回這支影片上次的字卡（沒有就是空的）
  useEffect(() => {
    setExtrasState(file ? loadExtras(file) : []);
  }, [file]);

  // 選好檔案就讀出長度，開始前可以估算費用
  useEffect(() => {
    setMinutes(null);
    samples.current = null;
    if (!file) return;
    let url = "";
    try {
      url = URL.createObjectURL(file);
    } catch {
      return;
    }
    const el = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setMinutes(el.duration / 60);
      URL.revokeObjectURL(url);
    };
    el.onerror = () => URL.revokeObjectURL(url);
    el.src = url;
    return () => {
      el.onloadedmetadata = null;
      el.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const endpoint = keys.azureEndpoint;
  const hasKeyFor = (p: ProviderDef) => !!keys[p.keyId] && (!p.needsEndpoint || !!endpoint);
  // 沒填 Claude key：這次先用依停頓斷句，不卡住
  const effectiveMode: SegMode = mode === "opus" && !keys.anthropic ? "rule" : mode;
  // 第二家：先用選的那家；那家沒 key 就換一家有 key 的（優先和主服務互補、便宜的）
  const secondCandidates = [secondId, ...SECOND_ORDER[providerId]].filter((id, i, a) => id !== providerId && a.indexOf(id) === i);
  const autoSecondId = secondCandidates.find((id) => hasKeyFor(getProvider(id)));
  const secondProvider = getProvider(autoSecondId ?? secondId);
  const useDual = effectiveMode === "opus" && dual && !!autoSecondId;
  const useThird = useDual && third && !!keys.openai;
  const parsedRanges = useMemo(() => parseRanges(rangesText, minutes != null ? minutes * 60 : null), [rangesText, minutes]);
  const ranges = parsedRanges.ranges.length && !parsedRanges.errors.length ? parsedRanges.ranges : null;
  // 費用和進度照實際送出的長度算：有選時間範圍就只算那幾段
  const runMinutes = minutes == null ? null : ranges ? Math.min(minutes, rangesSeconds(ranges) / 60) : minutes;
  const fallbackNotes = [
    mode === "opus" && !keys.anthropic ? "還沒填 Claude 的 key，這次先用依停頓斷句；填了就會交給 Claude Opus 校對。" : null,
    effectiveMode === "opus" && dual && !autoSecondId ? "還沒有第二家轉錄服務的 key，這次只用一家；填 Gemini 或 Groq 的 key 就會自動加上比對。" : null,
    useDual && autoSecondId !== secondId ? `${getProvider(secondId).short} 還沒填 key，這次改用 ${secondProvider.short} 當第二家。` : null,
    useDual && third && !keys.openai ? "還沒填 OpenAI 的 key，這次用兩家加 Claude Opus；填了就會請 GPT Transcribe 重聽兩家有分歧的片段。" : null,
  ].filter(Boolean) as string[];
  const ready = !!file && hasKeyFor(provider) && !parsedRanges.errors.length;
  const running = stage !== null;
  const scriptTerms = useMemo(() => script?.terms ?? [], [script]);
  const rules = useMemo(() => glossaryRules(glossary, mergeTerms(episodeNames(names), scriptTerms)), [glossary, names, scriptTerms]);
  // 送給轉錄服務的名單：這集人名排最前面、再來是腳本確認的詞，名單有上限時先截掉後面的
  const sttTerms = useMemo(() => mergeTerms([...episodeNames(names), ...scriptTerms], rules.terms), [names, scriptTerms, rules]);
  const brandNames = useMemo(() => glossaryEntries(glossary).filter((e) => e.group === "brands").map((e) => e.zh), [glossary]);
  const [foreignMode, setForeignMode] = useState<ForeignMode>("mark");
  function setShow(v: string) {
    setShowState(v);
    store(showKey(presetId), v);
  }
  // 短影片：1 上傳、2 風格、3 轉錄、4 校對、5 字卡、6 下載；長影片沒有字卡，5 是下載
  const steps = stepsFor(kind);
  const lastStep = steps[steps.length - 1].n;
  const cardsStep = kind === "short" ? 5 : -1;
  const downloadStep = lastStep;
  const reachable = result ? lastStep : file ? 3 : 1;
  reachableRef.current = Math.max(reachableRef.current, reachable);

  // 從短影片換成長影片時，沒有第 6 步了，回到最後一步
  useEffect(() => {
    if (step > lastStep) go(lastStep);
  }, [step, lastStep]); // eslint-disable-line react-hooks/exhaustive-deps

  // 每一步有自己的網址，瀏覽器的上一頁、下一頁就是流程的上一步、下一步
  function go(n: number) {
    // 程式自己往前走（例如轉錄完到校對），這一步一定可以去
    reachableRef.current = Math.max(reachableRef.current, n);
    setStep(n);
    const h = n > 1 ? `#/transcribe/${n}` : "#/transcribe";
    if (window.location.hash !== h) window.location.hash = h;
    top.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }
  useEffect(() => {
    const on = () => {
      if (!/^#\/?(transcribe|exactsub|whisper)/.test(window.location.hash)) return;
      const n = stepFromHash();
      if (n <= reachableRef.current) setStep(n);
      else window.history.replaceState(null, "", n > 1 ? `#/transcribe/${Math.min(n, reachableRef.current)}` : "#/transcribe");
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  /** 接著上次的工作：影片要重新選同一個檔案（同一個分頁裡切換頁面回來就不用） */
  function restore(w: SavedWork, f: File, at = 4) {
    setFile(f);
    keepFile(f);
    const pid = normalizePresetId(w.presetId);
    if (pid) setPresetId(pid);
    setLanguage(w.language);
    if (w.mode === "rule" || w.mode === "opus") setMode(w.mode);
    setResult(w.result ?? { words: [], segments: [], text: "" });
    setSecond(w.second ?? null);
    setScript(scriptFromSave(w.script));
    setAi(null);
    setEdits(w.cues);
    setDownloaded(w.downloaded);
    setResume(null);
    reachableRef.current = getPreset(pid ?? presetId).kind === "short" ? 6 : 5;
    go(at >= 4 ? at : 4);
  }

  function setExtras(next: Card[]) {
    setExtrasState(next);
    if (file) saveExtras(file, next);
  }

  function setLook(l: PreviewLook) {
    setLookState(l);
    saveLook(kind, l);
  }

  /** 改斷句設定前，如果使用者已經改過字幕（或 AI 校對過），先問一下 */
  function okToResegment(): boolean {
    if (!edits) return true;
    if (!window.confirm("重新斷句會蓋掉你改過的字幕，要繼續嗎？")) return false;
    setEdits(null);
    return true;
  }

  function pickPreset(id: PresetId) {
    if (id === presetId || !okToResegment()) return;
    const p = getPreset(id);
    setPresetId(id);
    store(PRESET_KEY, id);
    setGlossaryState(loadGlossary(id));
    setLanguage(defaultLanguage(id));
    setShowState(stored<string>(showKey(id), () => true, ""));
    setSegOpt(optionsFromPreset(p, result?.text ?? ""));
    if (p.kind !== kind) setLookState(loadLook(p.kind));
  }
  /** 改斷句規則：存在瀏覽器，還沒改過字幕的話馬上照新規則重新斷句 */
  function editPreset(patch: PresetEdits | null) {
    const next = patch === null ? null : { ...loadPresetEdits(presetId), ...patch };
    savePresetEdits(presetId, next);
    setPresetVersion((v) => v + 1);
    if (!edits) setSegOpt(optionsFromPreset(getPreset(presetId), result?.text ?? ""));
  }
  /** 改短影片的畫面數字（字級、位置、底框） */
  function editLook(patch: Partial<Omit<ShortLook, "style">>) {
    editPreset({ look: { ...loadPresetEdits(presetId).look, ...patch } });
  }
  /** 改馬來文規則：和已經改過的馬來文設定合併 */
  function editMalay(patch: Partial<MalayRules>) {
    editPreset({ malay: { ...loadPresetEdits(presetId).malay, ...patch } });
  }

  function pickKind(k: VideoKind) {
    if (k === kind) return;
    pickPreset(presetsFor(k)[0].id);
  }
  function pickProvider(id: ProviderId) {
    setProviderId(id);
    setModel(getProvider(id).models[0].id);
    store(PROVIDER_KEY, id);
    if (id === secondId) setSecondId(RECOMMENDED_ORDER.find((x) => x !== id && getProvider(x).recommended) ?? "gemini");
  }
  function setThird(on: boolean) {
    setThirdState(on);
    store(THIRD_KEY, on ? "on" : "off");
  }
  function changeSeg(p: Partial<SegmentOptions>) {
    if (!okToResegment()) return;
    setSegOpt((o) => ({ ...o, ...p }));
  }

  async function transcribeWith(p: ProviderDef, mdl: string, samples: Float32Array, signal: AbortSignal, onProgress: (f: number) => void): Promise<ChunkResult> {
    const terms = sttTerms;
    let r = await transcribeChunks(
      p,
      {
        apiKey: keys[p.keyId],
        model: mdl,
        language,
        // 沒有專有名詞欄位的 Whisper 類服務：名單接在提示詞後面
        prompt: p.supportsPrompt ? (p.supportsTerms ? prompt : promptWithTerms(prompt, terms)) : undefined,
        terms: p.supportsTerms && terms.length ? terms : undefined,
        temperature: p.supportsPrompt ? 0 : undefined,
        endpoint,
        diarize,
      },
      // 有選時間範圍就只送那幾段，回來的時間已經加回整集的位置
      chunksFor(samples, p.chunkSec, ranges),
      { signal, onProgress: (done, total) => onProgress(total ? done / total : 0) },
    );
    if (!r.words.length && !r.segments.length) throw new TranscribeError(`${p.short} 轉錄完成，但沒有拿到任何有時間的句子。檔案可能沒有人聲。`);
    const sample = r.text || r.words.map((w) => w.text).join("");
    if (toTraditional && (isMostlyCjk(sample) || language === MIXED)) {
      const wt = await convertLinesToTraditional(r.words.map((w) => w.text));
      const st = await convertLinesToTraditional(r.segments.map((s) => s.text));
      const [tt] = await convertLinesToTraditional([r.text]);
      r = { words: r.words.map((w, i) => ({ ...w, text: wt[i] ?? w.text })), segments: r.segments.map((s, i) => ({ ...s, text: st[i] ?? s.text })), text: tt ?? r.text };
    }
    return r;
  }

  /** 有腳本但還只有程式擷取的段落：校對前先請 Haiku 做一次摘要（便宜，失敗就用程式擷取的） */
  async function ensureScriptSummary(signal: AbortSignal): Promise<string> {
    if (!script) return "";
    if (script.summaryBy !== "program" || !script.text || !keys.anthropic) return script.summary;
    try {
      setStage("Claude Haiku 整理這集的腳本…");
      const r = await organizeScript(script.text, script.candidates, { provider: "claude", apiKey: keys.anthropic, signal });
      if (!r.summary) return script.summary;
      // 模型新找到的詞只加進候選（不勾選），使用者勾過的不變
      setScript({ ...script, candidates: mergeCandidates(script.candidates, r.terms), summary: r.summary, summaryBy: r.model });
      return r.summary;
    } catch (e) {
      if (signal.aborted) throw e;
      return script.summary;
    }
  }

  async function runOpus(r: ChunkResult, alt: ChunkResult | null, opt: SegmentOptions, ctrl: AbortController): Promise<AiOutcome> {
    setStage(alt ? "Claude Opus 比對兩份轉錄、校對字和斷點中…" : "Claude Opus 校對字和斷點中…");
    setProgress(0);
    const base = buildPresetCues(r, opt, rules.terms);
    const summary = await ensureScriptSummary(ctrl.signal);
    const res = await opusReview(mixed ? labelLangs(base).map((c) => ({ ...c, text: cleanForLang(c.text, opt.punct, c.lang) })) : base, alt, {
      mixed,
      apiKey: keys.anthropic,
      preset,
      maxChars: opt.maxChars,
      punct: opt.punct,
      terms: rules.terms,
      context: { show, topic, names: episodeNames(names) },
      // 腳本摘要當背景：只確認寫法和主題，實際講的和腳本不同時以聽到的為準
      extraPrompt: [extraPrompt.trim(), scriptContextBlock(summary)].filter(Boolean).join("\n"),
      signal: ctrl.signal,
      onProgress: (d, t) => setProgress(t ? d / t : 1),
    });
    const out = {
      cues: res.cues,
      maxChars: opt.maxChars,
      presetId,
      fixed: res.cues.filter((c) => c.review?.status === "fixed").length,
      unsure: res.cues.filter((c) => c.review?.status === "unsure").length,
      // 針對性重聽的接點：之後把這份清單交給 relisten.ts，用 Gemini 重聽這些片段
      relisten: res.relisten,
    };
    setAi(out);
    return out;
  }

  function buildCues(r: ChunkResult, opt: SegmentOptions, aiOut: AiOutcome | null): ReviewedCue[] {
    let base: ReviewedCue[] = mode === "opus" && aiOut ? finishTimes(aiOut.cues.map((c) => ({ ...c, text: cleanForLang(c.text, opt.punct, c.lang) })), opt) : buildPresetCues(r, opt, rules.terms);
    // 兩種模式都一樣：太短的句子先借前後的時間，借不到又非常短就併到前後句
    base = fixShortCues(base, opt);
    // 華馬混講：每句標出講的語言，馬來文的行用半形標點
    if (mixed) base = labelLangs(base).map((c) => ({ ...c, text: cleanForLang(c.text, opt.punct, c.lang) }));
    if (rules.replacements.length) {
      const texts = applyReplacementsToLines(
        base.map((c) => c.text),
        rules.replacements,
      );
      base = base.map((c, i) => ({ ...c, text: texts[i] ?? c.text }));
    }
    // 最後套用用字表（例如 什麽=什麼），馬來文的句子不用
    const pairs = variantPairs(preset.variants);
    if (!pairs.length) return base;
    return base.map((c) => (c.lang === "ms" ? c : { ...c, text: applyVariants(c.text, pairs) }));
  }

  async function run() {
    if (!file || !ready) return;
    setDownloaded(false);
    setError(null);
    setResult(null);
    setSecond(null);
    setAi(null);
    setEdits(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      setStage("在你的電腦上把檔案轉成音訊…");
      setProgress(0);
      let pcm: Float32Array;
      try {
        pcm = await decodeToMono16k(file, (f) => setProgress(f));
        samples.current = pcm;
        setMinutes(pcm.length / 16000 / 60);
      } catch (e) {
        throw new TranscribeError(e instanceof AudioReadError ? e.message : "瀏覽器讀不了這個檔案的聲音。請改用 Chrome 或 Edge 最新版，或在剪接軟體只匯出聲音（m4a、mp3、wav）。");
      }
      setProgress(0);
      setStage(useDual ? `${provider.short} 和 ${secondProvider.short} 同時轉錄中…` : `${provider.short} 轉錄中…`);
      const prog = [0, 0];
      const report = () => setProgress(useDual ? (prog[0] + prog[1]) / 2 : prog[0]);
      const [r, r2] = await Promise.all([
        transcribeWith(provider, model, pcm, ctrl.signal, (f) => ((prog[0] = f), report())),
        useDual ? transcribeWith(secondProvider, secondProvider.models[0].id, pcm, ctrl.signal, (f) => ((prog[1] = f), report())) : Promise.resolve(null),
      ]);
      const opt = optionsFromPreset(preset, r.text || r.words.map((w) => w.text).join(""));
      setSegOpt(opt);
      setResult(r);
      setSecond(r2);
      if (effectiveMode === "opus") {
        try {
          await runOpus(r, r2, opt, ctrl);
        } catch (e) {
          if ((e as Error)?.name === "AbortError") throw e;
          setError(`Claude 斷句和校對沒有完成：${friendlyError(e)} 先用依停頓斷句的結果，你可以在校對步驟按「重新交給 Claude」再試。`);
        }
      }
      go(4);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError((e as Error)?.message ?? String(e));
    } finally {
      setStage(null);
    }
  }

  async function rerunOpus() {
    if (!result || !okToResegment()) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    try {
      await runOpus(result, second, segOpt, ctrl);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError(friendlyError(e));
    } finally {
      setStage(null);
    }
  }

  useEffect(() => setDownloaded(false), [edits]);
  const autoCues = useMemo<ReviewedCue[]>(() => (result ? buildCues(result, segOpt, ai) : []), [result, segOpt, mode, ai, rules, preset]); // eslint-disable-line react-hooks/exhaustive-deps
  const cues = edits ?? autoCues;
  const srt = useMemo(() => cuesToSrt(cues), [cues]);
  // 交片前檢查：照這個風格的規則（CCY 長影片就是長影片字幕標準）
  const issues = useMemo(() => (step >= 4 ? runChecks(cues, preset, { toTraditional: toTrad }) : []), [cues, preset, toTrad, step >= 4]); // eslint-disable-line react-hooks/exhaustive-deps
  const checkTimes = useMemo(() => cues.map((c) => c.start), [cues]);

  // 自動存檔：字幕、每句的修改、在哪一步、設定。停下來半秒就存一次
  useEffect(() => {
    if (!file || !result || !cues.length) return;
    const t = setTimeout(() => {
      saveWork({ fileName: file.name, fileSize: file.size, fileModified: file.lastModified, step, presetId, language, mode, cues, result, second, downloaded, script: scriptForSave(script) });
      keepFile(file);
    }, 500);
    return () => clearTimeout(t);
  }, [file, result, second, cues, step, presetId, language, mode, downloaded, script]);

  // 剛打開這一頁：同一個分頁裡從別頁回來，影片還在，就直接接著做；不然停在第一步，問要不要接著上次的工作
  useEffect(() => {
    const kept = getKeptFile();
    if (resume && kept && sameFile(kept, resume)) restore(resume, kept, stepFromHash());
    else if (stepFromHash() > 1) window.history.replaceState(null, "", "#/transcribe");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 還有沒下載的字幕：關閉或離開頁面前提醒（字幕也有自動存，提醒只是保險）
  useLeaveWarning(!!result && cues.length > 0 && !downloaded);
  // 只有中文的字幕：講馬來文、英文的句子還沒有中文意思，照選的方式標出來（交給翻譯的那份不受影響）
  const foreignCount = cues.filter((c) => c.lang === "ms" || c.lang === "en").length;
  const zhCues = useMemo(() => (foreignCount ? cues.map((c) => ({ ...c, text: zhOnlyText(c, foreignMode) })) : cues), [cues, foreignMode, foreignCount]);
  function downloadSrt() {
    const text = cuesToSrt(zhCues);
    downloadText(text, `${name}.srt`);
    setDownloaded(true);
    // 存進「紀錄」：實際下載的內容和用的服務
    const service = [`${provider.short} ${model}`, second ? "第二家比對" : "", ai ? "Claude 校對" : ""].filter(Boolean).join(" ＋ ");
    markDownloaded({ srt: text, service, fileName: file?.name });
  }
  const name = file ? baseName(file.name) : "subtitle";
  // 短影片：字幕加上字卡，預覽和匯出 Premiere 用
  const shortCards = useMemo(() => (preset.look ? resolveCards(cues as ShortCue[], extras) : []), [preset.look, cues, extras]);
  const usesRoles = useMemo(() => new Set((cues as ShortCue[]).map((c) => c.role ?? "host")).size > 1, [cues]);
  function downloadPremiere() {
    if (!preset.look || !shortCards.length) return;
    downloadZip(buildPremiereZip(shortCards, { frameRate: { fps }, baseName: name, look: preset.look }), `${name}_premiere.zip`);
  }
  const overCount = cues.filter((c) => displayLength(c.text) > segOpt.maxChars).length;
  const pending = cues.filter(needsCheck).length;
  const aiStale = mode === "opus" && !!ai && (ai.maxChars !== segOpt.maxChars || ai.presetId !== presetId);
  const reviewNote = mode === "opus" && ai && !aiStale ? `Claude 改了 ${ai.fixed + ai.unsure} 句，都已經先套用${ai.unsure ? `，其中 ${ai.unsure} 句它沒把握，標成「要確認」` : ""}。` : null;
  const cost = runMinutes
    ? estimate({
        minutes: runMinutes,
        main: { id: provider.id, model, label: provider.short },
        second: useDual ? { id: secondProvider.id, model: secondProvider.models[0].id, label: secondProvider.short } : null,
        third: useThird ? { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: THIRD_SHARE } : null,
        opus: effectiveMode === "opus",
        mixed,
        terms: provider.supportsTerms && sttTerms.length > 0,
        // 腳本還沒請模型摘要：校對前會用 Claude Haiku 做一次
        script: effectiveMode === "opus" && script?.text && script.summaryBy === "program" ? { model: SCRIPT_CLAUDE_MODEL, label: "腳本摘要（Claude Haiku）", chars: script.text.length } : null,
      })
    : null;

  const advancedSummary = [
    provider.models.find((m) => m.id === model)?.id,
    toTraditional ? "轉繁體" : null,
    provider.speakers ? (diarize ? "分說話者" : "不分說話者") : null,
    ranges ? `只跑 ${ranges.length} 段` : null,
    mode === "opus" && extraPrompt.trim() ? "有額外指令" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const recommended = PROVIDERS.filter((p) => p.recommended).sort((a, b) => RECOMMENDED_ORDER.indexOf(a.id) - RECOMMENDED_ORDER.indexOf(b.id));
  const others = PROVIDERS.filter((p) => !p.recommended);

  return (
    <div ref={top}>
      <PageHeader icon="🎙️" title="影音轉字幕" desc="一步一步來：上傳、選風格、轉錄，再在影片上校對。" />
      <Stepper steps={steps} step={step} reachable={running ? 0 : reachable} doneUpTo={result ? 3 : 0} onGo={go} />

      {step === 1 && (
        <section className="card wizard-card">
          {resume && (
            <div className="resume-card" role="status">
              <p>
                <strong>要接著上次的工作嗎？</strong>
                <br />
                {resume.fileName}・{resume.cues.length} 句・{savedTime(resume)} 自動存的{resume.downloaded ? "" : "（還沒下載）"}
              </p>
              <div className="actions">
                <label className="btn primary">
                  選同一支影片，接著校對
                  <input
                    type="file"
                    hidden
                    accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (!sameFile(f, resume) && !window.confirm(`這支檔案和上次的「${resume.fileName}」不一樣，還是要用它接著校對嗎？`)) return;
                      restore(resume, f);
                    }}
                  />
                </label>
                <button className="btn" onClick={() => downloadText(savedSrt(resume), `${workName(resume)}.srt`)}>
                  下載那份字幕
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (!window.confirm("確定不要上次的字幕了嗎？刪掉就找不回來。")) return;
                    clearWork();
                    setResume(null);
                  }}
                >
                  不用了
                </button>
              </div>
            </div>
          )}
          <h2 className="wizard-title">上傳影片</h2>
          <FileDrop
            accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
            label="選擇影片或音檔"
            hint="拖進來或點一下；影片可以在校對時直接看字幕效果"
            file={file}
            onFile={(f) => {
              setFile(f);
              // 換了影片：後面的步驟要重新做
              reachableRef.current = f ? 3 : 1;
              setResult(null);
              setEdits(null);
              setAi(null);
              if (f) go(2);
            }}
          />
          <div className="wizard-nav">
            <span />
            <button className="btn primary" disabled={!file} onClick={() => go(2)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="card wizard-card">
          <h2 className="wizard-title">這是什麼影片？</h2>
          <div className="kind-cards" role="radiogroup" aria-label="影片類型">
            {(
              [
                { k: "long", icon: <IconLandscape size={30} />, title: "長影片", sub: "橫式・訪談、節目" },
                { k: "short", icon: <IconPortrait size={30} />, title: "短影片", sub: "直式・Reels、Shorts" },
              ] as const
            ).map((o) => (
              <button key={o.k} type="button" role="radio" aria-checked={kind === o.k} className={`kind-card ${kind === o.k ? "selected" : ""}`} onClick={() => pickKind(o.k)}>
                <span className="kind-icon">{o.icon}</span>
                <strong>{o.title}</strong>
                <small>{o.sub}</small>
                {kind === o.k && (
                  <span className="kind-check">
                    <IconCheck size={14} />
                  </span>
                )}
              </button>
            ))}
          </div>
          {presetsFor(kind).length > 1 && (
            <div className="preset-pick">
              <Segmented label="斷句風格" value={presetId} onChange={pickPreset} options={presetsFor(kind).map((p) => ({ value: p.id, label: p.pickLabel ?? (p.id === "ccy-long" ? "CCY 風格" : "一般") }))} />
              <span className="preset-sub">{preset.desc}</span>
            </div>
          )}
          <button type="button" className="link-btn" onClick={() => setShowRules(!showRules)} aria-expanded={showRules}>
            斷句規則（每句最多 {preset.maxChars} 字、{preset.maxDuration} 秒）{showRules ? "▴" : "▾"}
          </button>
          {showRules && (
            <div className="glossary-panel rules-panel">
              <p className="hint">改了會存在這台電腦的瀏覽器，下次打開還在。{preset.source ? ` ${preset.source}` : ""}</p>
              <div className="seg-controls">
                <label className="mini">
                  <span>每句最多 {preset.maxChars} 字</span>
                  <input type="range" min={4} max={30} value={preset.maxChars} onChange={(e) => editPreset({ maxChars: +e.target.value })} aria-label="規則：每句最多字數" />
                </label>
                <label className="mini">
                  <span>每句最長 {preset.maxDuration} 秒</span>
                  <input type="range" min={1} max={8} step={0.5} value={preset.maxDuration} onChange={(e) => editPreset({ maxDuration: +e.target.value })} aria-label="規則：每句最長秒數" />
                </label>
                <label className="mini">
                  <span>每句最短 {preset.minDuration} 秒</span>
                  <input type="range" min={0.1} max={1.5} step={0.05} value={preset.minDuration} onChange={(e) => editPreset({ minDuration: +e.target.value })} aria-label="規則：每句最短秒數" />
                </label>
                <label className="mini">
                  <span>停頓 {preset.hardGap} 秒以上一定斷句</span>
                  <input type="range" min={0.2} max={2} step={0.1} value={preset.hardGap} onChange={(e) => editPreset({ hardGap: +e.target.value })} aria-label="規則：停頓多久一定斷句" />
                </label>
                <label className="mini">
                  <span>{preset.fillGap > 0 ? `停頓不到 ${preset.fillGap} 秒就一句接一句` : "句子之間保留停頓"}</span>
                  <input type="range" min={0} max={1.5} step={0.1} value={preset.fillGap} onChange={(e) => editPreset({ fillGap: +e.target.value })} aria-label="規則：一句接一句" />
                </label>
                <label className="mini">
                  <span>標點</span>
                  <select value={preset.punct} onChange={(e) => editPreset({ punct: e.target.value as PresetEdits["punct"] })} aria-label="規則：標點">
                    <option value="ccy">逗號換空格、問句留全形？、英文前後空格</option>
                    <option value="none">拿掉所有標點、中英文之間不空格</option>
                    <option value="basic">拿掉句尾標點</option>
                    <option value="keep">保留標點</option>
                  </select>
                </label>
              </div>
              <label className="check inline">
                <input type="checkbox" checked={autoCutAlignOf(preset)} onChange={(e) => editPreset({ autoCutAlign: e.target.checked })} aria-label="規則：自動對齊鏡頭" />
                <span>自動對齊鏡頭：進到校對時，把字幕的開始和結束貼到附近的鏡頭切換（{kind === "short" ? "短片預設開" : "長片預設關"}）</span>
              </label>
              {preset.look && (
                <>
                  <p className="hint">畫面上的字幕（像素以 1080×1920 計算，預覽和匯出 Premiere 都照這些數字）：</p>
                  <div className="seg-controls">
                    <label className="mini">
                      <span>
                        小字字級 {preset.look.dialogSize} px（畫面寬 {((preset.look.dialogSize / 1080) * 100).toFixed(1)}%）
                      </span>
                      <input type="range" min={30} max={90} value={preset.look.dialogSize} onChange={(e) => editLook({ dialogSize: +e.target.value })} aria-label="規則：小字字級" />
                    </label>
                    <label className="mini">
                      <span>
                        小字中心 y {preset.look.dialogY}（由上往下 {Math.round((preset.look.dialogY / 1920) * 100)}%）
                      </span>
                      <input type="range" min={900} max={1700} step={1} value={preset.look.dialogY} onChange={(e) => editLook({ dialogY: +e.target.value })} aria-label="規則：小字位置" />
                    </label>
                    <label className="mini">
                      <span>小字底框不透明度 {Math.round(preset.look.boxOpacity * 100)}%</span>
                      <input type="range" min={0} max={80} value={Math.round(preset.look.boxOpacity * 100)} onChange={(e) => editLook({ boxOpacity: +e.target.value / 100 })} aria-label="規則：底框不透明度" />
                    </label>
                    {preset.look.style === "show" && (
                      <>
                        <label className="mini">
                          <span>開場標題字級 {preset.look.titleSize} px</span>
                          <input type="range" min={40} max={130} value={preset.look.titleSize} onChange={(e) => editLook({ titleSize: +e.target.value })} aria-label="規則：開場標題字級" />
                        </label>
                        <label className="mini">
                          <span>
                            開場標題中心 y {preset.look.titleY}（由上往下 {Math.round((preset.look.titleY / 1920) * 100)}%）
                          </span>
                          <input type="range" min={120} max={600} value={preset.look.titleY} onChange={(e) => editLook({ titleY: +e.target.value })} aria-label="規則：開場標題位置" />
                        </label>
                      </>
                    )}
                    <label className="mini">
                      <span>
                        {preset.look.style === "show" ? "重點字" : "黃色大字"}字級 {preset.look.bigSize} px
                      </span>
                      <input type="range" min={50} max={180} value={preset.look.bigSize} onChange={(e) => editLook({ bigSize: +e.target.value })} aria-label="規則：大字字級" />
                    </label>
                    <label className="mini">
                      <span>
                        {preset.look.style === "show" ? "重點字" : "黃色大字"}中心 y {preset.look.bigY}
                      </span>
                      <input type="range" min={600} max={1500} value={preset.look.bigY} onChange={(e) => editLook({ bigY: +e.target.value })} aria-label="規則：大字位置" />
                    </label>
                  </div>
                </>
              )}
              <Field label="給 Claude 的字幕風格說明" hint="一行一條。Claude 校對時會照這些規則。">
                <textarea rows={6} value={(loadPresetEdits(presetId).aiRules ?? preset.aiRules).join("\n")} onChange={(e) => editPreset({ aiRules: e.target.value.split("\n") })} aria-label="規則：給 Claude 的風格說明" />
              </Field>
              {preset.malay && (
                <>
                  <p className="hint">雙語字幕的馬來文：翻譯和交片前檢查會照這些規則。</p>
                  <div className="seg-controls">
                    <label className="mini">
                      <span>馬來文最多 {preset.malay.maxChars} 個字元</span>
                      <input type="range" min={20} max={60} value={preset.malay.maxChars} onChange={(e) => editMalay({ maxChars: +e.target.value })} aria-label="規則：馬來文最多字元" />
                    </label>
                    <label className="mini">
                      <span>馬來文每秒目標 {preset.malay.cpsTarget} 個字元</span>
                      <input type="range" min={8} max={30} value={preset.malay.cpsTarget} onChange={(e) => editMalay({ cpsTarget: +e.target.value })} aria-label="規則：馬來文每秒目標字元" />
                    </label>
                    <label className="mini">
                      <span>馬來文每秒上限 {preset.malay.cpsMax} 個字元</span>
                      <input type="range" min={8} max={30} value={preset.malay.cpsMax} onChange={(e) => editMalay({ cpsMax: +e.target.value })} aria-label="規則：馬來文每秒上限" />
                    </label>
                  </div>
                  <Field label="馬來文規則" hint="一行一條，翻成馬來文時會照這些規則。">
                    <textarea rows={6} value={(loadPresetEdits(presetId).malay?.rules ?? preset.malay.rules).join("\n")} onChange={(e) => editMalay({ rules: e.target.value.split("\n") })} aria-label="規則：馬來文規則" />
                  </Field>
                  <Field label="用字表" hint="一行一組「錯的寫法=對的寫法」，字幕做好時會自動改，交片前檢查也會列出來。">
                    <textarea rows={4} value={loadPresetEdits(presetId).variants ?? preset.variants ?? ""} onChange={(e) => editPreset({ variants: e.target.value })} aria-label="規則：用字表" />
                  </Field>
                  <Field label="語助詞" hint="用逗號分開。只有這些字的句子會在交片前檢查裡列出來，沒有反應作用就刪掉。">
                    <input
                      key={`fillers-${presetId}-${rulesReset}`}
                      defaultValue={(preset.fillers ?? []).join(", ")}
                      onChange={(e) => editPreset({ fillers: e.target.value.split(/[,，、\s]+/).filter(Boolean) })}
                      aria-label="規則：語助詞"
                    />
                  </Field>
                </>
              )}
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  editPreset(null);
                  setRulesReset((n) => n + 1);
                }}
                disabled={!Object.keys(loadPresetEdits(presetId)).length}
              >
                恢復 {basePreset(presetId).label} 的預設規則
              </button>
            </div>
          )}
          <button type="button" className="link-btn" onClick={() => setShowGlossary(!showGlossary)} aria-expanded={showGlossary}>
            專有名詞表（{countTerms(glossary)} 個）{showGlossary ? "▴" : "▾"}
          </button>
          {showGlossary && (
            <div className="glossary-panel">
              <p className="hint">一行一個詞。轉錄服務會優先辨認這些詞，Claude 校對時也會照這些寫法改。完整寫法是「聽錯1／聽錯2=正確寫法 | 馬來文」，聽錯和馬來文都可以不寫。存在這台電腦的瀏覽器裡，每個風格各一份。</p>
              <div className="glossary-grid">
                {GROUPS.map((g) => (
                  <label key={g} className="glossary-group">
                    <span>
                      <strong>{GROUP_LABELS[g].title}</strong> <small>{GROUP_LABELS[g].hint}</small>
                    </span>
                    <textarea
                      rows={5}
                      value={glossary[g]}
                      aria-label={GROUP_LABELS[g].title}
                      onChange={(e) => {
                        const next = { ...glossary, [g]: e.target.value };
                        setGlossaryState(next);
                        saveGlossary(presetId, next);
                      }}
                    />
                  </label>
                ))}
              </div>
              <GlossaryIO
                glossary={glossary}
                presetId={presetId}
                onChange={(next) => {
                  setGlossaryState(next);
                  saveGlossary(presetId, next);
                }}
              />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  saveGlossary(presetId, null);
                  setGlossaryState(defaultGlossary(presetId));
                }}
              >
                恢復預設名單
              </button>
            </div>
          )}
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(1)}>
              上一步
            </button>
            <button className="btn primary" onClick={() => go(3)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card wizard-card">
          <h2 className="wizard-title">用哪一家轉錄？</h2>
          <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
            {[...recommended, ...(showMore ? others : others.filter((p) => p.id === providerId))].map((p) => (
              <ProviderCard key={p.id} p={p} selected={p.id === providerId} hasKey={hasKeyFor(p)} onPick={() => pickProvider(p.id)} disabled={running} price={sttPriceText(p.id, p.id === providerId ? model : p.models[0].id, runMinutes)} />
            ))}
          </div>
          {!showMore && (
            <button type="button" className="link-btn" onClick={() => setShowMore(true)}>
              更多服務（Grok、Microsoft、OpenAI）
            </button>
          )}

          <div className="option-rows">
            <div className="option-row">
              <span className="option-label">語言</span>
              <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running} aria-label="語言">
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="option-row">
              <span className="option-label">這集人名</span>
              <input value={names} onChange={(e) => setNames(e.target.value)} disabled={running} placeholder="來賓、受訪者的名字，用逗號分開（可以不填）" aria-label="這一集的人名" />
            </div>
            <div className="option-row">
              <span className="option-label">這集的腳本</span>
              <ScriptPanel script={script} onScript={setScript} glossary={glossary} keys={keys} names={names} onNames={setNames} disabled={running} />
            </div>
            <div className="option-row">
              <span className="option-label">節目</span>
              <input value={show} onChange={(e) => setShow(e.target.value)} disabled={running} list="show-names" placeholder="節目名（可以不填），例如專有名詞表裡的節目" aria-label="節目名" />
              <datalist id="show-names">
                {brandNames.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </div>
            <div className="option-row">
              <span className="option-label">在講什麼</span>
              <input value={topic} onChange={(e) => setTopic(e.target.value)} disabled={running} placeholder="一句話說這支影片的內容（可以不填），例如：各族怎麼約會、守不守時" aria-label="這支影片在講什麼" />
            </div>
            <div className="option-row">
              <span className="option-label">斷句校對</span>
              <div className="mode-cards" role="radiogroup" aria-label="斷句方式">
                {(
                  [
                    { m: "rule", icon: <IconPause size={18} />, label: "依停頓", tip: "在你的電腦上算，馬上好", price: "免費" },
                    {
                      m: "opus",
                      icon: <IconSparkle size={18} />,
                      label: "Claude Opus",
                      tip: "斷句加校對・要 Claude key",
                      price: runMinutes == null ? `每小時影片${aboutUsd(opusCost(60, dual && !!autoSecondId, mixed))}` : aboutUsd(opusCost(runMinutes, dual && !!autoSecondId, mixed)),
                    },
                  ] as const
                ).map((o) => (
                  <button key={o.m} type="button" role="radio" aria-checked={mode === o.m} className={`mode-card ${mode === o.m ? "selected" : ""}`} onClick={() => setMode(o.m)} disabled={running}>
                    {o.icon}
                    <span>
                      <span className="mode-label">
                        {o.label}
                        {o.m === "opus" && <span className="pill accent">推薦</span>}
                      </span>
                      <small>{o.tip}</small>
                      <small className="price">{o.price}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            {effectiveMode === "opus" && (
              <div className="option-row">
                <span className="option-label">參考</span>
                <label className="switch-row">
                  <input type="checkbox" role="switch" checked={dual} onChange={(e) => setDual(e.target.checked)} disabled={running} aria-label="再請一家轉錄當參考" />
                  <span>
                    再請一家轉錄，給 Claude 比對
                    <small>兩家說法不同的地方更容易抓到</small>
                  </span>
                </label>
              </div>
            )}
            {useDual && (
              <div className="option-row">
                <span className="option-label">第二家</span>
                <div className="provider-list compact" role="radiogroup" aria-label="第二家轉錄服務">
                  {[...recommended, ...others].filter((p) => p.id !== providerId && (p.recommended || p.id === secondProvider.id)).map((p) => (
                    <ProviderCard key={p.id} p={p} compact selected={p.id === secondProvider.id} hasKey={hasKeyFor(p)} onPick={() => setSecondId(p.id)} disabled={running} price={sttPriceText(p.id, p.models[0].id, runMinutes)} />
                  ))}
                </div>
              </div>
            )}
            {useDual && (
              <div className="option-row">
                <span className="option-label">第三家</span>
                <label className="switch-row">
                  <input type="checkbox" role="switch" checked={third} onChange={(e) => setThird(e.target.checked)} disabled={running} aria-label="有分歧的片段請第三家再聽一次" />
                  <span>
                    有分歧的片段請第三家再聽一次
                    <small>
                      OpenAI GPT Transcribe 只聽兩家說法不同的幾秒，不轉整集・
                      {runMinutes == null ? `每小時 ${formatUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, 60)!)}，只算重聽的片段` : `預估${aboutUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, runMinutes * THIRD_SHARE)!)}（假設一成五的時間有分歧）`}
                    </small>
                  </span>
                </label>
              </div>
            )}
          </div>
          {effectiveMode === "opus" && (
            <ul className="role-list" aria-label="這次的分工">
              <li>
                <strong>主稿</strong>：{provider.short}（文字、逐字時間{provider.speakers && diarize ? "、說話者" : ""}）
              </li>
              {useDual && (
                <li>
                  <strong>對照</strong>：{secondProvider.short}（另一家獨立聽一次，比對哪裡不同）
                </li>
              )}
              {useThird && (
                <li>
                  <strong>第三家</strong>：GPT Transcribe（只重聽有分歧的片段）
                </li>
              )}
              <li>
                <strong>定案</strong>：Claude Opus（看{useThird ? "三" : useDual ? "兩" : "這一"}個版本決定每句寫法，沒把握的標出來）
              </li>
            </ul>
          )}

          <Advanced summary={advancedSummary}>
            <p className="provider-note">{provider.note}</p>
            <div className="row">
              <Field label="轉錄模型">
                <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
                  {provider.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}・{sttPriceText(provider.id, m.id, minutes)}
                    </option>
                  ))}
                </select>
              </Field>
              {provider.supportsPrompt && (
                <Field label="提示詞" hint="例如「繁體！」讓中文輸出繁體。">
                  <input value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={running} />
                </Field>
              )}
            </div>
            <label className="check">
              <input type="checkbox" checked={toTraditional} onChange={(e) => setToTraditional(e.target.checked)} disabled={running} />
              <span>
                中文轉成繁體
                <small>用 OpenCC 在你的電腦上轉，不花 AI 費用。</small>
              </span>
            </label>
            {provider.speakers && (
              <label className="check">
                <input type="checkbox" checked={diarize} onChange={(e) => setDiarize(e.target.checked)} disabled={running} aria-label="分辨說話者" />
                <span>
                  分辨說話者
                  <small>只有混音也可以，由轉錄服務分辨。{provider.short}：{provider.speakers.note}。</small>
                </span>
              </label>
            )}
            <Field
              label="只跑這幾段（可以不填）"
              hint={
                parsedRanges.errors.length ? (
                  <span className="error-text">{parsedRanges.errors.join(" ")}</span>
                ) : ranges ? (
                  `只送 ${ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}，共 ${formatClock(rangesSeconds(ranges))}；字幕的時間照整集算。`
                ) : (
                  "一行一組「開始–結束」，格式 m:ss 或 h:mm:ss，例如 9:00–11:00。不填就是整集。"
                )
              }
            >
              <textarea rows={2} value={rangesText} onChange={(e) => setRangesText(e.target.value)} disabled={running} placeholder={"9:00–11:00\n23:20–26:20"} aria-label="只跑這幾段的時間範圍" />
            </Field>
            {mode === "opus" && (
              <Field label="給 Claude 的額外指令" hint="例如：人名「Zaza」不要改；保留語氣詞。">
                <input value={extraPrompt} onChange={(e) => setExtraPrompt(e.target.value)} disabled={running} />
              </Field>
            )}
          </Advanced>

          <NeedKeys
            ids={[
              ...(provider.needsEndpoint ? [provider.keyId, "azureEndpoint" as const] : [provider.keyId]),
            ]}
          />
          {fallbackNotes.map((n) => (
            <p key={n} className="fallback-note">
              {n}
            </p>
          ))}
          <CostLine cost={cost} providers={[...new Set<ProviderId>([provider.id, ...(useDual ? [secondProvider.id] : []), ...(useThird ? (["openai"] as ProviderId[]) : [])])]} />
          {!names.trim() && !running && (
            <Alert kind="warn">這集人名還沒填。來賓的名字最常被聽錯，填了之後轉錄服務和 Claude 都會照著寫；不填也可以開始。</Alert>
          )}
          {running && <Progress value={progress} label={stage ?? ""} />}
          {error && <Alert kind="error">{error}</Alert>}
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(2)} disabled={running}>
              上一步
            </button>
            {running ? (
              <button className="btn" onClick={() => abort.current?.abort()}>
                停止
              </button>
            ) : (
              <button className="btn primary big" disabled={!ready} onClick={run}>
                {result ? "重新轉錄" : "開始轉字幕"}
              </button>
            )}
            {result && !running && (
              <button className="btn" onClick={() => go(4)}>
                回到校對
              </button>
            )}
          </div>
        </section>
      )}

      {step === 4 && result && file && (
        <section className="card wizard-card wide" aria-label="校對">
          <div className="wizard-head">
            <h2 className="wizard-title">在影片上校對</h2>
            <span className="result-note">
              {cues.length} 句 · {preset.label}
              {mode === "opus" && ai ? " · Claude 校對過" : ""}
              {edits ? " · 有修改" : ""}
            </span>
          </div>
          {mixed && (
            <Alert kind="info">
              混講：每句前面的「華／馬／英」是這句講的語言，黃色的是沒把握的，按一下確認或切換。翻譯時，講華文或馬來文的句子保留原話、只補另一種語言；講英文的句子中文和馬來文都用翻譯。
            </Alert>
          )}
          {reviewNote && <Alert kind={pending ? "warn" : "info"}>{pending ? `${reviewNote}可以按「只看要確認的」一句一句看，覺得不對就改回原文；不看也可以直接下一步。` : reviewNote}</Alert>}
          {aiStale && (
            <Alert kind="info">
              你改了斷句設定，要重新交給 Claude 才會照新的設定斷句。
              <button className="btn small" style={{ marginLeft: 8 }} disabled={running || !keys.anthropic} onClick={rerunOpus}>
                重新交給 Claude
              </button>
            </Alert>
          )}
          {mode === "opus" && !ai && !running && (
            <Alert kind="info">
              現在是依停頓斷句的結果。{!keys.anthropic && "填好 Claude 的 key 就可以交給 Claude 校對。"}
              <button className="btn small" style={{ marginLeft: 8 }} disabled={!keys.anthropic} onClick={rerunOpus}>
                重新交給 Claude
              </button>
            </Alert>
          )}
          {running && <Progress value={progress} label={stage ?? ""} />}
          {error && <Alert kind="error">{error}</Alert>}
          <CheckPanel issues={issues} times={checkTimes} manual={!!preset.malay} onJump={(i) => setJump((j) => ({ i, n: (j?.n ?? 0) + 1 }))} />
          <SubtitlePreview
            file={file}
            cues={cues}
            onChange={setEdits}
            fallbackAudio={() => (samples.current ? encodeWav(samples.current) : null)}
            minDuration={segOpt.minDuration}
            look={look}
            onLook={setLook}
            kind={kind}
            maxChars={segOpt.maxChars}
            jumpTo={jump}
            overlay={preset.look ? { look: preset.look, cards: shortCards, roles: usesRoles, name: preset.label } : undefined}
            cutScan={cutScan}
            autoAlign={autoCutAlignOf(preset)}
            fresh={edits === null}
            glossary={glossary}
            onAddGlossary={(g) => {
              // 校對時人手改的名詞：加進這個風格的名詞表，下一集轉錄和校對沿用
              const next = mergeEntries(glossary, [{ group: g.group, zh: g.right, ms: "", misheard: [g.wrong] }], "merge").glossary;
              setGlossaryState(next);
              saveGlossary(presetId, next);
            }}
          />
          <Advanced title="斷句設定" summary={`每句最多 ${segOpt.maxChars} 字、${segOpt.maxDuration} 秒${overCount ? ` · ${overCount} 句超過字數` : ""}`}>
            <div className="seg-controls">
              <label className="mini">
                <span>每句最多 {segOpt.maxChars} 字</span>
                <input type="range" min={kind === "short" ? 4 : 8} max={kind === "short" ? 16 : 30} value={segOpt.maxChars} onChange={(e) => changeSeg({ maxChars: +e.target.value, idealChars: Math.max(3, Math.round(+e.target.value * 0.5)) })} aria-label="每句最多字數" />
              </label>
              <label className="mini">
                <span>每句最長 {segOpt.maxDuration} 秒</span>
                <input type="range" min={1} max={8} step={0.5} value={segOpt.maxDuration} onChange={(e) => changeSeg({ maxDuration: +e.target.value })} aria-label="每句最長秒數" />
              </label>
              <label className="check inline">
                <input type="checkbox" checked={segOpt.fillGap > 0} onChange={(e) => changeSeg({ fillGap: e.target.checked ? 0.6 : 0 })} />
                <span>字幕一句接一句</span>
              </label>
              <label className="check inline">
                <input type="checkbox" checked={segOpt.punct !== "keep"} onChange={(e) => changeSeg({ punct: e.target.checked ? (preset.punct === "keep" ? "ccy" : preset.punct) : "keep" })} />
                <span>拿掉標點</span>
              </label>
              {edits && (
                <button className="btn small" onClick={() => okToResegment()}>
                  恢復自動斷句
                </button>
              )}
            </div>
          </Advanced>
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(3)}>
              上一步
            </button>
            <button className="btn primary" onClick={() => go(kind === "short" ? cardsStep : downloadStep)}>
              {kind === "short" ? "下一步：字卡" : "下一步：下載"}
            </button>
          </div>
        </section>
      )}

      {step === cardsStep && result && file && (
        <section className="card wizard-card wide" aria-label="字卡">
          <div className="wizard-head">
            <h2 className="wizard-title">加字卡</h2>
            <span className="result-note">
              {preset.label} · {extras.length} 張字卡
            </span>
          </div>
          <CardsStep file={file} preset={preset} cues={cues as ShortCue[]} onCues={(c) => setEdits(c)} extras={extras} onExtras={setExtras} apiKey={keys.anthropic} terms={rules.terms} />
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(4)}>
              上一步
            </button>
            <button className="btn primary" onClick={() => go(downloadStep)}>
              下一步：下載
            </button>
          </div>
        </section>
      )}

      {step === downloadStep && result && (
        <section className="card wizard-card">
          <h2 className="wizard-title">下載字幕</h2>
          <p className="result-note">
            {cues.length} 句 · {preset.label}
          </p>
          <div className="actions">
            <button className="btn primary big" onClick={downloadSrt}>
              下載 SRT
            </button>
            <button className="btn" onClick={() => downloadText(zhCues.map((c) => c.text).join("\n"), `${name}.txt`)}>
              下載純文字
            </button>
            <CopyButton text={srt} label="複製 SRT" />
          </div>
          {foreignCount > 0 && (
            <div className="option-row">
              <span className="option-label">外語句子</span>
              <select value={foreignMode} onChange={(e) => setForeignMode(e.target.value as ForeignMode)} aria-label="講馬來文或英文的句子">
                {FOREIGN_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <small className="hint">有 {foreignCount} 句講馬來文或英文，還沒有中文意思；翻成雙語時會補上。</small>
            </div>
          )}
          <CheckPanel
            issues={issues}
            times={checkTimes}
            manual={!!preset.malay}
            onJump={(i) => {
              setJump((j) => ({ i, n: (j?.n ?? 0) + 1 }));
              go(4);
            }}
          />
          <div className="next-steps">
            <p className="next-title">{mixed ? "接下來：每句補另一種語言，合併成雙語" : "接下來"}</p>
            <div className="next-links">
              <a className="btn" href="#/translate" onClick={() => handOff(`${name}.srt`, srt, presetId, mixed ? cues.map((c) => c.lang ?? "zh") : undefined)}>
                {mixed ? "補另一種語言，做成雙語 →" : "翻成雙語 →"}
              </a>
              <a className="btn" href="#/correct" onClick={() => handOff(`${name}.srt`, srt, presetId, mixed ? cues.map((c) => c.lang ?? "zh") : undefined)}>
                用詞彙表修錯字 →
              </a>
            </div>
          </div>
          {preset.look && (
            <div className="premiere-export">
              <p className="next-title">匯出給 Premiere</p>
              <div className="actions">
                <button className="btn" onClick={downloadPremiere} disabled={!shortCards.length}>
                  下載 Premiere 字卡包（.zip）
                </button>
                <label className="mini">
                  <span>影格率</span>
                  <select
                    value={fps}
                    onChange={(e) => {
                      setFps(+e.target.value as Fps);
                      store(FPS_KEY, e.target.value);
                    }}
                    aria-label="影格率"
                  >
                    {FPS_LIST.map((f) => (
                      <option key={f} value={f}>
                        {f} fps
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="hint">
                一個 zip：每一層一份 SRT（01-、02- 開頭）、<code>cards.xml</code>（Final Cut Pro 7 XML，字卡排好在 1080×1920 的序列上）、<code>cards.json</code>（給 sweetice-premiere 面板）。
              </p>
              <ol>
                <li>先試 cards.xml：在 Premiere 選「檔案 &gt; 讀入」，會多一個序列，每張字卡是一段文字。陰影、描邊和底框帶不過去，要自己補。</li>
                <li>位置或字形不對，就用 SRT：每一層的 .srt 讀入後拖到時間軸，各層存一個字幕軌樣式，下一支片直接套。</li>
                <li>完整試做步驟和要回報的事項在 repo 的 web/docs/premiere-export.md。</li>
              </ol>
            </div>
          )}
          <Advanced title="SRT 原始文字">
            <textarea readOnly rows={8} className="preview" value={srt} />
          </Advanced>
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(4)}>
              回到校對
            </button>
            <span />
          </div>
        </section>
      )}
    </div>
  );
}
