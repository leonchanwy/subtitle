// 影音轉字幕那一頁用的小元件、選項和記在瀏覽器裡的設定名稱（從 Transcribe.tsx 搬出來的，這裡不放那一頁的狀態）
import { IconCheck, IconDownload, IconEar, IconEye, IconGlobe, IconSparkle, IconUpload, IconFilm, IconLandscape } from "../icons";
import { convertLinesToTraditional } from "../lib/exactsub";
import { MIXED } from "../lib/lang";
import { type PendingRun, type RunSetup, type WaitChoice } from "../lib/pending";
import { PRICES_CHECKED, PRICE_NOTES, estimate, formatUsd } from "../lib/cost";
import { type SavedJob } from "../lib/pipeline/compose";
import type { LineRecord, RunResult } from "../lib/pipeline/types";
import { type PresetId, DEFAULT_PRESET, kindKey, type SegmentOptions, type VideoKind, getPreset, normalizePresetId } from "../lib/presets";
import type { TimeRange } from "../lib/ranges";
import { type ChunkResult, type ProviderDef, type ProviderId, type TranscribeOptions, TranscribeError, canTraditional, chunksFor, promptWithTerms, transcribeChunks } from "../lib/transcribe";
import { type EarReady, HEARS } from "../lib/localEar";
import { type FreeInput } from "../lib/pipeline/freeCompose";

export const PROVIDER_KEY = "atsub.transcribeProvider";
/** 第三家（GPT Transcribe 只聽分歧片段）開或關，記在瀏覽器 */
export const THIRD_KEY = "atsub.thirdListen";
export const LISTEN_KEY = "atsub.audioListen";
export const PLAN_KEY = "atsub.plan";
/** 平衡：不趕時間就讓 Gemini 走半價慢速通道 */
export const FLEX_KEY = "atsub.flex";
/** 最準確：可以等一下就讓 OpenAI 走背景折扣（同一個模型） */
export const WAIT_KEY = "atsub.wait";
/** 短片另外記：一分鐘只差一美分，不值得等十幾分鐘，預設現在就要 */
export const WAIT_SHORT_KEY = "atsub.wait.short";
/** 選過短片是哪一種（節目剪出來的、原創的）：沒選過就在準備頁直接問，選過就記住 */
export const SHORT_PICKED_KEY = "atsub.shortPicked";
/** 準備頁的設定打開著沒有；校對用「看一遍」還是整份清單 */
export const SETUP_KEY = "atsub.setupOpen";
export const VIEW_KEY = "atsub.proofView";
export type ProofView = "watch" | "list";
/** 什麼時候要：越能等越便宜，都是同一個模型（價格和實測時間見 compose.ts 的 WINDOW_RATE） */
/** done：收起來的那一列寫的，說多久拿得到（「等一下」單獨出現會被當成網頁還在載入） */
export const WAITS: { value: WaitChoice; label: string; done: string; sub: string; hint: string }[] = [
  { value: "now", label: "現在就要", done: "幾分鐘好", sub: "原價", hint: "幾分鐘就好。" },
  { value: "2h", label: "等一下", done: "約 20 分鐘好", sub: "AI 打 7 折", hint: "一樣準。通常 15–25 分鐘，最久 2 小時；等的時候可以關掉分頁，回來選同一支影片接著拿。" },
  { value: "8h", label: "放過夜", done: "明天拿", sub: "AI 打 6 折", hint: "一樣準。最久 8 小時，下班前送出去，隔天回來選同一支影片接著拿。" },
];
/** 第一次做短片時問的：兩種的寫法差很多。最後一張只有看不出直橫式的檔案才出現（聲音檔、解不開畫面的影片） */
export const SHORT_CARDS: { id: PresetId; icon: React.ReactNode; label: string; tip: string }[] = [
  { id: "short-show", icon: <IconFilm size={24} />, label: "節目短片", tip: "從 CCY 長片剪出來的，寫法和長片一樣" },
  { id: "short-creative", icon: <IconSparkle size={24} />, label: "創作短片", tip: "原創 Reels、Shorts，照講的話寫，保留英文" },
  { id: "long", icon: <IconLandscape size={24} />, label: "不是短片", tip: "照一般長片做" },
];
/** 第一次做長片時問的：沒選過的人會默默用「一般長影片」，只聽中文、沒有節目的名詞，聽錯了要整集重做、再付一次錢 */
export const LONG_CARDS: { id: PresetId; icon: React.ReactNode; label: string; tip: string }[] = [
  { id: "ccy-long", icon: <IconGlobe size={24} />, label: "CCY 節目", tip: "華文、馬來文混著講，做成中文加馬來文" },
  { id: "long", icon: <IconLandscape size={24} />, label: "一般長片", tip: "講中文，照原話寫、有標點" },
];
/** 之前付過錢的：只有轉錄（重寫字幕），或連送出去的工作、當時的設定都有（停下來、關掉分頁再接著做） */
export type Prior = Pick<PendingRun, "key" | "got"> & Partial<PendingRun>;
export const onThisPage = () => /^#\/?(transcribe|exactsub|whisper)/.test(window.location.hash);
/** 做法的卡片上寫的 key 名稱 */
export const KEY_NAME = { openai: "OpenAI", google: "Gemini", anthropic: "Claude" } as const;
export const lastPresetOf = (k: VideoKind): PresetId => {
  const fallback = k === "short" ? "short-show" : DEFAULT_PRESET;
  const id = normalizePresetId(stored<string>(kindKey(k), (v) => normalizePresetId(v) !== null, fallback)) ?? fallback;
  return getPreset(id).kind === k ? id : fallback;
};
/** 節目名：每個風格各記一個 */
export const showKey = (id: string) => `atsub.showName.${id}`;
/** 各家服務用中性的字母方塊代表（不使用各家商標） */
export const MARKS: Record<ProviderId, string> = { elevenlabs: "EL", gemini: "Ge", groq: "Gq", xai: "xA", azure: "Ms", openai: "OA" };

export type StepDef = { n: number; label: string; icon: React.ReactNode; beta?: boolean };
/**
 * 剪輯只出手三次：交出去（影片、人名，按開始）→ 看一遍（播到沒把握的句子自動停）→ 下載（進 Premiere）。
 * 短影片一樣三步；「字卡」（第 3 步，Beta）要用才從下載頁打開，打開時才出現在步驟列。
 */
export function stepsFor(kind: VideoKind, cards = false): StepDef[] {
  const head: StepDef[] = [
    { n: 1, label: "準備", icon: <IconUpload size={18} /> },
    { n: 2, label: "看一遍", icon: <IconEye size={18} /> },
  ];
  if (kind === "short") return [...head, ...(cards ? [{ n: 3, label: "字卡", icon: <IconSparkle size={18} />, beta: true }] : []), { n: 4, label: "下載", icon: <IconDownload size={18} /> }];
  return [...head, { n: 3, label: "下載", icon: <IconDownload size={18} /> }];
}
export const MAX_STEP = 4;
/** 看一遍（校對）是第 2 步 */
export const PROOF = 2;
/** 片種只分長片、短片；各節目的規則（例如 CCY）是片種底下的風格 */
export const KINDS: { value: VideoKind; label: string }[] = [
  { value: "long", label: "長片" },
  { value: "short", label: "短片" },
];
/** 風格的排法：一般的排前面 */
export const PICK_ORDER: PresetId[] = ["long", "ccy-long", "short-show", "short-creative"];
export const FPS_KEY = "atsub.premiereFps";
/** 自動貼齊鏡頭最多移動幾秒（和看一遍的預設一樣） */
export const AUTO_CUT_MOVE = 0.5;

export function Stepper({ steps, step, reachable, doneUpTo, onGo }: { steps: StepDef[]; step: number; reachable: number; doneUpTo: number; onGo: (n: number) => void }) {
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

export function stored<T extends string>(key: string, ok: (v: string) => boolean, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v && ok(v)) return v as T;
  } catch {
    /* ignore */
  }
  return fallback;
}
export function store(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* ignore */
  }
}

export function ProviderCard({ p, selected, hasKey, onPick, disabled, compact, price }: { p: ProviderDef; selected: boolean; hasKey: boolean; onPick: () => void; disabled?: boolean; compact?: boolean; price?: string }) {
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

/** 誰來聽、東西會不會送出去。預設是這台電腦；用自己的 key 是另外打開的 */
export function EarLine({ local, ear, to, running, onOwn, onLocal }: { local: boolean; ear: EarReady | null; /** 用自己的 key 時會送去哪幾家 */ to: string[]; running: boolean; onOwn: () => void; onLocal: () => void }) {
  return (
    <div className="ear-line">
      <IconEar size={20} />
      {local ? (
        <span>
          <strong>這台電腦自己聽，影片和聲音不會上傳</strong>
          <small>
            聽得懂{HEARS}。<b>馬來語還聽不懂</b>，那幾段會空白或寫錯，要自己補。人名和同音字也常會錯。
            {ear && !ear.have && `第一次要下載聽寫程式（${ear.mb} MB），之後不用。`}
          </small>
        </span>
      ) : (
        <span>
          <strong>用你自己的 AI key</strong>
          <small>聲音和字幕會送到 {to.join("、")}，費用算你自己的。</small>
        </span>
      )}
      <button type="button" className="link-btn" onClick={local ? onOwn : onLocal} disabled={running}>
        {local ? "想更準、要翻譯？用自己的 AI key" : "改用這台電腦聽，免費"}
      </button>
    </div>
  );
}

export function CostLine({ cost, providers, minutes }: { cost: ReturnType<typeof estimate> | null; providers: ProviderId[]; minutes: number | null }) {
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
export type SegMode = "rule" | "opus";
/** 新流程這次跑的結果（結果檔除了 episode 以外的部分），下載測試結果檔時和目前的 episode 一起組回去 */
export type RunMeta = Omit<RunResult, "episode">;
/** 結果檔 settings 裡給畫面用的幾個欄位 */
export const metaWarnings = (m: RunMeta | null): string[] => (Array.isArray(m?.settings.warnings) ? (m!.settings.warnings as string[]) : []);
/** 有幾句沒寫成的警告：校對頁另外有「補寫」的提示，不重複顯示 */
export const LOST_WARNING = /句沒有寫成|漏寫/;
export const metaStopped = (m: RunMeta | null): string | null => ((m?.settings.stopped as { message?: string } | undefined)?.message ?? null);
export const metaSegment = (m: RunMeta | null) => m?.settings.segment as SegmentOptions | undefined;

/** 從 Premiere 來的全付費：價錢怎麼算；made 是寫好的那一份 */
export type KeepDraft = { cost: (mins: number) => { total: number; parts: { usd: number | null }[] }; made?: LineRecord[] };
/** 已經寫好、付過錢的有幾批 */
export const writtenJobs = (jobs?: Record<string, SavedJob>): number => Object.values(jobs ?? {}).filter((j) => j.text !== undefined).length;

/** 網址裡的步驟：#/transcribe/4 */
export function stepFromHash(): number {
  const m = window.location.hash.match(/^#\/?(?:transcribe|exactsub|whisper)\/(\d)/);
  return m ? Math.min(MAX_STEP, Math.max(1, +m[1])) : 1;
}

/** 請 Claude 改的每一份是照什麼設定問的，用代碼找：等的時候加了名詞表、去別頁、重新整理，回來還收得下 */
export type FreeKept = { /** 是哪一次聽的 */ ear: string; set: Pick<FreeInput, "terms" | "names" | "brands" | "replacements" | "show" | "topic"> };
export const FREE_KEY = "atsub.freeAsked";
export const freeAsked = new Map<string, FreeKept>(
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem(FREE_KEY) ?? "[]") as [string, FreeKept][];
    } catch {
      return [];
    }
  })(),
);
export const earOf = (r: ChunkResult) => `${r.by?.provider ?? ""}|${r.more?.length ?? 0}|${r.words.length}|${r.text.length}`;
export function keepFreeAsked(code: string, v: FreeKept) {
  freeAsked.set(code, v);
  try {
    sessionStorage.setItem(FREE_KEY, JSON.stringify([...freeAsked].slice(-4)));
  } catch {
    // 存不下：這一頁沒關就還在
  }
}

/** 送給某一家轉錄服務的設定 */
export function buildSttOptions(
  p: ProviderDef,
  mdl: string,
  s: Pick<RunSetup, "terms" | "language" | "prompt" | "diarize">,
  apiKey: string,
  endpoint: string,
): TranscribeOptions {
  const { terms, language: lang, prompt: say, diarize: who } = s;
  return {
    apiKey,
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
export async function runTranscribeWith(
  p: ProviderDef,
  opts: TranscribeOptions,
  samples: Float32Array,
  ranges: TimeRange[] | null,
  toTraditional: boolean,
  language: string,
  signal: AbortSignal,
  onProgress: (f: number) => void,
): Promise<ChunkResult> {
  let r = await transcribeChunks(
    p,
    opts,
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

