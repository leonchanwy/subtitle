// 做字幕時的進度：現在在哪一步、還有哪幾步、跑了多久。分頁標題也寫進度，切到別的分頁也看得到。
import { useEffect, useRef, useState } from "react";
import { Progress } from "../components";
import { IconBell, IconBellOff, IconCheck } from "../icons";
import { type NotifyState, askNotify, notify, notifyState } from "../lib/notify";

export type RunStage = "prepare" | "model" | "transcribe" | "relisten" | "judge";

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** third：有沒有再聽一次這一步；write：最後一步叫什麼，依停頓斷句沒有這一步就給 null */
export default function RunSteps({ stage, progress, label, third, write, canLeave, local }: { stage: RunStage; /** 算不出幾成是 null */ progress: number | null; label: string; third: boolean; write: string | null; /** 已經送出去、可以關掉分頁再回來拿 */ canLeave?: boolean; /** 這台電腦自己聽：多一步準備聽寫程式 */ local?: boolean }) {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setSec(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  const steps: { id: RunStage; label: string }[] = [
    { id: "prepare", label: "讀影片的聲音" },
    ...(local ? [{ id: "model" as const, label: "準備聽寫程式" }] : []),
    { id: "transcribe", label: local ? "這台電腦在聽" : "轉錄" },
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
      <p className="hint">已經跑了 {clock(sec)}。{canLeave ? "可以去做別的事" : "可以去做別的事，但不要關掉這個分頁"}。</p>
      <NotifyLine />
    </div>
  );
}

/** 做好會跳通知；還沒允許就給一顆鈕，被擋了就說改看哪裡 */
export function NotifyLine({ short }: { /** 只在能做什麼的時候出現：瀏覽器擋掉了就不說 */ short?: boolean } = {}) {
  const [state, setState] = useState<NotifyState>(() => notifyState());
  // 按「開始」時瀏覽器正在問要不要允許，回答完這裡跟著變
  useEffect(() => {
    if (state !== "ask") return;
    const t = setInterval(() => setState(notifyState()), 1000);
    return () => clearInterval(t);
  }, [state]);
  if (state === "ask")
    return (
      <button type="button" className="btn small notify-ask" onClick={() => void askNotify().then(setState)}>
        <IconBell size={16} />
        做好時通知我
      </button>
    );
  if (short) return null;
  return (
    <p className="hint notify-line">
      {state === "on" ? <IconBell size={16} /> : <IconBellOff size={16} />}
      {state === "on" ? "做好會跳通知。" : "這個瀏覽器不會跳通知；做好時分頁標題會寫「好了」。"}
    </p>
  );
}

type WakeLock = { release(): Promise<void> };

/** 跑的時候：分頁標題寫進度、請電腦不要睡著；人在別的分頁時跑完，標題寫好了，回來就恢復 */
export function useRunSignals(
  running: boolean,
  /** 算不出做到幾成就給 null */
  progress: number | null,
  label: string | null,
  failed: boolean,
  failedAt = "#/transcribe",
  /** 還沒好，是停下來等人按一下：標題和通知寫這個 */
  turn?: { mark: string; note: string },
) {
  const title = useRef("");
  const was = useRef(false);
  useEffect(() => {
    if (running) {
      if (!was.current) title.current = document.title;
      was.current = true;
      document.title = progress === null ? `${label ?? ""}…` : `${Math.round(progress * 100)}% ${label ?? ""}`;
      return;
    }
    if (!was.current) return;
    was.current = false;
    if (turn) notify("要你按一下", turn.note, failedAt);
    else notify(failed ? "字幕沒做完" : "字幕做好了", failed ? "點一下回去看原因" : "點一下回去看一遍", failed ? failedAt : "#/transcribe/2");
    const back = title.current;
    if (!document.hidden) {
      document.title = back;
      return;
    }
    document.title = turn ? turn.mark : failed ? "⚠ 字幕沒做完" : "✓ 字幕好了";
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
