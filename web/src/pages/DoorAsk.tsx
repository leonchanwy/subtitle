// 請各人自己訂閱的 Claude 做，不用複製貼上：從 Premiere 來、Claude 桌面版裝了 Premiere 連接器的才有。
// 按一下打開 Claude，字填好了，按送出就好；它用連接器拿題目、交回答，這裡自己收下（lib/doorAsk.ts 在等）。
// 先用公司的額度（lib/panelAsk.ts）；接不到、用完了才走這條。畫面由 AskClaude 放。
import { type ReactNode, createContext, useContext, useEffect, useState } from "react";
import { openApp } from "../components";
import { IconSparkle } from "../icons";
import { claudeLink } from "../lib/claudeClips";
import { type ClaudeReady, NOT_JSON, claudeReady, doorLine, taskState } from "../lib/claudeDoor";
import { type DoorAsk, doorAsk, dropDoorAsk, failDoorAsk, holdDoorAsk, redoDoorAsk, resumeDoorAsks, showDoorAsk, startDoorAsk, takenDoorAsk, useDoorAskOf } from "../lib/doorAsk";
import type { PremiereLink } from "../lib/premiereLink";

const Door = createContext<PremiereLink | null>(null);
/** 從 Premiere 來的那一頁包在外面：面板的小門。沒有就都用複製貼上 */
export function ClaudeDoor({ link, children }: { link: PremiereLink | null; children: ReactNode }) {
  const key = link ? `${link.port}/${link.token}` : "";
  useEffect(() => {
    if (link) resumeDoorAsks(link); // 重新整理過：接著等
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Door.Provider value={link}>{children}</Door.Provider>;
}

/** 這一頁是面板的哪一份 */
export const useDoorToken = (): string => useContext(Door)?.token ?? "";

/** 接不接得到自己的 Claude */
export function useClaudeReady(): ClaudeReady {
  const link = useContext(Door);
  const [ready, setReady] = useState<ClaudeReady>("none");
  const key = link ? `${link.port}/${link.token}` : "";
  useEffect(() => {
    if (!link) return setReady("none");
    let on = true;
    const look = () => void claudeReady(link).then((r) => on && setReady(r));
    look();
    // 去裝連接器、打開 Claude 再回來：不用重新整理
    const back = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", back);
    return () => {
      on = false;
      document.removeEventListener("visibilitychange", back);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return ready;
}

/** 等的時候寫什麼 */
function says(a: DoorAsk, hold: string): string {
  const v = a.view;
  if (a.held) return `Claude 寫好了。${hold}要收下嗎？`;
  if (a.text !== undefined) return "Claude 寫好了，正在收下…";
  if (a.lost >= 3) return "連不到 Premiere 的面板。把面板打開就會自己接上；面板開著還是這樣，就在面板按「再打開網頁」。";
  const stay = "可以先做別的，不要關掉這一頁。";
  if (v?.state === "reading" || v?.state === "writing") {
    if (v.claude !== "on" || v.idle) return "Claude 停下來了（關掉了，或連不到）。打開 Claude，在剛才的對話說「繼續」就會接著做。";
    if (v.state === "writing") return `Claude 在寫${v.line ? `，寫到第 ${v.line} 句` : ""}。${stay}`;
    return `${a.again ? "它交的格式不對，已經請它重寫。" : ""}Claude 在看字幕${(v.parts ?? 1) > 1 ? `（第 ${v.part}／${v.parts} 份）` : ""}，要幾分鐘。${stay}`;
  }
  if (v?.claude === "none") return "Claude 接不到 Premiere 的面板：Claude 裡的 Premiere 連接器是舊版，或面板關掉了「讓 Claude 操作 Premiere」。";
  return "Claude 打開後，按送出就好。寫完會自己回到這裡，不要關掉這一頁。第一次用，Claude 會問能不能用這個工具，要按允許；快寫完的時候會再問一次。";
}
/** 收不下的時候跟人說的：原本的話是叫人重新貼，這裡沒有人貼 */
const human = (why: string): string => (/另一份|對不上|找不到/.test(why) ? "等的時候字幕、名字或名詞表改過，這一份對不上了。" : /複製|貼/.test(why) ? "Claude 這次的回答用不了。" : why);

/**
 * box：這時候要放的畫面；null＝這條路現在沒有，用複製貼上。
 * waiting：請了還沒回來。ready：接得到自己的 Claude。
 */
export function useDoorAsk({ id, what, go, cues, prompt, take, hold = "", busy, compact, note, onManual }: {
  id: string;
  /** 請它做什麼：給 Claude 看的那一句用，例如「改字幕」 */
  what: string;
  go: string;
  cues: unknown[];
  prompt: () => string;
  /** 收下回答；看不懂就丟出錯誤，人說不要換就回 false。sure：人剛才已經說過要換了，不要再問 */
  take: (text: string, before: unknown[], sure: boolean) => boolean;
  /** 收下會蓋掉什麼：先不換，寫這一句、等人按「收下」 */
  hold?: string;
  busy?: boolean;
  compact?: boolean;
  note?: ReactNode;
  /** 等到一半說要自己貼：馬上複製、換成那兩步 */
  onManual: () => void;
}): { waiting: boolean; /** 它真的在看、在寫；不是還等人按送出、按收下 */ writing: boolean; failed: boolean; /** 請它做：和按那顆按鈕一樣 */ ask: () => void; ready: boolean; box: ReactNode; error: string } {
  const link = useContext(Door);
  const ready = useClaudeReady() !== "none";
  const now = useDoorAskOf(id);
  useEffect(() => showDoorAsk(id), [id]);
  /** 說了要自己複製貼上 */
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  /** 別的分頁請的，還在做 */
  const [elsewhere, setElsewhere] = useState(false);
  useEffect(() => {
    if (!link || !ready || now) return setElsewhere(false);
    let on = true;
    void taskState(link, id).then((s) => on && setElsewhere(["waiting", "reading", "writing", "handed"].includes(s)));
    return () => {
      on = false;
    };
  }, [link?.token, ready, !now, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const openClaude = () => {
    const line = doorLine(what, doorAsk(id)?.task);
    void Promise.resolve(navigator.clipboard?.writeText(line)).catch(() => {}); // 沒有打開的話，自己貼這一句
    openApp(claudeLink(line, /Windows/.test(navigator.userAgent)).href);
  };
  async function ask() {
    if (!link) return;
    setError("");
    try {
      await startDoorAsk(id, link, { what, name: go, prompt: prompt(), before: cues });
    } catch {
      // 面板剛好關了、題目認不得：照舊複製貼上
      dropDoorAsk(id);
      setManual(true);
      return setError("現在不能直接請 Claude（面板可能關掉了），先用複製貼上的。");
    }
    openClaude();
  }
  function accept(sure: boolean) {
    if (now?.text === undefined) return;
    try {
      if (take(now.text, now.before, sure)) takenDoorAsk(id);
      else holdDoorAsk(id);
    } catch (e) {
      const why = (e as Error).message;
      if (!now.whole && /看不懂/.test(why)) redoDoorAsk(id, NOT_JSON);
      else failDoorAsk(id, human(why));
    }
  }
  const arrived = now?.text !== undefined && !now.held && !now.failed;
  useEffect(() => {
    if (!arrived || busy) return;
    if (hold) holdDoorAsk(id);
    else accept(false);
  }, [arrived, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // 看一遍的時候空白鍵、Enter 是給播放用的：按完不要把焦點留在這裡
  const stay = (e: { preventDefault(): void }) => e.preventDefault();
  const link_ = (text: string, go: () => void) => (
    <button type="button" className="link-btn" onMouseDown={stay} onClick={go}>
      {text}
    </button>
  );
  const byHand = link_("改成自己複製貼上", () => {
    setManual(true);
    if (!now) return;
    dropDoorAsk(id);
    onManual();
  });
  const box = now?.failed ? (
    <div className="ask-door">
      <p role="alert">{now.failed}</p>
      <small>
        <button type="button" className="btn small" onMouseDown={stay} onClick={() => void ask()} disabled={busy}>
          再請一次
        </button>{" "}
        {link_("不用了", () => dropDoorAsk(id))} {byHand}
      </small>
    </div>
  ) : now ? (
    <div className="ask-door">
      <p role="status">
        {!now.held && <span className="spinner" aria-hidden="true" />}
        {says(now, hold || "會換掉現在的。")}
      </p>
      <small>
        {now.held ? (
          <>
            <button type="button" className="btn small primary" onMouseDown={stay} onClick={() => accept(true)} disabled={busy}>
              收下
            </button>{" "}
            <button type="button" className="btn small" onMouseDown={stay} onClick={() => takenDoorAsk(id, "使用者看過，決定不用這一份。")}>
              不要
            </button>
          </>
        ) : (
          <>
            {!now.view || now.view.state === "waiting" ? link_("沒有打開？再打開一次", openClaude) : link_("停住了？重新請一次", () => void ask())} {byHand} {link_("不要了", () => dropDoorAsk(id))}
          </>
        )}
      </small>
    </div>
  ) : link && ready && !manual ? (
    <div className="ask-door">
      {elsewhere && <p>Claude 正在做這一份，是在另一個分頁請的：回到那一頁等。找不到那一頁，就在這裡重新請。</p>}
      <button type="button" className={compact || elsewhere ? "btn" : "btn primary"} onMouseDown={stay} onClick={() => void ask()} disabled={busy}>
        <IconSparkle size={18} />
        {elsewhere ? `重新${go}` : go}
      </button>
      <small>
        會打開 Claude 桌面版，字已經填好，按送出就好。寫完自己回到這裡，不用複製貼上。{compact && note} {byHand}
      </small>
    </div>
  ) : null;
  return { waiting: !!now && !now.failed, writing: !!now && !now.failed && !now.held && (now.text !== undefined || (["reading", "writing"].includes(now.view?.state ?? "") && now.view?.claude === "on" && !now.view?.idle)), failed: !!now?.failed, ask: () => void ask(), ready, box, error };
}
