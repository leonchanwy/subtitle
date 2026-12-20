// 選好影片就在背景分析鏡頭切換。回傳目前的狀態，給校對步驟用。

import { useEffect, useRef, useState } from "react";
import { loadCuts, saveCuts } from "./cutCache";
import { chooseWorkers, CutScanner, isVideoFile, type ScanState } from "./cutscan";

export type CutScanView = ScanState & { pause: () => void; resume: () => void };

const IDLE: ScanState = { status: "idle", progress: 0, etaSec: null, table: null };

type BatteryLike = { charging: boolean };

export function useCutScan(file: File | null): CutScanView {
  const [state, setState] = useState<ScanState>(IDLE);
  const scanner = useRef<CutScanner | null>(null);

  useEffect(() => {
    setState(IDLE);
    if (!file) return;
    if (!isVideoFile(file)) {
      setState({ ...IDLE, status: "skipped", note: "這是音檔，沒有畫面可以分析鏡頭。" });
      return;
    }
    // 瀏覽器不支援 Worker 或 WebCodecs（例如很舊的瀏覽器、測試環境）：不分析，對齊時退回舊做法
    if (typeof Worker === "undefined" || typeof VideoDecoder === "undefined") {
      setState({ ...IDLE, status: "failed", note: "這個瀏覽器不支援在背景分析畫面。" });
      return;
    }
    let cancelled = false;
    let s: CutScanner | null = null;
    const onVis = () => s?.setHidden(document.hidden);
    void (async () => {
      // 用電池（沒有插電）時只用 1 個 worker
      let onBattery = false;
      try {
        const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
        if (nav.getBattery) onBattery = !(await nav.getBattery()).charging;
      } catch {
        // 讀不到電池狀態就當作有插電
      }
      if (cancelled) return;
      s = new CutScanner(file, {
        workers: chooseWorkers(navigator.hardwareConcurrency, onBattery),
        cache: { load: loadCuts, save: saveCuts },
        onState: (st) => {
          if (!cancelled) setState(st);
        },
      });
      scanner.current = s;
      s.setHidden(document.hidden);
      document.addEventListener("visibilitychange", onVis);
      void s.start();
    })();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      s?.cancel();
      scanner.current = null;
    };
  }, [file]);

  return { ...state, pause: () => scanner.current?.pause(), resume: () => scanner.current?.resume() };
}
