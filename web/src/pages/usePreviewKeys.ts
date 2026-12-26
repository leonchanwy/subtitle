// SubtitlePreview 的全域快捷鍵派發、鍵盤監聽與 .kys 匯入 hook
import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef } from "react";
import type { ProofCue } from "../lib/proofread";
import { stepSpeed } from "../lib/proofread";
import { type Action, type Bindings, type StoredShortcuts, actionFor, parseKys, saveShortcuts } from "../lib/shortcuts";
import type { Word } from "../lib/transcribe";
import { type WatchLog, redoLines, undoLines } from "../lib/watchLog";
import { type AutoAlignState, FPS, WATCH_ACTIONS, findCue, playMedia, splitCueAt } from "./previewHelpers";
import type { WatchConfig } from "./useWatchMode";

export function usePreviewKeys({
  media,
  stopWatch,
  speed,
  setSpeed,
  time,
  cues,
  cuesRef,
  active,
  flagged,
  queue,
  words,
  history,
  undone,
  auto,
  onAligned,
  watch,
  watchingRef,
  watchKeyRef,
  bindings,
  setStored,
  setKysError,
  setSelected,
  commit,
  onChange,
  keepStop,
  current,
  target,
  seek,
  seekTo,
  jumpPlay,
  markAt,
  gotoMark,
  playAround,
  playCue,
  merge,
  setEdge,
  remove,
  focusLine,
  confirm,
}: {
  media: MutableRefObject<(HTMLVideoElement & HTMLAudioElement) | null>;
  stopWatch: MutableRefObject<(() => void) | null>;
  speed: number;
  setSpeed: (v: number) => void;
  time: number;
  cues: ProofCue[];
  cuesRef: MutableRefObject<ProofCue[]>;
  active: number;
  flagged: number[];
  queue: number[];
  words?: Word[];
  history: MutableRefObject<{ undo: ProofCue[][]; redo: ProofCue[][] }>;
  undone: MutableRefObject<WatchLog["lines"]>;
  auto: AutoAlignState;
  onAligned?: (n: number) => void;
  watch?: WatchConfig;
  watchingRef: MutableRefObject<boolean>;
  watchKeyRef: MutableRefObject<(e: KeyboardEvent) => boolean>;
  bindings: Bindings;
  setStored: Dispatch<SetStateAction<StoredShortcuts | null>>;
  setKysError: Dispatch<SetStateAction<string | null>>;
  setSelected: Dispatch<SetStateAction<number>>;
  commit: (next: ProofCue[]) => void;
  onChange: (c: ProofCue[]) => void;
  keepStop: (next: ProofCue[]) => void;
  current: () => number;
  target: () => number;
  seek: (i: number) => void;
  seekTo: (t: number) => void;
  jumpPlay: (dir: 1 | -1) => void;
  markAt: (i: number) => void;
  gotoMark: (dir: 1 | -1) => void;
  playAround: (i: number) => void;
  playCue: (i: number) => void;
  merge: (i: number) => void;
  setEdge: (which: "start" | "end") => void;
  remove: (i: number) => void;
  focusLine: (i: number, pos?: number | "end") => void;
  confirm: (i: number, play?: boolean) => number;
}) {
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
  }, [bindings]); // eslint-disable-line react-hooks/exhaustive-deps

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

  return { run, loadKys };
}
