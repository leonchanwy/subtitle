import { useCallback, useEffect, useRef, useState } from "react";
import { Segmented } from "../components";
import ShortOverlay from "../ShortOverlay";
import type { Card } from "../lib/cards";
import type { ShortLook } from "../lib/shortStyle";
import { displayLength, mergeCues, splitCue } from "../lib/presets";
import type { ReviewedCue } from "../lib/review";
import { LANG_LABEL, LANG_NAME, nextLang } from "../lib/lang";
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

/** 在某個時間點把一句切成兩句，文字依時間比例分 */
export function splitCueAt(c: ReviewedCue, t: number): [ReviewedCue, ReviewedCue] | null {
  if (t <= c.start + 0.05 || t >= c.end - 0.05) return null;
  const chars = [...c.text];
  const at = Math.round(chars.length * ((t - c.start) / (c.end - c.start)));
  const r = splitCue(c, Math.min(chars.length - 1, Math.max(1, at)));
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

export const needsCheck = (c: ReviewedCue) => (!!c.review && !c.review.resolved && c.review.status === "unsure") || !!c.langUnsure;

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
  fresh = false,
}: {
  file: File;
  cues: ReviewedCue[];
  onChange: (c: ReviewedCue[]) => void;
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
  /** 進到校對時自動把字幕貼齊鏡頭切換（短片預設開） */
  autoAlign?: boolean;
  /** 字幕還是程式產生的、使用者還沒改過（只有這時候才自動對齊，避免蓋掉使用者改的地方） */
  fresh?: boolean;
}) {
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
  const [time, setTime] = useState(0);
  const [aspect, setAspect] = useState(kind === "short" ? 9 / 16 : 16 / 9);
  const [selected, setSelected] = useState(0);
  const [onlyFlags, setOnlyFlags] = useState(false);
  const [panel, setPanel] = useState<"none" | "keys" | "look" | "cuts">("none");
  const [cutOpt, setCutOpt] = useState(() => loadCutOpt());
  const [cutRun, setCutRun] = useState<{ progress: number; abort: AbortController } | null>(null);
  const [cutMsg, setCutMsg] = useState<string | null>(null);
  /** 自動對齊鏡頭的結果（一行說明；applied 時可以復原） */
  const [auto, setAuto] = useState<{ phase: "waiting" | "applied" | "note"; text: string; before?: ReviewedCue[]; after?: ReviewedCue[] } | null>(null);
  const autoDoneFor = useRef<ReviewedCue[] | null>(null);
  const [stored, setStored] = useState<StoredShortcuts | null>(() => loadShortcuts());
  const [kysError, setKysError] = useState<string | null>(null);
  const bindings: Bindings = stored?.bindings ?? DEFAULT_BINDINGS;
  const caret = useRef<{ i: number; pos: number } | null>(null);
  /** 正在打字的那一句；null = 瀏覽（用快捷鍵） */
  const [typing, setTyping] = useState<number | null>(null);
  /** 切開或合併之後，下一次畫面更新要把游標放到哪裡 */
  const pendingFocus = useRef<{ i: number; pos: number } | null>(null);
  const lastSnap = useRef(0);
  const history = useRef<{ undo: ReviewedCue[][]; redo: ReviewedCue[][] }>({ undo: [], redo: [] });
  const cuesRef = useRef(cues);
  cuesRef.current = cues;

  /** 改字幕：先把現在的狀態放進復原清單 */
  const commit = useCallback(
    (next: ReviewedCue[]) => {
      history.current.undo.push(cuesRef.current);
      if (history.current.undo.length > 200) history.current.undo.shift();
      history.current.redo = [];
      onChange(next);
    },
    [onChange],
  );

  // 播放時用 requestAnimationFrame 更新時間，字幕切換比較準
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setTime(el.currentTime);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onSeek = () => setTime(el.currentTime);
    el.addEventListener("play", onPlay);
    el.addEventListener("seeked", onSeek);
    el.addEventListener("timeupdate", onSeek);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("seeked", onSeek);
      el.removeEventListener("timeupdate", onSeek);
    };
  }, [url]);

  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    focusLine(f.i, f.pos);
  });

  const active = findCue(cues, time);
  const shown = active >= 0 ? cues[active] : null;
  const flagged = cues.map((c, i) => (needsCheck(c) ? i : -1)).filter((i) => i >= 0);
  const reviewed = cues.some((c) => c.review);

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
    if (!needsCheck(cues[jumpTo.i])) setOnlyFlags(false);
    seek(jumpTo.i);
  }, [jumpTo?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = () => (active >= 0 ? active : Math.min(selected, cues.length - 1));
  const target = () => (selected >= 0 && selected < cues.length ? selected : current());

  function edit(i: number, text: string) {
    // 打字時每停一下（超過 1 秒）存一次，復原可以一段一段回去
    const now = Date.now();
    if (now - lastSnap.current > 1000) snapshot();
    lastSnap.current = now;
    media.current?.pause();
    const next = cues.slice();
    next[i] = { ...next[i], text };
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

  // 自動對齊鏡頭（短片預設）：等切點表涵蓋字幕的範圍，再把斷點貼到附近的切鏡頭。
  // 只在字幕還是程式產生、使用者還沒改過時套用；使用者先改了就不自動套用，免得蓋掉。
  useEffect(() => {
    if (!autoAlign || !cutScan) return;
    if (!fresh) {
      setAuto((a) => (a?.phase === "waiting" ? { phase: "note", text: "你已經改過字幕，所以沒有自動貼齊鏡頭；要的話打開「對齊鏡頭」按一下。" } : a));
      return;
    }
    if (!cues.length || cues === autoDoneFor.current) return;
    if (scanStatus === "skipped" || (scanStatus === "failed" && !readyFor(table, cues, cutOpt.maxMove))) {
      autoDoneFor.current = cues;
      setAuto({ phase: "note", text: `${cutScan.note ?? "沒辦法分析這個檔案的畫面。"}所以沒有自動對齊鏡頭。` });
      return;
    }
    if (!readyFor(table, cues, cutOpt.maxMove)) {
      setAuto((a) => (a?.phase === "waiting" ? a : { phase: "waiting", text: "鏡頭分析好就會自動把字幕貼齊鏡頭切換。" }));
      return;
    }
    autoDoneFor.current = cues;
    const r = snapWithTable(cues, table!, { maxMove: cutOpt.maxMove, minDuration });
    if (!r.changed) {
      setAuto({ phase: "note", text: "鏡頭分析好了，字幕附近沒有需要貼齊的鏡頭切換。" });
      return;
    }
    commit(r.cues);
    setAuto({ phase: "applied", text: `已把 ${r.changed} 句貼齊鏡頭切換`, before: cues, after: r.cues });
  }, [autoAlign, fresh, cues, scanStatus, table]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 復原自動對齊：回到對齊前（只在之後還沒改過時可以按） */
  function undoAuto() {
    if (!auto?.before || cuesRef.current !== auto.after) return;
    const u = history.current.undo;
    if (u[u.length - 1] === auto.before) {
      u.pop();
      history.current.redo.push(cuesRef.current);
    }
    onChange(auto.before);
    setAuto({ phase: "note", text: "已復原，字幕回到自動對齊前。" });
  }

  /** 只播這一句，播完停下 */
  function playCue(i: number) {
    const el = media.current;
    const c = cues[i];
    if (!c || !el) return;
    seekTo(c.start + 0.01);
    el.playbackRate = 1;
    void el.play().catch(() => {});
    const stopAt = c.end;
    const onTime = () => {
      if (el.currentTime >= stopAt || el.paused) {
        if (el.currentTime >= stopAt) el.pause();
        el.removeEventListener("timeupdate", onTime);
      }
    };
    el.addEventListener("timeupdate", onTime);
  }
  function snapshot() {
    history.current.undo.push(cuesRef.current);
    if (history.current.undo.length > 200) history.current.undo.shift();
    history.current.redo = [];
  }
  function focusLine(i: number, pos: number | "end" = 0) {
    const input = list.current?.querySelector<HTMLInputElement>(`[data-i="${i}"] .cue-text`);
    if (!input) return;
    input.focus();
    const chars = [...input.value];
    const p = pos === "end" ? chars.length : Math.min(pos, chars.length);
    const u = chars.slice(0, p).join("").length; // 換成 UTF-16 位置
    input.setSelectionRange(u, u);
  }
  /** 像文字編輯器：Enter 從游標處切成下一句 */
  function splitAt(i: number, pos: number) {
    const c = cues[i];
    const r = splitCue(c, pos);
    if (!r) return false;
    const next = cues.slice();
    // AI 的標記留在前半句
    next.splice(i, 1, { ...c, ...r[0] }, { start: r[1].start, end: r[1].end, text: r[1].text });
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
    const m = mergeCues(a, b);
    const next = cues.slice();
    next.splice(i - 1, 2, { ...m, review: a.review ?? b.review });
    commit(next);
    setSelected(i - 1);
    pendingFocus.current = { i: i - 1, pos: [...m.text].length - [...b.text].length };
    return true;
  }
  function onLineKey(e: React.KeyboardEvent<HTMLInputElement>, i: number) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 中文輸入法選字中
    const input = e.currentTarget;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const pos = [...input.value.slice(0, start)].length;
    const len = [...input.value].length;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && mod) {
      e.preventDefault();
      if (cues[i]?.review && !cues[i].review!.resolved) resolve(i, "accepted");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (start === end && pos > 0 && pos < len) splitAt(i, pos);
      else if (i + 1 < cues.length) {
        // 在句尾按 Enter：這句改好了，到下一句，並播出來給你聽
        setSelected(i + 1);
        focusLine(i + 1, "end");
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
      if (joinWithPrev(i)) e.preventDefault();
      return;
    }
    if (e.key === "Delete" && start === end && pos === len && i + 1 < cues.length) {
      e.preventDefault();
      joinWithPrev(i + 1);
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
        focusLine(to, back ? "end" : 0);
      }
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !mod && !e.altKey) {
      const to = e.key === "ArrowUp" ? i - 1 : i + 1;
      if (to < 0 || to >= cues.length) return;
      e.preventDefault();
      setSelected(to);
      seekTo(cues[to].start + 0.01);
      focusLine(to, pos);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      input.blur();
      return;
    }
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      run(e.shiftKey ? "redo" : "undo");
      pendingFocus.current = { i: Math.min(i, cuesRef.current.length - 1), pos };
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
    next.splice(i, 2, mergeCues(cues[i], cues[i + 1]));
    commit(next);
    setSelected(i);
  }
  function splitAtCaret(i: number) {
    const c = cues[i];
    const at = caret.current?.i === i ? caret.current.pos : Math.ceil([...c.text].length / 2);
    const r = splitCue(c, at);
    if (!r) return;
    const next = cues.slice();
    next.splice(i, 1, ...r);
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
  function resolve(i: number, how: "accepted" | "kept") {
    const c = cues[i];
    if (!c?.review) return;
    const text = how === "accepted" ? c.review.suggestion : c.review.original;
    const next = cues.slice();
    next[i] = { ...c, text, review: { ...c.review, resolved: how } };
    commit(next);
  }
  function setEdge(which: "start" | "end") {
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
          el.playbackRate = 1;
          if (el.paused) void el.play().catch(() => {});
          else el.pause();
        }
        break;
      case "shuttleRight":
        if (el) {
          if (el.paused) {
            el.playbackRate = 1;
            void el.play().catch(() => {});
          } else el.playbackRate = Math.min(8, el.playbackRate * 2);
        }
        break;
      case "shuttleLeft":
        // 瀏覽器不能倒著播，改成每按一次往回跳 2 秒
        if (el) {
          el.playbackRate = 1;
          seekTo(el.currentTime - 2);
        }
        break;
      case "stop":
        if (el) {
          el.pause();
          el.playbackRate = 1;
        }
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
        const r = splitCueAt(cues[i], time);
        if (!r) break;
        const next = cues.slice();
        next.splice(i, 1, ...r);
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
          onChange(prev);
        }
        break;
      }
      case "redo": {
        const nxt = history.current.redo.pop();
        if (nxt) {
          history.current.undo.push(cuesRef.current);
          onChange(nxt);
        }
        break;
      }
      case "acceptSuggestion":
        resolve(target(), "accepted");
        break;
      case "keepOriginal":
        resolve(target(), "kept");
        break;
    }
  }
  const runRef = useRef(run);
  runRef.current = run;

  // 鍵盤：在清單或影片上都可以用；正在打字時只接 Esc 和 Enter
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typingNow = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (typingNow) return; // 打字中：每一句的輸入框自己處理按鍵
      if (document.querySelector(".drawer")) return; // API key 面板開著
      const a = actionFor(e, bindings);
      if (!a) return;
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
  const rows = cues.map((c, i) => ({ c, i })).filter(({ c }) => !onlyFlags || needsCheck(c));

  return (
    <div className={`preview-wrap ${aspect < 1 ? "vertical" : ""}`}>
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
              controls
              playsInline
              preload="metadata"
              onError={onMediaError}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                setLoaded(true);
                // 只有聲音、沒有畫面能解碼時，videoWidth 會是 0
                if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
                else onMediaError();
              }}
            />
          ) : (
            <>
              <div className="audio-note">{fallback ? "只播聲音：邊聽邊看斷點" : "只有聲音的檔案：邊聽邊看斷點"}</div>
              <audio ref={media} src={url || undefined} controls preload="metadata" onError={onMediaError} onLoadedMetadata={() => setLoaded(true)} />
            </>
          )}
          {look.safeArea && (
            <div className="safe-area" aria-hidden>
              <span>短影片平台的按鈕和說明文字會蓋住這裡</span>
            </div>
          )}
          {overlay && <ShortOverlay look={overlay.look} cards={overlay.cards} time={time} roles={overlay.roles} />}
          {!overlay && shown && (
            <div className={`sub-overlay look-${look.look}`} style={{ bottom: `${look.position}%`, fontSize: `max(14px, ${look.size}cqh)` }} data-testid="sub-overlay">
              <span>{shown.text}</span>
            </div>
          )}
        </div>
        <div className="key-hints" aria-label="常用快捷鍵">
          {typing !== null ? (
            <>
              <span className="mode-tag">改字中</span>
              <span>
                <kbd>↩</kbd> 從游標切開
              </span>
              <span>
                開頭按 <kbd>⌫</kbd> 併到上一句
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
                <kbd>{keyOf("prevCue")}</kbd>
                <kbd>{keyOf("nextCue")}</kbd> 上／下一句
              </span>
              <span>
                <kbd>{keyOf("editText")}</kbd> 改字
              </span>
              <span>
                <kbd>{keyOf("split")}</kbd> 在播放點切開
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
        {auto && (
          <p className={`auto-cut-msg ${auto.phase}`} role="status">
            {auto.text}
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
            <p className="hint">Premiere 的「鍵盤快速鍵」視窗可以匯出 .kys 檔。瀏覽器不能倒著播，倒退鍵改成每按一次往回 2 秒。</p>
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

      <div className="cue-panel">
        <div className="cue-panel-head">
          <strong>{cues.length} 句</strong>
          {reviewed && (
            <button type="button" className={`chip-btn ${onlyFlags ? "on" : ""}`} onClick={() => setOnlyFlags(!onlyFlags)}>
              {flagged.length ? `只看要確認的（${flagged.length}）` : "全部確認完了 ✓"}
            </button>
          )}
        </div>
        <div className="cue-list" ref={list} role="list">
          {rows.map(({ c, i }) => {
            const len = displayLength(c.text);
            const long = len > maxChars;
            const r = c.review;
            return (
              <div
                key={`${i}-${c.start}`}
                data-i={i}
                role="listitem"
                className={`cue-row ${i === active ? "playing" : ""} ${i === selected ? "selected" : ""} ${r && !r.resolved ? `flag-${r.status}` : c.langUnsure ? "flag-unsure" : ""}`}
                onClick={() => seek(i)}
              >
                <div className="cue-meta">
                  <span className="time">{fmt(c.start)}</span>
                  {c.lang && (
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
                  <span className={`len ${long ? "over" : ""}`} title={long ? `超過 ${maxChars} 字` : undefined}>
                    {len} 字 · {(c.end - c.start).toFixed(1)}s
                  </span>
                </div>
                <div className="cue-main">
                  <input
                    className="cue-text"
                    value={c.text}
                    aria-label={`第 ${i + 1} 句`}
                    onFocus={() => {
                      setSelected(i);
                      setTyping(i);
                      lastSnap.current = 0;
                    }}
                    onBlur={() => setTyping((t) => (t === i ? null : t))}
                    onKeyDown={(e) => onLineKey(e, i)}
                    onChange={(e) => edit(i, e.target.value)}
                    onSelect={(e) => {
                      caret.current = { i, pos: [...e.currentTarget.value.slice(0, e.currentTarget.selectionStart ?? 0)].length };
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      // 點字幕文字：影片跳到這一句，但不打斷正在播放的同一句
                      if (i !== active) seekTo(cues[i].start + 0.01);
                    }}
                  />
                  {r && !r.resolved && (
                    <div className={`review-note ${r.status}`}>
                      {r.status === "fixed" ? (
                        <>
                          <span className="review-badge">AI 改過</span>
                          <span className="review-text">
                            原本「<s>{r.original}</s>」・{r.reason}
                          </span>
                          <button type="button" className="link-btn" onClick={(e) => (e.stopPropagation(), resolve(i, "kept"))}>
                            還原
                          </button>
                          <button type="button" className="link-btn" onClick={(e) => (e.stopPropagation(), resolve(i, "accepted"))}>
                            沒問題
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="review-badge">要確認</span>
                          <span className="review-text">
                            {r.suggestion === r.original ? "AI 沒改，請聽一下這句" : `AI 沒把握，先用了它的寫法・原本「${r.original}」`}
                            {r.alt && r.alt !== r.suggestion && r.alt !== r.original ? `・另一家聽到「${r.alt}」` : ""}・{r.reason}
                          </span>
                          <button type="button" className="link-btn" title={`快捷鍵：${keyOf("keepOriginal")}`} onClick={(e) => (e.stopPropagation(), resolve(i, "kept"))}>
                            改回原文
                          </button>
                          <button type="button" className="link-btn" title={`快捷鍵：${keyOf("acceptSuggestion")}`} onClick={(e) => (e.stopPropagation(), resolve(i, "accepted"))}>
                            沒問題
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="cue-actions">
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
      </div>
    </div>
  );
}
