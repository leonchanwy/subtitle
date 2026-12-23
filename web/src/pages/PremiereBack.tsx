// 「放回 Premiere」：把改好的字幕送回面板，面板放上時間軸，再把結果說給人聽。
import { useEffect, useRef, useState } from "react";
import { Alert } from "../components";
import { IconCheck, IconFilm } from "../icons";
import { LinkError, type PremiereSession, sendBack, sessionFor } from "../lib/premiereLink";

export type Premiere = {
  session: PremiereSession;
  state: "idle" | "sending" | "ok" | "failed";
  text: string;
  send: (srt: string) => Promise<boolean>;
};

const WHY: Record<LinkError["why"], string> = {
  blocked: "瀏覽器沒有准這個網站連到 Premiere。按網址左邊的小圖示，把「這部裝置上的其他應用程式」打開，再按一次。",
  gone: "連不到 Premiere 的面板，可能是關掉了。回到 Premiere 打開 Sweetice 面板，再按一次；或在下面下載 SRT，自己放進去。",
  bad: "Premiere 那邊沒有說放好了沒有，請回去看一下時間軸。",
};

/** 這支影片是從 Premiere 來的才有；不是就 null，頁面照舊 */
export function usePremiere(file: File | null): Premiere | null {
  const [session, setSession] = useState<PremiereSession | null>(null);
  const [now, setNow] = useState<Pick<Premiere, "state" | "text">>({ state: "idle", text: "" });
  const busy = useRef(false);
  useEffect(() => {
    setSession(sessionFor(file));
    setNow({ state: "idle", text: "" });
  }, [file]);
  if (!session) return null;
  return {
    session,
    ...now,
    async send(srt) {
      if (busy.current) return false;
      busy.current = true;
      setNow({ state: "sending", text: "" });
      try {
        const r = await sendBack(session, srt);
        setNow({ state: r.ok ? "ok" : "failed", text: r.text });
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

export default function PremiereBack({ premiere: p, onSend, disabled, changed }: { premiere: Premiere; onSend: () => void; disabled?: boolean; /** 放回去之後又改過 */ changed: boolean }) {
  const done = p.state === "ok" && !changed;
  return (
    <div className="premiere-back" aria-label="放回 Premiere">
      {p.state === "sending" ? (
        <p role="status" className="premiere-wait">
          <span className="spinner" aria-hidden /> 正在放回 Premiere「{p.session.name}」…
        </p>
      ) : (
        <>
          {done && (
            <Alert kind="success">
              <IconCheck size={18} /> {p.text}
            </Alert>
          )}
          {p.state === "failed" && <Alert kind="error">{p.text}</Alert>}
          {!done && (
            <button type="button" className="btn primary big" onClick={onSend} disabled={disabled}>
              <IconFilm size={24} /> {p.state === "failed" ? "再放一次" : changed ? "把新改的放回 Premiere" : "放回 Premiere"}
            </button>
          )}
          <small>{done ? "可以關掉這一頁了。" : `放到「${p.session.name}」，時間會自己對好。`}</small>
        </>
      )}
    </div>
  );
}
