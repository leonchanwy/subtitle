// 「請訂閱的 Claude 挑」的兩步：複製指令、打開 Claude → 把回答貼回來。挑短片和片頭預告共用。
// 從 Premiere 來的、面板接得到公司的 Claude 額度：一步就好，按了直接等答案。答不成再改回複製貼上。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, openApp } from "../components";
import { IconCheck, IconDownload, IconSparkle } from "../icons";
import { claudeLink } from "../lib/claudeClips";
import type { Cue } from "../lib/pipeline/highlights";
import { dropPanelAsk, failPanelAsk, holdPanelAsk, panelAsk, showPanelAsk, startPanelAsk, useHiddenAsks, usePanelAsk } from "../lib/panelAsk";
import { usePanelClaude } from "../lib/usePanelClaude";

/** 請 Claude 挑的時候，那一份字幕長怎樣：等回答的時候人可能又改了字、換了頁 */
const KEY = "atsub.asked";
const asked = new Map<string, Cue[]>(
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as [string, Cue[]][];
    } catch {
      return [];
    }
  })(),
);
/** 重新整理網頁之後還認得：不然回來只剩「請 Claude」那顆，按下去會把剛複製的回答蓋掉 */
function keep() {
  try {
    sessionStorage.setItem(KEY, JSON.stringify([...asked].slice(-4).map(([id, cues]) => [id, cues.map((c) => ({ id: (c as { id?: string }).id, start: c.start, end: c.end, text: c.text }))])));
  } catch {
    // 存不下：這一頁沒關就還在
  }
}
export const forgetAsked = (id: string) => {
  asked.delete(id);
  keep();
  dropPanelAsk(id);
};
/** 已經請了 Claude，還沒把回答貼回來；或面板正在幫忙問 */
export const hasAsked = (id: string) => asked.has(id) || !!panelAsk(id);

export default function AskClaude<C extends Cue>({ id, cues, label, go = label, start, prompt, take, busy, compact, children }: {
  /** 哪一份字幕、挑什麼 */
  id: string;
  cues: C[];
  label: string;
  /** 不用複製貼上的時候，按鈕上的字 */
  go?: string;
  /** 不用複製貼上的時候，不等人再按一次（人剛剛已經選好了） */
  start?: boolean;
  prompt: () => string;
  /** 收下回答；看不懂就丟出錯誤，人說不要換就回 false */
  take: (text: string, before?: C[]) => boolean;
  busy?: boolean;
  /** 窄的地方：一次只給一顆按鈕 */
  compact?: boolean;
  children?: ReactNode;
}) {
  const [askedNow, setAskedNow] = useState(asked.has(id));
  /** 貼上的回答有問題；null 是還沒貼 */
  const [error, setError] = useState<string | null>(null);
  /** 瀏覽器不讓網頁讀剪貼簿：給一格讓人自己貼 */
  const [typing, setTyping] = useState(false);

  const panel = usePanelClaude();
  /** 直接問的那一件；按鈕離開畫面、換一步再回來都還在（lib/panelAsk.ts） */
  const now = usePanelAsk(id);
  useEffect(() => showPanelAsk(id), [id]);
  /** 直接問沒有成：給一條路改回複製貼上 */
  const [byHand, setByHand] = useState(false);
  const [failed, setFailed] = useState("");
  function direct() {
    if (!panel || (now && !now.failed)) return;
    setFailed("");
    try {
      startPanelAsk(id, panel, go, prompt(), cues);
    } catch (e) {
      setFailed((e as Error).message);
    }
  }
  // 等的時候字幕可能又改過：收下答案要用現在的 take，不是按下去那時候的
  const latest = useRef(take);
  latest.current = take;
  function accept() {
    const a = panelAsk(id);
    if (a?.text === undefined) return;
    try {
      if (latest.current(a.text, a.before as C[])) dropPanelAsk(id);
      else holdPanelAsk(id);
    } catch (e) {
      const why = (e as Error).message;
      failPanelAsk(id, /複製|貼/.test(why) ? "Claude 這次的回答用不了。" : why); // 沒有人貼，不要叫人重新貼
    }
  }
  const arrived = now?.text !== undefined && !now.held;
  useEffect(() => {
    if (!arrived || busy) return;
    // 人在別的分頁的時候，瀏覽器不讓網頁問「要換掉嗎」，會直接當成不要：等他回來再收
    if (!document.hidden) return accept();
    const back = () => !document.hidden && accept();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [arrived, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const started = useRef(false);
  useEffect(() => {
    if (!panel || !start || started.current || askedNow || now) return;
    started.current = true;
    direct();
  }, [panel, start]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 先複製再打開：指令很長，多半要人自己貼 */
  async function ask() {
    const text = prompt();
    setError(null);
    const copied = await Promise.resolve(navigator.clipboard?.writeText(text)).then(() => !!navigator.clipboard, () => false);
    if (!copied) return setError("這個瀏覽器不讓網頁複製，請換 Chrome 或 Edge。");
    asked.set(id, cues);
    keep();
    setAskedNow(true);
    openApp(claudeLink(text, /Windows/.test(navigator.userAgent)).href);
  }
  /** 瀏覽器正在問能不能看剪貼簿：那個小視窗在角落，不說的話看起來像按了沒反應 */
  const [asksYou, setAsksYou] = useState(false);
  /** 第幾次按貼上：等允許的時候自己貼好了，晚到的那一份就不要了 */
  const turn = useRef(0);
  function answer(text: string) {
    turn.current++;
    setAsksYou(false);
    try {
      if (!take(text, asked.get(id) as C[] | undefined)) return;
    } catch (e) {
      return setError((e as Error).message);
    }
    forgetAsked(id);
    setAskedNow(false);
    setError(null);
    setTyping(false);
  }
  async function paste() {
    const me = ++turn.current;
    const slow = setTimeout(() => {
      if (me !== turn.current) return;
      setAsksYou(true);
      setTyping(true); // 找不到那個視窗也有路走：自己按貼上不用允許
    }, 1000);
    const text = await Promise.resolve(navigator.clipboard?.readText?.()).catch(() => undefined);
    clearTimeout(slow);
    if (me !== turn.current) return;
    setAsksYou(false);
    if (text === undefined) return setTyping(true);
    answer(text);
  }

  const typeBox = typing && (
    <>
      {asksYou && <small role="status">瀏覽器在問能不能看剪貼簿，請按左上角的「允許」。沒看到的話，直接貼在下面這一格。</small>}
      <textarea autoFocus rows={2} value="" placeholder="在這裡按 Ctrl+V（Mac 按 ⌘V）" aria-label="Claude 的回答" onChange={(e) => answer(e.target.value)} />
    </>
  );
  // 看一遍的時候空白鍵、Enter 是給播放用的：按完不要把焦點留在這裡
  const stay = (e: { preventDefault(): void }) => e.preventDefault();
  const wrong = failed || now?.failed;
  if (panel && !byHand && !askedNow)
    return (
      <div className={compact ? "ask-claude compact direct" : "ask-claude direct"}>
        {now && now.text === undefined && !now.failed ? (
          <Waiting since={now.since} />
        ) : now?.text !== undefined ? (
          <>
            <button type="button" className={compact ? "btn" : "btn primary"} onMouseDown={stay} onClick={accept} disabled={busy}>
              <IconCheck size={18} />
              收下 Claude 寫好的
            </button>
            <button type="button" className="link-btn" onMouseDown={stay} onClick={() => dropPanelAsk(id)}>
              不要了
            </button>
          </>
        ) : (
          <button type="button" className={compact ? "btn" : "btn primary"} onMouseDown={stay} onClick={direct} disabled={busy}>
            <IconSparkle size={18} />
            {wrong ? "再試一次" : go}
          </button>
        )}
        {!now && !wrong && <small>不用複製貼上，用公司的 Claude 額度。{compact ? null : "字幕的文字會傳給 Claude。"}</small>}
        {wrong && (
          <Alert kind="error">
            {wrong}{" "}
            <button
              type="button"
              className="link-btn"
              onMouseDown={stay}
              onClick={() => {
                dropPanelAsk(id);
                setByHand(true);
              }}
            >
              改用複製貼上
            </button>
          </Alert>
        )}
        {!compact && children}
      </div>
    );
  if (compact)
    return (
      <div className="ask-claude compact">
        <button type="button" className="btn" onMouseDown={stay} onClick={() => void (askedNow ? paste() : ask())} disabled={busy}>
          {askedNow ? <IconDownload size={18} /> : <IconSparkle size={18} />}
          {askedNow ? "貼上 Claude 的回答" : label}
        </button>
        <small>
          {askedNow ? "在 Claude 貼上、送出，等它答完，按複製再回來。" : children}
          {askedNow && (
            <button type="button" className="link-btn" onMouseDown={stay} onClick={() => void ask()}>
              再複製一次
            </button>
          )}
        </small>
        {typeBox}
        {error && <Alert kind="error">{error}</Alert>}
      </div>
    );
  return (
    <div className="ask-claude">
      <ol>
        <li className={askedNow ? "done" : "now"}>
          <button className={askedNow ? "btn" : "btn primary"} onClick={() => void ask()} disabled={busy}>
            {askedNow ? <IconCheck size={18} /> : <IconSparkle size={18} />}
            {askedNow ? "再複製一次，打開 Claude" : label}
          </button>
          <small>
            {askedNow ? "指令已經複製好：在 Claude 貼上、送出，等它答完。" : "會複製整段指令、打開 Claude 桌面版，貼上送出就好。用訂閱的 Claude，不用 key。"}
            {askedNow && (
              <>
                {" "}
                沒有打開？
                <a href="https://claude.ai/new" target="_blank" rel="noreferrer">
                  用網頁版
                </a>
              </>
            )}
          </small>
        </li>
        <li className={askedNow ? "now" : undefined}>
          <button className={askedNow ? "btn primary" : "btn"} onClick={() => void paste()} disabled={busy}>
            <IconDownload size={18} />
            貼上 Claude 的回答
          </button>
          <small>在 Claude 的回答按複製，再回來按這裡。</small>
          {typeBox}
        </li>
      </ol>
      {error && <Alert kind="error">{error}</Alert>}
      {children}
    </div>
  );
}

/** 等的時候看得出有在動：不知道要多久，只說過了多久 */
function Waiting({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.max(0, Math.round((now - since) / 1000));
  return (
    <p className="ask-waiting">
      <span className="spinner" aria-hidden="true" />
      <span role="status">Claude 正在寫，整集大約要幾分鐘。可以先做別的，不要關掉這一頁。</span>
      <span className="ask-time">
        {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, "0")}
      </span>
    </p>
  );
}

/** 按鈕不在畫面上的（去看一遍、去下一步了）：說還在寫、寫好了要回哪裡收 */
export function AskClaudeNote() {
  const hidden = useHiddenAsks();
  if (!hidden.length) return null;
  return (
    <div className="ask-note" role="status">
      {hidden.map(({ id, ask }) => (
        <p key={id}>
          {ask.text === undefined && !ask.failed && <span className="spinner" aria-hidden="true" />}
          「{ask.name}」{ask.failed ? "沒有做成" : ask.text === undefined ? "還在寫" : "寫好了，還沒放進字幕"}
          {(ask.failed || ask.text !== undefined) && "，回到剛才按的地方就看得到"}。
        </p>
      ))}
    </div>
  );
}
