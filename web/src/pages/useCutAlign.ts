// SubtitlePreview 的鏡頭切點對齊狀態與自動對齊流程
import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { etaText, readyFor, scannedSeconds, snapWithTable } from "../lib/cutscan";
import type { ProofCue } from "../lib/proofread";
import type { Action } from "../lib/shortcuts";
import { breakpoints, detectCuts, searchRanges, snapToCuts } from "../lib/shotcut";
import type { CutScanView } from "../lib/useCutScan";
import { type AutoAlignState, CUT_KEY, type CutOpt, loadCutOpt } from "./previewHelpers";

export function useCutAlign({
  cues,
  cuesRef,
  url,
  media,
  minDuration,
  cutScan,
  autoAlign,
  aligned,
  onAligned,
  typing,
  stopAt,
  stopStart,
  history,
  commit,
  onChange,
  keyOf,
}: {
  cues: ProofCue[];
  cuesRef: MutableRefObject<ProofCue[]>;
  url: string;
  media: MutableRefObject<(HTMLVideoElement & HTMLAudioElement) | null>;
  minDuration: number;
  cutScan?: CutScanView;
  autoAlign: boolean;
  aligned: boolean;
  onAligned?: (n: number) => void;
  typing: number | null;
  stopAt: number | null;
  stopStart: MutableRefObject<number>;
  history: MutableRefObject<{ undo: ProofCue[][]; redo: ProofCue[][] }>;
  commit: (next: ProofCue[]) => void;
  onChange: (c: ProofCue[]) => void;
  keyOf: (a: Action) => string;
}) {
  const [cutOpt, setCutOpt] = useState<CutOpt>(() => loadCutOpt());
  const [cutRun, setCutRun] = useState<{ progress: number; abort: AbortController } | null>(null);
  const [cutMsg, setCutMsg] = useState<string | null>(null);
  const [auto, setAuto] = useState<AutoAlignState>(null);
  const autoDone = useRef(false);
  /** 人自己調過時間 */
  const timesTouched = useRef(false);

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

  return {
    cutOpt,
    cutRun,
    cutMsg,
    auto,
    timesTouched,
    table,
    scanStatus,
    tableUsable,
    scanning,
    scanPct,
    updateCutOpt,
    alignToCuts,
    keepStop,
    undoAuto,
  };
}
