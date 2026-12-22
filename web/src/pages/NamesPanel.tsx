// 校對頁最上面的「這集的名字」：同一個名字寫法不一致、或名單裡沒有的，填一次正確寫法就整集改好。不花錢。
import { useState } from "react";
import type { NameGroup } from "../lib/nameCheck";

export default function NamesPanel({ groups, onRename, disabled }: { groups: NameGroup[]; onRename: (from: string[], to: string, remember: boolean) => number; disabled?: boolean }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState(true);
  const [done, setDone] = useState<string | null>(null);
  const mixed = groups.filter((g) => g.forms.length > 1).length;
  if (!groups.length && !done) return null;
  return (
    <details className="names-check" open={mixed > 0}>
      <summary>
        <strong>這集的名字寫對了嗎？</strong> <small>{mixed ? `有 ${mixed} 個名字寫法不一致` : groups.length ? `${groups.length} 個名字不在名單裡` : "都改好了"}</small>
      </summary>
      {done && (
        <p className="hint" role="status">
          {done}
        </p>
      )}
      <ul className="learn-list">
        {groups.map((g) => {
          const id = g.forms.map((f) => f.text).join("|");
          const to = (typed[id] ?? g.suggest).trim();
          const from = g.forms.map((f) => f.text).filter((t) => t !== to);
          return (
            <li key={id}>
              <span className="names-forms">
                {g.forms.map((f) => `${f.text} ${f.count} 次`).join("、")}
                {g.forms.length > 1 && <small>看起來是同一個名字</small>}
              </span>
              <span className="names-fix">
                <input value={typed[id] ?? g.suggest} onChange={(e) => setTyped((t) => ({ ...t, [id]: e.target.value }))} disabled={disabled} aria-label={`${g.forms[0].text} 的正確寫法`} />
                <button
                  className="btn small"
                  disabled={disabled || !to || !from.length}
                  onClick={() => {
                    const n = onRename(from, to, remember);
                    setDone(`${from.join("、")} 改成「${to}」，改了 ${n} 句。`);
                  }}
                >
                  全部改成這個
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {!!groups.length && (
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          記到名詞表，下一集也這樣寫
        </label>
      )}
    </details>
  );
}
