// 「請 Claude 做」：改字幕、寫馬來文、挑短片、挑片頭預告、找怪怪的句子都用這一塊。有三條路，接得到哪一條就用哪一條：
// 1. 從 Premiere 來、面板接得到公司的 Claude 額度：按了直接等答案。
// 2. 自己的 Claude 桌面版裝了 Premiere 連接器：打開 Claude 按送出，寫完自己收下（DoorAsk.tsx）。
// 3. 都沒有：複製指令、打開 Claude → 把回答貼回來。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, openApp } from "../components";
import { IconCheck, IconDownload, IconSparkle } from "../icons";
import { claudeLink } from "../lib/claudeClips";
import type { Cue } from "../lib/pipeline/highlights";
import { type PanelAsk, dropPanelAsk, failPanelAsk, holdPanelAsk, panelAsk, showPanelAsk, startPanelAsk, useClaudePace, usePanelAsk, usePanelAsks } from "../lib/panelAsk";
import { usePanelClaude } from "../lib/usePanelClaude";
import { doorAsk, dropDoorAsk, useDoorAsks } from "../lib/doorAsk";
import { useDoorAsk, useDoorToken } from "./DoorAsk";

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
  dropDoorAsk(id);
};
/** 已經請了 Claude，還沒把回答貼回來；或面板正在幫忙問 */
export const hasAsked = (id: string) => asked.has(id) || !!panelAsk(id) || !!doorAsk(id);
/** 這一份字幕，Claude 正在做、還沒收下的那一件叫什麼（這一件自己不算）；沒有是空的 */
export function useOtherAsk(id: string): string {
  return useAsksOf(useDoorToken()).find((a) => a.id !== id)?.name ?? "";
}
export function useAsksOf(token: string) {
  return [...useDoorAsks(), ...usePanelAsks()].filter((a) => a.token === token && !a.failed);
}

/** 等也沒有用的：再按一次還是一樣 */
const USED_UP = /額度用完|已經請 Claude 做了/;
export type AskState = "writing" | "turn" | "stuck";
export default function AskClaude<C extends Cue>({ id, cues, what, label, go = label, start, prompt, take, hold, onWait, busy, stamp = "", compact, quiet, anytime, onState, children }: {
  /** 哪一份字幕、挑什麼 */
  id: string;
  cues: C[];
  /** 請它做什麼：打開 Claude 時填好的那一句用，例如「改字幕」 */
  what: string;
  label: string;
  /** 不用複製貼上的時候，按鈕上的字 */
  go?: string;
  /** 不用複製貼上的時候，不等人再按一次（人剛剛已經選好了） */
  start?: boolean;
  prompt: () => string;
  /** 收下回答；看不懂就丟出錯誤，人說不要換就回 false。sure：人剛才已經說過要換了，不要再問 */
  take: (text: string, before?: C[], sure?: boolean) => boolean;
  /** 收下會蓋掉什麼：自己的 Claude 交回來的時候先不換，寫這一句、等人按「收下」 */
  hold?: string;
  /** 開始等自己的 Claude、不等了：等的時候別的做法先收起來 */
  onWait?: (waiting: boolean) => void;
  busy?: boolean;
  /** 題目裡換了什麼（文字稿）：變了就要重新複製，剪貼簿裡的是舊的。走哪一條路照舊 */
  stamp?: string;
  /** 窄的地方：一次只給一顆按鈕 */
  compact?: boolean;
  /** 外面已經有「不等了」：等的時候不要再放一顆「不要了」 */
  quiet?: boolean;
  /**
   * 收下不用問人：人在別的分頁、Chrome 被 Premiere 蓋住也直接收。
   * 不這樣的話，叫人回去剪片，字幕就永遠不會好（要等他回到這一頁才收下）。
   */
  anytime?: boolean;
  /** 現在在等誰：Claude 在寫、等人按一下、沒做成。分頁標題、面板上的進度要照這個寫 */
  onState?: (s: AskState) => void;
  children?: ReactNode;
}) {
  const [askedNow, setAskedNow] = useState(asked.has(id));
  const [stamped, setStamped] = useState(stamp);
  if (stamped !== stamp) {
    setStamped(stamp);
    setAskedNow(false);
  }
  /** 貼上的回答有問題；null 是還沒貼 */
  const [error, setError] = useState<string | null>(null);
  /** 瀏覽器不讓網頁讀剪貼簿：給一格讓人自己貼 */
  const [typing, setTyping] = useState(false);

  const panel = usePanelClaude();
  /** 直接問的那一件；按鈕離開畫面、換一步再回來都還在（lib/panelAsk.ts） */
  const now = usePanelAsk(id);
  useEffect(() => showPanelAsk(id), [id]);
  /** 用公司的額度沒有成：改用自己的 Claude，或複製貼上 */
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
  function accept(sure = false) {
    const a = panelAsk(id);
    if (a?.text === undefined) return;
    try {
      if (latest.current(a.text, a.before as C[], sure)) dropPanelAsk(id);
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
    if (anytime || !document.hidden) return accept();
    const back = () => !document.hidden && accept();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [arrived, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 一次只請一件：改字幕一收下，照舊字幕寫的馬來文就整份對不上了 */
  const other = useOtherAsk(id);
  const started = useRef(false);
  useEffect(() => {
    if (!panel || !start || started.current || askedNow || now || other) return;
    started.current = true;
    direct();
  }, [panel, start, other]); // eslint-disable-line react-hooks/exhaustive-deps

  const door = useDoorAsk({ id, what, go, cues, prompt, take: (text, before, sure) => take(text, before as C[], sure), hold, busy: busy || !!other, compact, note: children, onManual: () => void ask() });
  useEffect(() => onWait?.(door.waiting), [door.waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const state: AskState = door.failed || failed || now?.failed ? "stuck" : now ? (now.held ? "turn" : "writing") : door.waiting ? (door.writing ? "writing" : "turn") : panel && start && !started.current && !askedNow && !byHand && !other ? "writing" : "turn";
  useEffect(() => onState?.(state), [state]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (other) return setError(`Claude 正在做「${other}」，等它做完再貼。`);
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
  const first = other && !now && !door.waiting && <small className="ask-first">Claude 正在做「{other}」，做完再請它做這個。</small>;
  if (panel && !byHand && !askedNow && !door.waiting && !door.failed)
    return (
      <div className={compact ? "ask-claude compact direct" : "ask-claude direct"}>
        {now && now.text === undefined && !now.failed ? (
          <>
            <Waiting since={now.since} quiet={quiet} lines={cues.length} ask={now} />
            {!quiet && (
              <button type="button" className="link-btn" onMouseDown={stay} onClick={() => dropPanelAsk(id)}>
                不要了
              </button>
            )}
          </>
        ) : now?.text !== undefined ? (
          <>
            <small>Claude 寫好了。{hold ?? "會換掉現在的。"}</small>
            <button type="button" className={compact ? "btn" : "btn primary"} onMouseDown={stay} onClick={() => accept(true)} disabled={busy}>
              <IconCheck size={18} />
              收下 Claude 寫好的
            </button>
            <button type="button" className="link-btn" onMouseDown={stay} onClick={() => dropPanelAsk(id)}>
              不要了
            </button>
          </>
        ) : (
          !(wrong && USED_UP.test(wrong)) && (
            <button type="button" className={compact ? "btn" : "btn primary"} onMouseDown={stay} onClick={direct} disabled={busy || !!other}>
              <IconSparkle size={18} />
              {wrong ? "再試一次" : go}
            </button>
          )
        )}
        {!now && !wrong && <small>不用複製貼上，用公司的 Claude 額度。{compact ? null : "字幕的文字會傳給 Claude。"}</small>}
        {wrong && (
          <>
            <Alert kind="warn">{wrong}</Alert>
            <button
              type="button"
              className={USED_UP.test(wrong) && !compact ? "btn primary" : "btn"}
              onMouseDown={stay}
              onClick={() => {
                dropPanelAsk(id);
                setByHand(true);
                if (quiet) door.ready ? door.ask() : void ask(); // 一下就好，不要換個畫面再按一次
              }}
            >
              {quiet ? "用我自己的 Claude 改" : door.ready ? "改用你自己的 Claude" : "改用複製貼上"}
            </button>
            {!compact && <small>{door.ready ? "免費，打開 Claude 按一次送出就好。" : "用你自己訂閱的 Claude，免費，要複製、貼上一次。"}聽好的都留著，不用重來。</small>}
          </>
        )}
        {first}
        {!compact && children}
      </div>
    );
  if (door.box && !askedNow)
    return (
      <div className={compact ? "ask-claude compact" : "ask-claude"}>
        {door.box}
        {first}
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
        {(error ?? door.error) && <Alert kind="error">{error ?? door.error}</Alert>}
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
                <a href="https://claude.ai/new" target="_blank" rel="noopener noreferrer">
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
      {(error ?? door.error) && <Alert kind="error">{error ?? door.error}</Alert>}
      {children}
    </div>
  );
}

/** 等的時候看得出有在動：知道上次多快就說還要多久，不知道就只說過了多久 */
function Waiting({ since, quiet, lines, ask }: { since: number; quiet?: boolean; lines: number; ask: PanelAsk }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const { value, left } = useClaudePace(quiet ? ask : undefined, lines);
  const sec = Math.max(0, Math.round((now - since) / 1000));
  const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  if (quiet)
    return (
      <div className="progress-wrap ask-progress">
        <div className="progress-label">
          <span role="status">Claude 正在寫，{left ? `大約還要 ${Math.max(1, Math.round(left / 60))} 分鐘` : value !== undefined ? "比上次久一點" : "整集大約幾分鐘"}</span>
          <span className="ask-time">已經 {clock}</span>
        </div>
        <div className={value === undefined ? "progress unsure" : "progress"} role="progressbar" aria-label="Claude 正在寫" {...(value === undefined ? {} : { "aria-valuenow": Math.round(value * 100) })}>
          <div style={value === undefined ? undefined : { width: `${Math.max(3, value * 100)}%` }} />
        </div>
      </div>
    );
  return (
    <p className="ask-waiting">
      <span className="spinner" aria-hidden="true" />
      <span role="status">Claude 正在寫，整集大約要幾分鐘。可以先做別的，不要關掉這一頁。</span>
      <span className="ask-time">{clock}</span>
    </p>
  );
}

/** 按鈕不在畫面上的（去看一遍、去下一步了）：說還在寫、寫好了要回哪裡收 */
export function AskClaudeNote() {
  const token = useDoorToken();
  const hidden = [...usePanelAsks(), ...useDoorAsks()].filter((a) => a.token === token && !a.shown);
  if (!hidden.length) return null;
  return (
    <div className="ask-note" role="status">
      {hidden.map(({ id, name, ready, failed }) => (
        <p key={id}>
          {!ready && !failed && <span className="spinner" aria-hidden="true" />}
          「{name}」{failed ? "沒有做成" : ready ? "寫好了，還沒放進字幕" : "還在寫"}
          {(failed || ready) && "，回到剛才按的地方就看得到"}。{" "}
          <button type="button" className="link-btn" onClick={() => (dropPanelAsk(id), dropDoorAsk(id))}>
            不要了
          </button>
        </p>
      ))}
    </div>
  );
}
