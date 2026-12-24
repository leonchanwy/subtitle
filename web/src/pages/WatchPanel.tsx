// 「看一遍」的右半邊：一次只給一件事做。先確認名字 → 開始看 → 播到沒把握的句子自動停 → 看完。
// 只管畫面；播放、改字、復原都由 SubtitlePreview 做。
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { IconAlert, IconArrowLeft, IconArrowRight, IconCheck, IconClock, IconEar, IconHold, IconPencil, IconPlay, IconReplay, IconSplit } from "../icons";
import { LANG_NAME } from "../lib/lang";
import { handing } from "../lib/oneTab";
import type { ProofCue } from "../lib/proofread";

type Lang = NonNullable<ProofCue["lang"]>;
export type WatchNext = { label: string; hint?: string; icon: ReactNode; onClick: () => void; disabled?: boolean; /** 看完之後另一件可以做的（加馬來文） */ also?: { label: string; onClick: () => void }; /** 沒看完就先走的那一顆放在別的地方（從 Premiere 來的在標題右邊） */ noSkip?: boolean };

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
/** 滑鼠按下去時不要把焦點搶走：正在改的字不會先被收掉，按完空白鍵也不會再按到同一顆鈕 */
const stay = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };

export default function WatchPanel({
  cues,
  at,
  playing,
  begun,
  finished,
  stop,
  editing,
  left,
  time,
  duration,
  speed,
  raw,
  intro,
  helper,
  later,
  said,
  pendingNames = 0,
  next,
  onSpeed,
  onMain,
  onEdit,
  onSave,
  onUse,
  onSplit,
  onCancel,
  onAgain,
  onBack,
  onLeft,
  onLang,
}: {
  cues: ProofCue[];
  /** 畫面中間的那一句 */
  at: number;
  playing: boolean;
  begun: boolean;
  finished: boolean;
  /** 自動停在這一句：為什麼停、其他聽法 */
  stop: { why: string; others: string[] } | null;
  editing: number | null;
  /** 還有幾句要看 */
  left: number;
  time: number;
  duration: number;
  speed: number;
  /** 電腦剛聽寫的、沒有人也沒有 AI 看過：沒標出來不代表沒有錯 */
  raw?: boolean;
  /** 開始看之前先確認的東西（這集的名字） */
  intro?: ReactNode;
  /** 開始看之前可以先做的 */
  helper?: ReactNode;
  /** 開始看之後還可以做的：貼上 Claude 的回答 */
  later?: ReactNode;
  /** 看完時說：花了多久、改了幾句 */
  said?: string;
  /** 卡片上還有幾個沒套用的名字：大按鈕連這些一起做 */
  pendingNames?: number;
  next: WatchNext;
  onSpeed: () => void;
  onMain: () => void;
  onEdit: (i: number) => void;
  /** 存這句；go 是存完接著播 */
  onSave: (i: number, text: string, go: boolean) => void;
  /** 改用另一家聽到的 */
  onUse: (text: string) => void;
  onSplit: (i: number, text: string, pos: number) => void;
  onCancel: () => void;
  onAgain: () => void;
  onBack: () => void;
  onLeft: () => void;
  onLang: (i: number, lang: Lang) => void;
}) {
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing === null) return;
    const text = cues[editing]?.text ?? "";
    setDraft(text);
    const el = input.current;
    if (el) {
      el.focus();
      el.setSelectionRange(text.length, text.length);
    }
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 改別句之前，先把正在改的存起來 */
  const startEdit = (i: number) => {
    if (editing !== null && editing !== i) onSave(editing, draft, false);
    onEdit(i);
  };
  const minutes = Math.max(1, Math.round((duration - time) / speed / 60));
  const top = (
    <div className="watch-top">
      <span className="watch-time">
        <IconClock size={16} /> {mmss(time)}／{mmss(duration)}
      </span>
      <span className={`watch-left ${left || raw ? "" : "ok"}`}>
        {raw ? <IconEar size={16} /> : left ? <IconAlert size={16} /> : <IconCheck size={16} />} {raw ? "電腦轉的，要從頭聽一遍" : left ? (begun ? `還有 ${left} 句要你看` : `${left} 句要你看`) : "沒有要你看的了"}
      </span>
      <button type="button" className="chip-btn" {...stay} onClick={onSpeed} title="按一下換速度" aria-label={`播放速度 ${speed} 倍，按一下換`}>
        {speed}×
      </button>
    </div>
  );

  const skip = !next.noSkip && (
    <button
      type="button"
      className="watch-skip"
      {...stay}
      onClick={() => {
        // 改到一半就按下一步：打好的字先存起來
        if (editing !== null) onSave(editing, draft, false);
        next.onClick();
      }}
      disabled={next.disabled}
    >
      不看了，直接{next.label}
      <IconArrowRight size={15} />
    </button>
  );

  if (!begun)
    return (
      <section className="watch" aria-label="看一遍">
        {top}
        <div className="watch-body start">
          {intro ? (
            intro
          ) : (
            <p className="watch-say">
              像看片一樣看一遍就好
              <small>
                {left ? `播到要你看的 ${left} 句會自動停。沒停的也可能有錯，` : ""}
                聽到不對按 Enter 直接改。大約 {minutes} 分鐘。
              </small>
            </p>
          )}
          {helper}
        </div>
        <button type="button" className="btn primary big watch-main" data-key="空白鍵" {...stay} onClick={onMain}>
          <IconPlay size={22} /> {pendingNames ? `改好這 ${pendingNames} 個名字，開始看` : time > 1 ? `從 ${mmss(time)} 接著看` : intro ? "名字好了，開始看" : "開始看"}
        </button>
        {skip}
      </section>
    );

  if (finished && !playing && editing === null)
    return (
      <section className="watch" aria-label="看一遍">
        {top}
        <div className="watch-body done">
          <span className={`watch-badge ${left ? "warn" : "ok"}`}>{left ? <IconAlert size={34} /> : <IconCheck size={34} />}</span>
          <p className="watch-say">
            {left ? `看完了，還有 ${left} 句要你看` : "看完了，字幕好了"}
            {!left && next.hint && <small>{next.hint}</small>}
            {said && <small className="watch-said">{said}。</small>}
          </p>
          {later}
        </div>
        {left > 0 && (
          <button type="button" className="btn primary big watch-main" data-key="空白鍵" {...stay} onClick={onLeft}>
            <IconPlay size={22} /> 去看那 {left} 句
          </button>
        )}
        <button type="button" className={left ? "btn" : "btn primary big watch-main"} data-key={left ? undefined : "空白鍵"} {...stay} onClick={next.onClick} disabled={next.disabled}>
          {next.icon} {next.label}
        </button>
        {next.also && (
          <button type="button" className="btn watch-quiet" {...stay} onClick={next.also.onClick} disabled={next.disabled}>
            {next.also.label}
          </button>
        )}
        <button type="button" className="btn watch-quiet" {...stay} onClick={onBack}>
          <IconArrowLeft size={16} /> 回去看上一句
        </button>
      </section>
    );

  const around = [-1, 0, 1].map((d) => ({ d, i: at + d }));
  /** 為什麼停在這一句：貼在這一句下面 */
  const why = stop && (
    <div className="watch-ask on" role="status">
      <IconAlert size={18} />
      <span>
        {stop.why}
        {stop.others.length > 0 && (
          <span className="watch-others">
            <small>另外聽到的，按一下就換掉：</small>
            {stop.others.map((t) => (
              <button key={t} type="button" className="chip-btn" {...stay} onClick={() => onUse(t)} title="改成這個">
                {t}
              </button>
            ))}
          </span>
        )}
        {cues[at]?.langUnsure && (
          <span className="watch-others">
            {(["zh", "ms", "en"] as Lang[]).map((l) => (
              <button key={l} type="button" className={`chip-btn ${cues[at].lang === l ? "on" : ""}`} {...stay} onClick={() => onLang(at, l)}>
                {LANG_NAME[l]}
              </button>
            ))}
          </span>
        )}
      </span>
    </div>
  );
  return (
    <section className="watch" aria-label="看一遍">
      {top}
      <div className="watch-lines">
        {around.map(({ d, i }) => {
          const c = cues[i];
          if (d === 1 && stop) return <Fragment key="why">{why}</Fragment>;
          if (!c) return <div key={d} className="watch-line" aria-hidden />;
          if (editing === i)
            return (
              <div key={d} className="watch-line now editing">
                <textarea
                  ref={input}
                  rows={1}
                  value={draft}
                  aria-label={`改第 ${i + 1} 句`}
                  onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
                  onBlur={() => {
                    // 只是切到別的視窗查名字：回來接著改。這一份要交給新的分頁了：現在就存
                    if (document.hasFocus() || handing()) onSave(i, draft, false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 中文輸入法選字中
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onSave(i, draft, true);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      onCancel();
                    }
                  }}
                />
                <button type="button" className="icon-btn" title="從游標的位置切成兩句" aria-label="從游標切成兩句" {...stay} onClick={() => onSplit(i, draft, [...draft.slice(0, input.current?.selectionStart ?? 0)].length)}>
                  <IconSplit size={18} />
                </button>
              </div>
            );
          return (
            <button key={d} type="button" className={`watch-line ${d === 0 ? "now" : ""}`} {...stay} onClick={() => startEdit(i)} aria-label={`改第 ${i + 1} 句：${c.text}`}>
              {c.text}
              <IconPencil size={15} />
            </button>
          );
        })}
      </div>
      <div className="watch-bar">
        <button type="button" className="watch-side" {...stay} onClick={onAgain}>
          <IconReplay size={22} />
          再聽一次
        </button>
        <button type="button" className="btn primary big watch-main" {...stay} onClick={() => (editing !== null ? onSave(editing, draft, true) : onMain())}>
          {editing !== null ? (
            <>
              <IconCheck size={22} /> 改好了
            </>
          ) : stop ? (
            <>
              <IconCheck size={22} /> 沒問題
            </>
          ) : playing ? (
            <>
              <IconHold size={22} /> 暫停
            </>
          ) : (
            <>
              <IconPlay size={22} /> 繼續
            </>
          )}
        </button>
        <button type="button" className="watch-side" {...stay} onClick={() => startEdit(at)} disabled={editing !== null}>
          <IconPencil size={22} />
          改這句
        </button>
      </div>
      <p className="watch-keys" aria-label="快捷鍵">
        {(editing !== null
          ? [["Enter", "改好了"], ["Esc", "不改了"]]
          : [["空白鍵", stop ? "沒問題" : playing ? "暫停" : "繼續"], ["Enter", "改這句"], ["R", "再聽一次"], ["←", "上一句"]]
        ).map(([k, what]) => (
          <span key={k}>
            <kbd>{k}</kbd> {what}
          </span>
        ))}
      </p>
      {later && <div hidden={editing !== null}>{later}</div>}
      {skip}
    </section>
  );
}
