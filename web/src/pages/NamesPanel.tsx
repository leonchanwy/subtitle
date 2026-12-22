// 校對頁最上面的「這集的名字」：寫法不一致、或名單裡沒有的名字，勾選要改的、填一次正確寫法就整集改好。不花錢，可以復原。
import { useEffect, useRef, useState } from "react";
import { IconPerson } from "../icons";
import type { NameGroup } from "../lib/nameCheck";

export type Rename = { from: string[]; to: string; remember: boolean };
/** 還沒套用的名字：幾個、套用的動作（看一遍的大按鈕一起做） */
export type PendingNames = { n: number; apply: () => void };

type Props = {
  groups: NameGroup[];
  /** 一次改好幾個名字，回傳改了幾句 */
  onRename: (list: Rename[]) => number;
  onUndo: () => void;
  /** 改完名字之後還沒動過別的，才能整份復原 */
  canUndo: boolean;
  disabled?: boolean;
  /** 看一遍的第一張卡：直接攤開，不用點 */
  flat?: boolean;
  onPending?: (p: PendingNames) => void;
};

export default function NamesPanel({ groups, onRename, onUndo, canUndo, disabled, flat, onPending }: Props) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [remember, setRemember] = useState(true);
  const [done, setDone] = useState<string | null>(null);
  const mixed = groups.filter((g) => g.forms.some((f) => f.pick) || g.forms.length > 1).length;
  // 只在第一次出現時決定要不要展開，之後照人自己開關的，免得打字打到一半版面跳動
  const first = useRef<boolean | null>(null);
  if (groups.length && first.current === null) first.current = mixed > 0;
  const [open, setOpen] = useState<boolean | null>(null);
  const rows = groups.map((g) => {
    const id = g.forms.map((f) => f.text).join("|");
    const to = (typed[id] ?? g.suggest).trim();
    const single = g.forms.length === 1;
    const on = (f: NameGroup["forms"][number]) => f.text !== to && (single || (ticks[`${id}/${f.text}`] ?? f.pick));
    // 只是程式建議、人沒打過的，不記進名詞表，免得把猜錯的帶到下一集
    return { g, id, to, single, on, from: to ? g.forms.filter(on).map((f) => f.text) : [], remember: remember && typed[id] !== undefined };
  });
  const pending = rows.filter((r) => r.from.length);
  function apply(list: typeof rows) {
    if (!list.length) return;
    const n = onRename(list.map(({ from, to, remember }) => ({ from, to, remember })));
    setDone(`${list.map((r) => `${r.from.join("、")} 改成「${r.to}」`).join("；")}，改了 ${n} 句。`);
  }
  const now = useRef<() => void>(() => {});
  now.current = () => apply(pending);
  useEffect(() => onPending?.({ n: pending.length, apply: () => now.current() }), [pending.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!groups.length && !done) return null;
  return (
    <div className={`names-check ${flat ? "flat" : ""}`}>
      {done && (
        <p className="names-done" role="status">
          {done}
          {canUndo && (
            <button
              type="button"
              className="btn small"
              disabled={disabled}
              onClick={() => {
                onUndo();
                setDone(null);
              }}
            >
              復原
            </button>
          )}
        </p>
      )}
      {groups.length > 0 && (
        <details open={flat || (open ?? first.current ?? false)} onToggle={(e) => !flat && setOpen(e.currentTarget.open)}>
          <summary onClick={(e) => flat && e.preventDefault()}>
            {flat && <IconPerson size={22} />}
            <strong>這集的名字寫對了嗎？</strong> <small>{mixed ? `有 ${mixed} 個名字寫法不一致` : `${groups.length} 個名字不在名單裡`}</small>
          </summary>
          <ul className="learn-list">
            {rows.map((r) => {
              const { g, id, to, single, on, from } = r;
              return (
                <li key={id}>
                  <span className="names-forms">
                    {single
                      ? `${g.forms[0].text}（${g.forms[0].count} 次）`
                      : g.forms.map((f) => (
                          <label key={f.text} className="check">
                            <input type="checkbox" checked={on(f)} disabled={disabled || f.text === to} onChange={(e) => setTicks((t) => ({ ...t, [`${id}/${f.text}`]: e.target.checked }))} />
                            {f.text}（{f.count} 次）
                          </label>
                        ))}
                    {!single && <small>寫法很像。同一個人的才勾，不同人不要勾</small>}
                  </span>
                  <span className="names-fix">
                    <input value={typed[id] ?? g.suggest} onChange={(e) => setTyped((t) => ({ ...t, [id]: e.target.value }))} disabled={disabled} aria-label={`${g.forms[0].text} 的正確寫法`} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && apply(from.length ? [r] : [])} />
                    <button
                      type="button"
                      className="btn small"
                      disabled={disabled || !to || !from.length}
                      onClick={() => apply([r])}
                    >
                      {single ? "全部改成這個" : "勾選的改成這個"}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            自己打的寫法記到名詞表，下一集也這樣寫
          </label>
        </details>
      )}
    </div>
  );
}
