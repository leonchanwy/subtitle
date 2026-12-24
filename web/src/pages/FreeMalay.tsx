// 中文改好了，加馬來文那一行：貼給訂閱的 Claude 寫，貼回來就變成上下兩格，直接在清單裡改。不用 key、不花錢。
import type { Glossary } from "../lib/glossary";
import { asksOf, malayAsk, malayTake, needMalay } from "../lib/pipeline/freeMalay";
import type { PresetId } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { IconCheck } from "../icons";
import AskClaude from "./AskClaude";
import { useClaudeReady } from "./DoorAsk";
import { usePanelClaude } from "../lib/usePanelClaude";

export default function FreeMalay({ id, cues, presetId, glossary, people, said, start, onTake, onRemove, disabled }: {
  id: string;
  cues: ProofCue[];
  presetId: PresetId;
  glossary: Glossary;
  people: string[];
  /** 剛剛收好的結果 */
  said: string | null;
  /** 看完那一頁按了「加馬來文再放回」：接得到公司的 Claude 就直接開始 */
  start?: boolean;
  onTake: (cues: ProofCue[], said: string) => void;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const mine = useClaudeReady() !== "none";
  const direct = !!usePanelClaude() || mine;
  const asks = asksOf(id);
  const need = needMalay(cues, asks).length;
  const two = cues.some((c) => c.sub !== undefined);
  /** 整份的馬來文都是我們加的，才能整份拿掉；本來就是雙語、只補幾句的不給按 */
  const ours = two && asks.some((a) => a.whole);
  if (!need && !ours) return null;
  const setup = { presetId, glossary, people };
  return (
    <section className="free-fix below" aria-label="加馬來文">
      {ours ? (
        <p className="watch-helped">
          <IconCheck size={16} /> {said ?? "馬來文是 Claude 寫的。"}{" "}
          <button type="button" className="link-btn" onClick={onRemove}>
            不要馬來文了
          </button>
        </p>
      ) : (
        !two && (
          <p>
            <strong>要做雙語？</strong>先把中文改好，再請 Claude 在每句下面寫馬來文。{direct ? "" : "用你訂閱的 Claude，不另外花錢。"}
          </p>
        )
      )}
      {two && need > 0 && (
        <p>
          還有 <strong>{need} 句</strong>沒有馬來文。{ours && !direct ? "Claude 沒寫完就叫它「繼續」，再貼一次；或只複製這幾句給它。" : "可以請 Claude 補上。"}
        </p>
      )}
      {need > 0 && (
        <AskClaude
          id={id}
          cues={cues}
          what="寫馬來文"
          start={start && !two}
          anytime
          busy={disabled}
          label={two ? `複製給 Claude 補這 ${need} 句` : "複製給 Claude 寫馬來文"}
          go={two ? `請 Claude 補這 ${need} 句` : "請 Claude 寫馬來文"}
          prompt={() => malayAsk(id, cues, setup)}
          take={(text) => {
            const r = malayTake(id, text, cues, setup);
            if (!r.wrote && !r.check) throw new Error("這份回答對不上現在的字幕：請了之後整份換過了。請重新請 Claude 寫一次。");
            onTake(r.cues, `寫好 ${r.wrote} 句馬來文${r.check ? `；${r.check} 句請你看一下，在「要你確認」裡` : ""}。`);
            return true;
          }}
        />
      )}
    </section>
  );
}
