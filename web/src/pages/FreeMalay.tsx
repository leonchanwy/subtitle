// 中文改好了，加馬來文那一行：貼給訂閱的 Claude 寫，貼回來就變成上下兩格，直接在清單裡改。不用 key、不花錢。
import { useMemo } from "react";
import type { Glossary } from "../lib/glossary";
import { malayAsk, malayTake, needMalay } from "../lib/pipeline/freeMalay";
import type { PresetId } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { IconCheck } from "../icons";
import AskClaude from "./AskClaude";

export default function FreeMalay({ id, cues, presetId, glossary, people, said, onTake, onRemove, disabled }: {
  id: string;
  cues: ProofCue[];
  presetId: PresetId;
  glossary: Glossary;
  people: string[];
  /** 剛剛收好的結果；null 是還沒加過 */
  said: string | null;
  onTake: (cues: ProofCue[], said: string) => void;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const need = useMemo(() => needMalay(cues).length, [cues]);
  const two = cues.some((c) => c.sub !== undefined);
  // 復原回只有中文：剛才那句話不算了
  if (!two) said = null;
  if (!need && !said) return null;
  const setup = { presetId, glossary, people };
  return (
    <section className="free-fix below" aria-label="加馬來文">
      {said ? (
        <p className="watch-helped">
          <IconCheck size={16} /> {said}{" "}
          <button type="button" className="link-btn" onClick={onRemove}>
            不要馬來文了
          </button>
        </p>
      ) : (
        <p>
          <strong>{two ? `有 ${need} 句還沒有第二行。` : "要做雙語？"}</strong>
          {two ? "可以請 Claude 補上馬來文。" : "先把中文改好，再請 Claude 在每句下面寫馬來文。用你訂閱的 Claude，不另外花錢。"}
        </p>
      )}
      {need > 0 && (
        <AskClaude
          id={id}
          cues={cues}
          busy={disabled}
          label={two ? `複製給 Claude 補這 ${need} 句` : "複製給 Claude 寫馬來文"}
          prompt={() => malayAsk(cues, setup)}
          take={(text, before) => {
            const r = malayTake(text, cues, setup, before);
            onTake(
              r.cues,
              [`寫好 ${r.wrote} 句馬來文`, r.check ? `${r.check} 句請你看一下，在「要你確認」裡` : "", r.left ? `還有 ${r.left} 句沒有，再請它補一次` : ""].filter(Boolean).join("；") + "。",
            );
            return true;
          }}
        />
      )}
    </section>
  );
}
