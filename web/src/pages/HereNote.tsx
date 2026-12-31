// 這台電腦自己聽的字幕，看一遍之前先說實話：哪幾段聽不懂、沒聽成，按時間就跳過去補。
import { useEffect, useState } from "react";
import { Alert } from "../components";
import { type EarReady, earReady, hearHere } from "../lib/localEar";
import { formatClock } from "../lib/ranges";
import type { ChunkResult } from "../lib/transcribe";
import type { RunStage } from "./RunSteps";

type Span = { from: number; to: number };
const SHOWN = 8;

export default function HereNote({ here, cues, onJump, onOwn }: { here: NonNullable<ChunkResult["here"]>; cues: { start: number; end: number }[]; onJump: (i: number) => void; onOwn: () => void }) {
  /** 那一段的第一句；整段空白就跳到前一句，從那裡補 */
  const near = (s: Span) => {
    const i = cues.findIndex((c) => c.end > s.from + 0.05);
    return i < 0 ? cues.length - 1 : cues[i].start < s.to ? i : Math.max(0, i - 1);
  };
  const list = (spans: Span[]) => (
    <>
      {spans.slice(0, SHOWN).map((s) => (
        <button key={s.from} type="button" className="btn small" disabled={!cues.length} onClick={() => onJump(near(s))}>
          {formatClock(s.from)}–{formatClock(s.to)}
        </button>
      ))}
      {spans.length > SHOWN && `還有 ${spans.length - SHOWN} 段`}
    </>
  );
  return (
    <>
      {here.missed.length > 0 && <Alert kind="warn">有 {here.missed.length} 段沒有聽成，多半是記憶體不夠，要自己補，或關掉其他程式再做一次：{list(here.missed)}</Alert>}
      {here.most ? (
        <Alert kind="warn">
          這支片大半聽不懂，可能是馬來語這類它沒學過的語言，或音樂太大聲。這幾段不能直接用，要自己補：{list(here.odd)}。要準的話
          <button type="button" className="link-btn" onClick={onOwn}>
            用自己的 AI key
          </button>
          重新做一次。
        </Alert>
      ) : (
        here.odd.length > 0 && <Alert kind="warn">這 {here.odd.length} 段聽不太懂，可能是馬來語這類它沒學過的語言，或是音樂、笑聲。請聽一下，自己補：{list(here.odd)}</Alert>
      )}
    </>
  );
}

/** 自動檢查只看得出寫法，看不出有沒有聽錯；上面才說聽不懂，這裡不能說都沒有問題 */
export function onlyLooks(here: ChunkResult["here"]): string | undefined {
  if (!here) return undefined;
  const n = here.odd.length + here.missed.length;
  return `寫法沒有找到問題；${n ? `聽不懂或沒聽成的 ${n} 段` : "有沒有聽錯"}，要自己聽`;
}

/** 問這台電腦的聽寫程式要下載多大、是不是已經有了；null 是還沒問到 */
export function useEarReady(active: boolean): EarReady | null {
  const [ear, setEar] = useState<EarReady | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void earReady().then((e) => alive && setEar(e));
    return () => {
      alive = false;
    };
  }, [active]);
  return ear;
}

/** 這台電腦自己聽：第一次要先下載聽寫程式。算得出幾成的才寫幾成 */
export async function runLocalEar(
  pcm: Float32Array,
  o: {
    signal: AbortSignal;
    traditional: boolean;
    ranges: { start: number; end: number }[] | null;
    ear: EarReady | null;
    setRunStage: (s: RunStage) => void;
    setStage: (s: string) => void;
    setVague: (v: boolean) => void;
    setProgress: (v: number) => void;
  },
): Promise<ChunkResult> {
  o.setRunStage("model");
  o.setStage("找聽寫程式…");
  o.setVague(true);
  try {
    return await hearHere(pcm, {
      signal: o.signal,
      traditional: o.traditional,
      ranges: o.ranges,
      onProgress: (p) => {
        o.setVague(p.step === "open");
        o.setProgress(p.value);
        o.setRunStage(p.step === "listen" ? "transcribe" : "model");
        o.setStage(p.step === "model" ? `下載聽寫程式${o.ear ? `，共 ${o.ear.mb} MB` : ""}（第一次才要）` : p.step === "open" ? "打開聽寫程式…" : `這台電腦在聽${p.left ? `，大約還要 ${p.left < 60 ? "不到 1 分鐘" : `${Math.round(p.left / 60)} 分鐘`}` : ""}`);
      },
    });
  } finally {
    o.setVague(false);
  }
}

export function LocalEarErrorHint({ onOwn }: { onOwn: () => void }) {
  return (
    <p className="hint">
      再按一次「開始做字幕」會再試。還是不行：關掉其他分頁和程式，用電腦上最新版的 Chrome 或 Edge；片子很長的話，到「改設定 › 進階設定」先只跑其中一段。真的急，也可以
      <button type="button" className="link-btn" onClick={onOwn}>
        用自己的 AI key
      </button>
      。
    </p>
  );
}

