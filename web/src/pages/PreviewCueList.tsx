// SubtitlePreview 右側整份字幕清單面板
import type { KeyboardEvent, MutableRefObject, RefObject } from "react";
import { LANG_LABEL, LANG_NAME } from "../lib/lang";
import { displayLength } from "../lib/presets";
import { CONFIDENCE_LABEL, type ProofCue, isMedium, levelOf, needsCheck, otherHearings } from "../lib/proofread";
import type { Action } from "../lib/shortcuts";
import { type Row, type View, caretAt, fmt } from "./previewHelpers";

export function PreviewCueList({
  listRef,
  cues,
  rows,
  view,
  setView,
  onlyMarks,
  setOnlyMarks,
  flaggedCount,
  mediumCount,
  marksCount,
  twoRows,
  maxChars,
  active,
  selected,
  setSelected,
  setTyping,
  setTypingSub,
  lastSnap,
  focusText,
  finishTyping,
  onLineKey,
  edit,
  caret,
  seek,
  seekTo,
  toggleLang,
  playAround,
  confirm,
  markAt,
  splitAtCaret,
  merge,
  remove,
  keyOf,
  corrCount,
  exportCorrections,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  cues: ProofCue[];
  rows: { c: ProofCue; i: number }[];
  view: View;
  setView: (v: View) => void;
  onlyMarks: boolean;
  setOnlyMarks: (v: boolean) => void;
  flaggedCount: number;
  mediumCount: number;
  marksCount: number;
  twoRows: boolean;
  maxChars: number;
  active: number;
  selected: number;
  setSelected: (i: number) => void;
  setTyping: (fn: number | null | ((t: number | null) => number | null)) => void;
  setTypingSub: (v: boolean) => void;
  lastSnap: MutableRefObject<number>;
  focusText: MutableRefObject<{ i: number; start: number; text: string; count: number; row: Row } | null>;
  finishTyping: (i: number) => void;
  onLineKey: (e: KeyboardEvent<HTMLInputElement>, i: number, row?: Row) => void;
  edit: (i: number, text: string, row?: Row) => void;
  caret: MutableRefObject<{ i: number; pos: number; row: Row } | null>;
  seek: (i: number) => void;
  seekTo: (t: number) => void;
  toggleLang: (i: number) => void;
  playAround: (i: number) => void;
  confirm: (i: number, play?: boolean) => number;
  markAt: (i: number) => void;
  splitAtCaret: (i: number) => void;
  merge: (i: number) => void;
  remove: (i: number) => void;
  keyOf: (a: Action) => string;
  corrCount: number;
  exportCorrections: () => Promise<void>;
}) {
  return (
    <div className="cue-panel">
      <div className="cue-panel-head">
        <div className="view-tabs" role="tablist" aria-label="看哪些句子">
          {(
            [
              ["check", "要你確認", flaggedCount],
              ["medium", "信心中等", mediumCount],
              ["all", "全部", cues.length],
            ] as const
          ).map(([v, label, n]) => (
            <button key={v} type="button" role="tab" aria-selected={!onlyMarks && view === v} className={`view-tab ${!onlyMarks && view === v ? "on" : ""}`} onClick={() => (setOnlyMarks(false), setView(v))}>
              {label}
              <span className="count">{n}</span>
            </button>
          ))}
          {(marksCount > 0 || onlyMarks) && (
            <button type="button" role="tab" aria-selected={onlyMarks} className={`view-tab ${onlyMarks ? "on" : ""}`} onClick={() => setOnlyMarks(!onlyMarks)} title={`上一個／下一個標記：${keyOf("prevMark")}／${keyOf("nextMark")}`}>
              你標記的
              <span className="count">{marksCount}</span>
            </button>
          )}
        </div>
      </div>
      {!onlyMarks && view !== "all" && rows.length === 0 && (
        <p className="queue-done" role="status">
          {view === "check" ? "沒有要你確認的句子了，可以直接下一步。" : "沒有信心中等的句子。"}
        </p>
      )}
      {twoRows && (
        <p className="two-rows-hint">
          上面那行按 <kbd>↩</kbd> 切開，下面那行會照長度跟著切。切得不對，就在<strong>下面那行</strong>按 <kbd>↩</kbd> 把後面的字推到下一句，或在開頭按 <kbd>⌫</kbd> 收回上一句。
        </p>
      )}
      <div className="cue-list" ref={listRef} role="list">
        {rows.map(({ c, i }) => {
          const len = displayLength(c.text);
          const long = len > maxChars;
          const r = c.review;
          const level = levelOf(c);
          const open = needsCheck(c) || (view === "medium" && isMedium(c));
          const here = i === selected;
          // 「全部」分頁只有選到的那句展開，其他只留顏色和信心
          const expand = open && (view !== "all" || here);
          const others = expand ? otherHearings(c) : [];
          return (
            <div
              key={`${i}-${c.start}`}
              data-i={i}
              role="listitem"
              className={`cue-row ${i === active ? "playing" : ""} ${i === selected ? "selected" : ""} ${open ? `level-${level}` : ""} ${c.marked ? "marked" : ""}`}
              onClick={() => seek(i)}
            >
              <div className="cue-meta">
                <span className="time">{fmt(c.start)}</span>
                {c.marked && (
                  <span className="mark-badge" title="你標記了這句，之後回來看">
                    回來看
                  </span>
                )}
                {level && (open || here) && (
                  <span className={`level-chip ${level}`} title="AI 對這句寫法的信心：高、中、低">
                    信心{CONFIDENCE_LABEL[level]}
                  </span>
                )}
                {c.lang && (c.lang !== "zh" || c.langUnsure || here) && (
                  <button
                    type="button"
                    className={`lang-chip ${c.lang} ${c.langUnsure ? "unsure" : ""}`}
                    title={c.langUnsure ? `猜是${LANG_NAME[c.lang]}，按一下確認；確認後再按就切換` : `這句講的是${LANG_NAME[c.lang]}，按一下切換`}
                    aria-label={`這句講的語言：${LANG_NAME[c.lang]}${c.langUnsure ? "（要確認）" : ""}`}
                    onClick={(e) => (e.stopPropagation(), toggleLang(i))}
                  >
                    {LANG_LABEL[c.lang]}
                    {c.langUnsure ? "?" : ""}
                  </button>
                )}
                {(long || here) && (
                  <span className={`len ${long ? "over" : ""}`} title={long ? `超過 ${maxChars} 字` : undefined}>
                    {len} 字 · {(c.end - c.start).toFixed(1)}s
                  </span>
                )}
              </div>
              <div className="cue-main">
                <input
                  className="cue-text"
                  value={c.text}
                  aria-label={`第 ${i + 1} 句`}
                  onFocus={() => {
                    setSelected(i);
                    setTyping(i);
                    setTypingSub(false);
                    lastSnap.current = 0;
                    focusText.current = { i, start: c.start, text: c.text, count: cues.length, row: "text" };
                  }}
                  onBlur={() => {
                    setTyping((t) => (t === i ? null : t));
                    finishTyping(i);
                  }}
                  onKeyDown={(e) => onLineKey(e, i)}
                  onChange={(e) => edit(i, e.target.value)}
                  onSelect={(e) => {
                    caret.current = { i, pos: caretAt(e.currentTarget), row: "text" };
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    // 點字幕文字：影片跳到這一句，但不打斷正在播放的同一句
                    if (i !== active) seekTo(cues[i].start + 0.01);
                  }}
                />
                {twoRows && (
                  <input
                    className="cue-text sub"
                    value={c.sub ?? ""}
                    aria-label={`第 ${i + 1} 句的第二行`}
                    placeholder="（沒有第二行）"
                    onFocus={() => {
                      setSelected(i);
                      setTyping(i);
                      setTypingSub(true);
                      lastSnap.current = 0;
                      focusText.current = { i, start: c.start, text: c.sub ?? "", count: cues.length, row: "sub" };
                    }}
                    onBlur={() => {
                      setTyping((t) => (t === i ? null : t));
                      finishTyping(i);
                    }}
                    onKeyDown={(e) => onLineKey(e, i, "sub")}
                    onChange={(e) => edit(i, e.target.value, "sub")}
                    onSelect={(e) => {
                      caret.current = { i, pos: caretAt(e.currentTarget), row: "sub" };
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (i !== active) seekTo(cues[i].start + 0.01);
                    }}
                  />
                )}
                {expand ? (
                  <div className="check-box">
                    <p className="why">{r && !r.resolved && r.reason ? r.reason : c.langUnsure ? "分不出這句講的是哪種語言，按左邊的語言標籤可以換" : "AI 覺得這個寫法比較合理，但沒有十足把握"}</p>
                    {others.length > 0 && <p className="heard">其他聽法：{others.map((t) => `「${t}」`).join("")}</p>}
                    <div className="check-actions">
                      <button type="button" className="btn small" title={`快捷鍵：${keyOf("playAround")}`} onClick={(e) => (e.stopPropagation(), setSelected(i), playAround(i))}>
                        ▶ 聽這句
                      </button>
                      <button type="button" className="btn small primary" title={`快捷鍵：${keyOf("acceptSuggestion")}`} onClick={(e) => (e.stopPropagation(), confirm(i))}>
                        沒問題
                      </button>
                      <span className="tip">聽起來不對就直接改上面的字</span>
                    </div>
                  </div>
                ) : (
                  here &&
                  r?.status === "fixed" &&
                  !r.resolved &&
                  r.original !== c.text && (
                    <p className="ai-note">
                      AI 改過，原本聽成「{r.original}」{r.reason ? `・${r.reason}` : ""}
                    </p>
                  )
                )}
              </div>
              <div className="cue-actions">
                <button
                  type="button"
                  className={`icon-btn mark-btn ${c.marked ? "on" : ""}`}
                  title={c.marked ? "改好了，拿掉標記" : `標記之後回來看（${keyOf("toggleMark")}）`}
                  aria-label={c.marked ? "改好了，拿掉標記" : "標記之後回來看"}
                  aria-pressed={!!c.marked}
                  onClick={(e) => (e.stopPropagation(), markAt(i))}
                >
                  {c.marked ? "✓" : "⚑"}
                </button>
                <button type="button" className="icon-btn" title="在游標的位置拆成兩句" aria-label="拆開" onClick={(e) => (e.stopPropagation(), splitAtCaret(i))}>
                  ✂︎
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="和下一句合併"
                  aria-label="和下一句合併"
                  disabled={i === cues.length - 1}
                  onClick={(e) => (e.stopPropagation(), merge(i))}
                >
                  ⤓
                </button>
                <button type="button" className="icon-btn" title="刪掉這句" aria-label="刪掉這句" onClick={(e) => (e.stopPropagation(), remove(i))}>
                  ✕
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {corrCount > 0 && (
        <div className="cue-panel-foot">
          <span>這次改了 {corrCount} 處，已記進修正紀錄。</span>
          <button type="button" className="link-btn" onClick={() => void exportCorrections()}>
            匯出修正紀錄
          </button>
        </div>
      )}
    </div>
  );
}
