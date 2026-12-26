import { useCallback, useEffect, useRef, useState } from "react";
import ShortOverlay from "../ShortOverlay";
import WatchPanel from "./WatchPanel";
import { IconPlay } from "../icons";
import { lineAt, loadWatchSpeed, nextSpeed, saveWatchSpeed } from "../lib/watch";
import { watchSays } from "../lib/watchLog";
import { usePanelFrame } from "../lib/panelFrames";
import type { PremiereLink } from "../lib/premiereLink";
import type { Card } from "../lib/cards";
import type { ShortLook } from "../lib/shortStyle";
import { mergeCues } from "../lib/presets";
import { splitSpoken } from "../lib/splitTime";
import type { Word } from "../lib/transcribe";
import type { Glossary } from "../lib/glossary";
import { downloadText } from "../lib/srt";
import {
  type GlossarySuggestion,
  type ProofCue,
  SPEEDS,
  confirmCue,
  correctionsCsv,
  isMedium,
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
  suggestGlossary,
  toggleMark,
} from "../lib/proofread";
import { nextLang } from "../lib/lang";
import { hasRows, isBlank, pullSub, pushSub, rowsText, splitFromSub } from "../lib/twoRows";
import type { CutScanView } from "../lib/useCutScan";
import { type Action, type Bindings, DEFAULT_BINDINGS, type StoredShortcuts, formatBinding, loadShortcuts } from "../lib/shortcuts";
import { PreviewControls } from "./PreviewControls";
import { PreviewCueList } from "./PreviewCueList";
import { type PreviewLook, type Row, type View, findCue, isVideoFile, playMedia, speedLabel } from "./previewHelpers";
import { useCutAlign } from "./useCutAlign";
import { usePreviewKeys } from "./usePreviewKeys";
import { type WatchConfig, useWatchMode } from "./useWatchMode";

export { type LookId, type PreviewLook, LOOKS, defaultLook, loadLook, saveLook, findCue, splitCueAt } from "./previewHelpers";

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
  /** 從 Premiere 來的只有聲音：每一句跟面板要一格畫面 */
  frames?: PremiereLink | null;
  /** 「看一遍」：像看片一樣播，播到要看的句子自動停；沒給就是整份清單 */
  watch?: WatchConfig;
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
  const [stored, setStored] = useState<StoredShortcuts | null>(() => loadShortcuts());
  const [kysError, setKysError] = useState<string | null>(null);
  const bindings: Bindings = stored?.bindings ?? DEFAULT_BINDINGS;
  const keyOf = (a: Action) => (bindings[a][0] ? formatBinding(bindings[a][0]) : "—");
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

  const cut = useCutAlign({ cues, cuesRef, url, media, minDuration, cutScan, autoAlign, aligned, onAligned, typing, stopAt, stopStart, history, commit, onChange, keyOf });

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
    cut.timesTouched.current = true;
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

  const wm = useWatchMode({
    file, cues, cuesRef, words, cutScan, watch, watching, media, mediaError, fallback, playing, time, speedRef, setSpeedState, stopWatch, seekTo, playRange, setSelected, commit, remove, noteCorrection, stopAt, setStopAt, editing, setEditing, watchEdit, begun, setBegun, ended, setEnded, sawAll, seenRef, toldSeen, stoppedAt, stopStart, reviewing, lastT, watchTick, watchEnd,
  });
  const { run, loadKys } = usePreviewKeys({
    media, stopWatch, speed, setSpeed, time, cues, cuesRef, active, flagged, queue, words, history, undone: wm.undone, auto: cut.auto, onAligned, watch, watchingRef, watchKeyRef: wm.watchKeyRef, bindings, setStored, setKysError, setSelected, commit, onChange, keepStop: cut.keepStop, current, target, seek, seekTo, jumpPlay, markAt, gotoMark, playAround, playCue, merge, setEdge, remove, focusLine, confirm,
  });

  const setLookPart = (p: Partial<PreviewLook>) => onLook({ ...look, ...p });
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
              onClick={watching ? wm.watchGo : undefined}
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
            <button type="button" className="stage-play" aria-label={begun ? "繼續播" : "開始看"} onMouseDown={(e) => e.preventDefault()} onClick={wm.watchGo} hidden={stopAt !== null || editing !== null || ended}>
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
            {(watching ? [...wm.stops.keys()] : flagged).map((i) => (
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
        <PreviewControls
          watching={watching} typing={typing} typingSub={typingSub} keyOf={keyOf} queueLength={queue.length} panel={panel} setPanel={setPanel} scanning={cut.scanning} scanStatus={cut.scanStatus} scanPct={cut.scanPct} cutScan={cutScan} video={video} tableUsable={cut.tableUsable} tableCutsLength={cut.table?.cuts.length ?? 0} auto={cut.auto} cues={cues} undoAuto={cut.undoAuto} markMsg={markMsg} glossHint={glossHint} glossAdded={glossAdded} onAddGlossary={onAddGlossary} setGlossAdded={setGlossAdded} setGlossHint={setGlossHint} overlayName={overlay ? { name: overlay.name } : undefined} look={look} setLookPart={setLookPart} autoAlign={autoAlign} cutOpt={cut.cutOpt} cutRun={cut.cutRun} cutMsg={cut.cutMsg} updateCutOpt={cut.updateCutOpt} alignToCuts={cut.alignToCuts} stored={stored} setStored={setStored} kysError={kysError} loadKys={loadKys} bindings={bindings}
        />
      </div>

      {watch ? (
        <WatchPanel
          cues={cues}
          at={wm.watchAt}
          playing={playing}
          begun={begun}
          finished={ended}
          stop={stopAt !== null && cues[stopAt] ? { why: wm.stops.get(stopAt) ?? "再聽一次看看", others: /^太長：[^；]*$/.test(wm.stops.get(stopAt) ?? "") ? [] : otherHearings(cues[stopAt]) } : null}
          editing={editing}
          left={wm.stops.size}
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
          onMain={wm.watchGo}
          onEdit={wm.watchStartEdit}
          onSave={wm.watchSave}
          onUse={(t) => {
            // 改字框開著的話先關掉，不然裡面的舊字之後又會蓋回來
            const i = wm.watchAt;
            wm.watchEndEdit();
            wm.watchReplace(i, t);
            if (wm.dead || reviewing.current) wm.watchNextStop(i);
            else wm.watchPlay(cues[i].start);
          }}
          onSplit={wm.watchSplit}
          onCancel={wm.watchEndEdit}
          onAgain={wm.watchAgain}
          onBack={wm.watchBack}
          onLeft={wm.watchLeft}
          onLang={wm.watchLang}
        />
      ) : (
        <PreviewCueList
          listRef={list} cues={cues} rows={rows} view={view} setView={setView} onlyMarks={onlyMarks} setOnlyMarks={setOnlyMarks} flaggedCount={flagged.length} mediumCount={medium.length} marksCount={marks.length} twoRows={twoRows} maxChars={maxChars} active={active} selected={selected} setSelected={setSelected} setTyping={setTyping} setTypingSub={setTypingSub} lastSnap={lastSnap} focusText={focusText} finishTyping={finishTyping} onLineKey={onLineKey} edit={edit} caret={caret} seek={seek} seekTo={seekTo} toggleLang={toggleLang} playAround={playAround} confirm={confirm} markAt={markAt} splitAtCaret={splitAtCaret} merge={merge} remove={remove} keyOf={keyOf} corrCount={corrCount} exportCorrections={exportCorrections}
        />
      )}
    </div>
  );
}
