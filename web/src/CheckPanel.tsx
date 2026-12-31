// 交片前檢查面板：影音轉字幕的校對、下載步驟和雙語翻譯的結果共用。
// 預設收起來只顯示一行摘要；打開後依問題種類分組，列出第幾句、時間和問題。檢查不擋下一步。
import { useEffect, useState } from "react";
import { type Issue, KIND_LABEL, MANUAL_CHECKS, groupIssues, issueSummary, loadToTraditional } from "./lib/checks";

/** 載入 OpenCC 簡體轉繁體（載入前回傳 undefined，先不檢查簡體字） */
export function useToTraditional(): ((s: string) => string) | undefined {
  const [fn, setFn] = useState<((s: string) => string) | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    loadToTraditional()
      .then((f) => alive && setFn(() => f))
      .catch(() => {
        // 載入失敗就不檢查簡體字
      });
    return () => {
      alive = false;
    };
  }, []);
  return fn;
}

/** 0:44、12:16、1:02:03 */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const SHOW = 30;

export default function CheckPanel({
  issues,
  times,
  onJump,
  manual = false,
  clear = "可以自動檢查的項目都沒有問題",
}: {
  issues: Issue[];
  /** 每句的開始時間（秒），用來顯示時間 */
  times: number[];
  /** 點一個問題跳到那一句；沒給就只列出來 */
  onJump?: (i: number) => void;
  /** 列出要人來做的項目 */
  manual?: boolean;
  /** 一個問題都沒找到時說什麼 */
  clear?: string;
}) {
  const [all, setAll] = useState<Record<string, boolean>>({});
  const [ticked, setTicked] = useState<Record<number, boolean>>({});
  const groups = groupIssues(issues);
  const summary = issueSummary(issues);
  return (
    <details className="check-panel" data-testid="check-panel">
      <summary>
        <span className="chev" aria-hidden>
          ›
        </span>
        <span>自動檢查：{summary || clear}</span>
      </summary>
      <div className="check-body">
        {groups.length > 0 && <p className="hint">這些是照長影片字幕標準自動找出來的，不擋下一步；{onJump ? "點一下會跳到那一句。" : "可以回到校對步驟修改。"}</p>}
        {groups.map((g) => {
          const items = all[g.kind] ? g.items : g.items.slice(0, SHOW);
          return (
            <div key={g.kind} className="check-group">
              <h4>
                {KIND_LABEL[g.kind]} <span className="pill">{g.items.length}</span>
              </h4>
              <ul>
                {items.map((it, j) => {
                  const body = (
                    <>
                      <span className="check-where">
                        第 {it.i + 1} 句 · {clock(times[it.i] ?? 0)}
                      </span>
                      <span>{it.msg}</span>
                    </>
                  );
                  return (
                    <li key={`${it.i}-${j}`}>
                      {onJump ? (
                        <button type="button" className="check-item" onClick={() => onJump(it.i)}>
                          {body}
                        </button>
                      ) : (
                        <span className="check-item">{body}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {g.items.length > SHOW && !all[g.kind] && (
                <button type="button" className="link-btn" onClick={() => setAll({ ...all, [g.kind]: true })}>
                  還有 {g.items.length - SHOW} 句，全部列出
                </button>
              )}
            </div>
          );
        })}
        {manual && (
          <div className="check-group manual-checks">
            <h4>要人來做的項目</h4>
            <p className="hint">網站沒辦法檢查這些，打勾只是提醒自己做過了。</p>
            {MANUAL_CHECKS.map((m, i) => (
              <label key={m} className="check inline">
                <input type="checkbox" checked={!!ticked[i]} onChange={(e) => setTicked({ ...ticked, [i]: e.target.checked })} />
                <span>{m}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
