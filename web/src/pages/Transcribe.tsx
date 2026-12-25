import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, Segmented, openKeys, useLeaveWarning } from "../components";
import { IconArrowLeft, IconArrowRight, IconCheck, IconClock, IconDownload, IconEye, IconGear, IconGlobe, IconList, IconMic, IconPause, IconPerson, IconPlay, IconReplay, IconSparkle, IconStyle, IconUpload, IconFilm, IconLandscape, IconPortrait } from "../icons";
import { askNotify } from "../lib/notify";
import { NO_WATCH, type WatchLog } from "../lib/watchLog";
import { AudioReadError, decodeToMono16k, encodeWav } from "../lib/audio";
import { formatClock, parseRanges, rangesSeconds } from "../lib/ranges";
import { GPT_TRANSCRIBE_MODEL } from "../lib/thirdListen";
import { MIXED, cleanForLang, defaultLanguage, labelLangs } from "../lib/lang";
import { collapseRepeats, collapseWords, tidyWords } from "../lib/pipeline/words";
import { type PendingRun, type RunSetup, type RunSummary, type WaitChoice, clearPending, loadPendings, sameSetup, savePending, transcriptKey, withRunLock } from "../lib/pending";
import { getRunState, setRunState } from "../lib/busy";
import { backgroundJobs } from "../lib/pipeline/background";
import { type SavedWork, clearWork, getKeptFile, keepFile, loadWork, markDownloaded, formatTime, workState, paidEar, sameFile, staleHere, saveHighlights, saveWork, savedSrt, savedTime, workName, workSaved, workStoredFor } from "../lib/work";
import { LINES_PER_MINUTE, PRICES_CHECKED, PRICE_NOTES, aboutUsd, composeCostFor, estimate, formatUsd, judgeCost, listenCost, sttCost, sttPriceText } from "../lib/cost";
import { applyReplacementsToLines, convertLinesToTraditional, loadTraditionalConverter } from "../lib/exactsub";
import { LISTEN_MODELS, audioListener, listenerFor } from "../lib/pipeline/listen";
import { COMPOSE_PLANS, type ComposePlan, type SavedJob, createComposer, unwrittenLines } from "../lib/pipeline/compose";
import { type FlowPlan, PLAN_LABEL, pickPlan } from "../lib/pipeline/deps";
import { type PipelineDeps, type PipelineInput, claudeJudge, finishLines, fixTerms, gptThird, judgeBackground, providerTranscriber, runPipeline } from "../lib/pipeline/run";
import { loadTranscriptTraditional } from "../lib/zhConvert";
import { buildRunResult } from "../lib/pipeline/runResult";
import { MISSING, exportIssues, lineText, linesToSrt, lockNew } from "../lib/pipeline/lock";
import type { Episode, LineRecord, RunResult } from "../lib/pipeline/types";
import { type CueRow, linesToCues, syncLinesFromCues } from "../lib/lineCues";
import { type ProofCue, needsCheck } from "../lib/proofread";
import { APP_VERSION } from "../lib/version";
import { GROUPS, GROUP_LABELS, type Glossary, countTerms, defaultGlossary, episodeNames, glossaryEntries, glossaryRules, loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { SCRIPT_CLAUDE_MODEL, type ScriptState, confirmedPeople, mergeCandidates, mergeTerms, organizeScript, scriptForSave, scriptFromSave } from "../lib/script";
import ScriptPanel from "./ScriptPanel";
import { GlossaryIO } from "../GlossaryIO";
import { setRemember, useKeys } from "../lib/keys";
import { moveOk, stopsFor } from "../lib/watch";
import { readyFor, snapWithTable } from "../lib/cutscan";
import { type CutScanView, useCutScan } from "../lib/useCutScan";
import { friendlyError, getClientOverrides } from "../lib/llm";
import {
  type PresetId,
  DEFAULT_PRESET,
  PRESET_KEY,
  kindKey,
  pickedKey,
  writingOf,
  wordingRules,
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
  getPreset,
  normalizePresetId,
  optionsFromPreset,
  presetsFor,
  variantPairs,
  isCcy,
} from "../lib/presets";
import type { Card } from "../lib/cards";
import { type ShortLook } from "../lib/shortStyle";
import { type ShortCue, loadExtras, resolveCards, saveExtras } from "../lib/shortCards";
import { buildPremiereZip } from "../lib/premiere";
import { downloadZip } from "../lib/zip";
import { FPS_LIST, type Fps } from "../lib/timecode";
import CardsStep from "./CardsStep";
import WorkAlert from "./WorkAlert";
import { bringNotes, madeBefore, openEntry } from "../lib/reopen";
import { type HistoryEntry } from "../lib/history";
import HighlightsPanel, { dropHighlightJob, fileKey, useHighlightJob } from "./HighlightsPanel";
import { runChecks } from "../lib/checks";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type ReviewedCue, fixShortCues } from "../lib/review";
import { baseName, downloadText, handOff } from "../lib/srt";
import {
  type ChunkResult,
  type ProviderDef,
  type ProviderId,
  type TranscribeOptions,
  LANGUAGES,
  PROVIDERS,
  WHISPER1_ENDED,
  WHISPER1_ENDING,
  isRetired,
  TranscribeError,
  chunksFor,
  getProvider,
  isJapanese,
  canTraditional,
  cuesToSrt,
  promptWithTerms,
  transcribeChunks,
} from "../lib/transcribe";
import { withoutMalay } from "../lib/pipeline/freeMalay";
import { hasRows, isBlank } from "../lib/twoRows";
import { breakerFor, thirdAgain } from "../lib/pipeline/breaks";
import { HIGHLIGHTS_FROM, type Highlight, linesIn } from "../lib/pipeline/highlights";
import { speechTimes } from "../lib/pipeline/speechTimes";
import { type Output, defaultOutput, isOutput, lastTranslation, loadOutput, outLang, outputName, presetFor, saveOutput, writingFor } from "../lib/output";
import OutputPick from "./OutputPick";
import { AskClaudeNote, forgetAsked, useAsksOf, hasAsked } from "./AskClaude";
import { ClaudeDoor } from "./DoorAsk";
import SuspectHelper from "./SuspectHelper";
import PremiereBack, { usePremiere } from "./PremiereBack";
import { hashString } from "../lib/pipeline/stages";
import { usePanelSay } from "../lib/panelSay";
import { onSaveNow } from "../lib/oneTab";
import { setPremierePath } from "../lib/premiereTab";
import FreeFix from "./FreeFix";
import FreeMalay from "./FreeMalay";
import { type FreeEars, type FreeInput, PASTED, askCode, freeAsk, promptCode, freeTake } from "../lib/pipeline/freeCompose";
import { HEARD_BY, cutTableOf, loadSession, paintSrt } from "../lib/premiereLink";
import { type Suspect, loadSuspects, renameSuspects, saveSuspects } from "../lib/pipeline/suspect";
import RunSteps, { type RunStage, useRunSignals } from "./RunSteps";
import SubtitlePreview, { type PreviewLook, loadLook, saveLook } from "./SubtitlePreview";
import MalayPanel, { linesFor, malayCost, malayStatus, withLines } from "./MalayPanel";
import NamesPanel, { type PendingNames, type Rename } from "./NamesPanel";
import { type NameGroup, isChineseName, namesIn, renameLines, renameText } from "../lib/nameCheck";
import { CCY_COLOR } from "../lib/translator";

const PROVIDER_KEY = "atsub.transcribeProvider";
/** 第三家（GPT Transcribe 只聽分歧片段）開或關，記在瀏覽器 */
const THIRD_KEY = "atsub.thirdListen";
const LISTEN_KEY = "atsub.audioListen";
const PLAN_KEY = "atsub.plan";
/** 平衡：不趕時間就讓 Gemini 走半價慢速通道 */
const FLEX_KEY = "atsub.flex";
/** 最準確：可以等一下就讓 OpenAI 走背景折扣（同一個模型） */
const WAIT_KEY = "atsub.wait";
/** 短片另外記：一分鐘只差一美分，不值得等十幾分鐘，預設現在就要 */
const WAIT_SHORT_KEY = "atsub.wait.short";
/** 選過短片是哪一種（節目剪出來的、原創的）：沒選過就在準備頁直接問，選過就記住 */
const SHORT_PICKED_KEY = "atsub.shortPicked";
/** 準備頁的設定打開著沒有；校對用「看一遍」還是整份清單 */
const SETUP_KEY = "atsub.setupOpen";
const VIEW_KEY = "atsub.proofView";
type ProofView = "watch" | "list";
/** 什麼時候要：越能等越便宜，都是同一個模型（價格和實測時間見 compose.ts 的 WINDOW_RATE） */
/** done：收起來的那一列寫的，說多久拿得到（「等一下」單獨出現會被當成網頁還在載入） */
const WAITS: { value: WaitChoice; label: string; done: string; sub: string; hint: string }[] = [
  { value: "now", label: "現在就要", done: "幾分鐘好", sub: "原價", hint: "幾分鐘就好。" },
  { value: "2h", label: "等一下", done: "約 20 分鐘好", sub: "AI 打 7 折", hint: "一樣準。通常 15–25 分鐘，最久 2 小時；等的時候可以關掉分頁，回來選同一支影片接著拿。" },
  { value: "8h", label: "放過夜", done: "明天拿", sub: "AI 打 6 折", hint: "一樣準。最久 8 小時，下班前送出去，隔天回來選同一支影片接著拿。" },
];
/** 第一次做短片時問的：兩種的寫法差很多。最後一張只有看不出直橫式的檔案才出現（聲音檔、解不開畫面的影片） */
const SHORT_CARDS: { id: PresetId; icon: React.ReactNode; label: string; tip: string }[] = [
  { id: "short-show", icon: <IconFilm size={24} />, label: "節目短片", tip: "從 CCY 長片剪出來的，寫法和長片一樣" },
  { id: "short-creative", icon: <IconSparkle size={24} />, label: "創作短片", tip: "原創 Reels、Shorts，照講的話寫，保留英文" },
  { id: "long", icon: <IconLandscape size={24} />, label: "不是短片", tip: "照一般長片做" },
];
/** 第一次做長片時問的：沒選過的人會默默用「一般長影片」，只聽中文、沒有節目的名詞，聽錯了要整集重做、再付一次錢 */
const LONG_CARDS: { id: PresetId; icon: React.ReactNode; label: string; tip: string }[] = [
  { id: "ccy-long", icon: <IconGlobe size={24} />, label: "CCY 節目", tip: "華文、馬來文混著講，做成中文加馬來文" },
  { id: "long", icon: <IconLandscape size={24} />, label: "一般長片", tip: "講中文，照原話寫、有標點" },
];
/** 之前付過錢的：只有轉錄（重寫字幕），或連送出去的工作、當時的設定都有（停下來、關掉分頁再接著做） */
type Prior = Pick<PendingRun, "key" | "got"> & Partial<PendingRun>;
const onThisPage = () => /^#\/?(transcribe|exactsub|whisper)/.test(window.location.hash);
/** 做法的卡片上寫的 key 名稱 */
const KEY_NAME = { openai: "OpenAI", google: "Gemini", anthropic: "Claude" } as const;
const lastPresetOf = (k: VideoKind): PresetId => {
  const fallback = k === "short" ? "short-show" : DEFAULT_PRESET;
  const id = normalizePresetId(stored<string>(kindKey(k), (v) => normalizePresetId(v) !== null, fallback)) ?? fallback;
  return getPreset(id).kind === k ? id : fallback;
};
/** 節目名：每個風格各記一個 */
const showKey = (id: string) => `atsub.showName.${id}`;
/** CCY 長影片常混講華文、馬來文和英文，預設用混講（ElevenLabs 會加馬來文當第二語言，Gemini 兩種語言都列） */
// 短片常常華文、馬來文、英文混著講：指定「中文」會把整句馬來文聽錯
const RECOMMENDED_ORDER: ProviderId[] = ["elevenlabs", "gemini", "groq", "xai", "azure", "openai"];
/** 選的主稿沒有 key 時，照這個順序找有 key 的（準的排前面） */
const MAIN_ORDER: ProviderId[] = ["elevenlabs", "gemini", "azure", "xai", "groq", "openai"];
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

type StepDef = { n: number; label: string; icon: React.ReactNode; beta?: boolean };
/**
 * 剪輯只出手三次：交出去（影片、人名，按開始）→ 看一遍（播到沒把握的句子自動停）→ 下載（進 Premiere）。
 * 短影片一樣三步；「字卡」（第 3 步，Beta）要用才從下載頁打開，打開時才出現在步驟列。
 */
function stepsFor(kind: VideoKind, cards = false): StepDef[] {
  const head: StepDef[] = [
    { n: 1, label: "準備", icon: <IconUpload size={18} /> },
    { n: 2, label: "看一遍", icon: <IconEye size={18} /> },
  ];
  if (kind === "short") return [...head, ...(cards ? [{ n: 3, label: "字卡", icon: <IconSparkle size={18} />, beta: true }] : []), { n: 4, label: "下載", icon: <IconDownload size={18} /> }];
  return [...head, { n: 3, label: "下載", icon: <IconDownload size={18} /> }];
}
const MAX_STEP = 4;
/** 看一遍（校對）是第 2 步 */
const PROOF = 2;
/** 片種只分長片、短片；各節目的規則（例如 CCY）是片種底下的風格 */
const KINDS: { value: VideoKind; label: string }[] = [
  { value: "long", label: "長片" },
  { value: "short", label: "短片" },
];
/** 風格的排法：一般的排前面 */
const PICK_ORDER: PresetId[] = ["long", "ccy-long", "short-show", "short-creative"];
const FPS_KEY = "atsub.premiereFps";
/** 自動貼齊鏡頭最多移動幾秒（和看一遍的預設一樣） */
const AUTO_CUT_MOVE = 0.5;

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
              <span className="stepper-label">
                {s.label}
                {s.beta && <span className="pill beta">Beta</span>}
              </span>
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

function CostLine({ cost, providers, minutes }: { cost: ReturnType<typeof estimate> | null; providers: ProviderId[]; minutes: number | null }) {
  if (!cost) return <p className="cost-line">選好影片後會顯示這次大概要花多少錢。</p>;
  const known = cost.parts.filter((p) => p.usd != null);
  const notes = providers.map((id) => PRICE_NOTES[id]).filter(Boolean);
  return (
    <div className="cost-line">
      <span>
        這次大概 <strong>{formatUsd(cost.total)}</strong>
        {minutes != null && <span className="cost-parts">（{Math.max(1, Math.round(minutes))} 分鐘）</span>}
      </span>
      <details className="cost-more">
        <summary>估算，用你自己的 key 付費・怎麼算的</summary>
        {known.length > 1 && <p className="cost-parts">{known.map((p) => `${p.label} ${formatUsd(p.usd!)}`).join(" + ")}</p>}
        <small>
          價格查於 {PRICES_CHECKED}。{notes.join(" ")}
        </small>
      </details>
    </div>
  );
}

/** rule 依停頓斷句；opus 是交給 AI（存檔沿用這個舊名字），用哪個方案看 plan */
type SegMode = "rule" | "opus";
/** 新流程這次跑的結果（結果檔除了 episode 以外的部分），下載測試結果檔時和目前的 episode 一起組回去 */
type RunMeta = Omit<RunResult, "episode">;
/** 結果檔 settings 裡給畫面用的幾個欄位 */
const metaWarnings = (m: RunMeta | null): string[] => (Array.isArray(m?.settings.warnings) ? (m!.settings.warnings as string[]) : []);
/** 有幾句沒寫成的警告：校對頁另外有「補寫」的提示，不重複顯示 */
const LOST_WARNING = /句沒有寫成|漏寫/;
const metaStopped = (m: RunMeta | null): string | null => ((m?.settings.stopped as { message?: string } | undefined)?.message ?? null);
const metaSegment = (m: RunMeta | null) => m?.settings.segment as SegmentOptions | undefined;

/** 從 Premiere 來的全付費：價錢怎麼算；made 是寫好的那一份 */
type KeepDraft = { cost: (mins: number) => { total: number; parts: { usd: number | null }[] }; made?: LineRecord[] };
/** 已經寫好、付過錢的有幾批 */
const writtenJobs = (jobs?: Record<string, SavedJob>): number => Object.values(jobs ?? {}).filter((j) => j.text !== undefined).length;

/** 網址裡的步驟：#/transcribe/4 */
function stepFromHash(): number {
  const m = window.location.hash.match(/^#\/?(?:transcribe|exactsub|whisper)\/(\d)/);
  return m ? Math.min(MAX_STEP, Math.max(1, +m[1])) : 1;
}

/** 請 Claude 改的每一份是照什麼設定問的，用代碼找：等的時候加了名詞表、去別頁、重新整理，回來還收得下 */
type FreeKept = { /** 是哪一次聽的 */ ear: string; set: Pick<FreeInput, "terms" | "names" | "brands" | "replacements" | "show" | "topic"> };
const FREE_KEY = "atsub.freeAsked";
const freeAsked = new Map<string, FreeKept>(
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem(FREE_KEY) ?? "[]") as [string, FreeKept][];
    } catch {
      return [];
    }
  })(),
);
const earOf = (r: ChunkResult) => `${r.by?.provider ?? ""}|${r.more?.length ?? 0}|${r.words.length}|${r.text.length}`;
function keepFreeAsked(code: string, v: FreeKept) {
  freeAsked.set(code, v);
  try {
    sessionStorage.setItem(FREE_KEY, JSON.stringify([...freeAsked].slice(-4)));
  } catch {
    // 存不下：這一頁沒關就還在
  }
}

export default function Transcribe() {
  const { keys, remember } = useKeys();
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  // 選好影片就在背景分析鏡頭切換（音檔跳過），校對時「對齊鏡頭」查表就好
  const scanned = useCutScan(file);
  /** 從 Premiere 面板打開的那一份：改好放回去，不用下載 */
  const premiere = usePremiere(file);
  // 上次沒做完的工作（自動存在瀏覽器）
  const [resume, setResume] = useState<SavedWork | null>(() => loadWork());
  const [downloaded, setDownloaded] = useState(false);
  /** 這支影片以前做過，字幕在「紀錄」裡 */
  const [made, setMade] = useState<HistoryEntry | null>(null);
  /** 這次打開下載過；後來又改的話要說那份已經舊了 */
  const [gotFile, setGotFile] = useState(false);
  const reachableRef = useRef(1);
  // 舊版存的「short」會換成節目短片（見 presets.ts 的 LEGACY_PRESET_IDS）
  const initialPreset = normalizePresetId(stored<string>(PRESET_KEY, (v) => normalizePresetId(v) !== null, DEFAULT_PRESET)) ?? DEFAULT_PRESET;
  const [presetId, setPresetId] = useState<PresetId>(initialPreset);
  const [presetVersion, setPresetVersion] = useState(0);
  const preset = useMemo(() => getPreset(presetId), [presetId, presetVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // 按「恢復預設」時加一，讓語助詞欄位重新讀預設值
  const [rulesReset, setRulesReset] = useState(0);
  // 交片前檢查點一個問題：跳到那一句
  const [jump, setJump] = useState<{ i: number; n: number } | undefined>(undefined);
  const toTrad = useToTraditional();
  const kind: VideoKind = preset.kind;
  const [providerId, setProviderId] = useState<ProviderId>(() => stored<ProviderId>(PROVIDER_KEY, (v) => PROVIDERS.some((p) => p.id === v && !isRetired(p)), "elevenlabs"));
  // 進階設定裡選的轉錄服務（沒選過就是 ElevenLabs）；實際用哪家見下面的 provider
  const chosenProvider = getProvider(providerId);
  const [chosenModel, setModel] = useState(chosenProvider.models[0].id);
  const [language, setLanguage] = useState<string>(() => defaultLanguage(initialPreset));
  // CCY 長影片：不管語言選什麼，都標出每句講的語言（講馬來文、英文的句子在翻譯步驟補中文意思）
  const mixed = language === MIXED || isCcy(presetId);
  const [prompt, setPrompt] = useState("繁體！");
  const [glossary, setGlossaryState] = useState<Glossary>(() => loadGlossary(initialPreset));
  const [names, setNames] = useState("");
  const [topic, setTopic] = useState("");
  // 這集的腳本（可不填）：勾選的名詞併進這集的名詞，摘要給 Claude 校對當背景
  const [script, setScript] = useState<ScriptState | null>(null);
  const [show, setShowState] = useState<string>(() => stored<string>(showKey(initialPreset), () => true, ""));
  const [toTraditional, setToTraditional] = useState(true);
  // 預設交給 Claude Opus 斷句校對，並請第二家轉錄給 Claude 比對；沒有 key 時會自動退回（見下面的 effectiveMode）
  const [mode, setMode] = useState<SegMode>("opus");
  // 交給 AI 時用哪個方案：最準確、平衡（一次寫定稿）或分步；每個風格都能選
  const [wantPlan, setWantPlanState] = useState<FlowPlan>(() => stored<FlowPlan>(PLAN_KEY, (v) => v in PLAN_LABEL, "best"));
  const [flex, setFlexState] = useState<boolean>(() => stored<string>(FLEX_KEY, (v) => v === "on" || v === "off", "off") === "on");
  const [waits, setWaits] = useState<Record<VideoKind, WaitChoice>>(() => {
    const ok = (v: string) => WAITS.some((w) => w.value === v);
    return { long: stored<WaitChoice>(WAIT_KEY, ok, "2h"), short: stored<WaitChoice>(WAIT_SHORT_KEY, ok, "now") };
  });
  const wait = waits[getPreset(presetId).kind];
  const [askStyle] = useState(() => stored<string>(SHORT_PICKED_KEY, () => true, "") !== "on");
  /** 自己選過風格、或早就在做節目的人不問 */
  const [askLong] = useState(() => stored<string>(pickedKey("long"), () => true, "") === "" && lastPresetOf("long") === "long" && presetId !== "ccy-long");
  const [extraPrompt, setExtraPrompt] = useState("");
  const [showMore, setShowMore] = useState(false);
  // 「其他做法」（分步、依停頓）要不要展開
  const [showOther, setShowOther] = useState(false);
  // 交片步驟正在寫馬來文：下載、換步驟先等它寫完
  const [translating, setTranslating] = useState(false);
  /** 字幕要什麼語言：原文、中文、翻譯 */
  const [out, setOutState] = useState<Output>(() => loadOutput(initialPreset));
  const [setupOpen, setSetupOpenState] = useState<boolean>(() => stored<string>(SETUP_KEY, () => true, "off") === "on");
  const [wantView, setViewState] = useState<ProofView>(() => stored<ProofView>(VIEW_KEY, (v) => v === "watch" || v === "list", "watch"));
  /** 從 Premiere 來的：這次要看一遍還是整份清單。不記起來，平常做字幕的習慣不會被改掉 */
  const [backView, setBackView] = useState<ProofView>("watch");
  /** 看一遍看到第幾秒 */
  const [seen, setSeen] = useState(0);
  /** 看一遍說過沒問題的句子 */
  const [okCues, setOkCues] = useState<ReadonlySet<string>>(() => new Set());
  const [watched, setWatched] = useState<WatchLog>(NO_WATCH);
  /** 請訂閱的 Claude 先看過，覺得怪的句子（看一遍會停下來） */
  const [suspects, setSuspects] = useState<Suspect[]>([]);
  const [pendingNames, setPendingNames] = useState<PendingNames>({ n: 0, apply: () => {} });
  /** 自動貼齊鏡頭：null 是還沒做，數字是貼齊了幾句 */
  const [cutAligned, setCutAligned] = useState<number | null>(null);
  /** 「挑短片」挑到的片段 */
  const [highlights, setHighlights] = useState<Highlight[] | null>(null);
  useHighlightJob(file ? fileKey(file) : "", setHighlights);
  /** 看一遍拿掉的句子（刪掉、合併），復原時用 */
  const removed = useRef(new Map<string, LineRecord>());
  /** 下載之後鏡頭才貼齊：手上那份還沒對到，要再下載一次 */
  const [redo, setRedo] = useState(false);
  /** 換了一份新字幕就加一，看一遍從頭開始 */
  const [take, setTake] = useState(0);
  /** 按了「寫馬來文」才自動開始寫；只是點步驟回來不會自己花錢 */
  const autoMalay = useRef(false);
  const [malayLeft, setMalayLeft] = useState(0);
  const writingMalay = useRef(false);
  const [dual, setDual] = useState(true);
  const [secondId, setSecondId] = useState<ProviderId>("gemini");
  // 重聽：各家不一致的句子，請能直接聽聲音的模型比對各家寫法再聽一次（預設開，最貴也最有用的一步）
  const [listen, setListenState] = useState<boolean>(() => stored<string>(LISTEN_KEY, (v) => v === "on" || v === "off", "on") === "on");
  // 第三家：GPT Transcribe 也整段聽一次（預設開，缺 OpenAI key 時退回兩家）
  const [third, setThirdState] = useState<boolean>(() => stored<string>(THIRD_KEY, (v) => v === "on" || v === "off", "on") === "on");
  // 分辨說話者：只有混音、沒有分軌，說話者一律靠轉錄服務分
  const [diarize, setDiarize] = useState(true);
  // 只跑幾段：例如「9:00–11:00, 23:20–26:20」，空白就是整集；填了就是測試模式（按開始一次跑完，跑完可以下載測試結果檔）
  const [rangesText, setRangesText] = useState("");
  // 費用上限（美元，可以不填）：下一步估計會超過就停，保留已經做完的部分
  const [budgetText, setBudgetText] = useState("");

  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  // 現在在流程的哪一步（畫面上的步驟清單）
  const [runStage, setRunStage] = useState<RunStage>("prepare");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [second, setSecond] = useState<ChunkResult | null>(null);
  /** 從 Premiere 來、另外花錢請人聽：聽到幾成，沒在聽是 null。記在這一頁：走到別步再回來還在，切到別頁也會留著跑完 */
  const [paying, setPaying] = useState<number | null>(null);
  const [segOpt, setSegOpt] = useState<SegmentOptions>(() => optionsFromPreset(getPreset(initialPreset)));
  // 新流程（Claude 模式）的每句一筆資料：校對改的字、標記、說話者名字都寫回這裡，下載和交給翻譯都從這裡產生
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [runMeta, setRunMeta] = useState<RunMeta | null>(null);
  const [edits, setEdits] = useState<ProofCue[] | null>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  // 從 Premiere 來的只有聲音：切鏡是面板從時間軸讀的
  const cutScan = useMemo<CutScanView>(
    () => (premiere?.session.cuts.length && file ? { ...scanned, status: "done", progress: 1, etaSec: 0, note: undefined, table: cutTableOf(premiere.session, file, (minutes ?? 0) * 60 || 1e6) } : scanned),
    [scanned, premiere?.session, file, minutes],
  );
  /** 畫面是直的還是橫的；聲音檔、瀏覽器解不開畫面的影片（ProRes）看不出來 */
  const [shape, setShape] = useState<"tall" | "wide" | null>(null);
  const [look, setLookState] = useState<PreviewLook>(() => loadLook(getPreset(initialPreset).kind));
  // 短影片另外加的字卡（黃色大字、人物標籤、花字）；同一支影片會從瀏覽器拿回上次的
  const [extras, setExtrasState] = useState<Card[]>([]);
  const [fps, setFps] = useState<Fps>(() => {
    const v = Number(stored<string>(FPS_KEY, (x) => FPS_LIST.includes(Number(x) as Fps), "30"));
    return v as Fps;
  });
  const abort = useRef<AbortController | null>(null);
  /** 上次開始做的時候用的影片、名字、主題、腳本 */
  const usedFor = useRef<{ file: File; names: string; topic: string; script: ScriptState | null } | null>(null);
  /** 接著做的是舊版存的 Claude 校對結果（沒有各家版本的資料） */
  const oldSave = useRef(false);
  const samples = useRef<Float32Array | null>(null);
  /** 這次已經付過錢的轉錄：中途停止或失敗，設定沒變再按開始就接著做，不用再付一次 */
  const paid = useRef<PendingRun | null>(null);
  const [paidNote, setPaidNote] = useState(false);
  /** 每一批都送去打折通道了，而且進度真的存進瀏覽器了：這時候才能說可以關掉分頁 */
  const [parked, setParked] = useState(false);
  /** AI 那邊送不出去，正在自己重試 */
  const [trouble, setTrouble] = useState<"offline" | "busy" | null>(null);
  const [kept, setKept] = useState(true);
  /** 做到一半、還沒拿回來的影片（存在瀏覽器的資料庫） */
  const [halfway, setHalfway] = useState<PendingRun[]>([]);
  useEffect(() => {
    let alive = true;
    void loadPendings().then((p) => alive && setHalfway(p));
    return () => {
      alive = false;
    };
  }, []);
  /** 做完的那支影片：等字幕存進自動存檔，才清掉做到一半的紀錄 */
  const finished = useRef<File | null>(null);
  const gone = useRef(false);
  /** 整份重寫的時候停在準備頁：這時候校對改的字，寫好時會被整份換掉 */
  const rewriting = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const top = useRef<HTMLDivElement>(null);

  // 換了影片：拿回這支影片上次的字卡（沒有就是空的）
  useEffect(() => {
    setExtrasState(file ? loadExtras(file) : []);
  }, [file]);

  // 剛從「影片」欄選的檔案：讀到長寬後自動選片種（直式是短片、橫式是長片，風格用上次的）；接著上次的工作時不改
  const autoKind = useRef(false);
  // 選好檔案就讀出長度，開始前可以估算費用
  useEffect(() => {
    setMinutes(null);
    setShape(null);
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
    return () => {
      el.onloadedmetadata = null;
      el.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const endpoint = keys.azureEndpoint;
  const hasKeyFor = (p: ProviderDef) => !isRetired(p) && !!keys[p.keyId] && (!p.needsEndpoint || !!endpoint);
  // 主稿：選的那家沒有 key 就自動換有 key 的（ElevenLabs 最準，再來 Gemini Transcribe），剪輯不用自己選
  const mainId = hasKeyFor(chosenProvider) ? providerId : (MAIN_ORDER.find((id) => hasKeyFor(getProvider(id))) ?? providerId);
  const provider = getProvider(mainId);
  const model = mainId === providerId ? chosenModel : provider.models[0].id;
  const canTranscribe = hasKeyFor(provider);
  // 方案照有哪些 key 退回；分步的流程沒填 Claude key 時，這次先用依停頓斷句，不卡住
  const ccyStyle = isCcy(presetId);
  /** CCY 長片的雙語 SRT 帶深藍色字；短片的字是白的，不帶顏色 */
  const colored = presetId === "ccy-long";
  // 從 Premiere 來的只有「全付費」那一種（最準確），補寫也用它，不看在別頁選過什麼
  const picked = pickPlan({ openai: keys.openai, google: keys.google }, { want: premiere ? "best" : wantPlan });
  const plan = picked.plan;
  const composing = mode === "opus" && plan !== "steps";
  const effectiveMode: SegMode = mode === "opus" && !composing && !keys.anthropic ? "rule" : mode;
  const composeWith = plan === "steps" ? null : COMPOSE_PLANS[plan];
  // 一把寫字幕的 key 都沒有：卡片停在選的做法、說清楚還缺哪幾把，不要自己跳去選別的做法
  const lackAi = mode === "opus" && plan === "steps" && wantPlan !== "steps" && !keys.anthropic;
  const shownPlan: FlowPlan = lackAi ? wantPlan : plan;
  const planKey = (p: FlowPlan) => (p === "best" ? ("openai" as const) : p === "saver" ? ("google" as const) : ("anthropic" as const));
  // 平衡的方案只用主稿
  const compare = effectiveMode === "opus" && !(composing && plan === "saver");
  // 第二家：先用選的那家；那家沒 key 就換一家有 key 的（優先和主服務互補、便宜的）
  // OpenAI 的 key 已經用來請 GPT Transcribe 整段聽一次時，不再拿舊的 whisper-1 當第二家
  const thirdOn = third && !!keys.openai;
  const secondCandidates = [secondId, ...SECOND_ORDER[provider.id]].filter((id, i, a) => id !== provider.id && a.indexOf(id) === i && !(id === "openai" && thirdOn));
  const autoSecondId = secondCandidates.find((id) => hasKeyFor(getProvider(id)));
  const secondProvider = getProvider(autoSecondId ?? secondId);
  // 一次寫定稿不看對照（COMPOSE_PLANS）：拿掉它沒有變差，省一家的錢
  const useDual = compare && !composing && dual && !!autoSecondId;
  // 第三家：獨立聽一整次，和前兩家交叉比對
  const useThird = compare && third && !!keys.openai;
  // 重聽：OpenAI 的 key 優先（GPT-6.3 Astra，比較準），沒有就用 Gemini Flash
  const listenBy = effectiveMode === "opus" && !composing && listen ? listenerFor(keys) : null;
  const listenName = (p: "openai" | "gemini") => (p === "openai" ? "GPT-6.3 Astra" : "Gemini Flash");
  const judgeWith = { second: dual && !!autoSecondId, third: third && !!keys.openai, thirdAll: true, listener: listen && !!listenerFor(keys) };
  const useFlex = composing && plan === "saver" && flex;
  const useWait = composing && plan === "best" && wait !== "now" ? wait : null;
  const budget = budgetText.trim() && Number.isFinite(+budgetText) && +budgetText > 0 ? +budgetText : null;
  const parsedRanges = useMemo(() => parseRanges(rangesText, minutes != null ? minutes * 60 : null), [rangesText, minutes]);
  const ranges = parsedRanges.ranges.length && !parsedRanges.errors.length ? parsedRanges.ranges : null;
  // 費用和進度照實際送出的長度算：有選時間範圍就只算那幾段
  const runMinutes = minutes == null ? null : ranges ? Math.min(minutes, rangesSeconds(ranges) / 60) : minutes;
  const fallbackNotes = [
    canTranscribe && mainId !== providerId
      ? mainId === "openai" && plan === "best" && composing
        ? "只有 OpenAI 的 key 也可以：這次轉錄、斷句、校對都用它。"
        : `${chosenProvider.short} 還沒填 key，這次改用 ${provider.short} 轉錄${providerId === "elevenlabs" ? "，錯字會多一些；填了 ElevenLabs 的 key 最準" : ""}。`
      : null,
    mainId === "openai" && canTranscribe ? WHISPER1_ENDING : null,
    !canTranscribe && !!keys.openai && isRetired(getProvider("openai")) ? WHISPER1_ENDED : null,
    mode === "opus" && !lackAi ? (picked.note ?? null) : null,
    lackAi && canTranscribe ? "先不填也可以開始：這次只轉錄、依停頓斷句，沒有 AI 幫你校對。" : null,
    mode === "opus" && effectiveMode === "rule" && !lackAi ? "還沒填 Claude 的 key，這次先用依停頓斷句；填了就會交給 Claude Opus 校對。" : null,
    effectiveMode === "opus" && !composing && dual && !autoSecondId
      ? "還沒有第二家轉錄服務的 key，這次只用一家；只有一家時 Claude 只能從這一家的寫法裡選，主要是標出人名、數字這些要看的句子。填 Gemini 或 Groq 的 key 就會自動加上比對。"
      : null,
    useDual && autoSecondId !== secondId ? `${getProvider(secondId).short} 還沒填 key，這次改用 ${secondProvider.short} 當第二家。` : null,
    effectiveMode === "opus" && !composing && third && !keys.openai
      ? useDual
        ? "還沒填 OpenAI 的 key，這次用兩家加 Claude Opus；填了就會多一家 GPT Transcribe 交叉比對，並請 GPT-6.3 Astra 重聽有疑問的句子。"
        : "還沒填 OpenAI 的 key，這次用一家加 Claude Opus；填了就會多一家 GPT Transcribe 交叉比對，並請 GPT-6.3 Astra 重聽有疑問的句子。"
      : null,
  ].filter((n) => !!n && (canTranscribe || !lackAi)) as string[];
  const ready = !!file && hasKeyFor(provider) && !parsedRanges.errors.length && paying === null;
  const running = stage !== null;
  const scriptTerms = useMemo(() => script?.terms ?? [], [script]);
  const rules = useMemo(() => glossaryRules(glossary, mergeTerms(episodeNames(names), scriptTerms)), [glossary, names, scriptTerms]);
  // 送給轉錄服務的名單：這集人名排最前面、再來是腳本確認的詞，名單有上限時先截掉後面的
  const sttTerms = useMemo(() => mergeTerms([...episodeNames(names), ...scriptTerms], rules.terms), [names, scriptTerms, rules]);
  const brandNames = useMemo(() => [...new Set(glossaryEntries(glossary).filter((e) => e.group === "brands").map((e) => e.zh))], [glossary]);
  function setOut(o: Output) {
    setOutState(o);
    saveOutput(presetId, o);
  }
  function setSetupOpen(on: boolean) {
    setSetupOpenState(on);
    store(SETUP_KEY, on ? "on" : "off");
  }
  function setView(v: ProofView) {
    if (premiere) return setBackView(v);
    setViewState(v);
    store(VIEW_KEY, v);
  }
  function setWait(v: WaitChoice) {
    setWaits((w) => ({ ...w, [kind]: v }));
    store(kind === "short" ? WAIT_SHORT_KEY : WAIT_KEY, v);
  }
  function setShow(v: string) {
    setShowState(v);
    store(showKey(presetId), v);
  }
  // 短影片：1 準備、2 校對、3 字卡、4 交片；長影片沒有字卡，3 是交片
  // 從 Premiere 來的沒有「準備」：轉錄在面板做完了，那一頁的金鑰、語言都用不到
  const steps = stepsFor(kind, kind === "short" && step === 3).filter((s) => !premiere || s.n !== 1).map((s) => (premiere && s.label === "下載" ? { ...s, label: "放回 Premiere", icon: <IconFilm size={18} /> } : s));
  const lastStep = steps[steps.length - 1].n;
  const cardsStep = kind === "short" ? 3 : -1;
  const downloadStep = lastStep;
  const reachable = result ? lastStep : 1;
  const rank = (id: PresetId) => (PICK_ORDER.includes(id) ? PICK_ORDER.indexOf(id) : PICK_ORDER.length);
  const pickable = useMemo(() => presetsFor(kind).sort((a, b) => rank(a.id) - rank(b.id)), [presetVersion, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  reachableRef.current = Math.max(reachableRef.current, reachable);

  // 從短影片換成長影片時，沒有第 4 步了，回到最後一步
  useEffect(() => {
    if (step > lastStep) go(lastStep);
  }, [step, lastStep]); // eslint-disable-line react-hooks/exhaustive-deps

  // 每一步有自己的網址，瀏覽器的上一頁、下一頁就是流程的上一步、下一步
  function go(n: number) {
    // 清單裡刪光字的句子：離開這一步才真的拿掉（可以復原）。留著空的，輸出時會冒出最早聽到的原話
    if (step === PROOF && n > PROOF && cues.some(isBlank) && !cues.every(isBlank)) onCues(cues.filter((c) => !isBlank(c)));
    // 程式自己往前走（例如轉錄完到校對），這一步一定可以去
    reachableRef.current = Math.max(reachableRef.current, n);
    setStep(n);
    const h = n > 1 ? `#/transcribe/${n}` : "#/transcribe";
    // 人在別頁的時候做好了：不要把人拉回來
    if (window.location.hash !== h && onThisPage()) window.location.hash = h;
    top.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }
  useEffect(() => {
    const on = (e: HashChangeEvent) => {
      if (!onThisPage()) return;
      if (rewriting.current) {
        window.history.replaceState(null, "", "#/transcribe");
        return;
      }
      // 正在寫馬來文：按瀏覽器的上一頁也留在這一步，不然改的字會被寫回來的結果蓋掉
      if (writingMalay.current) {
        window.history.replaceState(null, "", `#/transcribe/${reachableRef.current}`);
        return;
      }
      const n = stepFromHash();
      // 從 Premiere 來的，等的時候去了別頁、按選單回來：回到字幕那一步，才看得到寫好了、還是為什麼沒寫成
      if (n === 1 && reachableRef.current >= PROOF && loadSession() && !/#\/?(transcribe|exactsub|whisper)/.test(e.oldURL)) {
        window.history.replaceState(null, "", `#/transcribe/${PROOF}`);
        setStep(PROOF);
        return;
      }
      if (n <= reachableRef.current) setStep(n);
      else window.history.replaceState(null, "", n > 1 ? `#/transcribe/${Math.min(n, reachableRef.current)}` : "#/transcribe");
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  /** 接著上次的工作：影片要重新選同一個檔案（同一個分頁裡切換頁面回來就不用） */
  function restore(w: SavedWork, f: File, at = PROOF) {
    if (abort.current && running) return;
    clearRename();
    setMade(null);
    setGotFile(false);
    bringNotes(w, f, loadSuspects);
    setFile(f);
    keepFile(f);
    const pid = normalizePresetId(w.presetId);
    if (pid) {
      // 風格換了，它自己的名詞表、節目名、斷句規則也要跟著換，不然改名詞表會蓋掉原本的名單
      setPresetId(pid);
      setGlossaryState(loadGlossary(pid));
      setShowState(stored<string>(showKey(pid), () => true, ""));
      setSegOpt(metaSegment(w.runMeta ?? null) ?? optionsFromPreset(getPreset(pid), w.result?.text ?? ""));
      if (getPreset(pid).kind !== kind) setLookState(loadLook(getPreset(pid).kind));
    }
    setLanguage(w.language);
    if (w.mode === "rule" || w.mode === "opus") setMode(w.mode);
    setResult(w.result ?? { words: [], segments: [], text: "" });
    setSecond(w.second ?? null);
    setScript(scriptFromSave(w.script));
    setEpisode(w.episode ?? null);
    // 舊版存的 Claude 校對結果沒有每句一筆資料：校對頁照舊顯示，提示可以用新流程重新判斷
    oldSave.current = w.mode === "opus" && !w.episode;
    setRunMeta(w.runMeta ?? null);
    setRangesText(w.rangesText ?? "");
    // 人名不在存檔的欄位裡，從上次跑的設定拿回來，重寫字幕時才不會少了人名
    const was = w.runMeta?.settings;
    if (Array.isArray(was?.names)) setNames((was.names as string[]).join("、"));
    if (typeof was?.topic === "string") setTopic(was.topic);
    if (w.names !== undefined) setNames(w.names);
    if (w.topic !== undefined) setTopic(w.topic);
    setFreeSaid(null);
    setTurnedOn(null);
    setMalayGo(false);
    setMalaySaid(null);
    setHandEdited(!!w.touched);
    if (typeof was?.toTraditional === "boolean") setToTraditional(was.toTraditional);
    setEdits(w.cues);
    setSeen(w.seen ?? 0);
    setOkCues(new Set(w.okCues ?? []));
    setWatched(w.watched ?? NO_WATCH);
    setHighlights(w.highlights ?? null);
    removed.current.clear();
    // 已經下載過的（這一版之前存的也算）時間就是定稿，不再自動移
    setCutAligned(w.cutAligned || w.downloaded ? 0 : null);
    setRedo(false);
    // 舊存檔沒有記：中文行是定稿的照風格預設，其他照原文
    setOutState(isOutput(w.output) ? w.output : w.episode?.zhMain === false ? { kind: "source" } : defaultOutput(pid ?? presetId));
    setJump(undefined);
    setTake((n) => n + 1);
    setDownloaded(w.downloaded);
    setResume(null);
    reachableRef.current = getPreset(pid ?? presetId).kind === "short" ? 4 : 3;
    go(Math.min(Math.max(at, PROOF), reachableRef.current));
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
    // 新流程：改了的字已經寫回每句一筆資料，改斷句設定不會馬上蓋掉；要按「重新交給 Claude」才重新斷句（那時再問）
    if (mode === "opus" && episode) return true;
    if (edits && !window.confirm("重新斷句會蓋掉你改過的字幕，要繼續嗎？")) return false;
    setEdits(null);
    // 重新斷句，時間回到還沒貼齊的樣子：再自動貼一次
    setCutAligned(null);
    return true;
  }

  function pickPreset(id: PresetId) {
    setOutState(loadOutput(id));
    if (id === presetId || !okToResegment()) return;
    const p = getPreset(id);
    setPresetId(id);
    store(PRESET_KEY, id);
    store(kindKey(p.kind), id);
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
    // 新流程改了規則不會動到已經寫好的句子，人改過字也一樣要更新，才會提醒「要重寫才會照新的斷」
    if (!edits || (mode === "opus" && episode)) setSegOpt(optionsFromPreset(getPreset(presetId), result?.text ?? ""));
  }
  /** 改短影片的畫面數字（字級、位置、底框） */
  function editLook(patch: Partial<Omit<ShortLook, "style">>) {
    editPreset({ look: { ...loadPresetEdits(presetId).look, ...patch } });
  }
  /** 改馬來文規則：和已經改過的馬來文設定合併 */
  function editMalay(patch: Partial<MalayRules>) {
    editPreset({ malay: { ...loadPresetEdits(presetId).malay, ...patch } });
  }

  function pickMode(m: SegMode, p?: FlowPlan) {
    setMode(m);
    if (!p) return;
    setWantPlanState(p);
    store(PLAN_KEY, p);
  }
  function pickProvider(id: ProviderId) {
    setProviderId(id);
    setModel(getProvider(id).models[0].id);
    store(PROVIDER_KEY, id);
    if (id === secondId) setSecondId(RECOMMENDED_ORDER.find((x) => x !== id && getProvider(x).recommended) ?? "gemini");
  }
  function setListen(on: boolean) {
    setListenState(on);
    store(LISTEN_KEY, on ? "on" : "off");
  }
  function setFlex(on: boolean) {
    setFlexState(on);
    store(FLEX_KEY, on ? "on" : "off");
  }
  function setThird(on: boolean) {
    setThirdState(on);
    store(THIRD_KEY, on ? "on" : "off");
  }
  /** 帶去準備頁的「字幕規則」：把一路收著的都打開，捲到那裡 */
  function openRules() {
    setSetupOpen(true);
    go(1);
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(".rules-panel");
      for (let d = el?.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
      el?.scrollIntoView?.({ block: "center" });
    }, 60);
  }
  function changeSeg(p: Partial<SegmentOptions>) {
    if (!okToResegment()) return;
    setSegOpt((o) => ({ ...o, ...p }));
  }

  /** 送給某一家轉錄服務的設定 */
  function sttOptions(p: ProviderDef, mdl: string, s: Pick<RunSetup, "terms" | "language" | "prompt" | "diarize"> = { terms: sttTerms, language, prompt, diarize }): TranscribeOptions {
    const { terms, language: lang, prompt: say, diarize: who } = s;
    return {
      apiKey: keys[p.keyId],
      model: mdl,
      language: lang,
      // 沒有專有名詞欄位的 Whisper 類服務：名單接在提示詞後面
      prompt: p.supportsPrompt ? (p.supportsTerms ? say : promptWithTerms(say, terms)) : undefined,
      terms: p.supportsTerms && terms.length ? terms : undefined,
      temperature: p.supportsPrompt ? 0 : undefined,
      endpoint,
      diarize: who,
    };
  }

  /** 依停頓斷句用：只轉錄主稿，轉成繁體 */
  async function transcribeWith(p: ProviderDef, mdl: string, samples: Float32Array, signal: AbortSignal, onProgress: (f: number) => void): Promise<ChunkResult> {
    let r = await transcribeChunks(
      p,
      sttOptions(p, mdl),
      // 有選時間範圍就只送那幾段，回來的時間已經加回整集的位置
      chunksFor(samples, p.chunkSec, ranges),
      { signal, onProgress: (done, total) => onProgress(total ? done / total : 0) },
    );
    if (!r.words.length && !r.segments.length) throw new TranscribeError(`${p.short} 轉錄完成，但沒有拿到任何有時間的句子。檔案可能沒有人聲。`);
    const sample = r.text || r.words.map((w) => w.text).join("");
    if (toTraditional && (language === MIXED || canTraditional(sample))) {
      const wt = await convertLinesToTraditional(r.words.map((w) => w.text));
      const st = await convertLinesToTraditional(r.segments.map((s) => s.text));
      const [tt] = await convertLinesToTraditional([r.text]);
      r = { words: r.words.map((w, i) => ({ ...w, text: wt[i] ?? w.text })), segments: r.segments.map((s, i) => ({ ...s, text: st[i] ?? s.text })), text: tt ?? r.text };
    }
    return r;
  }

  /** 有腳本但還只有程式擷取的段落：判斷前先請 Haiku 做一次摘要（便宜，失敗就用程式擷取的） */
  async function ensureScriptSummary(signal: AbortSignal): Promise<RunSummary> {
    if (!script) return { text: "", by: "program" };
    const now = { text: script.summary, by: script.summaryBy ?? "program" };
    if (script.summaryBy !== "program" || !script.text || !keys.anthropic) return now;
    try {
      setStage("Claude Haiku 整理這集的腳本…");
      const r = await organizeScript(script.text, script.candidates, { provider: "claude", apiKey: keys.anthropic, signal });
      if (!r.summary) return now;
      // 模型新找到的詞只加進候選（不勾選），使用者勾過的不變
      setScript({ ...script, candidates: mergeCandidates(script.candidates, r.terms), summary: r.summary, summaryBy: r.model });
      return { text: r.summary, by: r.model ?? "ai" };
    } catch (e) {
      if (signal.aborted) throw e;
      return now;
    }
  }

  /** 人名：名詞表的主持人和來賓（中文、馬來文、聽錯的寫法）、這集人名、腳本確認的人名；給旗標和第三家用 */
  const flagNames = useMemo(
    () => [...new Set([...episodeNames(names), ...(script ? confirmedPeople(script) : []), ...glossaryEntries(glossary).filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms, ...e.misheard])].map((n) => n.trim()).filter(Boolean))],
    [names, script, glossary],
  );
  const brandTerms = useMemo(() => [...new Set(glossaryEntries(glossary).filter((e) => e.group === "brands").flatMap((e) => [e.zh, e.ms]).map((n) => n.trim()).filter(Boolean))], [glossary]);
  /** 現在畫面上的設定，跑一次要用到的全部 */
  function makeSetup(): RunSetup {
    return {
      presetId,
      preset: presetFor(preset, out),
      output: out,
      plan: composing ? plan : "steps",
      wait: composing && plan === "best" ? wait : "now",
      flex: useFlex,
      budget,
      language,
      mixed,
      diarize,
      toTraditional,
      prompt,
      show,
      topic,
      extraPrompt,
      names,
      terms: sttTerms,
      people: flagNames,
      brands: brandTerms,
      replacements: rules.replacements,
      rangesText: ranges ? rangesText.trim() : "",
      ranges,
      main: { id: provider.id, model },
      second: useDual ? { id: secondProvider.id, model: secondProvider.models[0].id } : null,
      third: useThird,
      listenBy,
    };
  }
  /** 付過錢的東西一有新的就記下來，也存進瀏覽器 */
  function keepPaid(patch: Partial<Pick<PendingRun, "got" | "parked">> & { job?: [string, SavedJob | null] }) {
    const now = paid.current;
    // 這一頁已經關掉（重新整理、當掉重開）：新的那一頁會自己接手，舊的不要再寫
    if (!now || gone.current) return;
    const jobs = { ...now.jobs };
    if (patch.job) {
      if (patch.job[1]) jobs[patch.job[0]] = patch.job[1];
      else {
        delete jobs[patch.job[0]];
        setParked(false);
      }
    }
    paid.current = { ...now, got: { ...now.got, ...patch.got }, jobs, parked: patch.job && !patch.job[1] ? false : (patch.parked ?? now.parked), savedAt: Date.now() };
    void savePending(paid.current).then(setKept);
  }
  /**
   * 新流程（Claude 模式）：主稿、對照、第三家、Opus 判斷一次跑完（lib/pipeline/run.ts）。設定全部照 s，不看畫面。
   * prior：這支影片之前付過錢的（按停止、關掉分頁、重寫字幕），用得上的就接著用。
   */
  /** keep：從 Premiere 來的，寫不成就留著原本的草稿，不要換成轉錄的原文 */
  async function runNew(f: File, pcm: Float32Array, ctrl: AbortController, s: RunSetup, prior: Prior | null, keep?: KeepDraft): Promise<boolean> {
    const key = prior?.key ?? transcriptKey(f, s);
    const got = prior?.got ?? {};
    // 送出去、寫好的：設定一模一樣才接得上
    const same = prior?.setup && prior.summary && sameSetup(prior.setup, s) ? { summary: prior.summary, jobs: prior.jobs ?? {} } : null;
    const summary = same ? same.summary : await ensureScriptSummary(ctrl.signal);
    paid.current = { v: 2, key, fileName: f.name, fileSize: f.size, fileModified: f.lastModified, savedAt: Date.now(), setup: s, summary, script: scriptForSave(script && { ...script, summary: summary.text, summaryBy: summary.by }) ?? prior?.script ?? null, got, jobs: same ? same.jobs : {}, parked: false, ...(keep ? { premiere: true } : {}) };
    setParked(false);
    if (Object.keys(got).length) keepPaid({});
    const wrote = writtenJobs(paid.current.jobs);
    const again = { ...(got.main ? { main: got.main } : {}), ...(got.second && s.second ? { second: got.second } : {}), ...(got.heard && s.third ? { heard: got.heard, thirdDone: got.thirdDone } : {}) };
    let tt: ((t: string) => string) | undefined;
    try {
      // 和依停頓斷句一樣用台灣用詞的詞組轉換（「然后」→「然後」）
      tt = await loadTraditionalConverter();
    } catch {
      tt = undefined;
    }
    let transcriptTraditional: ((t: string) => string) | undefined;
    try {
      // 轉錄結果先看整句上下文轉成繁體（「几點」→「幾點」），各家才比得準
      transcriptTraditional = s.toTraditional ? await loadTranscriptTraditional() : undefined;
    } catch {
      transcriptTraditional = undefined;
    }
    const main = getProvider(s.main.id);
    const deps: PipelineDeps = {
      main: providerTranscriber(main, sttOptions(main, s.main.model, s)),
      second: s.second ? providerTranscriber(getProvider(s.second.id), sttOptions(getProvider(s.second.id), s.second.model, s)) : null,
      third: s.third ? gptThird(keys.openai, { coverage: "all" }) : null,
      listener: s.listenBy ? audioListener(s.listenBy, s.listenBy === "openai" ? keys.openai : keys.google) : null,
      judge: s.plan === "steps" ? claudeJudge(keys.anthropic) : null,
      composer: s.plan === "steps" ? null : makeComposer(s.plan, s, !!keep),
      breaker: s.preset.aiBreaks ? breakerFor(keys) : null,
      toTraditional: tt,
      ...(transcriptTraditional ? { transcriptTraditional } : {}),
    };
    setProgress(0);
    const out = await runPipeline(
      { ...pipelineInput(f, s, summary), pcm },
      deps,
      {
        ranges: s.ranges,
        budgetUsd: s.budget,
        signal: ctrl.signal,
        reuse: Object.keys(again).length ? again : undefined,
        onCheckpoint: (c) => keepPaid({ got: { ...paid.current?.got, ...c } }),
        estimate: (() => {
          // 開始前的估算（照實際送出的長度），記進結果檔對照實際用量
          const e = (keep?.cost ?? costFor)(s.ranges ? rangesSeconds(s.ranges) / 60 : pcm.length / 16000 / 60);
          return { totalUsd: Math.round(e.total * 10000) / 10000, parts: e.parts };
        })(),
        onProgress: (p) => {
          setStage(p.label);
          setRunStage(p.stage === "relisten" || p.stage === "judge" ? p.stage : "transcribe");
          setProgress(p.fraction);
        },
      },
    );
    if (!out.main) {
      setError(out.stopped?.message ?? "這次沒有轉錄。");
      return false;
    }
    const { episode: made, ...meta } = out.result;
    let ep = made;
    if (keep) {
      const left = unwrittenLines(made.lines).length;
      const all = made.lines.filter((l) => l.source.trim()).length;
      const why = metaWarnings(meta).find((w) => LOST_WARNING.test(w))?.split("：").slice(1).join("：");
      const because = why ? `：${why}` : "。";
      if (left >= all) throw new Error(`沒有寫成，字幕沒有變${because}聽寫的部分已經付過、留著了，再按一次會接著寫。`);
      // 少了一大段：草稿留著，寫好的也留著，再按只補剩下的。再試還是同樣那幾批，才問要不要先收下
      const stuck = wrote > 0 && writtenJobs(paid.current?.jobs) <= wrote;
      if (left > all * 0.1 && !(stuck && window.confirm(`這次還是有 ${left} 句沒寫成${because}\n要先收下寫好的 ${all - left} 句嗎？草稿會整份換掉，沒寫成的先放 ElevenLabs 聽的原文。`)))
        throw new Error(`沒有寫完，字幕沒有變：寫好 ${all - left} 句，還有 ${left} 句沒寫成${because}寫好的留著了，再按一次只補剩下的。`);
      keep.made = made.lines;
    }
    // 重寫的時候有句子沒寫成（額度用完、斷線）：留著重寫前的字，不要換成轉錄的原文
    const lost = rewriting.current && episode ? new Set(unwrittenLines(made.lines)) : null;
    if (lost?.size) {
      const why = metaWarnings(meta).find((w) => LOST_WARNING.test(w))?.split("：").slice(1).join("：") ?? "";
      if (lost.size >= made.lines.filter((l) => l.source.trim()).length) throw new Error(`沒有重寫成功，原本的字幕沒有變${why ? `：${why}` : "。"}`);
      // 用編號找：貼齊鏡頭會移一點時間。結尾也要差不多，切過的句子才不會只剩前半句；時間用新的，之後會再貼齊一次
      const old = new Map(episode!.lines.map((l) => [l.id, l]));
      const near = (a: number, b: number) => Math.abs(a - b) <= AUTO_CUT_MOVE + 0.01;
      const back = (l: LineRecord) => {
        const o = old.get(l.id);
        return o && near(o.start, l.start) && near(o.end, l.end) ? { ...o, start: l.start, end: l.end } : l;
      };
      ep = { ...made, lines: made.lines.map((l) => (lost.has(l.id) ? back(l) : l)) };
      meta.settings = { ...meta.settings, warnings: [...metaWarnings(meta).filter((w) => !LOST_WARNING.test(w)), `有 ${lost.size} 句這次沒寫成，先留著重寫前的字${why ? `：${why}` : "。"}`] };
    }
    // 因為費用上限停下來的，這個分頁裡再按開始可以接著做；字幕存好之後才清掉做到一半的紀錄
    if (!out.stopped) paid.current = null;
    finished.current = f;
    setParked(false);
    setResult(out.main);
    setSecond(out.second);
    const seg = metaSegment(meta);
    if (seg) setSegOpt(seg);
    setEpisode(ep);
    setRunMeta(meta);
    setEdits(null);
    clearRename();
    oldSave.current = false;
    return true;
  }
  /** 照設定組給流程的輸入（聲音另外給）：付費的、免費貼給 Claude 的都用這一份，寫法才會一樣 */
  function pipelineInput(f: File, s: RunSetup, summary: RunSummary): Omit<PipelineInput, "pcm"> {
    return {
      sourceName: f.name,
      segment: (sample) => optionsFromPreset(s.preset, sample),
      terms: s.terms,
      names: s.people,
      brands: s.brands,
      replacements: s.replacements,
      variants: variantPairs(s.preset.variants),
      style: wordingRules(s.preset),
      aiBreaks: !!s.preset.aiBreaks,
      writing: writingOf(s.preset),
      collapseRepeats: !!s.preset.collapseRepeats,
      scriptSummary: summary.text,
      show: s.show,
      topic: s.topic,
      extraPrompt: s.extraPrompt,
      limits: { msMaxChars: s.preset.malay?.maxChars },
      mixed: s.mixed,
      toTraditional: s.toTraditional,
      appVersion: APP_VERSION,
      audioId: { name: f.name, size: f.size, modified: f.lastModified },
      settings: {
        preset: s.presetId,
        writing: writingOf(s.preset),
        language: s.language,
        mixed: s.mixed,
        diarize: s.diarize,
        toTraditional: s.toTraditional,
        show: s.show,
        topic: s.topic,
        names: episodeNames(s.names),
        ...(summary.text ? { scriptSummaryBy: summary.by } : {}),
        rangesText: s.rangesText,
      },
    };
  }
  /** 這集的文字稿只在寫中文字幕時給 Claude 看：文字稿是中文寫的，照原文寫（馬來文節目）的沒考過，怕它跟著寫成中文 */
  const canNote = (output: Output) => writingFor(preset, output) !== "general";
  const notesFor = (output: Output) => (canNote(output) ? premiere?.session.notes : undefined);
  const freeOutput: Output = out.kind === "to" ? { kind: "zh" } : out;
  /**
   * 免費的：這台 Mac 聽的（面板給的）加瀏覽器再聽的一份，請訂閱的 Claude 寫。設定照畫面，走付費版同一條路。
   * 只做中文或原文：馬來文要另外翻，那一步再說。
   */
  async function freeJob(two: ChunkResult): Promise<{ input: FreeInput; ears: FreeEars; output: Output }> {
    const output = freeOutput;
    const s: RunSetup = { ...makeSetup(), output, preset: presetFor(preset, output), second: null, third: false, listenBy: null, ranges: null, rangesText: "" };
    const [toTrad, transcriptTraditional] = await Promise.all([loadTraditionalConverter().catch(() => undefined), s.toTraditional ? loadTranscriptTraditional().catch(() => undefined) : undefined]);
    const summary: RunSummary = { text: script?.summary ?? "", by: script?.summaryBy ?? "program" };
    return {
      input: { ...pipelineInput(file!, s, summary), seconds: (minutes ?? 0) * 60 || (result!.words.at(-1)?.end ?? result!.segments.at(-1)?.end ?? 1), ...(notesFor(output) ? { notes: notesFor(output)!.text } : {}) },
      ears: { main: result!, second: two, ...(two.more ? { more: two.more } : {}), toTraditional: toTrad, ...(transcriptTraditional ? { transcriptTraditional } : {}) },
      output,
    };
  }
  /** 從 Premiere 來的免費草稿，想更準：花一點錢請 ElevenLabs 聽（寫的還是訂閱的 Claude）。量過的，見 sweetice-research 035 第五、六段 */
  const eleven = getProvider("elevenlabs");
  const elevenModel = eleven.models[0].id;
  const [payError, setPayError] = useState("");
  const payCtrl = useRef<AbortController | null>(null);
  async function hearPaid(f: File) {
    if (payCtrl.current) return;
    const me = (payCtrl.current = new AbortController());
    let sent = false;
    setPaying(0);
    try {
      const s = makeSetup();
      // 面板只分得出「中文」；CCY 的節目會夾馬來文，要照這個風格平常的設定（華馬混講）送
      const o = sttOptions(eleven, elevenModel, { ...s, language: s.language === "zh" ? defaultLanguage(presetId) : s.language });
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
      forgetAsked(`free:${fileKey(f)}`); // 剛才複製過的是舊的指令，要重新複製
      setSecond(r);
      setDownloaded(false); // 放回去過再付費：這一份還沒存進紀錄
    } catch (e) {
      setPayError(!me.signal.aborted ? ((e as Error)?.message ?? String(e)) : sent ? "已停止。聲音已經送出去，ElevenLabs 可能還是會算錢；再按一次會再送一次。" : "");
    } finally {
      payCtrl.current = null;
      setPaying(null);
    }
  }
  /** 做到一半留著的：聽好的、寫好的不用再付 */
  const halfDone = file ? halfway.find((p) => sameFile(file, p) && !!p.got.main && p.setup.main.id === "elevenlabs" && !p.setup.ranges) : undefined;
  const paidFor = { main: !!second?.by || !!halfDone, third: !!halfDone?.got.thirdDone, written: writtenJobs(halfDone?.jobs) > 0 };
  /** 這支影片已經請 ElevenLabs 聽過的：另一個分頁付的，或全付費停在一半的 */
  async function paidBefore(f: File, lang: string): Promise<ChunkResult | null> {
    await workSaved();
    const half = (await loadPendings()).find((p) => sameFile(f, p) && p.got.main && p.setup.main.id === "elevenlabs" && p.setup.language === lang && !p.setup.ranges);
    return (await paidEar(f)) ?? (half ? { ...half.got.main!, by: { provider: "elevenlabs", model: half.setup.main.model } } : null);
  }
  /** 花錢之前先看這一頁是不是舊的：另一個分頁改過、做好了，這裡再做也存不進去，錢會白付 */
  async function mine() {
    await workSaved();
    if (await staleHere()) throw new Error("這一份在另一個分頁改過，這一頁是舊的，所以沒有開始、沒有花錢。請到另一個分頁繼續，或重新整理這一頁。");
  }
  const betterEar = premiere?.session.from === "local" && file && {
    name: eleven.short,
    price: `${minutes == null ? "一小時" : ""}${aboutUsd(sttCost("elevenlabs", elevenModel, minutes ?? 60, { terms: sttTerms.length > 0 })!)}`,
    getKey: () => openKeys("elevenlabs"),
    hear: hasKeyFor(eleven) || halfDone ? () => void hearPaid(file) : null,
    kept: !!halfDone,
    paying,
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
      composer: { model: COMPOSE_PLANS.best.model, label: `邊聽邊寫（${COMPOSE_PLANS.best.label}）` },
      terms: sttTerms.length > 0,
    });
    // 已經付過的不算；寫到一半的算不出剩多少，按鈕上會寫「最多」
    const parts = e.parts.filter((_, i) => !(i === 0 && paidFor.main) && !(i === 1 && paidFor.third));
    return { ...e, parts, total: parts.reduce((s, p) => s + (p.usd ?? 0), 0) };
  };
  async function writeFull(f: File) {
    if (running || paying !== null) return;
    if (handEdited && !window.confirm("寫好會整份換掉，你剛才自己改過的字也會換掉。要繼續嗎？")) return;
    void askNotify();
    const output: Output = out.kind === "to" ? { kind: "zh" } : out;
    const base = makeSetup();
    const s: RunSetup = {
      ...base,
      output,
      preset: presetFor(preset, output),
      plan: "best",
      wait: "now",
      flex: false,
      budget: null, // 按之前已經寫清楚多少錢
      language: base.language === "zh" ? defaultLanguage(presetId) : base.language,
      main: { id: "elevenlabs", model: elevenModel },
      second: null,
      third: true,
      listenBy: null,
      ranges: null,
      rangesText: "",
    };
    const ctrl = new AbortController();
    abort.current = ctrl;
    setFulling(true);
    const keep: KeepDraft = { cost: fullCost };
    let ok = false;
    try {
      const key = transcriptKey(f, s);
      ok = await withRunLock(f, async () => {
        await mine();
        const pcm = await decode(f);
        // 上次停在一半的、請 ElevenLabs 聽好的（這一頁或另一頁）、改過名字之前聽的：接著用，不要再付一次
        const olds = (await loadPendings()).filter((p) => sameFile(f, p));
        const same = olds.find((p) => p.key === key) ?? (paid.current?.key === key ? paid.current : null);
        const near = same?.got.main ? same : olds.find((p) => p.got.main && p.setup.main.id === "elevenlabs" && p.setup.language === s.language && !p.setup.ranges);
        const main = near?.got.main ?? (second?.by ? second : null) ?? (await paidEar(f));
        return runNew(f, pcm, ctrl, s, same || main ? { ...same, key, got: { ...near?.got, ...same?.got, ...(main ? { main } : {}) } } : null, keep);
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
    price: `${minutes == null ? "一小時" : ""}${paidFor.written ? "最多" : ""}${aboutUsd(fullCost(minutes ?? 60).total)}`,
    kept: paidFor.main,
    start: lackFull.length ? null : () => void writeFull(file),
    lack: lackFull.map((k) => getProvider(k).short),
    getKey: () => openKeys(lackFull[0], ["elevenlabs", "openai"]),
    running: fulling ? { label: stage ?? "正在準備…", value: progress } : null,
    stop: () => abort.current?.abort(),
    error: fullError,
  };
  /** 面板送來的時間已經貼到切鏡；重新斷句之後照同一份切鏡再貼一次 */
  function onCuts(lines: LineRecord[]): LineRecord[] {
    const table = cutScan.table;
    if (!table?.cuts.length) return lines;
    const { cues: at } = snapWithTable(lines.map((l) => ({ start: l.start, end: l.end, text: l.zh?.text ?? l.source })), table, { maxMove: AUTO_CUT_MOVE, minDuration: segOpt.minDuration });
    return lines.map((l, i) => ({ ...l, start: at[i].start, end: at[i].end }));
  }
  /** 整份換成新寫好的那一份之後，畫面從頭來過 */
  function landed(output: Output, said: string, warn = "") {
    if (file) forgetAsked(`free:${fileKey(file)}`); // 還在問的那一份是照舊的字幕問的，不收了
    setMode("opus");
    setOutState(output);
    setHandEdited(false);
    setOkCues(new Set());
    setSuspects([]);
    setDownloaded(false);
    setSeen(0); // 字是新的一份，要從頭看
    setWatched((l) => ({ ...l, lines: [] }));
    removed.current.clear();
    setTake((n) => n + 1);
    setFreeSaid(said);
    setFreeWarn(warn);
    setTurnedOn(null);
    setBackView("watch"); // 改好了：下一步就是看一遍
  }
  /** 請 Claude 改一遍收好之後說的話 */
  const [freeSaid, setFreeSaid] = useState<string | null>(null);
  const [freeWarn, setFreeWarn] = useState("");
  /** 人按過「請 Claude 改一遍」「不等了，我自己改」；null 是沒按過，照預設 */
  const [turnedOn, setTurnedOn] = useState<boolean | null>(null);
  /** 請 Claude 加馬來文收好之後說的話 */
  const [malaySaid, setMalaySaid] = useState<string | null>(null);
  /** 看完按了「加馬來文再放回」 */
  const [malayGo, setMalayGo] = useState(false);
  /** 整份加上（拿掉）第二行：也算一步，按復原退得回來 */
  function takeMalay(next: ProofCue[], said: string | null) {
    onCues(next);
    setRenamed({ cues });
    setMalaySaid(said);
  }
  async function takeFree(text: string, all: boolean) {
    if (!second || !file || !result) return;
    // 照問的那時候的設定收：等的時候加了名詞表，編號和代碼才對得上。新加的名詞收下之後再套
    const { input: now, ears, output } = await freeJob(second);
    const input = { ...now, ...freeAsked.get(askCode(text))?.set };
    const run = await freeTake(input, ears, text);
    const { episode: made, ...meta } = run.result;
    const added = rules.replacements.filter(([a, b]) => !input.replacements?.some(([x, y]) => x === a && y === b));
    const lines = fixTerms(onCuts(made.lines), added, segOpt.punct);
    setSegOpt(metaSegment(meta) ?? segOpt);
    // 花錢聽的那份字和時間都比較準：之後切句子照它的時間切
    if (second.by && run.main) setResult(run.main);
    setEpisode({ ...made, lines });
    setRunMeta(meta);
    setEdits(null);
    clearRename();
    oldSave.current = false;
    landed(output, "Claude 改好了。", all ? "" : "Claude 沒有寫完，後面的還是草稿，要慢慢聽。");
  }
  /** window 只給整集用：補寫幾句很便宜，不值得等 */
  const makeComposer = (p: ComposePlan, s: RunSetup | null, keepWritten = false) =>
    createComposer(p, COMPOSE_PLANS[p].provider === "openai" ? keys.openai : keys.google, {
      flex: s ? s.flex : useFlex,
      ...(s
        ? {
            ...(s.wait !== "now" ? { window: s.wait } : {}),
            jobs: paid.current?.jobs,
            keepWritten,
            onJob: (batch: string, job: SavedJob | null) => keepPaid({ job: [batch, job] }),
            onParked: (v: boolean) => {
              setParked(v);
              if (v !== paid.current?.parked) keepPaid({ parked: v });
            },
            onTrouble: setTrouble,
          }
        : {}),
    });

  /** 選回同一支影片：照當時的設定接著做 */
  function resumePending(p: PendingRun, f: File) {
    if (running) return;
    if (!sameFile(f, p)) {
      setError(`這支檔案和上次的「${p.fileName}」不一樣，接不上。請選同一支影片。`);
      return;
    }
    const s = p.setup;
    const need = [
      ...(p.got.main ? [] : [getProvider(s.main.id).keyId]),
      ...(s.third && !p.got.heard ? (["openai"] as const) : []),
      ...(s.plan === "steps" ? (["anthropic"] as const) : [COMPOSE_PLANS[s.plan].provider === "openai" ? ("openai" as const) : ("google" as const)]),
    ].find((k) => !keys[k]);
    if (need) {
      setError("要先填好上次用的 key，才能接著做。填好再選一次影片，已經付過錢的都還在。");
      openKeys(need);
      return;
    }
    if (((resume && sameFile(f, resume)) || (result && file && sameFile(file, p))) && !window.confirm("這支影片已經有一份校對過的字幕，接著做會換成新的，要繼續嗎？")) return;
    // 畫面上的設定也放回去，校對、重寫時才會一樣
    if (s.presetId !== presetId) {
      setPresetId(s.presetId);
      setGlossaryState(loadGlossary(s.presetId));
      if (s.preset.kind !== kind) setLookState(loadLook(s.preset.kind));
    }
    setLanguage(s.language);
    setNames(s.names);
    setShowState(s.show);
    setTopic(s.topic);
    setExtraPrompt(s.extraPrompt);
    setRangesText(s.rangesText);
    setPrompt(s.prompt);
    setDiarize(s.diarize);
    setToTraditional(s.toTraditional);
    setBudgetText(s.budget == null ? "" : String(s.budget));
    setProviderId(s.main.id);
    setModel(s.main.model);
    setWantPlanState(s.plan);
    if (s.plan === "best") setWaits((w) => ({ ...w, [getPreset(s.presetId).kind]: s.wait }));
    setOutState(s.output ?? defaultOutput(s.presetId));
    setScript(scriptFromSave(p.script ?? undefined));
    setMode("opus");
    setResume(null);
    autoKind.current = false;
    setFile(f);
    keepFile(f);
    void start(f, s, p);
  }
  /** 不要這份做到一半的：還在 OpenAI 排隊的一起取消，不要白付。別的分頁正在做就不動 */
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

  /** 上次有幾句沒寫成（額度用完、連線斷掉）：只補那幾句，其他句和轉錄都不重做 */
  async function fillMissing() {
    if (!episode || !composeWith || !unwritten.length) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    try {
      const pcm = await decode();
      const what = `${composeWith.label} 補寫 ${unwritten.length} 句…`;
      setRunStage("judge");
      setStage(what);
      setProgress(0);
      const tt = await loadTraditionalConverter().catch(() => undefined);
      const composer = makeComposer(composeWith.plan, null);
      // 照這份字幕當時的風格補，不是畫面上現在選的
      const ran = getPreset(normalizePresetId(runMeta?.settings.preset) ?? presetId);
      const pairs = variantPairs(ran.variants);
      const writing = zhMain ? ((runMeta?.settings.writing as "ccy" | "zh" | undefined) ?? "ccy") : "general";
      const out = await composer.run(episode.lines, {
        pcm,
        only: unwritten,
        terms: sttTerms,
        scriptSummary: script?.summary || episode.scriptSummary,
        background: judgeBackground({ show, topic, extraPrompt, writing }),
        // 一般寫法照「轉成繁體」的設定，和第一次跑一樣
        toTraditional: writing === "ccy" || (toTraditional && (mixed || canTraditional(episode.lines.map((l) => l.source).join("")))) ? tt : undefined,
        ...(writing !== "ccy" ? { writing, punct: runSeg?.punct ?? ran.punct, style: wordingRules(ran) } : {}),
        variants: pairs,
        signal: ctrl.signal,
        onProgress: (d, t) => setProgress(t ? d / t : 1),
      });
      const left = unwrittenLines(out.lines).length;
      const why = out.failures.find((f) => f.ids.length)?.message;
      // 補寫時人可能還在校對別的句子：只換還沒寫成的那幾句，時間照現在的
      const wrote = new Map((writing !== "general" ? fixTerms(out.lines, rules.replacements, runSeg?.punct ?? ran.punct) : finishLines(fixTerms(out.lines, rules.replacements, runSeg?.punct ?? ran.punct), { punct: runSeg?.punct ?? ran.punct, mixed, collapse: ran.collapseRepeats, variants: pairs })).map((l) => [l.id, l]));
      setEpisode((ep) => {
        if (!ep) return ep;
        const still = new Set(unwrittenLines(ep.lines));
        return { ...ep, lines: ep.lines.map((l) => (still.has(l.id) && wrote.has(l.id) ? { ...wrote.get(l.id)!, start: l.start, end: l.end } : l)) };
      });
      setRunMeta((m) =>
        m && {
          ...m,
          usage: [...m.usage, { provider: composer.provider, model: composer.model, stage: "judge", inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, costUsd: out.usage.costUsd }],
          settings: { ...m.settings, costUsd: ((m.settings.costUsd as number) ?? 0) + (out.usage.costUsd ?? 0), warnings: metaWarnings(m).filter((w) => !LOST_WARNING.test(w)) },
        },
      );
      setEdits(null);
      clearRename();
      if (left) setError(`還有 ${left} 句沒寫成${why ? `：${why}` : "。"}`);
    } catch (e) {
      setError((e as Error)?.name === "AbortError" ? "已停止，原本的字幕沒有變。" : friendlyError(e));
    } finally {
      setStage(null);
    }
  }

  function buildCues(r: ChunkResult, opt: SegmentOptions): ReviewedCue[] {
    // 和有 key 的流程一樣：黏在一起的字先拆開，連講兩三次的詞留一次
    const words = tidyWords(r.words);
    let base: ReviewedCue[] = buildPresetCues({ ...r, words: preset.collapseRepeats ? collapseWords(words) : words }, opt, rules.terms);
    // 太短的句子先借前後的時間，借不到又非常短就併到前後句
    base = fixShortCues(base, opt);
    if (preset.collapseRepeats) base = base.map((c) => ({ ...c, text: collapseRepeats(c.text) }));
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

  async function decode(f: File | null = file): Promise<Float32Array> {
    if (samples.current && f === file) return samples.current;
    if (!f) throw new TranscribeError("請先選影片。");
    setRunStage("prepare");
    setStage("在你的電腦上把檔案轉成音訊…");
    setProgress(0);
    try {
      const pcm = await decodeToMono16k(f, (x) => setProgress(x));
      samples.current = pcm;
      setMinutes(pcm.length / 16000 / 60);
      return pcm;
    } catch (e) {
      throw new TranscribeError(e instanceof AudioReadError ? e.message : "瀏覽器讀不了這個檔案的聲音。請改用 Chrome 或 Edge 最新版，或在剪接軟體只匯出聲音（m4a、mp3、wav）。");
    }
  }

  /** 開始做：清掉上一次的結果，轉成聲音，跑整條流程 */
  async function start(f: File, s: RunSetup | null, prior: Prior | null) {
    setMade(null);
    setGotFile(false);
    usedFor.current = { file: f, names, topic, script };
    forgetAsked(`suspect:${fileKey(f)}`);
    setPaidNote(false);
    setDownloaded(false);
    setError(null);
    setResult(null);
    setSecond(null);
    setEpisode(null);
    setRunMeta(null);
    setEdits(null);
    setSeen(0);
    setOkCues(new Set());
    setWatched(NO_WATCH);
    setHighlights(null);
    dropHighlightJob(fileKey(f));
    setCutAligned(null);
    setTrouble(null);
    // 上一份點過的「跳到第幾句」不要帶到這一份
    setJump(undefined);
    removed.current.clear();
    setTake((n) => n + 1);
    // 之前那份已經清掉，瀏覽器的上一頁不能再回到看一遍（會是空白的）
    reachableRef.current = 1;
    clearRename();
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      samples.current = null;
      const pcm = await decode(f);
      setProgress(0);
      if (s) {
        // 主稿、對照、第三家、Opus 一次跑完；只跑幾段（測試模式）也是按一次就跑到校對
        if (await withRunLock(f, () => runNew(f, pcm, ctrl, s, prior))) go(PROOF);
        return;
      }
      setRunStage("transcribe");
      setStage(`${provider.short} 轉錄中…`);
      const r = await transcribeWith(provider, model, pcm, ctrl.signal, (x) => setProgress(x));
      setSegOpt(optionsFromPreset(preset, r.text || r.words.map((w) => w.text).join("")));
      setResult(r);
      go(PROOF);
    } catch (e) {
      // 各家套件停下來時丟的錯不一樣（有的不叫 AbortError），看是不是自己按的停止
      setError(ctrl.signal.aborted || (e as Error)?.name === "AbortError" ? "已停止。" : ((e as Error)?.message ?? String(e)));
      setPaidNote(!!s && !!paid.current?.got.main);
    } finally {
      setParked(false);
      setStage(null);
      refreshHalfway();
    }
  }
  async function run() {
    if (!file || !ready) return;
    // 瀏覽器只在點擊當下才會問能不能跳通知
    void askNotify();
    const done = loadWork();
    if ((touched || (!result && done && sameFile(file, done))) && !window.confirm("重新做一次會蓋掉你校對過的字幕和寫好的翻譯，要繼續嗎？")) return;
    if (made && !window.confirm(`這支影片做過了（${formatTime(made.updatedAt)} 改的），字幕在「紀錄」裡。\n重新做會再付一次錢、從頭再看一遍。確定要重新做嗎？`)) return;
    const s = effectiveMode === "opus" ? makeSetup() : null;
    if (!s) return start(file, null, null);
    // 這支影片之前付過錢的：按停止、關掉分頁前、換去做別支之前留下來的
    const all = (await loadPendings()).filter((p) => sameFile(file, p));
    const key = transcriptKey(file, s);
    const prior = all.find((p) => p.key === key) ?? (paid.current?.key === key ? paid.current : null);
    // 已經送給 AI 寫、但設定和現在不一樣：先問，不要悄悄整份重付
    const sent = all.find((p) => Object.keys(p.jobs).length && !(p.key === key && sameSetup(p.setup, s)));
    if (sent) {
      if (window.confirm("這支影片上次已經送去給 AI 寫了，但現在的設定和上次不一樣。\n\n按「確定」：照上次的設定接著拿，不用再付這部分的錢。\n按「取消」：照現在的設定重新做，要重新付錢。")) return resumePending(sent, file);
      await withRunLock(file, () => discard(sent)).catch(() => {});
    }
    await start(file, s, prior && prior.key === sent?.key ? { key: prior.key, got: prior.got } : prior);
  }
  const refreshHalfway = () => void loadPendings().then((p) => !gone.current && setHalfway(p));

  /** 重做會蓋掉人花過時間的東西：改過的字、AI 寫好的翻譯（補寫之後 edits 會清掉，所以也看每一句；講馬來文的句子程式先放原話，那種沒有 model） */
  const touched = !!edits || !!episode?.lines.some((l) => l.decision?.by === "human" || (l.ms?.model && l.ms.text.trim()));

  /** 校對步驟按「重新交給 AI」：用已經轉錄好的結果，照現在的斷句設定重新對齊、重聽、判斷（不再轉錄） */
  async function rerunClaude(): Promise<void> {
    if (!result || effectiveMode !== "opus" || paying !== null) return;
    if (touched && !window.confirm("重新交給 AI 會蓋掉你改過的字和寫好的翻譯，要繼續嗎？")) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    // 重寫可能要等很久：停在準備頁，校對頁先不能改（改了也會被新的蓋掉）
    go(1);
    rewriting.current = true;
    let ok = false;
    try {
      const pcm = await decode();
      const s = makeSetup();
      // 存檔太大時沒有存轉錄的原始結果：那就重新轉錄。這次轉錄用過的（result 已經轉成繁體）當成付過錢的
      const hasRaw = !!file && (result.words.length > 0 || result.segments.length > 0);
      const prev = (runMeta?.settings.services as { second?: { provider: string; model: string } | null } | undefined)?.second;
      if (second && prev) s.second = { id: prev.provider as ProviderId, model: prev.model };
      const key = file ? `${transcriptKey(file, s)}#rewrite` : "";
      // 上次按過、已經送去給 AI 寫的（關掉分頁再回來）：設定一樣就直接接著拿，不一樣先問，不要悄悄再付一次
      const sent = file ? (await loadPendings()).find((p) => sameFile(file, p) && p.key.endsWith("#rewrite") && Object.keys(p.jobs).length) : undefined;
      if (sent && !(sent.key === key && sameSetup(sent.setup, s))) {
        if (!window.confirm("這支影片上次已經送去給 AI 重寫了，但現在的設定和上次不一樣。照現在的設定重寫要重新付錢，上次那份會取消。要繼續嗎？\n\n想拿上次那份：按「取消」，再按上面的「接著做」。")) return;
        await withRunLock(file!, () => discard(sent)).catch(() => {});
      }
      const taken = sent && sent.key === key && sameSetup(sent.setup, s) ? sent : null;
      // 上次 AI 斷句沒問成的（off）：重寫時再問一次
      const { breaks, ...plain } = result;
      const main: ChunkResult = breaks && !breaks.off ? result : plain;
      const prior: Prior | null =
        paid.current?.key === key && sameSetup(paid.current.setup, s)
          ? paid.current
          : taken
            ? taken
            : hasRaw
              ? { key, got: { main, ...(second ? { second } : {}), ...(episode ? { heard: episode.lines } : {}) } }
            : null;
      if (file) ok = await withRunLock(file, () => runNew(file, pcm, ctrl, s, prior));
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError(/原本的字幕沒有變/.test((e as Error)?.message ?? "") ? (e as Error).message : friendlyError(e));
    } finally {
      rewriting.current = false;
      setParked(false);
      setStage(null);
      refreshHalfway();
      if (ok) {
        setSeen(0);
        setOkCues(new Set());
        if (file) forgetAsked(`suspect:${fileKey(file)}`);
        // 字幕是新的一份，句子重新記；花掉的時間還是花掉了
        setWatched((l) => ({ ...l, lines: [] }));
        setCutAligned(null);
        removed.current.clear();
        setJump(undefined);
        setTake((n) => n + 1);
        go(PROOF);
      }
    }
  }

  // 檢查跳過去的那一句只跳一次：離開看一遍就忘掉，不然每次回來都停在那裡
  useEffect(() => void (step !== PROOF && setJump(undefined)), [step]);
  useEffect(() => setDownloaded(false), [edits]);
  // 新流程：校對頁的句子從 LineRecord 來；依停頓斷句照舊從轉錄結果斷句
  const newFlow = mode === "opus" && !!episode;
  // 一次寫定稿的結果：校對、下載都以全中文版為主
  const composedBy = newFlow ? (runMeta?.settings.services as { composer?: { model: string } } | undefined)?.composer : undefined;
  // CCY 寫的是全中文版；一般寫法寫的就是原文
  const zhMain = !!composedBy && (episode!.zhMain ?? (runMeta?.settings.writing ? runMeta.settings.writing !== "general" : (normalizePresetId(runMeta?.settings.preset) ?? presetId) === "ccy-long"));
  const row: CueRow = zhMain ? "zh" : "source";
  const autoCues = useMemo<ProofCue[]>(() => (newFlow ? linesToCues(episode!.lines, { mixed, row }) : result ? buildCues(result, segOpt) : []), [newFlow, episode, mixed, row, result, segOpt, rules, preset]); // eslint-disable-line react-hooks/exhaustive-deps
  const cues: ProofCue[] = edits ?? autoCues;
  /** 時間軸上本來就是雙語（一句兩行）：在清單裡上下兩格一起改 */
  const twoRows = hasRows(cues);
  /** 「看一遍」一次只改一行：雙語字幕留在清單，兩行都看得到、改得到 */
  const view: ProofView = twoRows ? "list" : premiere ? backView : wantView;
  // 只拿 CCY 長片的中文字幕考過；要有各家聽到的原話可以比
  const canAskSuspects = ccyStyle && kind === "long" && zhMain && !!file && cues.some((c) => c.candidates?.length);
  useEffect(() => setSuspects(file ? loadSuspects(fileKey(file)) : []), [file]);
  const suspectBox = (later: boolean) =>
    file && <SuspectHelper id={fileKey(file)} cues={cues} names={flagNames.filter((n) => !rules.replacements.some(([wrong]) => wrong === n))} list={suspects} ok={okCues} onList={keepSuspects} later={later} />;
  function keepSuspects(list: Suspect[]) {
    setSuspects(list);
    if (file) saveSuspects(fileKey(file), list);
  }
  /** 人自己動過字幕沒有：請 Claude 改一遍會整份換掉，要先問 */
  const [handEdited, setHandEdited] = useState(false);
  /** 從 Premiere 來、電腦轉的草稿（時間軸上拿來的是人校對過的，不動） */
  const canFix = !!premiere && !twoRows && premiere.session.from !== "timeline" && !!result && (result.words.length > 0 || result.segments.length > 0);
  const isDraft = mode === "rule" && !episode;
  /** 正在自動改：一打開就開始，不用選。自己改過字的、說過要自己改的不開始 */
  const fixing = canFix && (turnedOn ?? (isDraft && !premiere?.session.self && !handEdited));
  // 時間軸上拿來的（人校對過、只是要改幾個字）一打開是整份清單；電腦轉的要從頭看一遍
  useEffect(() => {
    if (premiere) setBackView(premiere.session.from === "timeline" ? "list" : "watch");
  }, [premiere?.session.token]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 「看完了」那一頁在畫面上 */
  const [watchDone, setWatchDone] = useState(false);
  /** 從頭播到尾了 */
  const sawAll = !!cues.length && seen >= cues[cues.length - 1].end - 0.5;
  /** 改好之前，畫面上只有這一件事 */
  const making = canFix && (fixing || paying !== null || fulling);
  /** 校對頁改了字幕：存下來，新流程同時寫回 LineRecord（改字記成人改的、標記、說話者名字、切開合併） */
  function onCues(next: ProofCue[]) {
    setHandEdited(true);
    // 貼齊鏡頭只移時間：說過沒問題的不要又問一次
    setOkCues((ok) => moveOk(ok, cues, next));
    // 按 Ctrl+Z 退回到某一次改名字之前、或再重做：中文行、原話、馬來文行、名詞表要一起換，不能只換畫面上這一行
    const undo = renames.current.find((n) => next === n.before.cues);
    if (undo) return undoRename(undo);
    const redo = renames.current.find((n) => next === n.after.cues);
    if (redo) {
      setEdits(next);
      setEpisode(redo.after.episode);
      return;
    }
    setEdits(next);
    if (newFlow)
      setEpisode((ep) => {
        if (!ep) return ep;
        const lines = syncLinesFromCues(ep.lines, next, { row, gone: removed.current });
        // 拿掉的句子先收著，按復原時才回得來
        const left = new Set(lines.map((l) => l.id));
        for (const l of ep.lines) if (!left.has(l.id) && l.source.trim()) removed.current.set(l.id, l);
        return { ...ep, lines };
      });
  }
  // 名字檢查等停下來再算，打字打到一半不要跳
  const [nameGroups, setNameGroups] = useState<NameGroup[]>([]);
  useEffect(() => {
    if (step !== PROOF || running) return setNameGroups([]);
    const t = setTimeout(() => {
      const all = glossaryEntries(glossary);
      const people = [...episodeNames(names), ...all.filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms])].filter(Boolean);
      setNameGroups(namesIn(cues.map((c) => c.text), people, all.filter((e) => e.group !== "people").flatMap((e) => [e.zh, e.ms]).filter(Boolean)));
    }, 400);
    return () => clearTimeout(t);
  }, [step, running, cues, names, glossary]);
  // 還沒分析好就跳到下載：分析好了照樣自動貼齊（只動時間）。寫馬來文的時候先等，免得兩邊蓋來蓋去
  useEffect(() => {
    if (step === PROOF || !result || !cues.length || running || translating || cutAligned !== null || !autoCutAlignOf(preset)) return;
    if (!readyFor(cutScan.table, cues, AUTO_CUT_MOVE)) return;
    const r = snapWithTable(cues, cutScan.table!, { maxMove: AUTO_CUT_MOVE, minDuration: segOpt.minDuration });
    setCutAligned(r.changed);
    if (!r.changed) return;
    if (downloaded) setRedo(true);
    onCues(r.cues);
  }, [step, result, cues, running, translating, cutAligned, preset, cutScan.table]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 名字整集改寫前後的樣子（復原用）。之後又改了別的就不能整份復原，免得把後來改的一起弄丟 */
  type Snap = { cues: ProofCue[]; edits: ProofCue[] | null; episode: Episode | null; glossary: Glossary };
  const renames = useRef<{ before: Snap; after: Snap }[]>([]);
  const [renamed, setRenamed] = useState<{ cues: ProofCue[] } | undefined>(undefined);
  function clearRename() {
    renames.current = [];
    setRenamed(undefined);
  }
  // 離開校對頁（例如去寫馬來文）之後，之前的樣子就不能拿來整份復原了
  useEffect(() => {
    if (step !== PROOF) clearRename();
  }, [step]);
  /** 名字整集換成正確寫法（不花錢）；要記的話順便加進這個風格的名詞表。一次改好幾個，復原也是一次 */
  function renameEverywhere(list: Rename[]): number {
    let next = cues;
    let lines = episode;
    let g = glossary;
    for (const r of list) ({ next, lines, g } = renameOne(r, next, lines, g));
    if (g !== glossary) {
      setGlossaryState(g);
      saveGlossary(presetId, g);
    }
    renames.current.push({ before: { cues, edits, episode, glossary }, after: { cues: next, edits: next, episode: lines, glossary: g } });
    const moved = renameSuspects(suspects, cues, next);
    if (moved !== suspects) keepSuspects(moved);
    setEpisode(lines);
    // 人改過的字、角色、對齊過的時間都在 edits 裡，要留著
    setEdits(next);
    setHandEdited(true); // 整份換新之前要先問，不然改好的名字會悄悄換回去
    setRenamed({ cues });
    return next.filter((c, i) => c.text !== cues[i].text || c.sub !== cues[i].sub).length;
  }
  function renameOne({ from, to, remember }: Rename, cues: ProofCue[], episode: Episode | null, glossary: Glossary): { next: ProofCue[]; lines: Episode | null; g: Glossary } {
    const known = glossaryEntries(glossary).find((e) => e.zh === to);
    // 換成中文名：馬來文、英文的句子用馬來文寫法，沒有就照原本的
    const ms = known?.ms || undefined;
    const next = cues.map((c) => {
      const name = row === "source" && (c.lang ?? "zh") !== "zh" && isChineseName(to) ? ms : to;
      // 雙語字幕的第二行：外文行用外文寫法，沒有就不動
      const second = isChineseName(to) && !/\p{Script=Han}/u.test(c.sub ?? "") ? ms : to;
      return { ...c, ...(name && { text: renameText(c.text, from, name) }), ...(c.sub && second && { sub: renameText(c.sub, from, second) }) };
    });
    const lines = newFlow && episode ? { ...episode, lines: renameLines(episode.lines, from, to, ms).lines } : episode;
    let g = glossary;
    if (remember) {
      g = mergeEntries(glossary, [{ group: known?.group ?? "people", zh: to, ms: isChineseName(to) && !ms ? from[0] : "", misheard: from }], "merge").glossary;
    }
    return { next, lines, g };
  }
  const canUndoRename = edits !== null && edits === renames.current.at(-1)?.after.cues;
  function undoRename(n = renames.current.at(-1)) {
    if (!n) return;
    setEpisode(n.before.episode);
    setEdits(n.before.edits ?? n.before.cues);
    // 名詞表後來又加了別的就不動，只留給人自己改
    if (glossary === n.after.glossary && glossary !== n.before.glossary) {
      setGlossaryState(n.before.glossary);
      saveGlossary(presetId, n.before.glossary);
    }
  }
  // 輸出用的每句一筆：新流程就是 episode；依停頓斷句從校對頁的句子轉過來（沒有混講時每句都算華文）
  const exportLines = useMemo<LineRecord[]>(
    () => (newFlow ? episode!.lines : syncLinesFromCues([], cues, { newBy: "main" }).map((l) => (mixed ? l : { ...l, lang: "zh" as const }))),
    [newFlow, episode, cues, mixed],
  );
  const srt = useMemo(() => (twoRows ? cuesToSrt(cues.filter((c) => !isBlank(c))) : linesToSrt(exportLines, row)), [twoRows, cues, exportLines, row]);
  // 交片前檢查：照這個風格的規則（CCY 長影片就是長影片字幕標準）
  const issues = useMemo(() => (step >= PROOF ? runChecks(row === "zh" ? cues.map((c) => ({ ...c, lang: "zh" as const })) : cues, preset, { toTraditional: isJapanese(cues.map((c) => c.text).join("")) ? undefined : toTrad }) : []), [cues, row, preset, toTrad, step >= PROOF]); // eslint-disable-line react-hooks/exhaustive-deps
  const checkTimes = useMemo(() => cues.map((c) => c.start), [cues]);

  // 自動存檔：字幕、每句的修改、在哪一步、設定、新流程的每句一筆資料。停下來半秒就存一次
  const saveNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!file || !result || !cues.length) return;
    const save = () => {
      saveNow.current = null;
      saveWork({
        fileName: file.name,
        fileSize: file.size,
        fileModified: file.lastModified,
        step,
        presetId,
        language,
        mode,
        cues,
        result,
        second,
        downloaded,
        script: scriptForSave(script),
        ...(episode ? { episode } : {}),
        ...(runMeta ? { runMeta } : {}),
        ...(rangesText.trim() ? { rangesText } : {}),
        ...(names.trim() ? { names } : {}),
        ...(topic.trim() ? { topic } : {}),
        ...(handEdited ? { touched: true } : {}),
        ...(seen > 0 ? { seen } : {}),
        ...(okCues.size ? { okCues: [...okCues] } : {}),
        ...(watched !== NO_WATCH ? { watched } : {}),
        ...(cutAligned !== null ? { cutAligned: true } : {}),
        ...(highlights?.length ? { highlights } : {}),
        output: out,
      });
      keepFile(file);
      // 做好的字幕存進去了，才清掉這支影片做到一半的紀錄
      if (finished.current && sameFile(finished.current, { fileName: file.name, fileSize: file.size, fileModified: file.lastModified })) {
        finished.current = null;
        void workStoredFor(file).then(async (ok) => {
          // 沒真的存進去（空間滿了）：做到一半的紀錄留著，轉錄和 AI 寫好的才不會不見
          if (!ok && workState().newer) return; // 另一個分頁改過，上面會問要用哪一份；付過錢的紀錄留著
          if (!ok) return setError("字幕做好了，但瀏覽器存不下（空間可能滿了）。請先下載，再到「紀錄」刪掉用不到的。");
          for (const p of await loadPendings()) if (sameFile(file, p)) await discard(p);
          refreshHalfway();
        });
      }
    };
    saveNow.current = save;
    const t = setTimeout(save, 500);
    return () => clearTimeout(t);
  }, [file, result, second, cues, step, presetId, language, mode, downloaded, script, episode, runMeta, rangesText, names, topic, seen, okCues, watched, cutAligned, highlights, out]);
  // 改完馬上點別頁：還沒到半秒的那次也要存
  useEffect(() => () => saveNow.current?.(), []);
  useEffect(() => {
    onSaveNow(() => saveNow.current?.());
    return () => onSaveNow(null);
  }, []);

  // 剛打開這一頁：同一個分頁裡從別頁回來，影片還在，就直接接著做；不然停在第一步，問要不要接著上次的工作
  useEffect(() => {
    const kept = getKeptFile();
    if (resume && kept && sameFile(kept, resume)) restore(resume, kept, stepFromHash());
    // 改 Premiere 的字幕改到一半重新整理：聲音再去面板拿一次，改過的字接著用
    else if (!kept && loadSession()) window.location.replace("#/premiere");
    else if (stepFromHash() > 1) window.history.replaceState(null, "", "#/transcribe");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 還有沒下載的字幕：關閉或離開頁面前提醒（字幕也有自動存，提醒只是保險）
  // 已經送出去等 AI 寫的時候可以關掉分頁，回來再接著拿
  const canLeave = running && parked && kept;
  const leaveNote = canLeave ? (
    <Alert kind="info">已經全部送出去了，{wait === "8h" ? "最久 8 小時寫好" : "通常 15–25 分鐘寫好，最久 2 小時"}。可以放著，也可以關掉分頁：回來選同一支影片就會接著拿，不用再付錢。
      {!remember && (
        <label className="check inline">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>回來時要用同一把 API key，這台電腦還沒記住。勾這裡記住，就不用再填（別人也會用的電腦不要勾）。</span>
        </label>
      )}
    </Alert>
  ) : running && parked && !kept ? (
    <Alert kind="warn">已經送出去了，但這個瀏覽器存不下進度（可能是無痕模式或空間滿了）：請不要關掉分頁，關掉就接不回來。</Alert>
  ) : null;
  // 切到別頁：這一頁要留著跑完、存好，才不會付了錢卻沒拿到。沒做完也留著，回來才看得到為什麼
  // 寫馬來文也一樣，等的時候可以去別頁
  const busy = running || translating || paying !== null;
  useEffect(() => {
    if (busy) return setRunState("running");
    if (getRunState() !== "running") return;
    if ((error || fullError || payError) && !onThisPage()) return setRunState("failed");
    const t = setTimeout(() => void workSaved().then(() => getRunState() === "running" && setRunState(onThisPage() ? "off" : "done")), 1500);
    return () => clearTimeout(t);
  }, [busy, error, fullError, payError]);
  useEffect(() => () => {
    if (getRunState() === "running") setRunState("off");
  }, []);
  // 切到別頁：影片停下來，不要在看不到的地方播
  useEffect(() => {
    const on = () => {
      if (!onThisPage()) top.current?.parentElement?.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => m.pause());
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  /** Claude 還在做的那一件：關掉這一頁就收不到了 */
  const claudeOn = useAsksOf(premiere?.session.token ?? "-")[0]?.name ?? "";
  useLeaveWarning((running && !canLeave) || translating || paying !== null || !!claudeOn || (!!result && cues.length > 0 && !downloaded));
  useRunSignals(running, stage ? progress : 0, stage, !!error || !!fullError, premiere ? "#/transcribe/2" : undefined);
  const name = file ? baseName(file.name) : "subtitle";
  /** 到了下載（或交給翻譯）就鎖定原文：鎖定後再改字，翻譯會標成要更新 */
  function lockAll(): LineRecord[] {
    if (!newFlow) return exportLines;
    const locked = lockNew(episode!.lines);
    setEpisode((ep) => (ep ? { ...ep, lines: locked } : ep));
    return locked;
  }
  const mainBy = (runMeta?.settings.services as { main?: { provider: string } } | undefined)?.main?.provider;
  const serviceText = () =>
    premiere ? [mainBy === "elevenlabs" ? eleven.short : HEARD_BY[premiere.session.from ?? "timeline"], composedBy?.model === PASTED ? "訂閱的 Claude" : composedBy ? "付費 AI 邊聽邊寫" : ""].filter(Boolean).join(" ＋ ") :
    [`${provider.short} ${model}`, newFlow && (runMeta?.settings.services as { second?: unknown } | undefined)?.second ? "對照比對" : "", newFlow && runMeta?.usage.some((u) => u.stage === "relisten") ? "第三家重聽" : "", composedBy ? "邊聽邊寫" : newFlow ? "Claude 判斷" : ""]
      .filter(Boolean)
      .join(" ＋ ");
  /** 三種輸出都從同一份每句一筆產生：原話版（照實際講的話）、全中文版、雙語（中文在上、馬來文在下） */
  /** 中文加另一種語言時，兩行各寫什麼 */
  const otherRows = () => ({ to, zhRow: zhMain || ccyStyle ? ("zh" as const) : ("source" as const), ...(out.kind === "to" && !out.withZh ? { rows: ["ms" as const] } : {}) });
  function srtText(srtMode: "source" | "zh" | "bilingual", color: string | undefined, locked: LineRecord[]): string {
    // 雙語：第二行換成選的語言（其他格式裡的雙語版固定是馬來文）
    const lang = bilingualFlow ? to : "ms";
    const lines = srtMode === "bilingual" && newFlow ? linesFor({ ...episode!, lines: locked }, lang) : locked;
    return linesToSrt(lines, srtMode, { ...(srtMode === "bilingual" && bilingualFlow ? otherRows() : {}), ...(color ? { color } : {}) });
  }
  /** 放回 Premiere 的就是下載頁最大那顆按鈕給的那一份 */
  const mainSrt = (locked: LineRecord[]) => (twoRows ? srt : bilingualFlow ? srtText("bilingual", colored ? CCY_COLOR : undefined, locked) : srtText(zhMain && (!newFlow || out.kind === "zh") ? "zh" : "source", undefined, locked));
  /** 上次放回去的那一份：之後又改過就要說 */
  const [sentNow, setSentNow] = useState<string | null>(null);
  const sentSrt = sentNow ?? premiere?.session.sent ?? null;
  const autoSend = useRef(false);
  async function backToPremiere() {
    if (!premiere) return;
    // 同一份開了兩個分頁：舊的那頁不要把另一頁改好的蓋掉
    saveNow.current?.();
    if (await staleHere()) return premiere.refuse("這一份在另一個分頁改過，這一頁是舊的，所以沒有放上去。到另一個分頁按「放回 Premiere」，或按上面的「換成另一頁改好的」。");
    const text = mainSrt(lockAll());
    if (!(await premiere.send(text))) return;
    setSentNow(hashString(text));
    premiere.note({ sent: hashString(text) });
    setDownloaded(true);
    setRedo(false);
    // 一樣存進「紀錄」：之後要拿回來、要看改了什麼都有
    markDownloaded({ srt: text, service: serviceText(), fileName: file?.name });
  }
  /** 從 Premiere 來的，自己下載、複製的那一份：本來有上顏色的也帶著 */
  const ownSrt = (text: string) => paintSrt(text, premiere?.session.color);
  /** 就是放回 Premiere 的那一份，自己拿去放 */
  function downloadOwn() {
    const text = mainSrt(lockAll());
    downloadText(ownSrt(text), `${name}${twoRows ? "_雙語" : ""}.srt`);
    tookFile(text);
  }
  /** 拿到檔案了：關頁不用再提醒，存進「紀錄」（實際下載的內容和用的服務） */
  function tookFile(text: string) {
    setDownloaded(true);
    setGotFile(true);
    setRedo(false);
    markDownloaded({ srt: text, service: serviceText(), fileName: file?.name });
  }
  function downloadSrt(srtMode: "source" | "zh" | "bilingual", color?: string) {
    const text = srtText(srtMode, color, lockAll());
    const suffix = srtMode === "zh" ? "_中文" : srtMode === "bilingual" ? (out.kind === "to" && !out.withZh ? `_${toName}` : "_雙語") : "";
    downloadText(ownSrt(text), `${name}${suffix}.srt`);
    tookFile(text);
  }
  // 挑短片用的句子：字是畫面上的，時間是真正講話的（字幕會貼齊鏡頭，照字幕切會切掉第一個字）
  const clipCues = useMemo(() => {
    const src = new Map(exportLines.map((l) => [l.id, l.source]));
    const said = step > PROOF ? speechTimes(cues.map((c) => ({ start: c.start, end: c.end, text: (c.id && src.get(c.id)) || c.text })), result?.words ?? []) : cues;
    return cues.map((c, i) => ({ id: c.id, text: c.text, start: said[i].start, end: said[i].end }));
  }, [cues, exportLines, result, step]);
  /** 挑短片：只拿留下來的那幾段，時間從 0 開始。寫什麼語言和主要的下載按鈕一樣，不帶顏色（短片的字是白的） */
  function highlightSrt(h: Highlight, whole: boolean) {
    if (twoRows) return cuesToSrt(linesIn(cues.map((c, i) => ({ ...c, i })), h, whole, (c) => clipCues[c.i]).filter((c) => !isBlank(c)));
    const said = new Map(clipCues.map((c) => [c.id, c]));
    const lines = linesIn(bilingualFlow ? linesFor({ ...episode!, lines: exportLines }, to) : exportLines, h, whole, (l) => said.get(l.id) ?? l);
    return linesToSrt(lines, bilingualFlow ? "bilingual" : zhMain && out.kind === "zh" ? "zh" : "source", bilingualFlow ? otherRows() : {});
  }
  /** 交給翻譯頁：帶 SRT（原話版）、每句的語言和每句一筆資料 */
  function handToTranslate() {
    const lines = lockAll();
    handOff(`${name}.srt`, linesToSrt(lines, "source"), presetId, mixed ? lines.filter((l) => l.source.trim()).map((l) => l.lang ?? "zh") : undefined, // 逐句翻譯那一頁只做中文和馬來文：CCY 或華馬混講才帶過去，其他到一般翻譯頁自己選語言
      // 選了中文但這份還是原文（Claude 分步）：接到能只補外語句的那一頁
      newFlow && episode && (mixed || ccyStyle || (out.kind === "zh" && !zhMain)) ? { episode: { ...episode, to: undefined, other: undefined, lines: linesFor({ ...episode, lines }, "ms"), ...(zhMain ? { zhMain: true } : {}) } } : undefined);
  }
  /** 結果檔（測試模式下載的、整集也可以下載）：各家候選、對齊、分歧、第三家、Opus 的選擇和理由、最後原文、用量。不含任何 key */
  function downloadRunResult() {
    if (!episode || !runMeta) return;
    const r = buildRunResult({ ...runMeta, episode, createdAt: new Date().toISOString() });
    const tag = episode.ranges?.length ? "測試結果" : "結果";
    downloadText(JSON.stringify(r, null, 2), `${name}_${tag}.json`, "application/json");
  }
  const zhIssues = useMemo(() => exportIssues(exportLines, "zh"), [exportLines]);
  // 華馬混講的新流程：交片步驟直接寫馬來文行，下載雙語 SRT（CCY 長影片的定稿就是雙語）
  const bilingualFlow = newFlow && out.kind === "to";
  const to = out.kind === "to" ? out.lang : "ms";
  const toName = outLang(to).label;
  /** 第二行現在是別的語言（之前翻過另一種）：當成還沒翻 */
  const trLines = useMemo(() => (episode ? linesFor(episode, to) : []), [episode, to]);
  const needZh = out.kind === "to" && to !== "ms" && out.withZh && !zhMain;
  /** 已經寫好的字幕和現在選的輸出語言對不起來：原文換成中文、或中文換成原文，要請 AI 重寫 */
  const outStale = !!composedBy && zhMain !== (out.kind !== "source");
  const malay = useMemo(() => (bilingualFlow ? malayStatus(trLines, zhMain || to !== "ms", needZh) : { missing: 0, stale: 0 }), [bilingualFlow, trLines, zhMain, to, needZh]);
  const episodePeople = useMemo(() => [...new Set([...episodeNames(names), ...(script ? confirmedPeople(script) : [])])], [names, script]);
  const biIssues = useMemo(() => exportIssues(newFlow ? linesFor({ ...episode!, lines: exportLines }, "ms") : exportLines, "bilingual"), [newFlow, episode, exportLines]);
  // 短影片：字幕加上字卡，預覽和匯出 Premiere 用
  const shortCards = useMemo(() => (preset.look ? resolveCards(cues as ShortCue[], extras) : []), [preset.look, cues, extras]);
  const usesRoles = useMemo(() => new Set((cues as ShortCue[]).map((c) => c.role ?? "host")).size > 1, [cues]);
  function downloadPremiere() {
    if (!preset.look || !shortCards.length) return;
    downloadZip(buildPremiereZip(shortCards, { frameRate: { fps }, baseName: name, look: preset.look, dialogMax: { chars: preset.maxChars, count: displayLength } }), `${name}_premiere.zip`);
  }
  const overCount = cues.filter((c) => displayLength(c.text) > segOpt.maxChars).length;
  const pending = cues.filter(needsCheck).length;
  const runSeg = metaSegment(runMeta);
  // 新流程跑完後改了斷句設定或風格：要重新交給 Claude 才會照新設定斷句
  const runStale = newFlow && !!runSeg && (runSeg.maxChars !== segOpt.maxChars || runSeg.maxDuration !== segOpt.maxDuration || runSeg.fillGap !== segOpt.fillGap || runSeg.punct !== segOpt.punct || runMeta?.settings.preset !== presetId);
  // 沒寫成的句子（只有一次寫定稿的流程會有）
  const unwritten = composedBy && composedBy.model !== PASTED && composing ? unwrittenLines(episode!.lines) : [];
  const unwrittenWhy = metaWarnings(runMeta).find((w) => /句沒有寫成/.test(w))?.split("標成要確認：")[1] ?? "";
  const fillUsd = composeWith && unwritten.length ? composeCostFor(unwritten.length, unwritten.length / LINES_PER_MINUTE, composeWith.model, { flex: useFlex }) : null;
  // 補了人名：不用重新轉錄，重寫字幕就好
  const oldNames = Array.isArray(runMeta?.settings.names) ? (runMeta!.settings.names as string[]) : null;
  const newNames = newFlow && oldNames ? episodeNames(names).filter((n) => !oldNames.includes(n)) : [];
  const canRewrite = newFlow && effectiveMode === "opus" && !!result && (result.words.length > 0 || result.segments.length > 0);
  /** 三分鐘以內、又看不出直橫式：可能是短片，每次都問（選過也問，不然會悄悄照上次的長片做） */
  const unknownShort = !!file && minutes !== null && minutes <= 3 && shape === null;
  // 照現在的風格和規則重寫會怎麼斷（和 runNew 用同一組算法）
  const nextSeg = optionsFromPreset(preset, result?.text || result?.words.map((w) => w.text).join("") || "");
  /** 重寫時第三家要不要再聽一次（見 thirdAgain）；影片長度還不知道就算不出多少錢，但還是要說 */
  const recut = newFlow && useThird && thirdAgain({ lines: episode!.lines, ran: runSeg, next: nextSeg, main: result, aiBreaks: !!preset.aiBreaks });
  const againUsd = recut ? sttCost("openai", GPT_TRANSCRIBE_MODEL, runMinutes ?? 0) : 0;
  const rewriteUsd = !newFlow
    ? null
    : composing && composeWith
      ? composeCostFor(episode!.lines.length, runMinutes ?? 0, composeWith.model, { flex: useFlex, window: useWait ?? undefined })
      : runMinutes
        ? judgeCost(runMinutes, judgeWith) + (listenBy ? (listenCost(runMinutes, LISTEN_MODELS[listenBy]) ?? 0) : 0)
        : null;
  const judged = newFlow ? episode!.lines.filter((l) => l.decision?.by === "opus").length : 0;
  const runWarnings = newFlow ? [...metaWarnings(runMeta), ...(metaStopped(runMeta) ? [metaStopped(runMeta)!] : [])] : [];
  const testRanges = newFlow && episode!.ranges?.length ? episode!.ranges : null;
  const costFor = (mins: number) =>
    estimate({
        minutes: mins,
        main: { id: provider.id, model, label: provider.short },
        second: useDual ? { id: secondProvider.id, model: secondProvider.models[0].id, label: secondProvider.short } : null,
        third: useThird ? { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: 1 } : null,
        listener: listenBy ? { model: LISTEN_MODELS[listenBy], label: `重聽（${listenName(listenBy)}）` } : null,
        opus: false,
        // 新流程：Opus 只判斷有疑問的句子（見 cost.ts 的 judgeCost）
        judge: effectiveMode === "opus" && !composing,
        composer: composing && composeWith ? { model: composeWith.model, label: `邊聽邊寫（${composeWith.label}${useFlex ? "，半價慢速" : useWait ? `，打 ${useWait === "2h" ? 7 : 6} 折` : ""}）`, flex: useFlex, window: useWait ?? undefined } : null,
        mixed,
        terms: provider.supportsTerms && sttTerms.length > 0,
        // 腳本還沒請模型摘要：判斷前會用 Claude Haiku 做一次
        script: effectiveMode === "opus" && script?.text && script.summaryBy === "program" ? { model: SCRIPT_CLAUDE_MODEL, label: "腳本摘要（Claude Haiku）", chars: script.text.length } : null,
      });
  const cost = runMinutes ? costFor(runMinutes) : null;
  const aiName = composing ? "AI" : "Claude";
  // 「怎麼定案」的卡片：CCY 長影片多了一次寫定稿的兩種；價錢只算定案這一步，不含轉錄
  const per = (f: (mins: number) => number | null) => {
    const usd = f(runMinutes ?? 60) ?? 0;
    return runMinutes == null ? `每小時影片${aboutUsd(usd)}` : aboutUsd(usd);
  };
  // 最準確和平衡兩張卡：兩個都要選，所以價錢連轉錄一起算（照現在選的轉錄服務和開關）
  const planPrice = (p: "best" | "saver") =>
    per(
      (m) =>
        estimate({
          minutes: m,
          main: { id: provider.id, model, label: provider.short },
          second: null,
          third: p === "best" && third ? { id: "openai", model: GPT_TRANSCRIBE_MODEL, label: "GPT Transcribe", share: 1 } : null,
          opus: false,
          composer: { model: COMPOSE_PLANS[p].model, label: COMPOSE_PLANS[p].label, flex: p === "saver" && flex, window: p === "best" && wait !== "now" ? wait : undefined },
          terms: provider.supportsTerms && sttTerms.length > 0,
        }).total,
    );
  /** 看完之後的下一步：寫馬來文、或直接下載 */
  const needMalay = bilingualFlow && (malay.missing > 0 || malay.stale > 0);
  const malayUsd = useMemo(() => (needMalay && step === PROOF ? malayCost(trLines, { presetId, glossary, people: episodePeople, keys, fromZh: zhMain, to }) : null), [needMalay, step, trLines, presetId, glossary, episodePeople, keys, zhMain, to]);
  const proofNext = needMalay
        ? { label: `寫${toName}`, icon: <IconGlobe size={22} />, hint: `下一步自動寫${toName}${malayUsd ? `，${aboutUsd(malayUsd).trim()}` : ""}，一兩分鐘。` }
        : premiere
          ? { label: "放回 Premiere", icon: <IconFilm size={22} />, hint: "會放上時間軸，時間自己對好。" }
          : { label: "去下載", icon: <IconDownload size={22} /> };
  const sentThis = !!premiere && step === downloadStep && (premiere.state === "ok" || premiere.state === "todo") && sentSrt === hashString(mainSrt(exportLines));
  useEffect(() => {
    if (!premiere) return;
    const drafted = premiere.session.from !== "timeline";
    const back = step === downloadStep;
    setPremierePath([
      ...(drafted ? [{ label: "AI 改字幕", state: making ? ("now" as const) : isDraft ? ("warn" as const) : ("done" as const), ...(isDraft && !making ? { note: "沒改" } : {}) }] : []),
      {
        label: drafted ? "你看一遍" : "改字",
        // 沒從頭看過就不打勾：等於替沒看的人簽名
        state: making ? "next" : !back ? "now" : !drafted || twoRows || sawAll ? "done" : "warn",
        ...(back && drafted && !twoRows && !sawAll ? { note: seen > 1 ? `看到 ${formatClock(seen)}` : "還沒看" } : {}),
      },
      { label: "放回 Premiere", state: sentThis ? "done" : back ? "now" : "next" },
    ]);
  });
  useEffect(() => () => setPremierePath([]), []);
  // 改好了、看到哪裡，也跟面板說
  const stopsNow = useMemo(() => (premiere && !making && step === PROOF ? stopsFor(cues, issues, okCues, out.kind !== "source", canAskSuspects ? suspects : []).size : 0), [premiere, making, step, cues, issues, okCues, out.kind, canAskSuspects, suspects]);
  usePanelSay(
    premiere && !making && step === PROOF && result ? premiere.session : null,
    { ...(seen > 1 && minutes ? { stage: "watch" as const, value: Math.min(1, seen / (minutes * 60)) } : { stage: "ready" as const, note: `${cues.length} 句${stopsNow ? `，${stopsNow} 句要你看，播到會自動停` : ""}` }), ...(isDraft && premiere?.session.from !== "timeline" ? { raw: true as const } : {}) },
  );
  // 沒放上去（面板在忙、開著別的專案）：人已經切回 Premiere 了，要叫他回來再按一次。面板關著的會自己再試，不用叫
  const notBack = !!premiere && step === downloadStep && premiere.state === "failed" && !premiere.away;
  usePanelSay(notBack ? premiere.session : null, notBack ? { stage: "turn", note: "字幕還沒放回 Premiere，回網頁再按一次" } : null);
  /** 請訂閱的 Claude 在每句下面寫馬來文 */
  const canMalay = !!premiere && !bilingualFlow && cues.some((c) => /\p{Script=Han}/u.test(c.text));
  function malayNext() {
    setMalayGo(true);
    setBackView("list");
    setTimeout(() => document.querySelector(".free-fix.below")?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
  }
  function nextFromProof() {
    autoMalay.current = bilingualFlow;
    // 等這一步的字幕整理好（刪光字的句子拿掉）才送，見下面的 effect
    // 和上次放回去的一樣就不再送，時間軸才不會多一條一模一樣的
    autoSend.current = !!premiere && !needMalay && sentSrt !== hashString(mainSrt(exportLines));
    go(downloadStep);
  }
  useEffect(() => {
    if (step !== downloadStep || !autoSend.current) return;
    autoSend.current = false;
    void backToPremiere();
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 從 Premiere 來的，放回去就做完了：下載、挑短片、字卡都收起來，不要看起來像還有事沒做。還在寫馬來文的不收 */
  const afterwards = (children: JSX.Element) =>
    premiere && !bilingualFlow ? (
      <Advanced title="其他" summary="下載字幕檔、挑短片、字卡">
        {children}
      </Advanced>
    ) : (
      children
    );
  /** 下載頁：選好的那一種放大按鈕，其他格式收起來 */
  const fold = (children: JSX.Element) =>
    newFlow || premiere ? (
      <Advanced title={newFlow && !twoRows ? "其他格式" : "自己下載"} summary={twoRows ? "雙語 SRT" : newFlow ? "原文、中文、純文字、接著翻譯" : "SRT、純文字、翻成雙語"}>
        {children}
      </Advanced>
    ) : (
      children
    );
  const namesPanel = (flat: boolean) => <NamesPanel flat={flat} groups={nameGroups} onRename={renameEverywhere} canUndo={canUndoRename} onUndo={() => undoRename()} disabled={running} onPending={setPendingNames} />;
  const modeCards: { m: SegMode; plan?: FlowPlan; icon: JSX.Element; label: string; tip: string; price: string; best?: boolean }[] = [
    ...([
          { m: "opus", plan: "best", icon: <IconSparkle size={18} />, label: PLAN_LABEL.best, tip: `錯字最少・AI 聽著聲音寫`, price: `連轉錄${planPrice("best")}`, best: true },
          { m: "opus", plan: "saver", icon: <IconSparkle size={18} />, label: PLAN_LABEL.saver, tip: `更便宜，錯字多一些`, price: `連轉錄${planPrice("saver")}` },
        ] as const),
    { m: "opus", plan: "steps", icon: <IconSparkle size={18} />, label: "Claude Opus", tip: ccyStyle ? "分步：先定原話版，全中文版另外翻" : "只判斷有疑問的句子", price: `${per((m) => judgeCost(m, judgeWith))}，另加轉錄` },
    { m: "rule", icon: <IconPause size={18} />, label: "依停頓", tip: "不經過 AI，沒有人幫你改錯字", price: "只付轉錄的錢" },
  ];
  // 只擺最準確和平衡兩張；分步和依停頓收在「其他做法」，選著其中一個時自動打開
  const otherCards = modeCards.filter((o) => o.plan !== "best" && o.plan !== "saver");
  const otherPicked = otherCards.some((o) => mode === o.m && (!o.plan || shownPlan === o.plan));
  const otherOpen = showOther || otherPicked;
  const shownCards = !otherOpen ? modeCards.filter((o) => !otherCards.includes(o)) : modeCards;

  // 進階設定收起來時的摘要：平常不用改；有改了會影響這次結果的設定才列出來
  const advSummary = [
    "名詞表、字幕規則、轉錄服務，平常不用改",
    ranges ? `只跑 ${ranges.length} 段` : null,
    effectiveMode === "opus" && budget != null ? `最多 US$${budget}` : null,
    mode === "opus" && extraPrompt.trim() ? "有額外指令" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const recommended = PROVIDERS.filter((p) => p.recommended).sort((a, b) => RECOMMENDED_ORDER.indexOf(a.id) - RECOMMENDED_ORDER.indexOf(b.id));
  const others = PROVIDERS.filter((p) => !p.recommended && !isRetired(p));

  return (
    <ClaudeDoor link={premiere?.session ?? null}>
    <div ref={top} className={step === PROOF && !making ? "wide-page" : ""}>
      {/* 從 Premiere 來的：上面那一條已經寫了是哪一支 */}
      {!premiere && (
        <PageHeader icon={<IconMic size={24} />} title="影音轉字幕" desc="放影片、看一遍、下載。" />
      )}
      {!premiere && <Stepper steps={steps} step={step} reachable={running || translating ? 0 : reachable} doneUpTo={result ? 1 : 0} onGo={go} />}
      <WorkAlert />
      <AskClaudeNote />
      {running && trouble && (
        <Alert kind="warn">{trouble === "offline" ? "現在連不上 AI 服務，請看一下網路。" : "AI 服務現在很忙。"}會自己一直再試（最多約 15 分鐘），不用重按，也不會重複收錢。</Alert>
      )}

      {step === 1 && (
        <section className="card wizard-card" aria-label="準備">
          {!running &&
            halfway
              .filter((p) => !p.premiere && (!file || sameFile(file, p)))
              .map((p) => {
                const jobs = Object.values(p.jobs);
                const ready = p.parked && jobs.length > 0 && jobs.every((j) => j.text !== undefined);
                return (
                  <div className="resume-card" role="status" key={p.key}>
                    <p>
                      <strong>{ready ? "AI 已經寫好了，要拿回來嗎？" : "上次做到一半，要接著做嗎？"}</strong>
                      <br />
                      {p.fileName}・{p.parked ? "已經送去給 AI 寫了，接著做不用再付錢" : jobs.length ? "已經轉錄好、AI 寫了一部分，接著做只付剩下的" : "已經轉錄好，接著做不用再付轉錄的錢"}
                    </p>
                    <div className="actions">
                      {file ? (
                        <button className="btn primary" onClick={() => resumePending(p, file)}>
                          接著做
                        </button>
                      ) : (
                        <label className="btn primary">
                          選同一支影片，接著做
                          <input
                            type="file"
                            hidden
                            aria-label="選同一支影片，接著做"
                            accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (f) resumePending(p, f);
                            }}
                          />
                        </label>
                      )}
                      <button className="btn" onClick={() => void dropPending(p)}>
                        不用了
                      </button>
                    </div>
                  </div>
                );
              })}
          {made && file && !running && (
            <div className="resume-card" role="status">
              <p>
                <strong>這支影片做過了，要接著那一份嗎？</strong>
                <br />
                {made.title}・{made.lines} 句・{formatTime(made.updatedAt)} 改的
              </p>
              <div className="actions">
                <button
                  className="btn primary big"
                  onClick={async () => {
                    if (!(await openEntry(made).catch((x: Error) => window.alert(x.message)))) return;
                    const w = loadWork();
                    if (w) restore(w, file);
                  }}
                >
                  <IconPlay size={20} />
                  接著那一份，不用再付錢
                </button>
              </div>
            </div>
          )}
          {resume && !(made && file) && !running && (
            <div className="resume-card" role="status">
              <p>
                <strong>要接著上次的工作嗎？</strong>
                <br />
                {resume.fileName}・{resume.cues.length} 句・{savedTime(resume)} 自動存的{resume.downloaded ? "" : "（還沒下載）"}
              </p>
              <div className="actions">
                {file && sameFile(file, resume) ? (
                  <button className="btn primary big" onClick={() => restore(resume, file)}>
                    <IconPlay size={20} />
                    接著上次的字幕
                  </button>
                ) : (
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
                )}
                <button className="btn" onClick={() => downloadText(savedSrt(resume), `${workName(resume)}.srt`)}>
                  下載那份字幕
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (!window.confirm("確定不要上次的字幕了嗎？刪掉就找不回來。")) return;
                    // 存檔只有一格：後來又做了別支的話，現在放的是那支，不能清
                    if (loadWork()?.id === resume.id) clearWork();
                    setResume(null);
                  }}
                >
                  不用了
                </button>
              </div>
            </div>
          )}
          <div className="prep">
              <FileDrop
                accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
                label="選擇剪好的影片或音檔"
                hint="拖進來或點一下"
                file={file}
                compact={!!file}
                onFile={(f) => {
                  if (running || paying !== null) return;
                  autoKind.current = !!f;
                  // 這支影片剛才（或上次）做過：還沒存的先存，問要不要接著，不要悄悄重做一次
                  saveNow.current?.();
                  const w = loadWork();
                  setResume(f && w && sameFile(f, w) ? w : resume);
                  setMade(null);
                  if (f && !(w && sameFile(f, w))) void madeBefore(f).then(setMade);
                  // 換成下一集：上一集送出去用的來賓名字、主題、腳本不能又當成這一集的。改過的是替下一集打的，留著
                  const last = usedFor.current;
                  if (f && last && !(f.name === last.file.name && f.size === last.file.size)) {
                    if (names === last.names) setNames("");
                    if (topic === last.topic) setTopic("");
                    if (script === last.script) setScript(null);
                  }
                  setFile(f);
                  // 換了影片：後面的步驟要重新做
                  reachableRef.current = 1;
                  setResult(null);
                  setEdits(null);
                  setEpisode(null);
                  setRunMeta(null);
                  // 「只跑這幾段」是上一支影片的時間
                  setRangesText("");
                }}
              />
            {file && ((askStyle && kind === "short") || unknownShort) && (
              <div className="names-field">
                <span className="names-label">
                  <IconPortrait size={20} />
                  <span>這支短片是？</span>
                </span>
                <div className={`output-cards ${unknownShort ? "" : "two"}`} role="radiogroup" aria-label="這支短片是哪一種">
                  {SHORT_CARDS.filter((c) => c.id !== "long" || unknownShort).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={c.id === "long" ? kind === "long" : presetId === c.id}
                      className={`output-card ${(c.id === "long" ? kind === "long" : presetId === c.id) ? "selected" : ""}`}
                      disabled={running}
                      onClick={() => {
                        pickPreset(c.id === "long" ? lastPresetOf("long") : c.id);
                        // 「不是短片」只說明這一支，下次真的放短片還是要問
                        if (c.id !== "long") store(SHORT_PICKED_KEY, "on");
                      }}
                    >
                      {c.icon}
                      <strong>{c.label}</strong>
                      <small>{c.tip}</small>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {file && askLong && kind === "long" && !unknownShort && (
              <div className="names-field">
                <span className="names-label">
                  <IconFilm size={20} />
                  <span>這支長片是？</span>
                </span>
                <div className="output-cards two" role="radiogroup" aria-label="這支長片是哪一種">
                  {LONG_CARDS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={presetId === c.id}
                      className={`output-card ${presetId === c.id ? "selected" : ""}`}
                      disabled={running}
                      onClick={() => {
                        store(pickedKey("long"), "1");
                        pickPreset(c.id);
                      }}
                    >
                      {c.icon}
                      <strong>{c.label}</strong>
                      <small>{c.tip}</small>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="names-field">
              <span className="names-label">
                <IconGlobe size={20} />
                <span>字幕要什麼語言？</span>
              </span>
              <OutputPick value={out} last={() => lastTranslation(presetId)} onChange={setOut} disabled={running} />
              {(mode === "rule" || (effectiveMode === "rule" && canTranscribe)) && out.kind !== "source" && <p className="fallback-note">「依停頓斷句」不經過 AI，只能出原文。要中文或翻譯，請到「改設定」選別的做法。</p>}
              {effectiveMode === "opus" && !composing && out.kind === "zh" && <p className="fallback-note">Claude 分步寫的是原文，外語句的中文要到下載頁再翻一次。要一次寫成中文，請到「改設定」選「最準確」。</p>}
            </div>
              <div className="names-field">
                <label className="names-label">
                  <IconPerson size={20} />
                  <span>誰在片裡？</span>
                </label>
                <input value={names} onChange={(e) => setNames(e.target.value)} disabled={running} placeholder="來賓的名字，用逗號分開（最常被聽錯）" aria-label="這一集的人名" />
                {episodeNames(names).length > 2 && (
                  <p className="name-chips" aria-label={`填了 ${episodeNames(names).length} 個名字`}>
                    {episodeNames(names).map((n) => (
                      <span key={n}>{n}</span>
                    ))}
                  </p>
                )}
                <ScriptPanel script={script} onScript={setScript} glossary={glossary} keys={keys} names={names} onNames={setNames} disabled={running} />
              </div>
            <button type="button" className="setup-line" aria-expanded={setupOpen} onClick={() => setSetupOpen(!setupOpen)} disabled={running}>
              <span>
                <IconStyle size={18} />
                {preset.label}
              </span>
              <span>
                <IconSparkle size={18} />
                {mode === "rule" ? "依停頓斷句" : shownPlan === "steps" ? "Claude 分步" : PLAN_LABEL[shownPlan]}
              </span>
              {mode === "opus" && shownPlan === "best" && (
                <span>
                  <IconClock size={18} />
                  {WAITS.find((w) => w.value === wait)!.done}
                </span>
              )}
              {/* 還沒填 key 的時候照填好之後的算，不要先寫便宜的再漲價 */}
              {cost && <strong>{!canTranscribe && !keys.openai && mode === "opus" && (shownPlan === "best" || shownPlan === "saver") ? planPrice(shownPlan).trim() : aboutUsd(cost.total).trim()}</strong>}
              <span className="setup-more">
                <IconGear size={18} />
                {setupOpen ? "收起" : "改設定"}
              </span>
            </button>
            {!setupOpen && (ranges || parsedRanges.errors.length > 0 || budgetText.trim()) && (
              <div className="setup-notes">
                {parsedRanges.errors.length > 0 ? <Alert kind="error">「只跑這幾段」：{parsedRanges.errors.join(" ")}</Alert> : ranges && <Alert kind="warn">只跑 {ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}，不是整集。</Alert>}
                {budgetText.trim() !== "" && (budget == null ? <Alert kind="error">費用上限「{budgetText}」看不懂，這次沒有上限。請填數字，例如 2。</Alert> : <Alert kind="info">最多花 US${budget}。</Alert>)}
              </div>
            )}
            {setupOpen && (
              <div className="prep-setup">
          <div className="option-rows prep-rows">
            <div className="option-row">
              <span className="option-label">片種</span>
              <div className="preset-pick">
                <Segmented label="片種" value={kind} onChange={(k) => pickPreset(lastPresetOf(k))} disabled={running} options={KINDS} />
              </div>
            </div>
            <div className="option-row">
              <span className="option-label">風格</span>
              <div className="preset-pick">
                <Segmented label="風格" value={presetId} onChange={(id) => (store(pickedKey(getPreset(id).kind), "1"), pickPreset(id))} disabled={running} options={pickable.map((p) => ({ value: p.id, label: p.label }))} />
                <small className="hint">{preset.desc}</small>
              </div>
            </div>
            <div className="option-row">
              <span className="option-label">做法</span>
              <div>
                <div className="mode-cards" role="radiogroup" aria-label="斷句方式">
                  {shownCards.map((o) => {
                    const on = mode === o.m && (!o.plan || shownPlan === o.plan);
                    const lack = o.plan && !on && !keys[planKey(o.plan)] ? KEY_NAME[planKey(o.plan)] : null;
                    return (
                      <button key={o.plan ?? o.m} type="button" role="radio" aria-checked={on} className={`mode-card ${on ? "selected" : ""}`} onClick={() => pickMode(o.m, o.plan)} disabled={running}>
                        {o.icon}
                        <span>
                          <span className="mode-label">
                            {o.label}
                            {o.best && <span className="pill accent">推薦</span>}
                          </span>
                          <small>
                            {o.tip}
                            {lack && `・要 ${lack} key`}
                          </small>
                          <small className="price">{o.price}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {composing && plan === "saver" && (
                  <label className="switch-row flex-row">
                    <input type="checkbox" role="switch" checked={flex} onChange={(e) => setFlex(e.target.checked)} disabled={running} aria-label="不趕時間，AI 寫字幕半價" />
                    <span>
                      不趕時間，寫字幕那段半價
                      <small>同一個模型、一樣準，但要等比較久（每 4 分鐘影片可能等 1–15 分鐘）。要 Gemini 付費額度；太擠會自動改回原價。</small>
                    </span>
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
          </div>

          <Advanced title="進階設定" summary={advSummary}>
            <h3 className="adv-title">專有名詞表（{countTerms(glossary)} 個）</h3>
            <div className="glossary-panel">
              <p className="hint">一行一個詞。轉錄服務會優先辨認這些詞，AI 寫字幕時也會照這些寫法。完整寫法是「聽錯1／聽錯2=正確寫法 | 馬來文」，聽錯和馬來文都可以不寫。存在這台電腦的瀏覽器裡，每個風格各一份。</p>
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
            <h3 className="adv-title">
              字幕規則（每句最多 {preset.maxChars} 字、{preset.maxDuration} 秒）
            </h3>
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
                <span>自動對齊鏡頭：進到校對時，把字幕的開始和結束貼到附近的鏡頭切換（預設開，影片不會上傳）</span>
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
              <Field label="給 AI 的字幕風格說明" hint="一行一條。AI 寫字幕時會照這些規則；斷句的長短用上面的設定。">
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
            <h3 className="adv-title">轉錄和 AI</h3>
            <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
              {[...recommended, ...(showMore ? others : others.filter((p) => p.id === providerId))].map((p) => (
                <ProviderCard key={p.id} p={p} selected={p.id === providerId} hasKey={hasKeyFor(p)} onPick={() => pickProvider(p.id)} disabled={running} price={sttPriceText(p.id, p.id === providerId ? chosenModel : p.models[0].id, runMinutes)} />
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
              {compare && !composing && (
                <div className="option-row">
                  <span className="option-label">參考</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={dual} onChange={(e) => setDual(e.target.checked)} disabled={running} aria-label="再請一家轉錄當參考" />
                    <span>
                      再請一家轉錄，給 {composing ? "AI" : "Claude"} 比對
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
              {compare && (
                <div className="option-row">
                  <span className="option-label">第三家</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={third} onChange={(e) => setThird(e.target.checked)} disabled={running} aria-label="再請 GPT Transcribe 聽一次" />
                    <span>
                      再請 GPT Transcribe 聽一次，多一家交叉比對
                      <small>{runMinutes == null ? `每小時 ${formatUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, 60)!)}` : `預估${aboutUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, runMinutes)!)}`}</small>
                    </span>
                  </label>
                </div>
              )}
              {effectiveMode === "opus" && !composing && (
                <div className="option-row">
                  <span className="option-label">重聽</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={listen} onChange={(e) => setListen(e.target.checked)} disabled={running} aria-label="有疑問的句子重聽一次" />
                    <span>
                      有疑問的句子，請 {listenName(listenerFor(keys) ?? "openai")} 對照各家寫法再聽一次
                      <small>
                        最花錢，想省錢可以關・
                        {runMinutes == null ? `每小時影片${aboutUsd(listenCost(60, LISTEN_MODELS[listenerFor(keys) ?? "openai"]) ?? 0)}` : `預估${aboutUsd(listenCost(runMinutes, LISTEN_MODELS[listenerFor(keys) ?? "openai"]) ?? 0)}`}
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
                    <strong>第三家</strong>：GPT Transcribe（也獨立聽一次，交叉比對）
                  </li>
                )}
                {listenBy && (
                  <li>
                    <strong>重聽</strong>：{listenName(listenBy)}（只聽有疑問的句子，看過各家寫法再聽一次）
                  </li>
                )}
                <li>
                  <strong>定案</strong>：
                  {composing && composeWith
                    ? `${composeWith.label}（聽著聲音、看${compare ? "各家" : "主稿"}的寫法，${writingFor(preset, out) !== "general" ? "直接寫出全中文版" : "照講的語言直接寫出字幕"}；沒把握的才請你聽）`
                    : "Claude Opus（只看有疑問的句子，決定每句怎麼寫並直接套用；沒把握的才請你聽）"}
                </li>
              </ul>
            )}
            <p className="provider-note">{provider.note}</p>
            <div className="row">
              <Field label="轉錄模型">
                <select value={chosenModel} onChange={(e) => setModel(e.target.value)} disabled={running}>
                  {chosenProvider.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}・{sttPriceText(chosenProvider.id, m.id, minutes)}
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
                  `只送 ${ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}，共 ${formatClock(rangesSeconds(ranges))}；字幕的時間照整集算。${
                    effectiveMode === "opus" ? `這是測試模式：按開始會一次跑完轉錄和${composing ? "寫字幕" : "第三家、Claude 判斷"}，跑完可以下載測試結果檔交給 Claude 看。` : ""
                  }`
                ) : (
                  "一行一組「開始–結束」，格式 m:ss 或 h:mm:ss，例如 9:00–11:00。不填就是整集。"
                )
              }
            >
              <textarea rows={2} value={rangesText} onChange={(e) => setRangesText(e.target.value)} disabled={running} placeholder={"9:00–11:00\n23:20–26:20"} aria-label="只跑這幾段的時間範圍" />
            </Field>
            {mode === "opus" && (
              <Field label={composing ? "給 AI 的額外指令" : "給 Claude 的額外指令"} hint={`例如：人名「Amira」不要改。會接在節目背景後面，${composing ? "AI 寫字幕" : "Claude 判斷每句"}時參考。`}>
                <input value={extraPrompt} onChange={(e) => setExtraPrompt(e.target.value)} disabled={running} />
              </Field>
            )}
            {effectiveMode === "opus" && (
              <Field
                label="這次最多花多少美元（可以不填）"
                hint={
                  budgetText.trim() && budget == null ? (
                    <span className="error-text">請填大於 0 的數字，例如 2。</span>
                  ) : budget != null ? (
                    `下一步估計會超過 US$${budget} 就停下來，已經做完的部分照樣可以校對和下載。`
                  ) : (
                    "不填就不限制。"
                  )
                }
              >
                <input value={budgetText} onChange={(e) => setBudgetText(e.target.value)} disabled={running} inputMode="decimal" placeholder="例如 2" aria-label="費用上限（美元）" />
              </Field>
            )}
          </Advanced>
          <CostLine minutes={runMinutes} cost={cost} providers={[...new Set<ProviderId>([provider.id, ...(useDual ? [secondProvider.id] : []), ...(useThird ? (["openai"] as ProviderId[]) : [])])]} />
              </div>
            )}
          </div>

          <NeedKeys
            ids={[...new Set([
              ...(provider.needsEndpoint ? [provider.keyId, "azureEndpoint" as const] : [provider.keyId]),
              ...(lackAi ? [planKey(wantPlan)] : []),
            ])]}
          >
            {!Object.values(keys).some(Boolean) && "沒有 key？在 Premiere 的 Sweetice 面板「剪輯 › 上字幕」做，用 Google 登入一次就好。"}
          </NeedKeys>
          {fallbackNotes.map((n) => (
            <p key={n} className="fallback-note">
              {n}
            </p>
          ))}
          {running && <RunSteps canLeave={canLeave} stage={runStage} progress={progress} label={stage ?? ""} third={useThird || !!listenBy} write={effectiveMode === "opus" ? (composing ? "AI 寫字幕" : "Claude 判斷") : null} />}
          {leaveNote}
          {error && <Alert kind="error">{error}</Alert>}
          {paidNote && !running && <Alert kind="info">已經轉錄好的部分有留著。不改設定再按一次「開始做字幕」會接著做，那部分不用再付錢。</Alert>}
          {canRewrite && !running && (
            <div className="rewrite-card">
              <span>
                <strong>{outStale ? `輸出語言改成「${outputName(out)}」了？` : newNames.length ? `補了人名「${newNames.join("、")}」？` : "只想改人名或字幕寫法？"}</strong>
                <small>
                  {recut ? "用已經轉錄好的結果重寫；做法或斷句和上次不同，第三家（GPT Transcribe）可能要再聽一次" : "用已經轉錄好的結果重寫就好，不再付轉錄費"}
                  {rewriteUsd != null && runMinutes ? `，${recut ? "最多" : ""}${aboutUsd(rewriteUsd + (againUsd ?? 0)).trim()}` : ""}。
                </small>
              </span>
              <button className={newNames.length || outStale ? "btn primary" : "btn"} onClick={rerunClaude}>
                只重寫字幕
              </button>
            </div>
          )}
          <div className="wizard-nav">
            {result && !running ? (
              <button className="btn" onClick={() => go(PROOF)}>
                <IconEye size={18} />
                回去看字幕
              </button>
            ) : (
              <span />
            )}
            {running ? (
              <button className="btn" onClick={() => abort.current?.abort()}>
                停止
              </button>
            ) : (
              <button className={canRewrite && (newNames.length || outStale) ? "btn" : "btn primary big"} disabled={!ready} onClick={run}>
                {result ? <IconReplay size={20} /> : <IconPlay size={20} />}
                {ranges && effectiveMode === "opus" ? "開始測試這幾段" : result ? "重新做一次" : "開始做字幕"}
              </button>
            )}
          </div>
        </section>
      )}

      {step === PROOF && result && file && (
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
                    (document.activeElement as HTMLElement | null)?.blur?.(); // 改到一半的字先存；空白鍵也不會又按到這顆
                    setView(v);
                  }}
                />
              )}
              <span className="result-note">{cues.length} 句</span>
              {/* 放回去的按鈕永遠在這個位置。「看完了」那一頁右邊就是大按鈕，只有那時候收起來 */}
              {!(view === "watch" && watchDone) && (
                <button
                  type="button"
                  className={view === "list" ? "btn primary" : "btn watch-quiet"}
                  // 正在改字就直接按：先不要讓輸入框失去焦點，字存好再送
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
          {!premiere && <div className="wizard-head">
            <h2 className="wizard-title">{view === "watch" ? "看一遍" : "整份清單"}</h2>
            <span className="result-note">
              {view === "watch"
                ? `${cues.length} 句`
                : newFlow && judged
                ? `AI 已經處理好 ${cues.length} 句，${pending ? `剩 ${pending} 句沒把握，請你聽一下` : "沒有要你確認的句子"}`
                : `${cues.length} 句${pending ? `，${pending} 句要你確認` : ""}`}
              {" · "}
              {preset.label}
              {testRanges ? ` · 只跑了 ${testRanges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}` : ""}
              {edits && view === "list" ? " · 有修改" : ""}
            </span>
            {!twoRows && <button
              type="button"
              className="btn small view-switch"
              onClick={(e) => {
                // 改到一半的字會先存（輸入框失去焦點）；焦點也不要留在這顆鈕，不然空白鍵又切回去
                e.currentTarget.blur();
                setView(view === "watch" ? "list" : "watch");
              }}
            >
              {view === "watch" ? <IconList size={16} /> : <IconEye size={16} />}
              {view === "watch" ? "整份清單" : "看一遍"}
            </button>}
          </div>}
          {testRanges && (
            <div className="test-result" role="status">
              <p>
                <strong>測試模式</strong>：只跑了 {testRanges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}。下載測試結果檔交給 Claude 看，裡面有各家聽到的、哪裡不一樣、最後每句怎麼寫、為什麼，和實際花費（不含任何 API key）。
              </p>
              <button className="btn primary" onClick={downloadRunResult}>
                下載測試結果檔
              </button>
            </div>
          )}
          {unwritten.length > 0 && !running && (
            <Alert kind="warn">
              有 {unwritten.length} 句還沒寫成，現在先放轉錄的原文{unwrittenWhy ? `（${unwrittenWhy}）` : ""}。可以只補這幾句{fillUsd != null ? `，${aboutUsd(fillUsd)}` : ""}，其他句和你改過的都不動。
              <button className="btn small" style={{ marginLeft: 8 }} onClick={fillMissing}>
                補寫這 {unwritten.length} 句
              </button>
            </Alert>
          )}
          {runWarnings.filter((w) => !(unwritten.length && LOST_WARNING.test(w))).map((w) => (
            <Alert key={w} kind="warn">
              {w}
            </Alert>
          ))}
          {runStale && (
            <Alert kind="info">
              你改了斷句設定，要重新交給 {aiName} 才會照新的設定斷句（用已經轉錄好的結果，不用重新轉錄）。
              <button className="btn small" style={{ marginLeft: 8 }} disabled={running || effectiveMode !== "opus"} onClick={rerunClaude}>
                重新交給 {aiName}
              </button>
            </Alert>
          )}
          {mode === "opus" && !episode && !running && (
            <Alert kind="info">
              {oldSave.current && edits ? "這是舊版存的字幕，沒有各家版本和判斷理由的資料；想用新流程就重新交給 AI。" : "現在是依停頓斷句的結果。"}
              {effectiveMode !== "opus" && "填好 Claude 的 key 就可以交給 Claude 判斷。"}
              <button className="btn small" style={{ marginLeft: 8 }} disabled={effectiveMode !== "opus"} onClick={rerunClaude}>
                重新交給 {aiName}
              </button>
            </Alert>
          )}
          {/* 加了馬來文就不給：這一步會把整份（連馬來文）換掉 */}
          {canFix && (making || isDraft || freeSaid || composedBy?.model === PASTED) && (
            <FreeFix
              key={`free${fileKey(file)}`}
              id={`free:${fileKey(file)}`}
              file={file}
              cues={cues}
              second={second}
              onSecond={(r) => setSecond((now) => (now?.by ? now : r))}
              mac={premiere.session.from === "local" ? premiere.session : null}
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
              paidFirst={premiere.session.way === "paid"}
              onPaidFirst={(how) => premiere.note({ way: undefined, tried: how === "paid" })}
              tried={!!premiere.session.tried}
              on={fixing}
              onTurn={(on) => {
                setTurnedOn(on);
                premiere.note({ self: !on });
              }}
              // 請了之後：清單裡留在這裡等，邊播邊看的時候在右邊那一塊等
              extra={canAskSuspects && (view === "list" || !hasAsked(`suspect:${fileKey(file)}`)) ? suspectBox(false) : undefined}
              // 還沒看就先問「想更準？」，等於叫人懷疑：看了一陣子、或改看整份清單才給
              warn={freeWarn}
              offer={view === "list" || seen > 30}
              done={isDraft || (fixing && turnedOn) ? null : (freeSaid ?? "")}
            />
          )}
          {view === "list" && !making && namesPanel(false)}
          {running && !fulling && (
            <div className="rerun-progress">
              <Progress value={progress} label={stage ?? ""} />
              {leaveNote}
              <button className="btn small" onClick={() => abort.current?.abort()}>
                停止
              </button>
            </div>
          )}
          {error && <Alert kind="error">{error}</Alert>}
          {/* 正在自動改：寫好會整份換掉，等的時候改的字會白改，所以改好才給看 */}
          {!making && <>
          {view === "list" && <CheckPanel issues={issues} times={checkTimes} manual={!!preset.malay} onJump={(i) => setJump((j) => ({ i, n: (j?.n ?? 0) + 1 }))} />}
          <SubtitlePreview
            key={take}
            watch={view === "watch" ? { onFinished: setWatchDone, raw: !!premiere && !newFlow && premiere.session.from !== "timeline", issues, seen, onSeen: setSeen, intro: nameGroups.length || canUndoRename ? namesPanel(true) : null, names: nameGroups.length ? pendingNames : undefined, ok: okCues, onOk: (k) => setOkCues((s) => new Set(s).add(k)), askLang: out.kind !== "source", log: watched, onLog: setWatched, ...(canAskSuspects ? { suspects, ...(premiere && !hasAsked(`suspect:${file ? fileKey(file) : ""}`) ? {} : { helper: suspectBox(false) }), later: suspectBox(true) } : {}), next: { ...proofNext, onClick: nextFromProof, disabled: running || translating, ...(canMalay ? { also: { label: "加馬來文，再放回", onClick: malayNext } } : {}), noSkip: !!premiere } } : undefined}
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
            // 字卡只排一行：雙語字幕用平常的預覽，兩行都看得到
            overlay={preset.look && !twoRows ? { look: preset.look, cards: shortCards, roles: usesRoles, name: preset.label } : undefined}
            cutScan={cutScan}
            autoAlign={autoCutAlignOf(preset)}
            aligned={cutAligned !== null}
            onAligned={setCutAligned}
            changed={renamed}
            glossary={glossary}
            onAddGlossary={(g) => {
              // 校對時人手改的名詞：加進這個風格的名詞表，下一集轉錄和校對沿用
              const next = mergeEntries(glossary, [{ group: g.group, zh: g.right, ms: "", misheard: [g.wrong] }], "merge").glossary;
              setGlossaryState(next);
              saveGlossary(presetId, next);
            }}
          />
          {/* 雙語字幕是人斷好的：照停頓重新斷句，第二行會不見 */}
          {view === "list" && !twoRows && <Advanced title="斷句設定" summary={`每句最多 ${segOpt.maxChars} 字、${segOpt.maxDuration} 秒${overCount ? ` · ${overCount} 句超過字數` : ""}`}>
            {newFlow ? (
              <p className="hint">
                這份字幕已經寫好了。想讓每句短一點、長一點：先改字幕規則，再按「只重寫字幕」。
                <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={openRules} disabled={running}>
                  去改字幕規則
                </button>
              </p>
            ) : (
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
              {edits && !newFlow && (
                <button className="btn small" onClick={() => okToResegment()}>
                  恢復自動斷句
                </button>
              )}
            </div>
            )}
          </Advanced>}
          {canMalay && view === "list" && (
            <FreeMalay
              key={`malay${fileKey(file)}`}
              id={`malay:${fileKey(file)}`}
              cues={cues}
              presetId={presetId}
              glossary={glossary}
              people={episodePeople}
              said={malaySaid}
              start={malayGo}
              onTake={takeMalay}
              onRemove={() => takeMalay(withoutMalay(cues), null)}
              disabled={running}
            />
          )}
          {!premiere && <div className="wizard-nav">
            <button className="btn" onClick={() => go(1)} disabled={running}>
              <IconArrowLeft size={18} />
              回到準備
            </button>
            {view === "list" ? (
              <button
                className="btn primary"
                // 正在改字就直接按：先不要讓輸入框失去焦點，不然下面多出「這次改了 1 處」，按鈕被往下推，這一下就點空了
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  (document.activeElement as HTMLElement | null)?.blur?.();
                  nextFromProof();
                }}
                disabled={running}
              >
                {proofNext.label}
                <IconArrowRight size={18} />
              </button>
            ) : (
              <span />
            )}
          </div>}
          </>}
        </section>
      )}

      {step === cardsStep && result && file && (
        <section className="card wizard-card wide" aria-label="字卡">
          <div className="wizard-head">
            <h2 className="wizard-title">
              加字卡 <span className="pill beta big">Beta</span>
            </h2>
            <span className="result-note">
              {preset.label} · {extras.length} 張字卡
            </span>
          </div>
          <CardsStep file={file} preset={preset} cues={cues as ShortCue[]} onCues={(c) => onCues(c as ProofCue[])} extras={extras} onExtras={setExtras} apiKey={keys.anthropic} terms={rules.terms} />
          <div className="wizard-nav">
            <span />
            <button className="btn primary" onClick={() => go(downloadStep)}>
              回到下載
              <IconArrowRight size={18} />
            </button>
          </div>
        </section>
      )}

      {step === downloadStep && result && (
        <section className="card wizard-card" aria-label="下載">
          {!premiere && <h2 className="wizard-title">下載</h2>}
          {premiere && <PremiereBack premiere={premiere} onSend={() => void backToPremiere()} onDownload={downloadOwn} disabled={translating || needMalay} onBack={() => go(PROOF)} unseen={premiere.session.from !== "timeline" && !twoRows && !sawAll ? (seen > 1 ? "part" : "none") : undefined} onWatch={() => { setBackView("watch"); go(PROOF); }} changed={sentSrt !== null && sentSrt !== hashString(mainSrt(exportLines))} waiting={paying !== null || fulling ? "付費的還在聽、還在寫" : claudeOn ? `Claude 還在做「${claudeOn}」` : ""} />}
          {afterwards(<>
          <p className="result-note">
            {cues.length} 句 · {preset.label}
            {cutAligned ? ` · 已把 ${cutAligned} 句貼齊鏡頭切換${redo ? "。剛才下載的那份還沒貼齊，請再下載一次" : ""}` : cutAligned === null && autoCutAlignOf(preset) && (cutScan.status === "scanning" || cutScan.status === "probing") ? ` · 分析鏡頭 ${Math.floor(cutScan.progress * 100)}%，好了會自動貼齊` : ""}
          </p>
          {bilingualFlow ? (
            <>
              <MalayPanel
                key={to}
                to={to}
                lines={trLines}
                withZh={out.kind === "to" && out.withZh}
                onLines={(ls) => {
                  // 下載之後又改了馬來文：手上那份就是舊的
                  if (downloaded && ls.some((l, i) => l.ms?.text !== trLines[i]?.ms?.text)) setDownloaded(false);
                  setEpisode((ep) => (ep ? withLines(ep, to, ls) : ep));
                }}
                presetId={presetId}
                glossary={glossary}
                people={episodePeople}
                fromZh={zhMain}
                onBusy={(on) => {
                  writingMalay.current = on;
                  setTranslating(on);
                }}
                takeAuto={() => {
                  const on = autoMalay.current;
                  autoMalay.current = false;
                  return on;
                }}
                onLeft={setMalayLeft}
              />
              <div className="final" aria-label="下載的字幕">
                <button className={malayLeft ? "btn big" : "btn primary big"} onClick={() => downloadSrt("bilingual", colored ? CCY_COLOR : undefined)} disabled={malay.missing > 0 || translating}>
                  <IconDownload size={24} />
                  {out.kind === "to" && !out.withZh ? `下載${toName} SRT` : "下載雙語 SRT"}
                </button>
                <small>
                  {malay.missing > 0 ? `${toName}寫好就能下載。` : malay.stale > 0 ? `有 ${malay.stale} 句改過中文，${toName}還沒更新。` : out.kind === "to" && !out.withZh ? `只有${toName}一行。` : ccyStyle && to === "ms" ? "中文在上、馬來文在下，和 CCY 定稿的格式一樣。" : `${zhMain || ccyStyle || needZh ? "中文" : "原文"}在上、${toName}在下。`}
                </small>
              </div>
              {kind === "short" && zhMain && (
                <div className="final second">
                  <button className="btn" onClick={() => downloadSrt("zh")} disabled={translating}>
                    <IconDownload size={18} />
                    下載中文 SRT
                  </button>
                  <small>只有中文一行，給全華語版用。</small>
                </div>
              )}
              {gotFile && !downloaded && !translating && <Alert kind="warn">剛才下載的那份之後又改過，請再下載一次。</Alert>}
              <p className="hint">放進 Premiere：檔案 &gt; 讀入，選下載的 SRT，再拖到時間軸、套上字幕樣式。</p>
              <Advanced title="其他格式" summary="全中文、原話、不加顏色、純文字">
                <div className="srt-outputs">
                  <div className="srt-output">
                    <div>
                      <strong>全中文 SRT</strong>
                      <small>{zhIssues.missing ? `有 ${zhIssues.missing} 句講馬來文或英文，還沒有中文意思；現在下載，這幾句會寫「${MISSING}原文」。` : "只有中文一行。"}</small>
                    </div>
                    <div className="actions">
                      <button className="btn" onClick={() => downloadSrt("zh")} disabled={translating}>
                        下載全中文 SRT
                      </button>
                    </div>
                  </div>
                  <div className="srt-output">
                    <div>
                      <strong>原話 SRT</strong>
                      <small>{zhMain ? "照實際講的話；外語句留轉錄服務聽到的原文，沒有逐句校對過。" : "照實際講的話，華文、馬來文、英文混著照寫。"}</small>
                    </div>
                    <div className="actions">
                      <button className="btn" onClick={() => downloadSrt("source")} disabled={translating}>
                        下載原話 SRT
                      </button>
                    </div>
                  </div>
                  <div className="srt-output">
                    <div>
                      <strong>雙語 SRT（不加顏色）</strong>
                      <small>給 Premiere 以外的軟體用。</small>
                    </div>
                    <div className="actions">
                      <button className="btn" onClick={() => downloadSrt("bilingual")} disabled={malay.missing > 0 || translating}>
                        下載不加顏色的雙語 SRT
                      </button>
                    </div>
                  </div>
                  <div className="srt-output">
                    <div>
                      <strong>純文字</strong>
                      <small>全中文版，一句一行，沒有時間。</small>
                    </div>
                    <div className="actions">
                      <button className="btn" onClick={() => downloadText(exportLines.filter((l) => l.source.trim()).map((l) => lineText(l, "zh")[0]).join("\n"), `${name}.txt`)}>
                        下載純文字
                      </button>
                      <CopyButton text={srt} label="複製全中文 SRT" />
                    </div>
                  </div>
                </div>
                {runMeta && (
                  <p className="hint">
                    <button type="button" className="link-btn" onClick={downloadRunResult}>
                      {testRanges ? "下載測試結果檔" : "下載結果檔（給 Claude 看各家寫法和判斷理由）"}
                    </button>
                  </p>
                )}
                <textarea readOnly rows={8} className="preview" value={srt} aria-label="SRT 原始文字" />
              </Advanced>
            </>
          ) : (
            <>
          {newFlow && !twoRows && (
            <div className="final" aria-label="下載的字幕">
              <button className="btn primary big" onClick={() => downloadSrt(zhMain && out.kind === "zh" ? "zh" : "source")} disabled={translating}>
                <IconDownload size={24} />
                {zhMain && out.kind === "zh" ? "下載中文 SRT" : "下載原文 SRT"}
              </button>
              {out.kind === "zh" && !zhMain && (
                <p className="fallback-note">
                  這份還是原文，沒有寫成中文。{outStale ? "回到準備按「只重寫字幕」就會寫成中文。" : <a href="#/translate" onClick={handToTranslate}>把外語句寫成中文 →</a>}
                </p>
              )}
              <small>{zhMain && out.kind === "zh" ? "就是你剛才看過的字幕。" : zhMain ? "這份原文是轉錄的，沒有逐句校對過。要校對過的原文，請回到準備按「只重寫字幕」。" : "照實際講的話，幾種語言混著也照寫。"}</small>
            </div>
          )}
          {twoRows && !premiere ? (
            // 從 Premiere 拿來加過馬來文，之後在網站接著改的
            <div className="final" aria-label="下載的字幕">
              <button className="btn primary big" onClick={downloadOwn}>
                <IconDownload size={24} />
                下載雙語 SRT
              </button>
              <small>上下兩行都在裡面。</small>
            </div>
          ) : twoRows ? (
            fold(
              <div className="srt-output">
                <div>
                  <strong>雙語 SRT</strong>
                  <small>上下兩行都在裡面。</small>
                </div>
                <div className="actions">
                  <button className="btn" onClick={downloadOwn}>
                    下載 SRT
                  </button>
                  <CopyButton text={ownSrt(srt)} label="複製 SRT" />
                </div>
              </div>,
            )
          ) : fold(<>
          <div className="srt-outputs" aria-label="三種字幕">
            {(zhMain ? (["zh", "source"] as const) : (["source", "zh"] as const)).map((m, i) => (
              <div className="srt-output" key={m}>
                <div>
                  <strong>{m === "zh" ? "全中文版" : "原話版"}</strong>
                  {i === 0 && "（預設）"}
                  <small>
                    {m === "source"
                      ? zhMain
                        ? "外語句留轉錄服務聽到的原文，沒有逐句校對過。"
                        : "照實際講的話，華文、馬來文、英文混著照寫。"
                      : zhIssues.missing
                        ? `有 ${zhIssues.missing} 句講馬來文或英文，還沒有中文意思；現在下載，這幾句會寫「${MISSING}原文」。`
                        : zhMain
                          ? "就是你剛才校對的字幕。"
                          : "講華文的照原文，講馬來文或英文的用中文意思。"}
                    {m === "zh" && zhIssues.stale ? ` 有 ${zhIssues.stale} 句改過原文，翻譯要更新。` : ""}
                  </small>
                </div>
                <div className="actions">
                  <button className={i === 0 ? "btn primary big" : "btn"} onClick={() => downloadSrt(m)} disabled={translating}>
                    {m === "zh" ? "下載全中文 SRT" : i === 0 ? "下載 SRT" : "下載原話 SRT"}
                  </button>
                  {i === 0 && (
                    <>
                      <button className="btn" onClick={() => downloadText(exportLines.filter((l) => l.source.trim()).map((l) => lineText(l, m)[0]).join("\n"), `${name}.txt`)}>
                        下載純文字
                      </button>
                      <CopyButton text={ownSrt(srt)} label="複製 SRT" />
                    </>
                  )}
                </div>
              </div>
            ))}
            <div className="srt-output">
              <div>
                <strong>雙語版</strong>
                <small>
                  {biIssues.missing ? `還沒翻譯（${biIssues.missing} 句缺中文或馬來文），先做翻譯才能下載完整的雙語字幕。` : "中文在上、馬來文在下。"}
                  {biIssues.stale ? ` 有 ${biIssues.stale} 句改過原文，翻譯要更新。` : ""}
                </small>
              </div>
              <div className="actions">
                <button className="btn" onClick={() => downloadSrt("bilingual")} disabled={biIssues.missing > 0}>
                  下載雙語 SRT
                </button>
              </div>
            </div>
            {(zhIssues.missing > 0 || biIssues.missing > 0) && (
              <p className="hint">
                {zhIssues.missing > 0 ? "全中文和雙語要先翻譯：" : "雙語要先翻譯："}
                <a className="btn small" href="#/translate" onClick={handToTranslate}>
                  {zhIssues.missing > 0 ? "做全中文／雙語 →" : "做雙語 →"}
                </a>
              </p>
            )}
            {newFlow && runMeta && (
              <p className="hint">
                <button type="button" className="link-btn" onClick={downloadRunResult}>
                  {testRanges ? "下載測試結果檔" : "下載結果檔（給 Claude 看各家寫法和判斷理由）"}
                </button>
              </p>
            )}
          </div>
              <CheckPanel
                issues={issues}
                times={checkTimes}
                manual={!!preset.malay}
                onJump={(i) => {
                  setJump((j) => ({ i, n: (j?.n ?? 0) + 1 }));
                  go(PROOF);
                }}
              />
          <div className="next-steps">
            <p className="next-title">{mixed ? "接下來：每句補另一種語言，合併成雙語" : "接下來"}</p>
            <div className="next-links">
              <a className="btn" href="#/translate" onClick={handToTranslate}>
                {mixed ? "補另一種語言，做成雙語 →" : "翻成雙語 →"}
              </a>
              <a className="btn" href="#/correct" onClick={handToTranslate}>
                用詞彙表修錯字 →
              </a>
            </div>
          </div>
          </>)}
              <Advanced title="SRT 原始文字">
                <textarea readOnly rows={8} className="preview" value={srt} />
              </Advanced>
            </>
          )}
          {file && kind === "long" && !testRanges && (cues[cues.length - 1]?.end ?? 0) >= HIGHLIGHTS_FROM && (
            <HighlightsPanel
              key={fileKey(file)}
              id={fileKey(file)}
              name={name}
              file={file}
              cues={clipCues}
              ccy={ccyStyle}
              keys={{ anthropic: keys.anthropic, openai: keys.openai, google: keys.google }}
              found={highlights}
              wait={bilingualFlow && (malay.missing > 0 || translating) ? `${toName}寫好就能下載字幕。` : null}
              note={
                bilingualFlow && malay.stale > 0
                  ? `有 ${malay.stale} 句改過中文，${toName}還沒跟著更新。要一樣的話，先在上面按更新再交。`
                  : !newFlow && ccyStyle && mode === "opus" && out.kind === "to"
                    ? "這份是從舊紀錄打開的，只存了中文，短片字幕也只會有中文。"
                    : null
              }
              video={{ name: file.name, seconds: minutes == null ? null : minutes * 60 }}
              srtOf={highlightSrt}
              onChange={setHighlights}
              save={(list) => saveHighlights(file, list)}
            />
          )}
          {preset.look && !twoRows && (
            <Advanced title="字卡（Beta）" summary={extras.length ? `已加 ${extras.length} 張` : "黃色大字、人名標籤，匯出給 Premiere"}>
            <div className="premiere-export">
              <div className="actions">
                <button className="btn" onClick={() => go(cardsStep)} disabled={translating}>
                  <IconSparkle size={18} />
                  {extras.length ? "改字卡" : "加字卡"}
                </button>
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
                一個 zip：每一層一份 SRT（01-、02- 開頭）、<code>cards.xml</code>（字卡已經照時間排好，畫面是 1080×1920）。
              </p>
              <ol>
                <li>先試 cards.xml：在 Premiere 選「檔案 &gt; 讀入」，會多一個序列，每張字卡是一段文字。陰影、描邊和底框帶不過去，要自己補。</li>
                <li>位置或字形不對，就用 SRT：每一層的 .srt 讀入後拖到時間軸，各層存一個字幕軌樣式，下一支片直接套。</li>
              </ol>
            </div>
            </Advanced>
          )}
          </>)}
          {!premiere && (
            <div className="wizard-nav">
              <button className="btn" onClick={() => go(PROOF)} disabled={translating}>
                <IconArrowLeft size={18} />
                回去看字幕
              </button>
              <span />
            </div>
          )}
        </section>
      )}
    </div>
    </ClaudeDoor>
  );
}
