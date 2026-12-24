// 「放回 Premiere」：把改好的字幕送回面板，面板放上時間軸，再把結果說給人聽。
import { useEffect, useRef, useState } from "react";
import { Alert } from "../components";
import { IconCheck, IconFilm } from "../icons";
import { pickNotes } from "../lib/notes";
import { LinkError, type PremiereSession, loadSession, saveSession, sendBack, sessionFor } from "../lib/premiereLink";

export type Premiere = {
  session: PremiereSession;
  state: "idle" | "sending" | "ok" | "todo" | "failed";
  text: string;
  send: (srt: string) => Promise<boolean>;
  /** 沒有送，直接說為什麼 */
  refuse: (why: string) => void;
  /** 換一份給 Claude 看的文字稿，或不給它看 */
  setNotes: (n: PremiereSession["notes"]) => void;
};

const WHY: Record<LinkError["why"], string> = {
  asked: "剛才還沒有按到「允許」。再按一次，網址下面跳出小視窗時按「允許」。",
  blocked: "瀏覽器沒有准這個網站連到 Premiere。按網址左邊的小圖示，把「這部裝置上的其他應用程式」打開，再按一次。",
  gone: "連不到 Premiere 的面板。先回 Premiere 打開 Sweetice 面板，再按一次；還是不行，就在面板的「聲音轉字幕」按「再打開網頁」，改過的字會接著用。面板上沒有這一份了，就下載 SRT 自己放。",
  bad: "Premiere 那邊沒有說放好了沒有，請回去看一下時間軸。",
};

/** 這支影片是從 Premiere 來的才有；不是就 null，頁面照舊 */
export function usePremiere(file: File | null): Premiere | null {
  const [session, setSession] = useState<PremiereSession | null>(null);
  const [now, setNow] = useState<Pick<Premiere, "state" | "text">>({ state: "idle", text: "" });
  const busy = useRef(false);
  useEffect(() => {
    // 這個分頁改做別支影片了：之後重新整理不要再跳回 Premiere 那一份
    if (file && loadSession() && !sessionFor(file)) saveSession(null);
    setSession(sessionFor(file));
    setNow({ state: "idle", text: "" });
  }, [file]);
  if (!session) return null;
  return {
    session,
    ...now,
    setNotes(notes) {
      const { notes: _, ...rest } = session;
      const next = notes ? { ...rest, notes } : rest;
      pickNotes(session.video, notes ?? null);
      saveSession(next);
      setSession(next);
    },
    refuse: (text) => setNow({ state: "failed", text }),
    async send(srt) {
      if (busy.current) return false;
      busy.current = true;
      setNow({ state: "sending", text: "" });
      try {
        const r = await sendBack(session, srt);
        setNow({ state: !r.ok ? "failed" : r.todo ? "todo" : "ok", text: r.text });
        return r.ok;
      } catch (e) {
        const err = e instanceof LinkError ? e : new LinkError("gone");
        setNow({ state: "failed", text: err.message || WHY[err.why] });
        return false;
      } finally {
        busy.current = false;
      }
    },
  };
}

export default function PremiereBack({ premiere: p, onSend, onDownload, disabled, changed, waiting }: { premiere: Premiere; onSend: () => void; onDownload: () => void; disabled?: boolean; /** 放回去之後又改過 */ changed: boolean; /** 還沒好的是什麼：現在關掉就拿不到 */ waiting?: string }) {
  const done = (p.state === "ok" || p.state === "todo") && !changed;
  return (
    <div className="premiere-back" aria-label="放回 Premiere">
      {p.state === "sending" ? (
        <p role="status" className="premiere-wait">
          <span className="spinner" aria-hidden /> 正在放回 Premiere「{p.session.name}」…
        </p>
      ) : (
        <>
          {done && (
            <Alert kind={p.state === "todo" ? "warn" : "success"}>
              {p.state === "ok" && <IconCheck size={18} />} {p.text}
            </Alert>
          )}
          {p.state === "failed" && <Alert kind="error">{p.text}</Alert>}
          {!done && (
            <button type="button" className="btn primary big" onClick={onSend} disabled={disabled}>
              <IconFilm size={24} /> {p.state === "failed" ? "再放一次" : changed ? "把新改的放回 Premiere" : "放回 Premiere"}
            </button>
          )}
          {(p.state === "failed" || p.state === "todo") && (
            <button type="button" className="btn" onClick={onDownload}>
              下載 SRT 自己放
            </button>
          )}
          <small>{done ? (p.state === "todo" ? waiting ? `拖上去就好。${waiting}，好之前先不要關掉這一頁。` : "拖上去之後，這一頁就可以關掉了。" : waiting ? `${waiting}，好之前先不要關掉這一頁。` : "可以關掉這一頁了。") : `放到「${p.session.name}」，時間會自己對好。`}</small>
        </>
      )}
    </div>
  );
}
