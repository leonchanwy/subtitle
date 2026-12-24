import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "../components";
import ShortOverlay from "../ShortOverlay";
import type { PendingNames } from "./NamesPanel";
import WatchPanel, { type WatchNext } from "./WatchPanel";
import { IconPlay } from "../icons";
import type { Issue } from "../lib/checks";
import type { Suspect } from "../lib/pipeline/suspect";
import { lineAt, loadWatchSpeed, nextSpeed, saveWatchSpeed, stopCrossed, stopFrom, stopKey, stopsFor } from "../lib/watch";
import { IDLE, type WatchLog, addSeconds, noteLine, redoLines, undoLines, watchSays } from "../lib/watchLog";
import { saveWatched } from "../lib/work";
import { usePanelFrame } from "../lib/panelFrames";
import type { PremiereLink } from "../lib/premiereLink";
import type { Card } from "../lib/cards";
import type { ShortLook } from "../lib/shortStyle";
import { displayLength, mergeCues } from "../lib/presets";
import { splitPlace, splitSpoken } from "../lib/splitTime";
import type { Word } from "../lib/transcribe";
import type { ReviewedCue } from "../lib/review";
import type { Glossary } from "../lib/glossary";
import { downloadText } from "../lib/srt";
import {
  type GlossarySuggestion,
  type ProofCue,
  CONFIDENCE_LABEL,
  SPEEDS,
  confirmCue,
  correctionsCsv,
  isMedium,
  levelOf,
  loadCorrections,
  loadSpeed,
  logCorrection,
  lowerConfidence,
  markedIndexes,
  needsCheck,
  nextMarked,
  otherHearings,
  saveSpeed,
  stepCue,
  stepSpeed,
  suggestGlossary,
  toggleMark,
} from "../lib/proofread";
import { LANG_LABEL, LANG_NAME, nextLang } from "../lib/lang";
import { hasRows, isBlank, pullSub, pushSub, rowsText, splitFromSub } from "../lib/twoRows";
import { breakpoints, detectCuts, searchRanges, snapToCuts } from "../lib/shotcut";
import { etaText, readyFor, scannedSeconds, snapWithTable } from "../lib/cutscan";
import type { CutScanView } from "../lib/useCutScan";
import {
  ACTION_GROUPS,
  ACTION_LABELS,
  type Action,
  type Bindings,
  DEFAULT_BINDINGS,
  type StoredShortcuts,
  actionFor,
  formatBinding,
  loadShortcuts,
  parseKys,
  saveShortcuts,
} from "../lib/shortcuts";

export type LookId = "outline" | "box" | "yellow";
export type PreviewLook = { size: number; position: number; look: LookId; safeArea: boolean };

export const LOOKS: { value: LookId; label: string }[] = [
  { value: "outline", label: "白字黑邊" },
  { value: "box", label: "白字黑底" },
  { value: "yellow", label: "黃字黑邊" },
];

export function defaultLook(kind: "long" | "short"): PreviewLook {
  return kind === "short" ? { size: 5.5, position: 30, look: "outline", safeArea: true } : { size: 5.5, position: 10, look: "outline", safeArea: false };
}

const LOOK_KEY = "atsub.previewLook";
export function loadLook(kind: "long" | "short"): PreviewLook {
  try {
    const v = JSON.parse(localStorage.getItem(`${LOOK_KEY}.${kind}`) ?? "null");
    if (v && typeof v.size === "number" && typeof v.position === "number") return { ...defaultLook(kind), ...v };
  } catch {
    /* ignore */
  }
  return defaultLook(kind);
}
export function saveLook(kind: "long" | "short", l: PreviewLook) {
  try {
    localStorage.setItem(`${LOOK_KEY}.${kind}`, JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

const FPS = 30;
const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, "0")}:${r.toFixed(1).padStart(4, "0")}`;
};

const isVideoFile = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);

export function findCue(cues: { start: number; end: number }[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= t) lo = mid + 1;
    else if (cues[mid].start > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}

/** 在某個時間點把一句切成兩句：那時候講到哪個字就從哪裡分；沒有每個字的時間就照時間比例 */
export function splitCueAt(c: ReviewedCue, t: number, words: Word[] = []): [ReviewedCue, ReviewedCue] | null {
  if (t <= c.start + 0.05 || t >= c.end - 0.05) return null;
  const chars = [...c.text];
  const at = splitPlace(c, t, words) ?? Math.round(chars.length * ((t - c.start) / (c.end - c.start)));
  const r = splitSpoken(c, Math.min(chars.length - 1, Math.max(1, at)));
  if (!r) return null;
  const mid = Math.round(t * 1000) / 1000;
  return [
    { ...r[0], end: mid },
    { ...r[1], start: mid },
  ];
}

const CUT_KEY = "atsub.cutAlign";
type CutOpt = { window: number; maxMove: number };
function loadCutOpt(): CutOpt {
  try {
    const v = JSON.parse(localStorage.getItem(CUT_KEY) ?? "null") as Partial<CutOpt> | null;
    if (v && typeof v.window === "number" && typeof v.maxMove === "number") return { window: v.window, maxMove: v.maxMove };
  } catch {
    // 用預設值
  }
  return { window: 3, maxMove: 0.5 };
}

/** 播放；瀏覽器擋自動播放或不支援時不出錯 */
function playMedia(el: HTMLMediaElement) {
  try {
    const p = el.play() as Promise<void> | undefined;
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {
    // 播不了就算了
  }
}

const speedLabel = (v: number) => `${v}×`;
/** 看一遍時還能用的清單快捷鍵 */
const WATCH_ACTIONS: ReadonlySet<Action> = new Set<Action>(["undo", "redo", "speedUp", "speedDown"]);

/** 清單看哪些句子：要你確認的、信心中等的、全部 */
type View = "check" | "medium" | "all";
/** 正在改哪一行：sub 是雙語字幕的第二行 */
type Row = "text" | "sub";
/** 游標在第幾個字 */
const caretAt = (el: HTMLInputElement) => [...el.value.slice(0, el.selectionStart ?? 0)].length;

export default function SubtitlePreview({
  file,
  cues,
  onChange,
  look,
  onLook,
  kind,
  maxChars,
  fallbackAudio,
  minDuration = 0.3,
  jumpTo,
  overlay,
  cutScan,
  autoAlign = false,
  aligned = false,
  onAligned,
  changed,
  glossary,
  onAddGlossary,
  watch,
  frames,
  words,
}: {
  file: File;
  cues: ProofCue[];
  /** 轉錄給的每個字的時間：切開一句時切在真正開口的那一刻 */
  words?: Word[];
  onChange: (c: ProofCue[]) => void;
  look: PreviewLook;
  onLook: (l: PreviewLook) => void;
  kind: "long" | "short";
  maxChars: number;
  /** 影片播不了時，改播轉錄時解出的聲音 */
  fallbackAudio?: () => Blob | null;
  /** 對齊鏡頭時，每句最短幾秒 */
  minDuration?: number;
  /** 跳到第 i 句（n 每次不同，同一句也能再跳一次） */
  jumpTo?: { i: number; n: number };
  /** 短影片：照 preset 的畫面風格畫字卡（大小、位置、字形、底框），取代下面的簡單字幕樣式 */
  overlay?: { look: ShortLook; cards: Card[]; roles?: boolean; name?: string };
  /** 背景分析鏡頭的狀態（切點表） */
  cutScan?: CutScanView;
  /** 鏡頭分析好就自動把字幕貼齊鏡頭切換 */
  autoAlign?: boolean;
  /** 這份字幕已經自動對齊過了（不再做一次，人之後改的時間才不會又被移走） */
  aligned?: boolean;
  /** 自動對齊做完了，貼齊幾句 */
  onAligned?: (n: number) => void;
  /** 別的地方改了整份字幕時，改之前的樣子（放進復原清單） */
  changed?: { cues: ProofCue[] };
  /** 這個風格的專有名詞表：人手改了名詞時，提示加進名詞表 */
  glossary?: Glossary;
  /** 使用者按了「加進名詞表」 */
  onAddGlossary?: (s: GlossarySuggestion) => void;
  /** 「看一遍」：像看片一樣播，播到要看的句子自動停；沒給就是整份清單 */
  /** 從 Premiere 來的只有聲音：每一句跟面板要一格畫面 */
  frames?: PremiereLink | null;
  watch?: {
    /** 交片前檢查找到的（值得停的才停，見 lib/watch.ts） */
    issues: Issue[];
    /** 上次看到第幾秒 */
    seen: number;
    onSeen: (t: number) => void;
    /** 「看完了」那一頁出現、收起來 */
    onFinished?: (shown: boolean) => void;
    /** 電腦剛聽寫的，還沒有人、也沒有 AI 看過 */
    raw?: boolean;
    /** 開始看之前先確認的東西 */
    intro?: ReactNode;
    /** 開始看的時候順便做的（套用卡片上還沒按的名字） */
    names?: PendingNames;
    /** 說過沒問題的句子（lib/watch.ts 的 stopKey），存在存檔裡，下次不再停 */
    ok: ReadonlySet<string>;
    onOk: (key: string) => void;
    /** 分不出是哪種語言的句子要不要停下來問 */
    askLang: boolean;
    /** 請訂閱的 Claude 先看過，覺得怪的（lib/pipeline/suspect.ts） */
    suspects?: Suspect[];
    /** 開始看之前可以先做的（請 Claude 找可疑的句子） */
    helper?: ReactNode;
    later?: ReactNode;
    /** 花了多久、停下來有沒有改（lib/watchLog.ts）：自動記 */
    log: WatchLog;
    onLog: (change: (log: WatchLog) => WatchLog) => void;
    next: WatchNext;
  };
}) {
  const watching = !!watch;
  const [fallback, setFallback] = useState<Blob | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const source: Blob = fallback ?? file;
  // 在 effect 裡建立和釋放網址，React 開發模式重跑 effect 時也不會拿到已經釋放的網址
  const [url, setUrl] = useState("");
  useEffect(() => {
    let u = "";
    try {
      u = URL.createObjectURL(source);
    } catch {
      u = "";
    }
    setUrl(u);
    setLoaded(false);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [source]);
  const video = !fallback && isVideoFile(file);
  function onMediaError() {
    if (fallback) {
      setMediaError("這個檔案的聲音也播不了。字幕還是可以改，但沒辦法邊聽邊校對。");
      return;
    }
    const audio = fallbackAudio?.() ?? null;
    const what = video ? "這支影片的畫面" : "這個音檔";
    const why = video ? "常見原因是影片用了 HEVC（H.265）或 ProRes 編碼，例如 iPhone 或剪接軟體匯出的 .mov。" : "可能是格式瀏覽器不支援。";
    if (audio) {
      setFallback(audio);
      setMediaError(`瀏覽器播不了${what}。${why}我改播轉錄時解出的聲音，一樣可以邊聽邊校對。想看畫面，請先轉成 H.264 的 mp4。`);
    } else {
      setMediaError(`瀏覽器播不了${what}。${why}字幕還是可以改；想邊看邊校對，請先轉成 H.264 的 mp4。`);
    }
  }
  // 有些格式瀏覽器不會報錯，只是一直讀不出來：8 秒還沒讀到長度就當作播不了
  useEffect(() => {
    if (!url || loaded) return;
    const t = window.setTimeout(() => {
      const m = media.current;
      if (m && m.readyState === 0) onMediaError();
    }, 8000);
    return () => window.clearTimeout(t);
  }, [url, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(watch?.seen ?? 0);
  const [aspect, setAspect] = useState(kind === "short" ? 9 / 16 : 16 / 9);
  const [selected, setSelected] = useState(0);
  // 看一遍：自動停在哪一句、正在改哪一句、開始看了沒、看完了沒、哪些說過沒問題
  const watchingRef = useRef(watching);
  watchingRef.current = watching;
  const [playing, setPlaying] = useState(false);
  const [stopAt, setStopAt] = useState<number | null>(null);
  const frameLine = frames && !video ? Math.max(0, stopAt ?? lineAt(cues, time)) : -1;
  /** 開口之後一點點：切鏡剛好在開口那一格，早一格會是上一個鏡頭 */
  const frameTime = (i: number) => (cues[i] ? Math.min(cues[i].start + 0.3, (cues[i].start + cues[i].end) / 2) : null);
  const frame = usePanelFrame(frames ?? null, frameLine < 0 ? null : frameTime(frameLine), [frameTime(frameLine + 1), frameTime(frameLine + 2)].filter((t): t is number => t !== null));
  const [editing, setEditing] = useState<number | null>(null);
  const watchEdit = useRef<number | null>(null);
  // 上次已經看完的：一打開就是「看完了」那一頁，有下一步、也能回去看
  const sawAll = !!watch && !!cues.length && watch.seen >= cues[cues.length - 1].end - 0.5;
  const [begun, setBegun] = useState(sawAll);
  const [ended, setEnded] = useState(sawAll);
  const seenRef = useRef(watch?.seen ?? 0);
  const toldSeen = useRef(watch?.seen ?? 0);
  const stoppedAt = useRef(0);
  const stopStart = useRef(0);
  /** 看完之後補看沒確認的：按完一句就到下一句，不從那裡播到底 */
  const reviewing = useRef(false);
  const lastT = useRef(0);
  const watchTick = useRef<(el: HTMLMediaElement) => void>(() => {});
  const watchEnd = useRef<() => void>(() => {});
  /** 使用者點的分頁；還沒點過就自動：有要確認的先看要確認的，確認完了看全部 */
  const [pickedView, setView] = useState<View | null>(null);
  /** 只看使用者按 M 標記的句子 */
  const [onlyMarks, setOnlyMarks] = useState(false);
  const [speed, setSpeedState] = useState(() => (watching ? loadWatchSpeed() : loadSpeed()));
  const speedRef = useRef(speed);
  speedRef.current = speed;
  /** 改的像名詞時，提示加進名詞表 */
  const [glossHint, setGlossHint] = useState<GlossarySuggestion | null>(null);
  const [glossAdded, setGlossAdded] = useState<string | null>(null);
  /** 按 M 之後的一行說明 */
  const [markMsg, setMarkMsg] = useState<string | null>(null);
  /** 開始打字時這句的樣子：離開時比較有沒有改，記進修正紀錄 */
  const focusText = useRef<{ i: number; start: number; text: string; count: number; row: Row } | null>(null);
  const [corrCount, setCorrCount] = useState(0);
  const [panel, setPanel] = useState<"none" | "keys" | "look" | "cuts">("none");
  const [cutOpt, setCutOpt] = useState(() => loadCutOpt());
  const [cutRun, setCutRun] = useState<{ progress: number; abort: AbortController } | null>(null);
  const [cutMsg, setCutMsg] = useState<string | null>(null);
  /** 自動對齊鏡頭的結果（一行說明；applied 時可以復原） */
  const [auto, setAuto] = useState<{ phase: "waiting" | "applied" | "note"; text: string; before?: ProofCue[]; after?: ProofCue[]; n?: number } | null>(null);
  const autoDone = useRef(false);
  /** 人自己調過時間 */
  const timesTouched = useRef(false);
  const [stored, setStored] = useState<StoredShortcuts | null>(() => loadShortcuts());
  const [kysError, setKysError] = useState<string | null>(null);
  const bindings: Bindings = stored?.bindings ?? DEFAULT_BINDINGS;
  const caret = useRef<{ i: number; pos: number; row: Row } | null>(null);
  /** 正在打字的那一句；null = 瀏覽（用快捷鍵） */
  const [typing, setTyping] = useState<number | null>(null);
  /** 正在打的是雙語字幕的第二行 */
  const [typingSub, setTypingSub] = useState(false);
  /** 切開或合併之後，下一次畫面更新要把游標放到哪裡 */
  const pendingFocus = useRef<{ i: number; pos: number; row?: Row } | null>(null);
  const lastSnap = useRef(0);
  const history = useRef<{ undo: ProofCue[][]; redo: ProofCue[][] }>({ undo: [], redo: [] });
  const cuesRef = useRef(cues);
  cuesRef.current = cues;

  /** 改字幕：先把現在的狀態放進復原清單 */
  const commit = useCallback(
    (next: ProofCue[]) => {
      history.current.undo.push(cuesRef.current);
      if (history.current.undo.length > 200) history.current.undo.shift();
      history.current.redo = [];
      onChange(next);
    },
    [onChange],
  );

  // 別的地方改了整份字幕（名字一次改好）：也算一步，復原只退回那一步
  const seenChange = useRef(changed);
  useEffect(() => {
    // 剛打開這一頁時不算：那是之前改的，放進去的話一按復原會把後來改的全部退掉
    if (!changed || changed === seenChange.current) return;
    seenChange.current = changed;
    history.current.undo.push(changed.cues);
    history.current.redo = [];
  }, [changed]);

  // 播放時用 requestAnimationFrame 更新時間，字幕切換比較準
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setTime(el.currentTime);
      watchTick.current(el);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onPause = () => setPlaying(false);
    const onEnd = () => {
      setPlaying(false);
      watchEnd.current();
    };
    // 分頁在背景時 requestAnimationFrame 不會跑，靠 timeupdate 停在該停的地方
    const onSeek = () => {
      setTime(el.currentTime);
      watchTick.current(el);
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnd);
    el.addEventListener("seeked", onSeek);
    el.addEventListener("timeupdate", onSeek);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnd);
      el.removeEventListener("seeked", onSeek);
      el.removeEventListener("timeupdate", onSeek);
    };
  }, [url]);

  // 播放速度：換影片或換速度時套用，下次打開網站沿用上次的速度
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    el.defaultPlaybackRate = speed;
    el.playbackRate = speed;
  }, [speed, url]);
  function setSpeed(v: number) {
    setSpeedState(v);
    (watching ? saveWatchSpeed : saveSpeed)(v);
  }

  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    focusLine(f.i, f.pos, f.row);
  });

  const active = findCue(cues, time);
  /** 雙語字幕：每句兩格 */
  const twoRows = hasRows(cues);
  // 自動停住、正在改的時候，畫面上顯示那一句，不是下一句
  const shown = cues[editing ?? stopAt ?? active] ?? null;
  const flagged = cues.map((c, i) => (needsCheck(c) ? i : -1)).filter((i) => i >= 0);
  const marks = markedIndexes(cues);
  const medium = cues.flatMap((c, i) => (isMedium(c) ? [i] : []));
  // 沒有請 AI 判斷時（只有程式猜的語言沒把握）照舊看全部
  const view: View = pickedView ?? (flagged.some((i) => cues[i].review) ? "check" : "all");
  /** 一句一句處理的清單：「信心中等」分頁就是信心中等的句子，其他都是要確認的 */
  const queue = view === "medium" ? medium : flagged;

  // 選到的那一句捲到清單可見範圍（只捲清單，不捲整頁）
  useEffect(() => {
    const target = typing !== null ? typing : active >= 0 ? active : selected;
    if (!list.current) return;
    const row = list.current.querySelector<HTMLElement>(`[data-i="${target}"]`);
    if (!row) return;
    const box = list.current;
    if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop - box.clientHeight / 3;
    }
  }, [active, selected, typing]);

  const seekTo = (t: number) => {
    const el = media.current;
    const v = Math.max(0, t);
    if (el) el.currentTime = v;
    lastT.current = v;
    setTime(v);
  };
  function seek(i: number) {
    if (!cues[i]) return;
    setSelected(i);
    seekTo(cues[i].start + 0.01);
  }
  // 外面要求跳到某一句（例如在交片前檢查點一個問題）
  useEffect(() => {
    if (!jumpTo || !cues[jumpTo.i]) return;
    if (!needsCheck(cues[jumpTo.i])) setView("all");
    if (watching) {
      setBegun(true);
      setStopAt(null);
      setEnded(false);
    }
    seek(jumpTo.i);
  }, [jumpTo?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = () => (active >= 0 ? active : Math.min(selected, cues.length - 1));
  const target = () => (selected >= 0 && selected < cues.length ? selected : current());

  function edit(i: number, text: string, row: Row = "text") {
    // 打字時每停一下（超過 1 秒）存一次，復原可以一段一段回去
    const now = Date.now();
    if (now - lastSnap.current > 1000) snapshot();
    lastSnap.current = now;
    media.current?.pause();
    const next = cues.slice();
    next[i] = { ...next[i], [row]: text };
    onChange(next);
  }
  function updateCutOpt(p: Partial<CutOpt>) {
    const next = { ...cutOpt, ...p };
    setCutOpt(next);
    try {
      localStorage.setItem(CUT_KEY, JSON.stringify(next));
    } catch {
      // 存不了就算了
    }
  }
  /** 有切點表（整支或部分分析好了）就查表，瞬間完成 */
  const table = cutScan?.table ?? null;
  const scanStatus = cutScan?.status;
  const tableUsable = !!table && scanStatus !== "skipped" && scannedSeconds(table.scanned) > 0;
  const scanning = scanStatus === "probing" || scanStatus === "scanning" || scanStatus === "paused";
  const scanPct = Math.floor((cutScan?.progress ?? 0) * 100);
  function alignWithTable() {
    if (!table) return;
    const r = snapWithTable(cuesRef.current, table, { maxMove: cutOpt.maxMove, minDuration });
    timesTouched.current = true;
    onAligned?.(r.changed);
    if (r.changed) commit(r.cues);
    const undo = r.changed ? `按 ${keyOf("undo")} 可以復原。` : "";
    if (scanStatus === "done") {
      setCutMsg(
        table.cuts.length
          ? `整支影片有 ${table.cuts.length} 個鏡頭切換，把 ${r.changed} 句貼齊了。${undo}${r.changed ? "" : "其他切換離斷點太遠，沒有移。"}`
          : "整支影片沒有找到鏡頭切換。",
      );
    } else if (scanStatus === "failed") {
      setCutMsg(`用已經分析好的部分把 ${r.changed} 句貼齊了。${undo}`);
    } else {
      setCutMsg(
        `還在分析，已完成 ${scanPct}%，${etaText(cutScan?.etaSec ?? null)}。先把已分析範圍內的 ${r.changed} 句貼齊了，${r.outside ? `還有 ${r.outside} 個斷點等分析完再按一次。` : ""}${undo}`,
      );
    }
  }
  async function alignToCuts() {
    if (tableUsable && scanStatus !== "failed") return alignWithTable();
    if (tableUsable && readyFor(table, cuesRef.current, cutOpt.maxMove)) return alignWithTable();
    if (!url || cutRun) return;
    const duration = media.current?.duration || cues[cues.length - 1]?.end || 0;
    const ranges = searchRanges(breakpoints(cues), cutOpt.window, duration);
    const abort = new AbortController();
    setCutMsg(null);
    setCutRun({ progress: 0, abort });
    const t0 = performance.now();
    try {
      const cuts = await detectCuts(url, ranges, { signal: abort.signal, onProgress: (f) => setCutRun((r) => (r ? { ...r, progress: f } : r)) });
      const before = cuesRef.current;
      const { cues: snapped, moved } = snapToCuts(before, cuts, { maxMove: cutOpt.maxMove, minDuration });
      if (moved) commit(snapped);
      const sec = ((performance.now() - t0) / 1000).toFixed(0);
      setCutMsg(
        cuts.length
          ? `找到 ${cuts.length} 個鏡頭切換，移了 ${moved} 個斷點（花了 ${sec} 秒）。${moved ? `按 ${keyOf("undo")} 可以復原。` : "其他切換離斷點太遠，沒有移。"}`
          : `斷點附近沒有找到鏡頭切換（花了 ${sec} 秒）。`,
      );
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setCutMsg(`沒辦法分析畫面：${(e as Error)?.message ?? e}`);
    } finally {
      setCutRun(null);
    }
  }

  // 重新斷句之後是新的一份：可以再自動貼齊一次
  useEffect(() => {
    if (aligned) return;
    autoDone.current = false;
    timesTouched.current = false;
  }, [aligned]);
  // 自動對齊鏡頭：等切點表涵蓋字幕的範圍，再把斷點貼到附近的切鏡頭。只動時間，不動字，所以改到一半也可以套用；
  // 一份字幕只做一次。人已經自己調過時間（設起點、終點、對齊鏡頭）就不套用，免得又移走。
  useEffect(() => {
    if (!autoAlign || !cutScan || aligned || !cues.length || autoDone.current) return;
    if (timesTouched.current) {
      autoDone.current = true;
      onAligned?.(0); // 記在外面和存檔裡，去下載頁、重新打開也不再移
      setAuto({ phase: "note", text: "你已經自己調過時間，所以沒有自動貼齊鏡頭；要的話打開「對齊鏡頭」按一下。" });
      return;
    }
    if (scanStatus === "skipped" || (scanStatus === "failed" && !readyFor(table, cues, cutOpt.maxMove))) {
      autoDone.current = true;
      setAuto({ phase: "note", text: `${cutScan.note ?? "沒辦法分析這個檔案的畫面。"}所以沒有自動對齊鏡頭。` });
      return;
    }
    if (!readyFor(table, cues, cutOpt.maxMove)) {
      setAuto((a) => (a?.phase === "waiting" ? a : { phase: "waiting", text: "鏡頭分析好就會自動把字幕貼齊鏡頭切換。" }));
      return;
    }
    // 正在打字先不動，打完那句（cues 變了）再套用
    if (typing !== null) return;
    autoDone.current = true;
    const r = snapWithTable(cues, table!, { maxMove: cutOpt.maxMove, minDuration });
    onAligned?.(r.changed);
    if (!r.changed) {
      setAuto({ phase: "note", text: "鏡頭分析好了，字幕附近沒有需要貼齊的鏡頭切換。" });
      return;
    }
    // 自動停住的那句時間可能動了，照新的時間認
    if (stopAt !== null && r.cues[stopAt]) stopStart.current = r.cues[stopAt].start;
    commit(r.cues);
    setAuto({ phase: "applied", text: `已把 ${r.changed} 句貼齊鏡頭切換`, before: cues, after: r.cues, n: r.changed });
  }, [autoAlign, aligned, cues, scanStatus, table, typing]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 整份換掉時間（復原、重做）：自動停住的那句照新的時間認，不要跳掉 */
  function keepStop(next: ProofCue[]) {
    if (stopAt !== null && next.length === cuesRef.current.length && next[stopAt]) stopStart.current = next[stopAt].start;
  }
  /** 復原自動對齊：回到對齊前（只在之後還沒改過時可以按） */
  function undoAuto() {
    if (!auto?.before || cuesRef.current !== auto.after) return;
    const u = history.current.undo;
    if (u[u.length - 1] === auto.before) {
      u.pop();
      history.current.redo.push(cuesRef.current);
    }
    keepStop(auto.before);
    onChange(auto.before);
    onAligned?.(0);
    setAuto({ phase: "note", text: "已復原，字幕回到自動對齊前。" });
  }

  /** 正在等「播到某個時間就停」的監聽；換別的播放方式時先拿掉，免得把新的播放停掉 */
  const stopWatch = useRef<(() => void) | null>(null);
  /** 從 from 播到 to 停下（用目前選的速度） */
  function playRange(from: number, to: number) {
    const el = media.current;
    if (!el) return;
    stopWatch.current?.();
    seekTo(from);
    el.playbackRate = speedRef.current;
    playMedia(el);
    const onTime = () => {
      if (el.currentTime >= to || el.paused) {
        if (el.currentTime >= to) el.pause();
        stopWatch.current?.();
      }
    };
    el.addEventListener("timeupdate", onTime);
    // timeupdate 一秒才四次，常常多聽到下一句的開頭：每一格畫面都看一次。分頁在背景時畫面不更新，就靠上面那個
    let on = true;
    const frame = () => {
      if (!on) return;
      onTime();
      requestAnimationFrame(frame);
    };
    stopWatch.current = () => {
      on = false;
      el.removeEventListener("timeupdate", onTime);
      stopWatch.current = null;
    };
    requestAnimationFrame(frame);
  }
  /** 只播這一句，播完停下 */
  function playCue(i: number) {
    const c = cues[i];
    if (c) playRange(c.start + 0.01, c.end);
  }
  /** 播這句前後各多 2 秒，聽上下文 */
  function playAround(i: number) {
    const c = cues[i];
    if (c) playRange(Math.max(0, c.start - 2), c.end + 2);
  }
  /** A／S：跳到上一句或下一句，從那句開頭一直播下去 */
  function jumpPlay(dir: 1 | -1) {
    const to = stepCue(cues, time, dir);
    if (to < 0) return;
    stopWatch.current?.();
    seek(to);
    const el = media.current;
    if (el) {
      el.playbackRate = speedRef.current;
      playMedia(el);
    }
  }
  /** M：標記「之後回來看」，再按一次取消 */
  function markAt(i: number) {
    const c = cues[i];
    if (!c) return;
    const on = !c.marked;
    commit(toggleMark(cues, i, on));
    setMarkMsg(on ? `已標記第 ${i + 1} 句，之後回來看。` : `已取消第 ${i + 1} 句的標記。`);
  }
  function gotoMark(dir: 1 | -1) {
    // 不在任何一句上（例如還沒開始播）：從播放點往前或往後找
    const to =
      active >= 0
        ? nextMarked(cues, active, dir)
        : dir > 0
          ? cues.findIndex((c) => c.marked && c.start > time)
          : markedIndexes(cues).filter((i) => cues[i].end <= time).pop() ?? -1;
    if (to < 0) {
      setMarkMsg(marks.length ? (dir > 0 ? "後面沒有標記了。" : "前面沒有標記了。") : "還沒有標記；聽到有問題的句子按 M。");
      return;
    }
    seek(to);
    playCue(to);
  }
  /** 一次人手修正：記進修正紀錄；改的像名詞就提示加進名詞表 */
  function noteCorrection(i: number, from: string, to: string, row: Row = "text") {
    if (from === to) return;
    const c = cuesRef.current[i];
    void logCorrection({ file: file.name, start: c?.start ?? 0, from, to, how: "typed" });
    setCorrCount((n) => n + 1);
    setGlossAdded(null);
    // 名詞表記的是中文寫法：第二行（馬來文）改的字不要問要不要加
    setGlossHint(onAddGlossary && row === "text" ? suggestGlossary(from, to, glossary) : null);
  }
  /** 離開一句時才比較有沒有改，打字途中不跳提示；切開或合併了就不算改字。人改過的字就是確認過了 */
  function noteTyped(i: number): boolean {
    const f = focusText.current;
    focusText.current = null;
    const now = cuesRef.current;
    if (!f || f.i !== i || now.length !== f.count || !now[i] || now[i].start !== f.start || (now[i][f.row] ?? "") === f.text) return false;
    noteCorrection(i, f.text, now[i][f.row] ?? "", f.row);
    return true;
  }
  function finishTyping(i: number) {
    if (!noteTyped(i)) return;
    const now = cuesRef.current;
    if (!needsCheck(now[i]) && !now[i].confidence) return;
    const next = now.slice();
    next[i] = confirmCue(now[i]);
    cuesRef.current = next;
    onChange(next);
  }
  /** 這句沒問題（留著現在的字），到下一句要處理的並播前後 2 秒。回傳下一句，沒有了回傳 -1 */
  function confirm(i: number, play = true): number {
    const c = cuesRef.current[i];
    if (!c) return -1;
    if (needsCheck(c) || c.confidence) {
      const next = cuesRef.current.slice();
      next[i] = confirmCue(c);
      commit(next);
    }
    const to = queue.find((k) => k > i) ?? queue.find((k) => k !== i) ?? -1;
    if (to < 0) {
      media.current?.pause();
      return -1;
    }
    seek(to);
    if (play) playAround(to);
    return to;
  }
  async function exportCorrections() {
    const list = await loadCorrections();
    if (!list.length) return;
    downloadText(correctionsCsv(list), "修正紀錄.csv", "text/csv");
  }
  function snapshot() {
    history.current.undo.push(cuesRef.current);
    if (history.current.undo.length > 200) history.current.undo.shift();
    history.current.redo = [];
  }
  function focusLine(i: number, pos: number | "end" = 0, row: Row = "text") {
    const input = list.current?.querySelector<HTMLInputElement>(`[data-i="${i}"] .cue-text${row === "sub" ? ".sub" : ""}`);
    if (!input) return;
    input.focus();
    const chars = [...input.value];
    const p = pos === "end" ? chars.length : Math.min(pos, chars.length);
    const u = chars.slice(0, p).join("").length; // 換成 UTF-16 位置
    input.setSelectionRange(u, u);
  }
  /** 合併時信心取比較低的那句 */
  const conf = (a: ProofCue, b: ProofCue) => {
    const c = lowerConfidence(a.confidence, b.confidence);
    return c ? { confidence: c } : {};
  };
  /** 像文字編輯器：Enter 從游標處切成下一句 */
  function splitAt(i: number, pos: number) {
    const c = cues[i];
    const r = splitSpoken(c, pos, words, cutScan?.table?.cuts);
    if (!r) return false;
    const next = cues.slice();
    // AI 的標記留在前半句
    next.splice(i, 1, { ...c, ...r[0] }, { start: r[1].start, end: r[1].end, text: r[1].text, ...(twoRows ? { sub: r[1].sub ?? "" } : {}), ...(c.marked ? { marked: true } : {}), ...(c.speaker ? { speaker: c.speaker } : {}) });
    commit(next);
    setSelected(i + 1);
    pendingFocus.current = { i: i + 1, pos: 0 };
    return true;
  }
  /** 在一句的開頭按刪除：併到上一句，游標停在接縫 */
  function joinWithPrev(i: number) {
    if (i <= 0) return false;
    const a = cues[i - 1];
    const b = cues[i];
    const m = mergeCues(a, b, cues);
    // 上面那格已經刪光、又按一次倒退：這句不要了，第二行不要黏到上一句
    if (!b.text.trim() && m.sub !== undefined) m.sub = a.sub ?? "";
    const next = cues.slice();
    next.splice(i - 1, 2, { ...m, review: a.review ?? b.review, ...conf(a, b), ...(a.marked || b.marked ? { marked: true } : {}), ...(a.speaker ? { speaker: a.speaker } : {}) });
    commit(next);
    setSelected(i - 1);
    pendingFocus.current = { i: i - 1, pos: [...m.text].length - [...b.text].length };
    return true;
  }
  /** 正在改字時確認這句：記下修正，游標到下一句要處理的句尾 */
  function nextInQueue(i: number) {
    finishTyping(i);
    const to = confirm(i);
    if (to >= 0) pendingFocus.current = { i: to, pos: Number.MAX_SAFE_INTEGER };
    else (document.activeElement as HTMLElement | null)?.blur?.();
  }
  /** 第二行的字在上下兩句之間搬：時間、第一行都不動。回傳有沒有搬 */
  function moveSub(i: number, pos: number | null): boolean {
    const back = pos === null ? pullSub(cues, i) : null;
    const next = pos === null ? back?.cues : pushSub(cues, i, pos);
    if (!next) return false;
    // 自己打的字先記下來；搬過來搬過去的不是改字，不要記
    noteTyped(i);
    commit(next);
    const to = pos === null ? i - 1 : i + 1;
    setSelected(to);
    pendingFocus.current = { i: to, pos: back?.at ?? 0, row: "sub" };
    return true;
  }
  function onLineKey(e: React.KeyboardEvent<HTMLInputElement>, i: number, row: Row = "text") {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 中文輸入法選字中
    const sub = row === "sub";
    const input = e.currentTarget;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const pos = [...input.value.slice(0, start)].length;
    const len = [...input.value].length;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && mod) {
      e.preventDefault();
      nextInQueue(i);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      // 按住不放、游標在最前面：只往下一句走，不要把後面每一句的第二行一路推走
      if (sub && start === end && pos > 0 && pos < len && !e.repeat) moveSub(i, pos);
      else if (!sub && start === end && pos > 0 && pos < len) splitAt(i, pos);
      else if (view !== "all" && queue.includes(i)) nextInQueue(i);
      else if (i + 1 < cues.length) {
        // 在句尾按 Enter：這句改好了，到下一句，並播出來給你聽
        setSelected(i + 1);
        focusLine(i + 1, "end", row);
        playCue(i + 1);
      }
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && !mod) {
      e.preventDefault();
      playCue(i);
      return;
    }
    if (e.key === "Backspace" && !mod && start === 0 && end === 0) {
      // 按住倒退鍵清空這一句：清完就停，要放開再按一次才併到上一句，不然會一路吃掉前面好幾句
      if (e.repeat) return e.preventDefault();
      // 第二行空的沒有東西可以收；兩行都空了就整句拿掉
      if (sub ? moveSub(i, null) || (isBlank(cues[i]) && joinWithPrev(i)) : joinWithPrev(i)) e.preventDefault();
      return;
    }
    if (e.key === "Delete" && start === end && pos === len && i + 1 < cues.length) {
      e.preventDefault();
      if (e.repeat) return;
      if (sub) moveSub(i + 1, null);
      else joinWithPrev(i + 1);
      return;
    }
    // 像在 Word 裡：行首按 ← 到上一行的行尾，行尾按 → 到下一行的行首
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.shiftKey && !mod && !e.altKey && start === end) {
      const back = e.key === "ArrowLeft";
      if ((back && pos === 0 && i > 0) || (!back && pos === len && i + 1 < cues.length)) {
        e.preventDefault();
        const to = back ? i - 1 : i + 1;
        setSelected(to);
        seekTo(cues[to].start + 0.01);
        focusLine(to, back ? "end" : 0, row);
      }
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !mod && !e.altKey) {
      const up = e.key === "ArrowUp";
      // 兩行的字幕：先在同一句的上下兩格之間走
      if (twoRows && up === sub) {
        e.preventDefault();
        return focusLine(i, pos, sub ? "text" : "sub");
      }
      const to = up ? i - 1 : i + 1;
      if (to < 0 || to >= cues.length) return;
      e.preventDefault();
      setSelected(to);
      seekTo(cues[to].start + 0.01);
      focusLine(to, pos, twoRows && up ? "sub" : "text");
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      input.blur();
      return;
    }
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      // 沒有東西可以退：游標留在原地。先記下來的話，等下點別句會被拉回這裡
      const to = history.current[e.shiftKey ? "redo" : "undo"].at(-1);
      if (!to) return;
      run(e.shiftKey ? "redo" : "undo");
      pendingFocus.current = { i: Math.min(i, to.length - 1), pos, row };
      return;
    }
    if (mod && e.key === "y") {
      e.preventDefault();
      run("redo");
      return;
    }
  }
  /** 華馬混講：切換這句講的語言（華 → 馬 → 英），切過就算確認了 */
  function toggleLang(i: number) {
    const c = cues[i];
    if (!c.lang) return;
    const next = cues.slice();
    next[i] = { ...c, lang: c.langUnsure ? c.lang : nextLang(c.lang), langUnsure: false };
    commit(next);
  }
  function merge(i: number) {
    if (i < 0 || i >= cues.length - 1) return;
    const next = cues.slice();
    const m: ProofCue = { ...mergeCues(cues[i], cues[i + 1], cues), ...conf(cues[i], cues[i + 1]) };
    if (cues[i].review ?? cues[i + 1].review) m.review = cues[i].review ?? cues[i + 1].review;
    if (cues[i].marked || cues[i + 1].marked) m.marked = true;
    if (cues[i].speaker) m.speaker = cues[i].speaker;
    next.splice(i, 2, m);
    commit(next);
    setSelected(i);
  }
  function splitAtCaret(i: number) {
    const c = cues[i];
    const here = caret.current?.i === i ? caret.current : null;
    const bySub = here?.row === "sub" ? splitFromSub(c, here.pos) : null;
    if (here?.row === "sub" && !bySub) return;
    const r = splitSpoken(c, bySub?.at ?? here?.pos ?? Math.ceil([...c.text].length / 2), words, cutScan?.table?.cuts);
    if (!r) return;
    if (bySub) r.forEach((x, k) => (x.sub = bySub.sub[k]));
    const next = cues.slice();
    const keep = { ...(c.marked ? { marked: true } : {}), ...(c.speaker ? { speaker: c.speaker } : {}) };
    next.splice(i, 1, ...r.map((x) => ({ ...x, ...keep })));
    commit(next);
    setSelected(i);
  }
  function remove(i: number) {
    if (!cues[i]) return;
    const next = cues.slice();
    next.splice(i, 1);
    commit(next);
    setSelected(Math.min(i, next.length - 1));
  }
  function setEdge(which: "start" | "end") {
    timesTouched.current = true;
    const i = target();
    const c = cues[i];
    if (!c) return;
    const t = Math.round(time * 1000) / 1000;
    const next = cues.slice();
    if (which === "start") {
      if (t >= c.end - 0.05) return;
      next[i] = { ...c, start: t };
      if (i > 0 && next[i - 1].end > t) next[i - 1] = { ...next[i - 1], end: Math.max(next[i - 1].start + 0.05, t) };
    } else {
      if (t <= c.start + 0.05) return;
      next[i] = { ...c, end: t };
      if (i + 1 < next.length && next[i + 1].start < t) next[i + 1] = { ...next[i + 1], start: Math.min(next[i + 1].end - 0.05, t) };
    }
    commit(next);
  }

  function run(a: Action) {
    const el = media.current;
    switch (a) {
      case "togglePlay":
        if (el) {
          stopWatch.current?.();
          el.playbackRate = speed;
          if (el.paused) playMedia(el);
          else el.pause();
        }
        break;
      case "shuttleRight":
        if (el) {
          if (el.paused) {
            el.playbackRate = speed;
            playMedia(el);
          } else el.playbackRate = Math.min(8, el.playbackRate * 2);
        }
        break;
      case "shuttleLeft":
        // 瀏覽器不能倒著播，改成每按一次往回跳 2 秒
        if (el) {
          el.playbackRate = speed;
          seekTo(el.currentTime - 2);
        }
        break;
      case "stop":
        if (el) {
          el.pause();
          el.playbackRate = speed;
        }
        break;
      case "prevCuePlay":
        jumpPlay(-1);
        break;
      case "nextCuePlay":
        jumpPlay(1);
        break;
      case "toggleMark":
        markAt(current());
        break;
      case "prevMark":
        gotoMark(-1);
        break;
      case "nextMark":
        gotoMark(1);
        break;
      case "speedDown":
      case "speedUp":
        setSpeed(stepSpeed(speed, a === "speedUp" ? 1 : -1));
        break;
      case "playAround":
        playAround(current());
        break;
      case "stepBack":
      case "stepBack5":
      case "stepForward":
      case "stepForward5": {
        el?.pause();
        const n = a.endsWith("5") ? 5 : 1;
        seekTo(time + ((a.startsWith("stepBack") ? -1 : 1) * n) / FPS);
        break;
      }
      case "prevCue":
      case "nextCue": {
        const i = current();
        const cur = cues[i];
        let to = a === "nextCue" ? i + 1 : i - 1;
        // 在一句的中間按「上一句」先回到這一句的開頭
        if (a === "prevCue" && cur && time - cur.start > 0.3) to = i;
        if (active < 0 && a === "nextCue") to = cues.findIndex((c) => c.start > time);
        if (to >= 0 && to < cues.length) seek(to);
        break;
      }
      case "prevFlag":
      case "nextFlag": {
        const i = current();
        const to = a === "nextFlag" ? flagged.find((f) => f > i) : [...flagged].reverse().find((f) => f < i);
        if (to !== undefined) seek(to);
        break;
      }
      case "split": {
        const i = findCue(cues, time);
        if (i < 0) break;
        const r = splitCueAt(cues[i], time, words);
        if (!r) break;
        const next = cues.slice();
        // 標記兩半都留著，之後回來看時不會漏掉
        next.splice(i, 1, ...(cues[i].marked ? r.map((x) => ({ ...x, marked: true })) : r));
        commit(next);
        setSelected(i + 1);
        break;
      }
      case "merge":
        merge(target());
        break;
      case "setStart":
        setEdge("start");
        break;
      case "setEnd":
        setEdge("end");
        break;
      case "deleteCue":
        remove(target());
        break;
      case "editText": {
        const i = target();
        el?.pause();
        focusLine(i, "end");
        break;
      }
      case "playCue":
        playCue(target());
        break;
      case "undo": {
        const prev = history.current.undo.pop();
        if (prev) {
          history.current.redo.push(cuesRef.current);
          keepStop(prev);
          onChange(prev);
          watch?.onLog((l) => {
            const next = undoLines(l, prev);
            undone.current.push(...l.lines.filter((x) => !next.lines.includes(x)));
            return next;
          });
          if (auto?.before && prev === auto.before) onAligned?.(0);
        }
        break;
      }
      case "redo": {
        const nxt = history.current.redo.pop();
        if (nxt) {
          history.current.undo.push(cuesRef.current);
          keepStop(nxt);
          onChange(nxt);
          watch?.onLog((l) => redoLines(l, undone.current, nxt));
          if (auto?.after && nxt === auto.after) onAligned?.(auto.n ?? 0);
        }
        break;
      }
      case "acceptSuggestion": {
        // 選到的那句要處理就確認它；不是的話直接到下一句要處理的
        const i = target();
        if (queue.includes(i)) confirm(i);
        else {
          const to = queue.find((k) => k > i) ?? queue[0];
          if (to !== undefined) {
            seek(to);
            playAround(to);
          }
        }
        break;
      }
    }
  }
  const runRef = useRef(run);
  runRef.current = run;

  // ---------- 看一遍 ----------

  const stops = useMemo(() => (watch ? stopsFor(cues, watch.issues, watch.ok, watch.askLang, watch.suspects) : new Map<number, string>()), [watching, cues, watch?.issues, watch?.ok, watch?.askLang, watch?.suspects]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastEnd = cues[cues.length - 1]?.end ?? 0;
  /** 影片和聲音都播不了：沒辦法自動停，改成一句一句直接問 */
  const dead = !!mediaError && !fallback;
  const saySeen = (t = seenRef.current) => {
    seenRef.current = Math.min(lastEnd, Math.max(seenRef.current, t));
    watch?.onSeen(seenRef.current);
    flushSpent();
  };
  // 實際在看的時間：播放中，或剛動過鍵盤滑鼠。放著不動、還沒開始、看完了都不算
  const spent = useRef(0);
  const lastTouch = useRef(0);
  const flushSpent = () => {
    const s = spent.current;
    if (s < 1) return;
    spent.current = 0;
    watch?.onLog((l) => addSeconds(l, s));
    return s;
  };
  useEffect(() => {
    if (!watching || !begun || ended) return;
    let last = Date.now();
    const touch = () => (lastTouch.current = Date.now());
    touch();
    const tick = setInterval(() => {
      const now = Date.now();
      // 電腦睡著、分頁被放慢：中間那一大段不算
      const d = Math.min(3, (now - last) / 1000);
      last = now;
      // 播著的時候手不用動；停下來之後才開始數一分鐘
      if (media.current && !media.current.paused) lastTouch.current = now;
      if ((media.current && !media.current.paused) || (!document.hidden && now - lastTouch.current < IDLE * 1000)) spent.current += d;
    }, 1000);
    const on = ["keydown", "pointerdown", "pointermove"] as const;
    for (const e of on) window.addEventListener(e, touch, { passive: true });
    return () => {
      clearInterval(tick);
      for (const e of on) window.removeEventListener(e, touch);
      // 去別頁的時候整頁都收掉了，只改畫面上的狀態會不見：直接寫進自動存檔
      saveWatched(file, seenRef.current, flushSpent() ?? 0);
    };
  }, [watching, begun, ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const stoppedBy = useRef<ReturnType<typeof stopFrom>>([]);
  /** 復原時拿掉的，重做要放回來 */
  const undone = useRef<WatchLog["lines"]>([]);
  const lineId = (c: ProofCue) => c.id ?? c.start.toFixed(2);
  /** 這句是誰標的。要在改字之前問：改過就算確認過了 */
  const flaggedBy = (i: number) => (watch ? stopFrom(i, cuesRef.current, watch.issues, watch.ok, watch.askLang, watch.suspects) : []);
  /** 記這句最後怎麼了。有人標、沒等到自動停就先改的，功勞還是標的人的；沒有人標的才是自己聽到。先算好再交出去：畫面晚一點才更新，那時候可能已經停在下一句 */
  function logLine(i: number, c: ProofCue, did: "ok" | "edit", now?: string) {
    const here = stopAt === i;
    const from = here ? stoppedBy.current : flaggedBy(i);
    // 沒有人標、也沒改：不用記。標過、沒等停就先看過說沒問題的要算
    if (did === "ok" && !from.length && !here) return;
    const x = { id: lineId(c), t: c.start, did, from, ...(here ? { sec: (Date.now() - stoppedAt.current) / 1000 } : {}), ...(now !== undefined ? { was: c.text } : {}), now };
    watch?.onLog((l) => noteLine(l, x));
  }
  /** by：誰標的。剛刪掉或切開一句的時候編號會差一，要用原本的編號先算好 */
  function stopOn(i: number, by = flaggedBy(i)) {
    const c = cuesRef.current[i];
    if (!c) return;
    media.current?.pause();
    leaveOutside();
    stoppedAt.current = Date.now();
    stoppedBy.current = by;
    stopStart.current = c.start;
    setEnded(false);
    setStopAt(i);
    setSelected(i);
    // 還沒按沒問題：現在離開的話，下次從這句的開頭接著看
    saySeen(c.start);
  }
  /** 從左邊選單點進來的，焦點還在那個連結上：放掉，空白鍵和 Enter 才會給看一遍用 */
  function leaveOutside() {
    const el = document.activeElement as HTMLElement | null;
    if (el && !media.current?.closest(".preview-wrap")?.contains(el)) el.blur?.();
  }
  // 從別頁點選單回來：焦點還在那個連結上，空白鍵會變成捲頁面
  useEffect(() => {
    if (watching) leaveOutside();
  }, [watching]); // eslint-disable-line react-hooks/exhaustive-deps
  watchTick.current = (el) => {
    if (!watch) return;
    const now = el.currentTime;
    const prev = lastT.current;
    lastT.current = now;
    // 拉時間軸、暫停、再聽一次的時候都不自動停
    if (el.seeking || el.paused || stopWatch.current) return;
    const hit = stopCrossed(cuesRef.current, stops, prev, now);
    if (prev <= seenRef.current + 0.5) seenRef.current = Math.max(seenRef.current, hit >= 0 ? cuesRef.current[hit].start : now);
    if (hit >= 0) return stopOn(hit);
    if (lastEnd && now >= lastEnd + 0.3) {
      el.pause();
      watchFinish();
    } else if (now - toldSeen.current > 15 || now < toldSeen.current) {
      toldSeen.current = now;
      saySeen();
    }
  };
  function watchFinish() {
    setStopAt(null);
    setEnded(true);
    saySeen(lastEnd);
  }
  // 最後一句講到檔案結尾（甚至字幕比檔案長一點點）：影片先播完，等不到那句的結尾時間
  watchEnd.current = () => {
    if (!watch || stopAt !== null || editing !== null) return;
    const hit = stopCrossed(cuesRef.current, stops, lastT.current - 0.01, Infinity);
    if (hit >= 0) stopOn(hit);
    else watchFinish();
  };
  const okCue = (c: ProofCue) => watch?.onOk(stopKey(c));
  function watchPlay(from?: number) {
    const el = media.current;
    setBegun(true);
    setStopAt(null);
    setEnded(false);
    reviewing.current = false;
    leaveOutside();
    if (!el) return;
    stopWatch.current?.();
    // 後面沒有字幕了：不要再播，播到底的影片再按播放會從頭開始
    if (from !== undefined && from >= lastEnd - 0.01) {
      el.pause();
      return watchFinish();
    }
    if (from !== undefined && Math.abs(el.currentTime - from) > 0.3) seekTo(from);
    // 手機要先往下捲才按得到「開始看」：影片被捲到上面去了就捲回來
    const stage = el.closest<HTMLElement>(".stage");
    if (stage && stage.getBoundingClientRect().top < 0) stage.scrollIntoView?.({ block: "start" });
    lastT.current = el.currentTime;
    el.playbackRate = speedRef.current;
    playMedia(el);
  }
  /** 這句沒問題：記下來，接著播。播不了的檔案就直接到下一句要看的 */
  function watchOk(i: number) {
    const c = cuesRef.current[i];
    if (!c) return;
    logLine(i, c, "ok");
    if (needsCheck(c)) {
      const next = cuesRef.current.slice();
      next[i] = confirmCue(c);
      commit(next);
    }
    okCue(c);
    if (dead || reviewing.current) watchNextStop(i);
    else watchPlay(c.end);
  }
  /** 直接到下一句要看的（補看、或檔案播不了）；後面沒有就回頭找，都沒有就是看完了。shift：剛切成兩句，後面的編號多一 */
  function watchNextStop(after: number, shift = 0) {
    const rest = [...stops.keys()].filter((k) => k !== after);
    const at = rest.find((k) => k > after) ?? rest[0];
    const to = at === undefined ? undefined : at > after ? at + shift : at;
    const c = to === undefined ? undefined : cuesRef.current[to];
    setBegun(true);
    if (to === undefined || !c) return watchFinish();
    stopOn(to, watch && at !== undefined ? stopFrom(at, cues, watch.issues, watch.ok, watch.askLang, watch.suspects) : []);
    if (dead) seekTo(c.end - 0.01);
    else playRange(Math.max(0, c.start - 1), c.end);
  }
  /** 看完了還有剩的：一句一句補看 */
  function watchLeft() {
    reviewing.current = true;
    watchNextStop(-1);
  }
  /** 空白鍵和大按鈕：開始、暫停、繼續，停住時是「沒問題」 */
  function watchGo() {
    const el = media.current;
    if (watchEdit.current !== null) return;
    if (stopAt !== null && cues[stopAt]) {
      // 剛好要按暫停時自動停了：這一下不算「沒問題」
      if (Date.now() - stoppedAt.current < 400) return;
      return watchOk(stopAt);
    }
    if (dead) {
      if (!begun) watch?.names?.apply();
      return watchNextStop(-1);
    }
    if (el && !el.paused) {
      stopWatch.current?.();
      el.pause();
      saySeen();
      return;
    }
    if (ended) return;
    // 名字卡上打好、還沒按的，開始看的時候一起改
    if (!begun) watch?.names?.apply();
    watchPlay();
  }
  function watchStartEdit(i: number) {
    if (!cuesRef.current[i]) return;
    stopWatch.current?.();
    media.current?.pause();
    setBegun(true);
    setEnded(false);
    if (stopAt !== i) setStopAt(null);
    watchEdit.current = i;
    setEditing(i);
    setSelected(i);
  }
  function watchEndEdit() {
    watchEdit.current = null;
    setEditing(null);
  }
  /** 改好一句：清空就是刪掉這句。go 是接著從這句播，讓人聽一次改對了沒有 */
  function watchSave(i: number, text: string, go: boolean) {
    if (watchEdit.current !== i) return; // 按 Enter 存過了，輸入框消失時又來一次
    watchEndEdit();
    const c = cuesRef.current[i];
    if (!c) return;
    const t = text.trim();
    // 清空要按 Enter 或「改好了」才算刪掉；只是點到別的地方就留著原本的字
    if (!t && !go) return;
    if (!t && cuesRef.current.length > 1) {
      logLine(i, c, "edit", "");
      remove(i);
      cuesRef.current = cuesRef.current.filter((_, k) => k !== i);
      setStopAt(null);
      // 補看的時候刪掉一句：接著到下一句要看的（後面的編號少一），不要從這裡播到底
      if (go && (dead || reviewing.current)) watchNextStop(i, -1);
      else if (go) watchPlay(c.end);
      return;
    }
    if (t && t !== c.text) watchReplace(i, t);
    else if (go) return watchOk(i);
    if (!go) return;
    if (dead || reviewing.current) watchNextStop(i);
    else watchPlay(c.start);
  }
  function watchReplace(i: number, text: string) {
    const c = cuesRef.current[i];
    const now = confirmCue({ ...c, text });
    const next = cuesRef.current.slice();
    next[i] = now;
    logLine(i, c, "edit", text);
    commit(next);
    cuesRef.current = next;
    okCue(now);
    noteCorrection(i, c.text, text);
  }
  /** 太長的一句：從游標切成兩句 */
  function watchSplit(i: number, text: string, pos: number) {
    if (watchEdit.current !== i) return;
    const c = cuesRef.current[i];
    const r = splitSpoken({ ...c, text: text.trim() }, pos, words, cutScan?.table?.cuts);
    if (!r) return;
    logLine(i, c, "edit");
    watchEndEdit();
    const keep = { ...(c.lang ? { lang: c.lang } : {}), ...(c.speaker ? { speaker: c.speaker } : {}), ...(c.marked ? { marked: true } : {}) };
    const next = cuesRef.current.slice();
    next.splice(i, 1, { ...confirmCue({ ...c, ...r[0] }), end: r[0].end }, { ...keep, start: r[1].start, end: r[1].end, text: r[1].text });
    commit(next);
    cuesRef.current = next;
    if (dead || reviewing.current) watchNextStop(i, 1);
    else watchPlay(c.start);
  }
  function watchLang(i: number, lang: NonNullable<ProofCue["lang"]>) {
    if (cuesRef.current[i].lang !== lang) logLine(i, cuesRef.current[i], "edit");
    const next = cuesRef.current.slice();
    next[i] = { ...next[i], lang, langUnsure: false };
    commit(next);
  }
  /** 再聽一次：停住的那句連前面一點一起播，播完還停在這句 */
  function watchAgain() {
    const i = watchAt;
    const c = cues[i];
    if (!c) return;
    if (stopAt === null && editing === null) return watchPlay(c.start);
    playRange(Math.max(0, c.start - 1), c.end);
  }
  function watchBack() {
    const i = Math.max(0, watchAt - (stopAt !== null || !playing || time - (cues[watchAt]?.start ?? 0) < 1 ? 1 : 0));
    watchPlay(cues[i]?.start ?? 0);
  }
  /** 「看完了」那一頁在畫面上 */
  const finished = watching && begun && ended && !playing && editing === null;
  const endedAt = useRef(0);
  useEffect(() => {
    if (finished) endedAt.current = Date.now();
    watch?.onFinished?.(finished);
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps
  const watchAt = Math.min(cues.length - 1, editing ?? stopAt ?? lineAt(cues, time));
  function watchKey(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    switch (e.key) {
      case " ":
        // 看完了：空白鍵一樣是大按鈕。剛跳到這一頁、按住不放的不算，免得把還沒改的送出去。
        // 不能用 Enter：整頁都在教人 Enter 是改字，最後一句聽到錯，一按就把錯的放上時間軸
        if (finished) {
          if (!e.repeat && Date.now() - endedAt.current > 1000 && !watch?.next.disabled) stops.size ? watchLeft() : watch?.next.onClick();
        } else watchGo();
        return true;
      case "Enter":
        if (!begun) return false;
        watchStartEdit(watchAt);
        return true;
      case "ArrowLeft":
        watchBack();
        return true;
      case "r":
      case "R":
        watchAgain();
        return true;
      default:
        return false;
    }
  }
  const watchKeyRef = useRef(watchKey);
  watchKeyRef.current = watchKey;
  // 離開這一頁（下一步、換成清單）前記下看到哪
  const sayRef = useRef(saySeen);
  sayRef.current = saySeen;
  useEffect(() => () => sayRef.current(), []);
  // 停住的時候復原了切句、刪句：句子的編號變了，照開始時間重新找到那句
  useEffect(() => {
    if (stopAt === null) return;
    const i = cues.findIndex((c) => Math.abs(c.start - stopStart.current) < 0.0015);
    if (i !== stopAt) setStopAt(i < 0 ? null : i);
  }, [cues]); // eslint-disable-line react-hooks/exhaustive-deps
  // 看一遍和清單的速度分開記；切過去再切回來，從該看的地方接著看
  const wasWatching = useRef(watching);
  useEffect(() => {
    if (watching === wasWatching.current) return;
    wasWatching.current = watching;
    setSpeedState(watching ? loadWatchSpeed() : loadSpeed());
    if (!watching) {
      if (stopAt !== null && cues[stopAt]) seekTo(cues[stopAt].start);
      setStopAt(null);
      watchEndEdit();
    } else if (!begun && watch && watch.seen > seenRef.current) {
      seenRef.current = watch.seen;
      toldSeen.current = watch.seen;
      if (sawAll) {
        setBegun(true);
        setEnded(true);
      }
      seekTo(watch.seen);
    }
  }, [watching]); // eslint-disable-line react-hooks/exhaustive-deps

  // 鍵盤：在清單或影片上都可以用；正在打字時只接 Esc 和 Enter
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typingNow = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (typingNow) return; // 打字中：每一句的輸入框自己處理按鍵
      if (document.querySelector(".drawer")) return; // API key 面板開著
      if (media.current?.closest("[hidden], [inert]")) return; // 人在別頁，這一頁只是在背景跑；或整份要換新的，先鎖住
      if (watchingRef.current) {
        // 用 Tab 選到按鈕時，空白鍵和 Enter 是按那顆鈕
        if ((e.key === " " || e.key === "Enter") && t?.closest?.("button, a, summary, label")) return;
        if (watchKeyRef.current(e)) return e.preventDefault();
      }
      const a = actionFor(e, bindings);
      // 看一遍只留復原、重做和速度；其他鍵是清單用的
      if (!a || (watchingRef.current && !WATCH_ACTIONS.has(a))) return;
      e.preventDefault();
      runRef.current(a);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bindings]);

  async function loadKys(f: File) {
    setKysError(null);
    try {
      const parsed = parseKys(await f.text());
      const s = { name: f.name, bindings: parsed.bindings, found: parsed.found };
      saveShortcuts(s);
      setStored(s);
    } catch (e) {
      setKysError((e as Error).message);
    }
  }

  const set = (p: Partial<PreviewLook>) => onLook({ ...look, ...p });
  const keyOf = (a: Action) => (bindings[a][0] ? formatBinding(bindings[a][0]) : "—");
  // 正在改的那一句、剛拿掉標記的那一句先留在畫面上，免得改到一半整行不見
  const inView = (c: ProofCue, i: number) => view === "all" || i === typing || (view === "check" ? needsCheck(c) : isMedium(c));
  const rows = cues.map((c, i) => ({ c, i })).filter(({ c, i }) => (onlyMarks ? c.marked || i === selected : inView(c, i)));
  const duration = Math.max(media.current?.duration || 0, cues[cues.length - 1]?.end ?? 0, 1);

  return (
    <div className={`preview-wrap ${aspect < 1 ? "vertical" : ""} ${watching ? "watching" : ""}`}>
      <div className="preview-main">
        {mediaError && (
          <div className="alert warn media-error" role="status">
            {mediaError}
          </div>
        )}
        <div className={`stage ${video ? "" : "audio-only"}`} style={{ aspectRatio: String(aspect) }}>
          {video ? (
            <video
              ref={media}
              src={url || undefined}
              controls={!watching}
              onClick={watching ? watchGo : undefined}
              playsInline
              preload="metadata"
              onError={onMediaError}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                setLoaded(true);
                if (watching && time > 0) v.currentTime = time;
                // 只有聲音、沒有畫面能解碼時，videoWidth 會是 0
                if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
                else onMediaError();
              }}
            />
          ) : (
            <>
              {frame && <img className="stage-frame" src={frame} alt="這一句的畫面" onLoad={(e) => e.currentTarget.naturalHeight && setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} />}
              <div className="audio-note" hidden={!!frame}>{watching ? "只有聲音" : fallback ? "只播聲音：邊聽邊看斷點" : "只有聲音的檔案：邊聽邊看斷點"}</div>
              <audio
                ref={media}
                src={url || undefined}
                controls={!watching}
                preload="metadata"
                onError={onMediaError}
                onLoadedMetadata={(e) => {
                  setLoaded(true);
                  if (watching && time > 0) e.currentTarget.currentTime = time;
                }}
              />
            </>
          )}
          {look.safeArea && (
            <div className="safe-area" aria-hidden>
              <span>短影片平台的按鈕和說明文字會蓋住這裡</span>
            </div>
          )}
          {overlay && <ShortOverlay look={overlay.look} cards={overlay.cards} time={stopAt !== null && cues[stopAt] ? cues[stopAt].end - 0.01 : time} roles={overlay.roles} />}
          {watching && !playing && !mediaError && (
            <button type="button" className="stage-play" aria-label={begun ? "繼續播" : "開始看"} onMouseDown={(e) => e.preventDefault()} onClick={watchGo} hidden={stopAt !== null || editing !== null || ended}>
              <IconPlay size={44} />
            </button>
          )}
          {!overlay && shown && (
            <div className={`sub-overlay look-${look.look}`} style={{ bottom: `${look.position}%`, fontSize: `max(14px, ${look.size}cqh)` }} data-testid="sub-overlay">
              <span>{rowsText(shown)}</span>
            </div>
          )}
        </div>
        <div className="play-bar">
          {!watching && (
          <div className="speed-group" role="radiogroup" aria-label="播放速度">
            <span className="speed-label">速度</span>
            {SPEEDS.map((v) => (
              <button key={v} type="button" role="radio" aria-checked={speed === v} className={`chip-btn ${speed === v ? "on" : ""}`} onClick={() => setSpeed(v)}>
                {speedLabel(v)}
              </button>
            ))}
          </div>
          )}
          <div
            className="mark-timeline"
            role="group"
            aria-label={`時間軸：${marks.length} 個標記、${flagged.length} 句要確認`}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              if (!(box.width > 0)) return;
              setStopAt(null);
              setEnded(false);
              seekTo(((e.clientX - box.left) / box.width) * duration);
            }}
          >
            {(watching ? [...stops.keys()] : flagged).map((i) => (
              <span key={`f${i}`} className="tick flag" style={{ left: `${(cues[i].start / duration) * 100}%` }} title={`第 ${i + 1} 句要確認`} />
            ))}
            {marks.map((i) => (
              <button
                key={`m${i}`}
                type="button"
                className="tick mark"
                style={{ left: `${(cues[i].start / duration) * 100}%` }}
                title={`第 ${i + 1} 句：之後回來看`}
                aria-label={`跳到標記的第 ${i + 1} 句`}
                onClick={(e) => (e.stopPropagation(), seek(i))}
              />
            ))}
            <span className="playhead" style={{ left: `${Math.min(100, (time / duration) * 100)}%` }} />
          </div>
        </div>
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
              {queue.length > 0 && (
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
            <button type="button" className={`chip-btn ${panel === "keys" ? "on" : ""}`} onClick={() => setPanel(panel === "keys" ? "none" : "keys")}>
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
        {panel === "look" && overlay && (
          <div className="look-controls">
            <p className="hint">字幕照「{overlay.name ?? "這個風格"}」的大小、位置和底框畫；要改數字，回第 2 步打開「斷句規則」。</p>
            <label className="check inline">
              <input type="checkbox" checked={look.safeArea} onChange={(e) => set({ safeArea: e.target.checked })} />
              <span>顯示短影片遮擋區</span>
            </label>
          </div>
        )}
        {panel === "look" && !overlay && (
          <div className="look-controls">
            <label className="mini">
              <span>字幕大小</span>
              <input type="range" min={3} max={10} step={0.5} value={look.size} onChange={(e) => set({ size: +e.target.value })} aria-label="字幕大小" />
            </label>
            <label className="mini">
              <span>離底部</span>
              <input type="range" min={2} max={45} step={1} value={look.position} onChange={(e) => set({ position: +e.target.value })} aria-label="字幕位置" />
            </label>
            <Segmented label="字幕樣式" value={look.look} onChange={(v) => set({ look: v })} options={LOOKS} />
            <label className="check inline">
              <input type="checkbox" checked={look.safeArea} onChange={(e) => set({ safeArea: e.target.checked })} />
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
                {scanStatus === "done" && `已分析整支影片，找到 ${table?.cuts.length ?? 0} 個鏡頭切換。`}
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
      </div>

      {watch ? (
        <WatchPanel
          cues={cues}
          at={watchAt}
          playing={playing}
          begun={begun}
          finished={ended}
          stop={stopAt !== null && cues[stopAt] ? { why: stops.get(stopAt) ?? "再聽一次看看", others: /^太長：[^；]*$/.test(stops.get(stopAt) ?? "") ? [] : otherHearings(cues[stopAt]) } : null}
          editing={editing}
          left={stops.size}
          time={time}
          duration={duration}
          speed={speed}
          raw={watch.raw}
          intro={watch.intro}
          helper={watch.helper}
          later={watch.later}
          said={watchSays(watch.log)}
          pendingNames={watch.names?.n}
          next={watch.next}
          onSpeed={() => setSpeed(nextSpeed(speed))}
          onMain={watchGo}
          onEdit={watchStartEdit}
          onSave={watchSave}
          onUse={(t) => {
            // 改字框開著的話先關掉，不然裡面的舊字之後又會蓋回來
            const i = watchAt;
            watchEndEdit();
            watchReplace(i, t);
            if (dead || reviewing.current) watchNextStop(i);
            else watchPlay(cues[i].start);
          }}
          onSplit={watchSplit}
          onCancel={watchEndEdit}
          onAgain={watchAgain}
          onBack={watchBack}
          onLeft={watchLeft}
          onLang={watchLang}
        />
      ) : (
      <div className="cue-panel">
        <div className="cue-panel-head">
          <div className="view-tabs" role="tablist" aria-label="看哪些句子">
            {(
              [
                ["check", "要你確認", flagged.length],
                ["medium", "信心中等", medium.length],
                ["all", "全部", cues.length],
              ] as const
            ).map(([v, label, n]) => (
              <button key={v} type="button" role="tab" aria-selected={!onlyMarks && view === v} className={`view-tab ${!onlyMarks && view === v ? "on" : ""}`} onClick={() => (setOnlyMarks(false), setView(v))}>
                {label}
                <span className="count">{n}</span>
              </button>
            ))}
            {(marks.length > 0 || onlyMarks) && (
              <button type="button" role="tab" aria-selected={onlyMarks} className={`view-tab ${onlyMarks ? "on" : ""}`} onClick={() => setOnlyMarks(!onlyMarks)} title={`上一個／下一個標記：${keyOf("prevMark")}／${keyOf("nextMark")}`}>
                你標記的
                <span className="count">{marks.length}</span>
              </button>
            )}
          </div>
        </div>
        {!onlyMarks && view !== "all" && rows.length === 0 && (
          <p className="queue-done" role="status">
            {view === "check" ? "沒有要你確認的句子了，可以直接下一步。" : "沒有信心中等的句子。"}
          </p>
        )}
        {twoRows && (
          <p className="two-rows-hint">
            上面那行按 <kbd>↩</kbd> 切開，下面那行會照長度跟著切。切得不對，就在<strong>下面那行</strong>按 <kbd>↩</kbd> 把後面的字推到下一句，或在開頭按 <kbd>⌫</kbd> 收回上一句。
          </p>
        )}
        <div className="cue-list" ref={list} role="list">
          {rows.map(({ c, i }) => {
            const len = displayLength(c.text);
            const long = len > maxChars;
            const r = c.review;
            const level = levelOf(c);
            const open = needsCheck(c) || (view === "medium" && isMedium(c));
            const here = i === selected;
            // 「全部」分頁只有選到的那句展開，其他只留顏色和信心
            const expand = open && (view !== "all" || here);
            const others = expand ? otherHearings(c) : [];
            return (
              <div
                key={`${i}-${c.start}`}
                data-i={i}
                role="listitem"
                className={`cue-row ${i === active ? "playing" : ""} ${i === selected ? "selected" : ""} ${open ? `level-${level}` : ""} ${c.marked ? "marked" : ""}`}
                onClick={() => seek(i)}
              >
                <div className="cue-meta">
                  <span className="time">{fmt(c.start)}</span>
                  {c.marked && (
                    <span className="mark-badge" title="你標記了這句，之後回來看">
                      回來看
                    </span>
                  )}
                  {level && (open || here) && (
                    <span className={`level-chip ${level}`} title="AI 對這句寫法的信心：高、中、低">
                      信心{CONFIDENCE_LABEL[level]}
                    </span>
                  )}
                  {c.lang && (c.lang !== "zh" || c.langUnsure || here) && (
                    <button
                      type="button"
                      className={`lang-chip ${c.lang} ${c.langUnsure ? "unsure" : ""}`}
                      title={c.langUnsure ? `猜是${LANG_NAME[c.lang]}，按一下確認；確認後再按就切換` : `這句講的是${LANG_NAME[c.lang]}，按一下切換`}
                      aria-label={`這句講的語言：${LANG_NAME[c.lang]}${c.langUnsure ? "（要確認）" : ""}`}
                      onClick={(e) => (e.stopPropagation(), toggleLang(i))}
                    >
                      {LANG_LABEL[c.lang]}
                      {c.langUnsure ? "?" : ""}
                    </button>
                  )}
                  {(long || here) && (
                    <span className={`len ${long ? "over" : ""}`} title={long ? `超過 ${maxChars} 字` : undefined}>
                      {len} 字 · {(c.end - c.start).toFixed(1)}s
                    </span>
                  )}
                </div>
                <div className="cue-main">
                  <input
                    className="cue-text"
                    value={c.text}
                    aria-label={`第 ${i + 1} 句`}
                    onFocus={() => {
                      setSelected(i);
                      setTyping(i);
                      setTypingSub(false);
                      lastSnap.current = 0;
                      focusText.current = { i, start: c.start, text: c.text, count: cues.length, row: "text" };
                    }}
                    onBlur={() => {
                      setTyping((t) => (t === i ? null : t));
                      finishTyping(i);
                    }}
                    onKeyDown={(e) => onLineKey(e, i)}
                    onChange={(e) => edit(i, e.target.value)}
                    onSelect={(e) => {
                      caret.current = { i, pos: caretAt(e.currentTarget), row: "text" };
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      // 點字幕文字：影片跳到這一句，但不打斷正在播放的同一句
                      if (i !== active) seekTo(cues[i].start + 0.01);
                    }}
                  />
                  {twoRows && (
                    <input
                      className="cue-text sub"
                      value={c.sub ?? ""}
                      aria-label={`第 ${i + 1} 句的第二行`}
                      placeholder="（沒有第二行）"
                      onFocus={() => {
                        setSelected(i);
                        setTyping(i);
                        setTypingSub(true);
                        lastSnap.current = 0;
                        focusText.current = { i, start: c.start, text: c.sub ?? "", count: cues.length, row: "sub" };
                      }}
                      onBlur={() => {
                        setTyping((t) => (t === i ? null : t));
                        finishTyping(i);
                      }}
                      onKeyDown={(e) => onLineKey(e, i, "sub")}
                      onChange={(e) => edit(i, e.target.value, "sub")}
                      onSelect={(e) => {
                        caret.current = { i, pos: caretAt(e.currentTarget), row: "sub" };
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (i !== active) seekTo(cues[i].start + 0.01);
                      }}
                    />
                  )}
                  {expand ? (
                    <div className="check-box">
                      <p className="why">{r && !r.resolved && r.reason ? r.reason : c.langUnsure ? "分不出這句講的是哪種語言，按左邊的語言標籤可以換" : "AI 覺得這個寫法比較合理，但沒有十足把握"}</p>
                      {others.length > 0 && <p className="heard">其他聽法：{others.map((t) => `「${t}」`).join("")}</p>}
                      <div className="check-actions">
                        <button type="button" className="btn small" title={`快捷鍵：${keyOf("playAround")}`} onClick={(e) => (e.stopPropagation(), setSelected(i), playAround(i))}>
                          ▶ 聽這句
                        </button>
                        <button type="button" className="btn small primary" title={`快捷鍵：${keyOf("acceptSuggestion")}`} onClick={(e) => (e.stopPropagation(), confirm(i))}>
                          沒問題
                        </button>
                        <span className="tip">聽起來不對就直接改上面的字</span>
                      </div>
                    </div>
                  ) : (
                    here &&
                    r?.status === "fixed" &&
                    !r.resolved &&
                    r.original !== c.text && (
                      <p className="ai-note">
                        AI 改過，原本聽成「{r.original}」{r.reason ? `・${r.reason}` : ""}
                      </p>
                    )
                  )}
                </div>
                <div className="cue-actions">
                  <button
                    type="button"
                    className={`icon-btn mark-btn ${c.marked ? "on" : ""}`}
                    title={c.marked ? "改好了，拿掉標記" : `標記之後回來看（${keyOf("toggleMark")}）`}
                    aria-label={c.marked ? "改好了，拿掉標記" : "標記之後回來看"}
                    aria-pressed={!!c.marked}
                    onClick={(e) => (e.stopPropagation(), markAt(i))}
                  >
                    {c.marked ? "✓" : "⚑"}
                  </button>
                  <button type="button" className="icon-btn" title="在游標的位置拆成兩句" aria-label="拆開" onClick={(e) => (e.stopPropagation(), splitAtCaret(i))}>
                    ✂︎
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="和下一句合併"
                    aria-label="和下一句合併"
                    disabled={i === cues.length - 1}
                    onClick={(e) => (e.stopPropagation(), merge(i))}
                  >
                    ⤓
                  </button>
                  <button type="button" className="icon-btn" title="刪掉這句" aria-label="刪掉這句" onClick={(e) => (e.stopPropagation(), remove(i))}>
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {corrCount > 0 && (
          <div className="cue-panel-foot">
            <span>這次改了 {corrCount} 處，已記進修正紀錄。</span>
            <button type="button" className="link-btn" onClick={() => void exportCorrections()}>
              匯出修正紀錄
            </button>
          </div>
        )}
      </div>
      )}
    </div>
  );
}
