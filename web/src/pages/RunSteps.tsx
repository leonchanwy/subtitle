// 做字幕時的進度：現在在哪一步、還有哪幾步、跑了多久。分頁標題也寫進度，切到別的分頁也看得到。
import { useEffect, useRef, useState } from "react";
import { Progress } from "../components";
import { IconCheck } from "../icons";

export type RunStage = "prepare" | "transcribe" | "relisten" | "judge";

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** third：有沒有再聽一次這一步；write：最後一步叫什麼，依停頓斷句沒有這一步就給 null */
export default function RunSteps({ stage, progress, label, third, write, canLeave }: { stage: RunStage; progress: number; label: string; third: boolean; write: string | null; /** 已經送出去、可以關掉分頁再回來拿 */ canLeave?: boolean }) {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setSec(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  const steps: { id: RunStage; label: string }[] = [
    { id: "prepare", label: "讀影片的聲音" },
    { id: "transcribe", label: "轉錄" },
    ...(third && write ? [{ id: "relisten" as const, label: "再聽一次" }] : []),
    ...(write ? [{ id: "judge" as const, label: write }] : []),
  ];
  const at = steps.findIndex((s) => s.id === stage);
  return (
    <div className="run-steps">
      <ol aria-label="做到哪一步">
        {steps.map((s, i) => (
          <li key={s.id} className={i < at ? "done" : i === at ? "active" : ""} aria-current={i === at ? "step" : undefined}>
            {i < at ? <IconCheck size={14} /> : <span className="dot" aria-hidden />}
            {s.label}
          </li>
        ))}
      </ol>
      <Progress value={progress} label={label} />
      <p className="hint">已經跑了 {clock(sec)}。{canLeave ? "可以去做別的事" : "可以去做別的事，但不要關掉這個分頁"}；做好會自動跳到校對，分頁標題也會寫「好了」。</p>
    </div>
  );
}

type WakeLock = { release(): Promise<void> };

/** 跑的時候：分頁標題寫進度、請電腦不要睡著；人在別的分頁時跑完，標題寫好了，回來就恢復 */
export function useRunSignals(running: boolean, progress: number, label: string | null, failed: boolean) {
  const title = useRef("");
  const was = useRef(false);
  useEffect(() => {
    if (running) {
      if (!was.current) title.current = document.title;
      was.current = true;
      document.title = `${Math.round(progress * 100)}% ${label ?? ""}`;
      return;
    }
    if (!was.current) return;
    was.current = false;
    const back = title.current;
    if (!document.hidden) {
      document.title = back;
      return;
    }
    document.title = failed ? "⚠ 字幕沒做完" : "✓ 字幕好了";
    const seen = () => {
      if (document.hidden) return;
      document.title = back;
      document.removeEventListener("visibilitychange", seen);
    };
    document.addEventListener("visibilitychange", seen);
  }, [running, progress, label, failed]);
  // 做到一半離開這一頁：標題還原
  useEffect(
    () => () => {
      if (was.current) document.title = title.current;
    },
    [],
  );
  useEffect(() => {
    if (!running) return;
    const api = (navigator as { wakeLock?: { request(t: "screen"): Promise<WakeLock> } }).wakeLock;
    let lock: WakeLock | null = null;
    let off = false;
    const take = () => {
      if (!document.hidden)
        api
          ?.request("screen")
          .then((l) => (off ? void l.release() : void (lock = l)))
          .catch(() => {});
    };
    take();
    // 切到別的分頁瀏覽器會放掉，回來再拿一次
    document.addEventListener("visibilitychange", take);
    return () => {
      off = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => {});
    };
  }, [running]);
}
