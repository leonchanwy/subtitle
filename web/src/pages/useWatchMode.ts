// SubtitlePreview 的「看一遍」自動暫停、播放與改字互動 hook
import { type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction, useEffect, useMemo, useRef } from "react";
import type { Issue } from "../lib/checks";
import type { Suspect } from "../lib/pipeline/suspect";
import { type ProofCue, confirmCue, loadSpeed, needsCheck } from "../lib/proofread";
import { splitSpoken } from "../lib/splitTime";
import type { Word } from "../lib/transcribe";
import type { CutScanView } from "../lib/useCutScan";
import { lineAt, loadWatchSpeed, stopCrossed, stopFrom, stopKey, stopsFor } from "../lib/watch";
import { IDLE, type WatchLog, addSeconds, noteLine } from "../lib/watchLog";
import { saveWatched } from "../lib/work";
import type { PendingNames } from "./NamesPanel";
import type { WatchNext } from "./WatchPanel";
import { playMedia } from "./previewHelpers";

export type WatchConfig = {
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

export function useWatchMode({
  file,
  cues,
  cuesRef,
  words,
  cutScan,
  watch,
  watching,
  media,
  mediaError,
  fallback,
  playing,
  time,
  speedRef,
  setSpeedState,
  stopWatch,
  seekTo,
  playRange,
  setSelected,
  commit,
  remove,
  noteCorrection,
  stopAt,
  setStopAt,
  editing,
  setEditing,
  watchEdit,
  begun,
  setBegun,
  ended,
  setEnded,
  sawAll,
  seenRef,
  toldSeen,
  stoppedAt,
  stopStart,
  reviewing,
  lastT,
  watchTick,
  watchEnd,
}: {
  file: File;
  cues: ProofCue[];
  cuesRef: MutableRefObject<ProofCue[]>;
  words?: Word[];
  cutScan?: CutScanView;
  watch?: WatchConfig;
  watching: boolean;
  media: MutableRefObject<(HTMLVideoElement & HTMLAudioElement) | null>;
  mediaError: string | null;
  fallback: Blob | null;
  playing: boolean;
  time: number;
  speedRef: MutableRefObject<number>;
  setSpeedState: Dispatch<SetStateAction<number>>;
  stopWatch: MutableRefObject<(() => void) | null>;
  seekTo: (t: number) => void;
  playRange: (from: number, to: number) => void;
  setSelected: Dispatch<SetStateAction<number>>;
  commit: (next: ProofCue[]) => void;
  remove: (i: number) => void;
  noteCorrection: (i: number, from: string, to: string) => void;
  stopAt: number | null;
  setStopAt: Dispatch<SetStateAction<number | null>>;
  editing: number | null;
  setEditing: Dispatch<SetStateAction<number | null>>;
  watchEdit: MutableRefObject<number | null>;
  begun: boolean;
  setBegun: Dispatch<SetStateAction<boolean>>;
  ended: boolean;
  setEnded: Dispatch<SetStateAction<boolean>>;
  sawAll: boolean;
  seenRef: MutableRefObject<number>;
  toldSeen: MutableRefObject<number>;
  stoppedAt: MutableRefObject<number>;
  stopStart: MutableRefObject<number>;
  reviewing: MutableRefObject<boolean>;
  lastT: MutableRefObject<number>;
  watchTick: MutableRefObject<(el: HTMLMediaElement) => void>;
  watchEnd: MutableRefObject<() => void>;
}) {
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
  const watchAt = Math.min(cues.length - 1, editing ?? stopAt ?? lineAt(cues, time));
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

  return {
    stops,
    dead,
    undone,
    watchAt,
    watchKeyRef,
    watchGo,
    watchStartEdit,
    watchEndEdit,
    watchSave,
    watchReplace,
    watchSplit,
    watchLang,
    watchAgain,
    watchBack,
    watchLeft,
    watchNextStop,
    watchPlay,
  };
}
