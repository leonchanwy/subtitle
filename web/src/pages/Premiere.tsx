// 從 Premiere 面板按「在網頁改」打開的第一頁：去面板拿聲音和字幕，拿到就直接進「看一遍」。
// 平常一兩秒就過去；只有 Chrome 第一次問能不能連這台電腦、或面板關掉了，才需要看這一頁的字。
import { useEffect, useRef, useState } from "react";
import { Alert, CopyButton, PageHeader } from "../components";
import { IconFilm, IconReplay } from "../icons";
import { getRunState } from "../lib/busy";
import { pickedNotes } from "../lib/notes";
import { LinkError, type PremiereLink, didBefore, fetchAudio, fetchJob, linkFromHash, loadLink, loadSession, permission, resumeWork, saveLink, saveSession, workFromJob } from "../lib/premiereLink";
import { type Busy, claimTab } from "../lib/oneTab";
import { downloadText } from "../lib/srt";
import { hydrateWork, keepFile, loadWork, saveWork, savedSrt, videoKey, workName } from "../lib/work";

type State = { step: "ask" | "audio" | "elsewhere"; name?: string; busy?: Busy } | { step: "stuck"; why: LinkError["why"]; text?: string };

/** 另一個分頁為什麼不能交過來 */
const elsewhere = (b?: Busy) =>
  b?.why === "paid"
    ? "在另一個分頁做到一半，用的是付費的，要等它做完，不然錢會白花。去那一頁等就好，這一頁可以關掉。"
    : b?.why === "unsaved"
      ? "在另一個分頁改過，有字還沒有存好。先去那一頁，照最上面那一條做。字下載好了，就把那一頁關掉，再回來按「再試一次」。"
      : `在另一個分頁做到一半，${b?.what ? `Claude 還在做「${b.what}」` : "AI 還沒改完"}。去那一頁等就好，這一頁可以關掉。`;

/** Safari 不准 https 的網站連這台電腦，也不會問 */
const onlySafari = () => /Safari\//.test(navigator.userAgent) && !/Chrom(e|ium)\/|Edg\//.test(navigator.userAgent);

export default function Premiere() {
  const [link] = useState<PremiereLink | null>(() => linkFromHash(window.location.hash) ?? loadLink() ?? loadSession());
  const [state, setState] = useState<State>({ step: "ask" });
  const [asking, setAsking] = useState(false);
  /** 面板說這一份是什麼時候做的：聲音拿不到的時候，用來認自動存檔裡是不是同一份 */
  const [made, setMade] = useState(0);
  const turn = useRef(0);

  /** force：另一個分頁還在做，也要改用這一頁 */
  const run = async (force = false) => {
    const me = ++turn.current;
    const mine = () => me === turn.current;
    if (!link) return setState({ step: "stuck", why: "gone" });
    // 這個分頁正在做別支影片：換過去的話，付過錢的那一支會接不回來
    if (getRunState() === "running") return setState({ step: "stuck", why: "bad", text: "這個分頁正在做另一支影片，還沒做完。按「複製網址」，貼到新的分頁打開。" });
    setState({ step: "ask" });
    void permission().then((p) => mine() && setAsking(p === "prompt"));
    try {
      const job = await fetchJob(link);
      if (!mine()) return;
      const busy = await claimTab(link.token, force);
      if (!mine()) return;
      if (busy) {
        setAsking(false);
        return setState({ step: "elsewhere", name: job.name, busy });
      }
      setAsking(false);
      setMade(job.made);
      setState({ step: "audio", name: job.name });
      const file = await fetchAudio(link, job);
      await hydrateWork();
      if (!mine()) return;
      const old = await resumeWork(job, file).catch(() => null);
      if (!mine()) return;
      if (!old) saveWork(workFromJob(job, file));
      const video = videoKey({ fileName: file.name, fileSize: file.size, fileModified: file.lastModified });
      // 人選過的（自己貼的、不要給 Claude 看）比面板帶來的優先
      const picked = pickedNotes(video);
      const notes = picked === undefined ? job.notes : picked;
      // 重新整理、從面板再打開一頁：說過要自己改的、放回去過的、付費的開始過了，都還記得
      const was = didBefore(link.token, video);
      const same = was ? { self: was.self || job.edited, sent: was.sent, way: was.way, tried: was.tried } : job.edited ? { self: true } : { way: job.way };
      saveSession({ ...same, port: link.port, token: link.token, name: job.name, video, cuts: job.cuts, from: job.from, ...(job.color ? { color: job.color } : {}), ...(job.second ? { second: job.second } : {}), ...(notes ? { notes } : {}) });
      keepFile(file);
      window.location.replace("#/transcribe/2");
    } catch (e) {
      await hydrateWork().catch(() => {});
      if (!mine()) return;
      setAsking(false);
      const err = e instanceof LinkError ? e : new LinkError("bad");
      setState({ step: "stuck", why: err.why, text: err.message || undefined });
    }
  };
  useEffect(() => {
    // 先記住再連：改完權限重新整理，還知道要連誰。密碼不留在網址列（截圖、分享螢幕才不會帶到）
    if (link) saveLink(link);
    if (linkFromHash(window.location.hash)) window.history.replaceState(null, "", "#/premiere");
    void run();
    return () => {
      turn.current++;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const again = (
    <button type="button" className="btn primary" onClick={() => void run()}>
      <IconReplay size={18} /> 再試一次
    </button>
  );
  const url = link ? `${window.location.origin}/#/premiere?p=${link.port}&k=${link.token}` : "";
  // 改到一半重新整理、面板卻關掉了：字都還在，先讓人拿得走
  const s = loadSession();
  const w = loadWork();
  const kept = w && (s ? videoKey(w) === s.video : w.fileModified === made) ? w : null;

  return (
    <div>
      <PageHeader icon={<IconFilm size={24} />} title="在網頁改字幕" desc="從 Premiere 拿聲音和字幕過來，改好再放回去。" />
      <section className="card wizard-card" aria-label="連到 Premiere">
        {state.step === "elsewhere" ? (
          <>
            <Alert kind={state.busy?.why === "unsaved" ? "warn" : "info"}>「{state.name}」{elsewhere(state.busy)}</Alert>
            <div className="actions">
              {state.busy?.why === "ai" ? (
                <button type="button" className="btn" onClick={() => void run(true)}>
                  找不到那一頁，在這裡重新做
                </button>
              ) : (
                again
              )}
            </div>
          </>
        ) : state.step !== "stuck" ? (
          <>
            <p role="status" className="premiere-wait">
              <span className="spinner" aria-hidden /> {state.step === "audio" ? `正在拿「${state.name}」的聲音…` : "正在連到 Premiere…"}
            </p>
            {asking && (
              <Alert kind="info">
                網址下面跳出小視窗，問能不能<strong>連到這台電腦上的其他程式</strong>：按<strong>「允許」</strong>。只會問這一次。聲音只在你的電腦裡走，不會傳到網路上；字幕的文字只有請 Claude 的時候才傳給它。
              </Alert>
            )}
          </>
        ) : onlySafari() ? (
          <>
            <Alert kind="warn">Safari 不能連到 Premiere。請複製網址，貼到 Chrome 打開。</Alert>
            <div className="actions">
              <CopyButton text={url} label="複製網址" />
            </div>
          </>
        ) : state.why === "asked" ? (
          <>
            <Alert kind="warn">
              剛才還沒有按到「允許」。按「再試一次」，網址下面跳出小視窗時按<strong>「允許」</strong>。聲音只在你的電腦裡走。
            </Alert>
            <div className="actions">{again}</div>
          </>
        ) : state.why === "blocked" ? (
          <>
            <Alert kind="warn">
              瀏覽器還沒有准這個網站連到 Premiere。按<strong>網址左邊的小圖示</strong>，把「這部裝置上的其他應用程式」（有的版本寫「區域網路」）打開，再按「再試一次」。找不到的話，回 Premiere 按「再打開網頁」。
            </Alert>
            <div className="actions">{again}</div>
          </>
        ) : state.why === "stale" ? (
          <>
            <Alert kind="warn">Premiere 的面板比這個網頁新。按「重新整理」就會換成新的網頁，改過的字都還在。</Alert>
            <div className="actions">
              <button type="button" className="btn primary" onClick={() => window.location.reload()}>
                <IconReplay size={18} /> 重新整理
              </button>
            </div>
            <p className="hint">重新整理過還是一樣，請把這一頁拍給管面板的同事。字幕還在 Premiere 裡，沒有不見。</p>
          </>
        ) : (
          <>
            <Alert kind="warn">
              {state.why === "bad" ? (state.text ?? "Premiere 給的東西看不懂，可能是面板太舊。請先更新面板，再按一次「在網頁改」。") : "連不到 Premiere 的面板。可能是面板關掉了，或這一份已經收起來了。回到 Premiere，在「剪輯」分頁按「再打開網頁」，改過的字會接著用。"}
            </Alert>
            <div className="actions">
              {link && again}
              {link && state.why === "bad" && <CopyButton text={url} label="複製網址" />}
              {kept && (
                <button type="button" className="btn" onClick={() => downloadText(savedSrt(kept), `${workName(kept)}.srt`)}>
                  下載改到一半的字幕
                </button>
              )}
            </div>
            {kept && <p className="hint">你改過的字都還在這個瀏覽器裡，也可以到「紀錄」拿。</p>}
          </>
        )}
      </section>
    </div>
  );
}
