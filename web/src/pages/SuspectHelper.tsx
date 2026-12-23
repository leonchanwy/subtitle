// 「看一遍」開始之前：請訂閱的 Claude 先看過整份字幕，覺得怪的句子播到會自動停下來。
import { IconCheck } from "../icons";
import { type Suspect, readSuspects, suspectAsk, suspectKey } from "../lib/pipeline/suspect";
import type { ProofCue } from "../lib/proofread";
import AskClaude from "./AskClaude";

export default function SuspectHelper({ id, cues, names, list, onList }: { id: string; cues: ProofCue[]; names: string[]; list: Suspect[]; onList: (list: Suspect[]) => void }) {
  // 重新做過、改過之後認不到的不算
  const now = new Set(cues.map(suspectKey));
  const live = list.filter((s) => now.has(s.key)).length;
  if (live)
    return (
      <p className="watch-helped">
        <IconCheck size={16} /> Claude 找了 {live} 句覺得怪的，播到會停下來。
        <button type="button" className="link-btn" onClick={() => onList([])}>
          不要了
        </button>
      </p>
    );
  return (
    <AskClaude
      compact
      id={`suspect:${id}`}
      cues={cues}
      label="先請 Claude 找怪怪的句子"
      prompt={() => suspectAsk(cues, names)}
      take={(text, before) => {
        onList(readSuspects(text, cues, before));
        return true;
      }}
    >
      用訂閱的 Claude，不花錢。以前的兩集試過：一集多停三十幾次，大約每四次抓到一句真的要改的。
    </AskClaude>
  );
}
