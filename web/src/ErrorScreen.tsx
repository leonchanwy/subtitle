// 全站錯誤攔截：出錯時不會整頁變黑，改顯示說明，並可以下載自動存下來的字幕。
import { Component, type ReactNode, useEffect, useState } from "react";
import { downloadText } from "./lib/srt";
import { isBusy, isListening, isRecording } from "./lib/busy";
import { claudeLink } from "./lib/claudeClips";
import { problemText } from "./lib/problemText";
import { loadWork, savedSrt, savedTime, workName } from "./lib/work";

/** 網站更新後，舊頁面要載入的程式檔已經不在：重新整理一次就會拿到新版 */
export function isStaleChunkError(e: unknown): boolean {
  const s = String((e as Error)?.message ?? e);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Expected a JavaScript.*module script/i.test(s);
}

const RELOAD_KEY = "atsub.reloadedForUpdate";

/** 同一分鐘內只自動重新整理一次，避免一直重整 */
export function reloadForUpdate(): boolean {
  if (isRecording() || isListening() || isBusy()) return false;
  // 沒有網路：重新整理只會整頁不見
  if (navigator.onLine === false) return false;
  try {
    const last = +(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

const AGAIN_KEY = "atsub.reloadedAgain";
/** 換版的那一兩分鐘，新的首頁可能配到還沒到的檔案：重新整理一次還不行，就每 8 秒再試，最多 10 次 */
export function reloadAgain(): boolean {
  if (isRecording() || isListening() || isBusy() || navigator.onLine === false) return false;
  try {
    const { at = 0, n = 0 } = JSON.parse(sessionStorage.getItem(AGAIN_KEY) ?? "{}") as { at?: number; n?: number };
    const count = Date.now() - at < 60_000 ? n + 1 : 1;
    if (count > 10) return false;
    sessionStorage.setItem(AGAIN_KEY, JSON.stringify({ at: Date.now(), n: count }));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

type State = { error: unknown };

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }
  componentDidCatch(error: unknown) {
    if (isStaleChunkError(error)) reloadForUpdate();
  }
  render() {
    if (!this.state.error) return this.props.children;
    return <ErrorScreen error={this.state.error} onRetry={() => this.setState({ error: null })} />;
  }
}

export function ErrorScreen({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const stale = isStaleChunkError(error);
  const offline = navigator.onLine === false;
  const work = loadWork();
  useEffect(() => {
    if (!stale) return;
    const t = setInterval(() => reloadAgain(), 8000);
    return () => clearInterval(t);
  }, [stale]);
  if (isRecording())
    return (
      <section className="card error-screen" role="alert">
        <h2>還在錄音，這一頁等一下再開</h2>
        <p>這一頁現在打不開（沒有網路，或網站剛更新）。錄音沒有停。先不要重新整理，停了錄音再來。</p>
        <div className="actions">
          <a className="btn primary" href="#/live" onClick={onRetry}>
            回現場筆記
          </a>
        </div>
      </section>
    );
  return (
    <section className="card error-screen" role="alert">
      <h2>{stale ? (offline ? "沒有網路，這一頁打不開" : "網站剛更新，正在載入新版…") : "這一頁出了問題"}</h2>
      <p>
        {stale && offline
          ? "先不要重新整理，等網路回來再按「重新整理」。你的字幕有自動存在這台電腦。"
          : stale
            ? "新版還在送過來，每幾秒會自動再試一次，通常一兩分鐘內就好。你的字幕有自動存在這台電腦。"
            : "畫面沒辦法正常顯示。你的字幕有自動存在這台電腦，可以先下載下來，或回到上一步。"}
      </p>
      <div className="actions">
        {work && (
          <button className="btn primary" onClick={() => downloadText(savedSrt(work), `${workName(work)}.srt`)}>
            下載自動存的字幕（{work.cues.length} 句，{savedTime(work)}）
          </button>
        )}
        <button className="btn" onClick={() => window.history.back()}>
          回到上一步
        </button>
        <button className="btn" onClick={() => window.location.reload()}>
          重新整理
        </button>
        {!stale && (
          <button className="btn" onClick={onRetry}>
            再試一次
          </button>
        )}
      </div>
      {!stale && <TellSomeone error={error} />}
    </section>
  );
}

/** 不會自動送出：要找人看才自己按。帶走的字先放在畫面上，看得到是什麼 */
function TellSomeone({ error }: { error: unknown }) {
  const [copied, setCopied] = useState("");
  const text = problemText(error);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("複製好了"),
      () => setCopied("複製不了，請自己選下面的字"),
    );
  return (
    <>
      <p>要找人看的話，按「複製問題內容」。裡面只有錯誤訊息、哪一頁、網站版本和瀏覽器，沒有你的字幕。</p>
      <div className="actions">
        <button className="btn" onClick={() => void copy()}>
          複製問題內容
        </button>
        <a className="btn" href={claudeLink(`我在用字幕網站時出了這個問題，請用白話告訴我現在可以怎麼做：\n\n${text}`).href}>
          交給 Claude
        </a>
        <span role="status">{copied}</span>
      </div>
      <pre className="hint" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {text}
      </pre>
    </>
  );
}
