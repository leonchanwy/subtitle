// 「看一遍」：請訂閱的 Claude 先看過整份字幕，覺得怪的句子播到會自動停下來。
// 開始之前先請；Claude 還在想就開始看也沒關係，貼上的按鈕會一直在（later）。
import { IconCheck } from "../icons";
import { type Suspect, readSuspects, suspectAsk, suspectKey } from "../lib/pipeline/suspect";
import type { ProofCue } from "../lib/proofread";
import { stopKey } from "../lib/watch";
import AskClaude, { hasAsked } from "./AskClaude";

export default function SuspectHelper({ id, cues, names, list, ok, follow, onList, later }: {
  id: string;
  cues: ProofCue[];
  names: string[];
  list: Suspect[];
  /** 說過沒問題的 */
  ok: ReadonlySet<string>;
  /** 請 Claude 之後改過名字的：跟著換 */
  follow: (list: Suspect[]) => Suspect[];
  onList: (list: Suspect[]) => void;
  /** 已經開始看了：只有還在等回答的時候才出現 */
  later?: boolean;
}) {
  const box = `suspect:${id}`;
  // 重新做過、改過之後認不到的不算
  const keys = new Set(list.map((s) => s.key));
  const found = cues.filter((c) => keys.has(suspectKey(c)));
  const left = found.filter((c) => !ok.has(stopKey(c))).length;
  if (later && !hasAsked(box)) return null;
  if (found.length && !later)
    return (
      <p className="watch-helped">
        <IconCheck size={16} /> {left ? `Claude 找了 ${left} 句覺得怪的，播到會停下來。` : "Claude 找的都看過了。"}
        <button type="button" className="link-btn" onClick={() => onList([])}>
          不要了
        </button>
      </p>
    );
  return (
    <AskClaude
      compact
      id={box}
      cues={cues}
      label="先請 Claude 找怪怪的句子"
      prompt={() => suspectAsk(cues, names)}
      take={(text, before) => {
        const next = follow(readSuspects(text, cues, before));
        const now = new Set(cues.map(suspectKey));
        if (!next.some((s) => now.has(s.key))) throw new Error("它列的句子後來都改過了，不用再停。");
        onList(next);
        return true;
      }}
    >
      用訂閱的 Claude，不花錢。以前的兩集試過：一集多停三十幾次，大約每四次抓到一句真的要改的。
    </AskClaude>
  );
}
