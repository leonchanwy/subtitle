// 這台電腦自己聽的字幕，看一遍之前先說實話：哪幾段聽不懂、沒聽成，按時間就跳過去補。
import { Alert } from "../components";
import { formatClock } from "../lib/ranges";
import type { ChunkResult } from "../lib/transcribe";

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
          這支片大半聽不懂，寫出來的不能直接用。可能是馬來語這類它沒學過的語言，或音樂太大聲。要準的話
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
