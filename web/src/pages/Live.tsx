// 「現場筆記」：企劃拍攝時開著錄音，覺得好就按星星、覺得冷就按 ✗、想到什麼就打字；拍完寫總結。
// 剪輯做好 1A 之後，用聲音把現場的時間換成 1A 的時間，再連同文字稿交給訂閱的 Claude 寫剪輯腳本初稿。
// 錄音和筆記只在這台電腦的瀏覽器裡；要給別人就「帶走」一個檔案。
import { type KeyboardEvent as ReactKey, useEffect, useMemo, useRef, useState } from "react";
import { Alert, CopyButton, Field, FileDrop, PageHeader, Progress, Section, openApp, useLeaveWarning } from "../components";
import { IconAlert, IconArrowRight, IconCheck, IconClapper, IconClock, IconCross, IconDownload, IconMic, IconPencil, IconPlay, IconSparkle, IconStar, IconStop, IconUpload } from "../icons";
import { claudeLink } from "../lib/claudeClips";
import { alignSession } from "../lib/live/align";
import { KIND_LABEL, type Mark, type MarkKind, NOTES_FILE, type Session, audioName, editPrompt, hms, matched, newSession, notesText, placedMarks, readSession, readSheet, recordedSec, safeName, sceneTime, sheetWithMarks, summary } from "../lib/live/notes";
import { addMark, stamp, startRecording, stopRecording, useRecorder } from "../lib/live/recorder";
import { addSession, dropSession, getSession, patchSession, useSaveError, useSessions } from "../lib/live/sessions";
import { addChunk, readTake } from "../lib/live/tape";
import { SCRIPT_ACCEPT, readScriptFile, unzipEntry } from "../lib/script";
import { downloadText, readFileText } from "../lib/srt";
import { type ZipEntry, downloadZip, makeZip } from "../lib/zip";

const PLANNER_KEY = "atsub.live.planner";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const readHash = () => {
  const [, id, step] = window.location.hash.replace(/^#\/?/, "").split("/");
  return { id: id ? decodeURIComponent(id) : null, step: Math.min(4, Math.max(1, Number(step) || 0)) || null };
};
const go = (id?: string, step?: number) => (window.location.hash = id ? `#/live/${encodeURIComponent(id)}${step ? `/${step}` : ""}` : "#/live");

export default function Live() {
  const [at, setAt] = useState(readHash);
  useEffect(() => {
    const on = () => setAt(readHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const { list, ready } = useSessions();
  const saveError = useSaveError();
  const session = at.id ? list.find((s) => s.id === at.id) : undefined;
  return (
    <div className="live">
      <PageHeader icon={<IconClapper size={24} />} title="現場筆記" desc="拍攝時開著錄音，好的地方按星星。剪輯做好 1A 之後，星星會自動對到那一句。" beta />
      {saveError && <Alert kind="error">存不進這台電腦：{saveError}。請先按「帶走」把這一場下載下來。</Alert>}
      {!ready ? <div className="loading">載入中…</div> : session ? <Shoot key={session.id} s={session} step={at.step} /> : <Start list={list} missing={!!at.id} />}
    </div>
  );
}

// ---------- 選哪一場 ----------

function Start({ list, missing }: { list: Session[]; missing: boolean }) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(today);
  const [planner, setPlanner] = useState(() => localStorage.getItem(PLANNER_KEY) ?? "");
  const [error, setError] = useState<string | null>(null);

  async function begin() {
    if (!title.trim()) return;
    localStorage.setItem(PLANNER_KEY, planner.trim());
    const s = newSession(title, date, planner);
    await addSession(s);
    go(s.id, 1);
  }
  async function bring(file: File | null) {
    if (!file) return;
    setError(null);
    try {
      const zip = new Uint8Array(await file.arrayBuffer());
      const json = await unzipEntry(zip, NOTES_FILE);
      const s = json && readSession(JSON.parse(new TextDecoder().decode(json)));
      if (!s) throw new Error("這不是「帶走」匯出的檔案。");
      if (getSession(s.id) && !window.confirm(`這台電腦已經有「${s.title}」。要用檔案裡的換掉嗎？`)) return;
      await dropSession(s.id);
      for (const t of s.takes) {
        const audio = await unzipEntry(zip, audioName(t));
        if (audio) await addChunk(s.id, t.n, 0, new Blob([audio as BlobPart], { type: t.mime }));
      }
      await addSession(s);
      go(s.id, 3);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  }
  return (
    <>
      {missing && <Alert kind="warn">這台電腦找不到那一場。錄音和筆記只存在當時那台電腦。</Alert>}
      <Section title="今天拍哪一場">
        <form
          className="live-new"
          onSubmit={(e) => {
            e.preventDefault();
            void begin();
          }}
        >
          <Field label="哪一集">
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：種族奇事 華人年餅" autoFocus />
          </Field>
          <Field label="拍攝日期">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="企劃">
            <input type="text" value={planner} onChange={(e) => setPlanner(e.target.value)} placeholder="你的名字" />
          </Field>
          <button className="btn primary big" type="submit" disabled={!title.trim()}>
            <IconMic size={20} />
            開這一場
          </button>
        </form>
        <p className="hint">錄音和筆記只存在這台電腦的瀏覽器，不會上傳。</p>
      </Section>
      {list.length > 0 && (
        <Section title="之前的場次">
          <ul className="live-list">
            {list.map((s) => (
              <li key={s.id}>
                <a href={`#/live/${encodeURIComponent(s.id)}`}>
                  <strong>{s.title}</strong>
                  <small>
                    {s.date}
                    {s.planner && `・${s.planner}`}・錄了 {hms(recordedSec(s))}・{summary(s)}
                  </small>
                </a>
                <span className={`pill ${s.sync ? "ok" : ""}`}>{s.sync ? "對好 1A" : "還沒對 1A"}</span>
                <button
                  className="ghost small"
                  aria-label={`刪除 ${s.title}`}
                  onClick={() => {
                    if (window.confirm(`刪除「${s.title}」的錄音和筆記？刪掉就找不回來。`)) void dropSession(s.id);
                  }}
                >
                  刪除
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="別人帶來的檔案">
        <FileDrop compact accept=".zip" label="放「帶走」的 .zip" hint="企劃在另一台電腦錄的" file={null} onFile={(f) => void bring(f)} />
        {error && <Alert kind="error">{error}</Alert>}
      </Section>
    </>
  );
}

// ---------- 一場 ----------

const STEPS = [
  { icon: <IconMic size={20} />, label: "錄音" },
  { icon: <IconPencil size={20} />, label: "總結" },
  { icon: <IconClock size={20} />, label: "對 1A" },
  { icon: <IconSparkle size={20} />, label: "寫腳本" },
];

function Shoot({ s, step: asked }: { s: Session; step: number | null }) {
  const rec = useRecorder();
  const mine = rec.session === s.id;
  const recording = mine && (rec.phase === "on" || rec.phase === "lost" || rec.phase === "starting");
  useLeaveWarning(recording);
  // 沒指定就從還沒做的那一步開始；正在錄就一定在錄音那一步
  const step = recording ? 1 : (asked ?? (!s.takes.length ? 1 : !s.sync ? (Object.values(s.wrap).some((v) => v.trim()) ? 3 : 2) : 4));
  /** 1A 的檔案只留在這個分頁，重新整理要再選一次才能聽 */
  const [full, setFull] = useState<File | null>(null);
  const [packing, setPacking] = useState<string | null>(null);

  async function take() {
    setPacking("打包中…");
    try {
      const files: ZipEntry[] = [
        { name: NOTES_FILE, content: JSON.stringify(s, null, 1) },
        { name: "現場筆記.txt", content: notesText(s) },
      ];
      for (const t of s.takes) {
        const blob = await readTake(s.id, t.n, t.mime);
        if (blob) files.push({ name: audioName(t), content: new Uint8Array(await blob.arrayBuffer()) });
      }
      downloadZip(makeZip(files), `現場筆記_${safeName(s.title)}_${s.date}.zip`);
      setPacking(null);
    } catch (e) {
      setPacking(`打包失敗：${(e as Error)?.message ?? e}`);
    }
  }

  return (
    <>
      <div className="live-head">
        <a href="#/live" className="ghost small">
          ← 所有場次
        </a>
        <strong>{s.title}</strong>
        <small>
          {s.date}
          {s.planner && `・${s.planner}`}
        </small>
        <button className="btn small" onClick={() => void take()} disabled={packing === "打包中…" || recording || !(s.takes.length || s.marks.length)} title="下載錄音和筆記，放進這一集的 Drive 資料夾，或給剪輯">
          <IconDownload size={16} />
          {packing === "打包中…" ? packing : "帶走"}
        </button>
      </div>
      {packing && packing !== "打包中…" && <Alert kind="error">{packing}</Alert>}
      <nav className="live-steps" aria-label="步驟">
        {STEPS.map((x, i) => {
          const n = i + 1;
          return (
            <button key={x.label} className={n === step ? "on" : ""} aria-current={n === step ? "step" : undefined} disabled={recording && n !== 1} onClick={() => go(s.id, n)}>
              {x.icon}
              <span>
                {n}. {x.label}
              </span>
            </button>
          );
        })}
      </nav>
      {step === 1 && <Record s={s} />}
      {step === 2 && <WrapUp s={s} />}
      {step === 3 && <Align s={s} file={full} onFile={setFull} />}
      {step === 4 && <Write s={s} file={full} />}
    </>
  );
}

// ---------- 1 錄音 ----------

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

function Record({ s }: { s: Session }) {
  const rec = useRecorder();
  const mine = rec.session === s.id;
  const phase = mine ? rec.phase : "off";
  const live = phase === "on" || phase === "lost";
  const elsewhere = !mine && (rec.phase === "on" || rec.phase === "lost");
  const [text, setText] = useState("");
  /** 開始打字的那一刻：評論講的是那時候的事，不是打完的時候 */
  const from = useRef<ReturnType<typeof stamp> | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useState<{ kind: MarkKind; n: number } | null>(null);

  const press = (kind: MarkKind, words = "", when = stamp()) => {
    addMark(s.id, kind, words, when);
    setFlash((f) => ({ kind, n: (f?.n ?? 0) + 1 }));
  };
  function send() {
    if (text.trim()) press("note", text.trim(), from.current ?? stamp());
    setText("");
    from.current = null;
    box.current?.blur();
  }
  const pressRef = useRef(press);
  pressRef.current = press;

  useEffect(() => {
    if (!live) return;
    const on = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      // 看按鍵位置，不看字：開著中文輸入法也能按
      const kind = e.code === "Space" ? "star" : e.code === "KeyX" ? "cut" : null;
      if (kind) {
        e.preventDefault();
        // 剛按過的按鈕還留著焦點：空白鍵放開時會再按它一次
        (document.activeElement as HTMLElement | null)?.blur?.();
        pressRef.current(kind);
      } else if (e.code === "Enter" || e.code === "NumpadEnter") {
        e.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [live]);

  const done = recordedSec(s) - (live ? (s.takes.find((t) => t.n === rec.take)?.sec ?? 0) : 0);
  const marks = [...s.marks].sort((a, b) => b.at - a.at);

  return (
    <>
      <Section className={`live-rec ${phase}`}>
        {elsewhere && <Alert kind="warn">另一場正在錄音，先回去停下來再開始這一場。</Alert>}
        {mine && rec.error && <Alert kind="error">{rec.error}</Alert>}
        {!live ? (
          <div className="live-go">
            <button className="btn primary big" onClick={() => void startRecording(s.id)} disabled={phase === "starting" || elsewhere}>
              <IconMic size={22} />
              {phase === "starting" ? "等麥克風…" : s.takes.length ? "接著錄" : "開始錄音"}
            </button>
            {s.takes.length > 0 && (
              <button className="btn big" onClick={() => go(s.id, 2)}>
                拍完了
                <IconArrowRight size={18} />
              </button>
            )}
            <p className="hint">{s.takes.length ? `已經錄了 ${hms(recordedSec(s))}，${s.takes.length} 段。` : "電腦放在聽得到現場的地方就好，不用接現場的麥克風。插著電，不要闔上。"}</p>
          </div>
        ) : (
          <>
            <div className="live-bar">
              <span className={`live-dot ${phase}`} aria-hidden />
              <strong className="live-clock" role="timer">
                {hms(done + (phase === "on" ? rec.sec : (s.takes.find((t) => t.n === rec.take)?.sec ?? 0)))}
              </strong>
              <span className="live-level" aria-hidden title={rec.mic}>
                <i style={{ width: `${Math.min(100, Math.sqrt(rec.level) * 180)}%` }} />
              </span>
              {phase === "lost" ? (
                <button className="btn primary" onClick={() => void startRecording(s.id)}>
                  <IconMic size={18} />
                  接著錄
                </button>
              ) : null}
              <button className="btn" onClick={() => void stopRecording()}>
                <IconStop size={18} />
                停
              </button>
            </div>
            {phase === "on" && rec.quiet && (
              <Alert kind="warn">
                <IconAlert size={16} /> 好一陣子沒聽到聲音。請看麥克風有沒有開對{rec.mic && `（現在用「${rec.mic}」）`}。
              </Alert>
            )}
            {rec.unsaved && <Alert kind="warn">這台電腦存不進錄音（空間不夠，或是無痕視窗）。先不要關掉這個分頁，停下來之後馬上按「帶走」。</Alert>}
            <div className="live-keys">
              <button className="live-key star" onClick={() => press("star")}>
                <IconStar size={40} />
                <b>要留</b>
                <kbd>空白鍵</kbd>
              </button>
              <button className="live-key cut" onClick={() => press("cut")}>
                <IconCross size={40} />
                <b>可以不要</b>
                <kbd>X</kbd>
              </button>
            </div>
            <div className="live-say">
              <IconPencil size={18} />
              <input
                ref={box}
                type="text"
                value={text}
                aria-label="評論"
                placeholder="按 Enter 開始寫，再按 Enter 送出"
                onChange={(e) => {
                  if (!from.current && e.target.value) from.current = stamp();
                  if (!e.target.value) from.current = null;
                  setText(e.target.value);
                }}
                onKeyDown={(e: ReactKey<HTMLInputElement>) => {
                  // 中文輸入法選字的 Enter 不算送出
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    send();
                  } else if (e.key === "Escape") box.current?.blur();
                }}
              />
            </div>
            <span key={flash?.n} className={`live-flash ${flash?.kind ?? ""}`} role="status">
              {flash ? `記下了：${KIND_LABEL[flash.kind]}` : ""}
            </span>
          </>
        )}
      </Section>
      {marks.length > 0 && (
        <Section title={summary(s)}>
          <ul className="live-marks">
            {marks.map((m) => (
              <MarkRow key={m.id} s={s} m={m} when={hms(sceneTime(s, m))} />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function MarkRow({ s, m, when, onPlay }: { s: Session; m: Mark; when: string; onPlay?: () => void }) {
  const change = (p: Partial<Mark>) => void patchSession(s.id, (x) => ({ ...x, marks: x.marks.map((k) => (k.id === m.id ? { ...k, ...p } : k)) }));
  return (
    <li className={m.kind}>
      <span className="live-sign" title={KIND_LABEL[m.kind]}>
        {m.kind === "star" ? <IconStar size={18} /> : m.kind === "cut" ? <IconCross size={18} /> : <IconPencil size={18} />}
      </span>
      {onPlay ? (
        <button className="ghost small live-when" onClick={onPlay} aria-label={`聽 ${when}`}>
          <IconPlay size={14} />
          {when}
        </button>
      ) : (
        <span className="live-when">{when}</span>
      )}
      <input type="text" value={m.text} placeholder="補一句" aria-label={`${KIND_LABEL[m.kind]} ${when} 的說明`} onChange={(e) => change({ text: e.target.value })} />
      <button className="ghost small" aria-label={`拿掉 ${when}`} onClick={() => void patchSession(s.id, (x) => ({ ...x, marks: x.marks.filter((k) => k.id !== m.id) }))}>
        ×
      </button>
    </li>
  );
}

// ---------- 2 總結 ----------

function WrapUp({ s }: { s: Session }) {
  const set = (k: keyof Session["wrap"]) => (e: { target: { value: string } }) => void patchSession(s.id, (x) => ({ ...x, wrap: { ...x.wrap, [k]: e.target.value } }));
  return (
    <Section title="趁還記得，寫幾句">
      <div className="live-wrap">
        <Field label="最大的爆點是什麼？">
          <textarea rows={3} value={s.wrap.peak} onChange={set("peak")} placeholder="哪一段最好笑、最敢講、最意外" autoFocus />
        </Field>
        <Field label="觀眾看完會記得什麼？">
          <textarea rows={3} value={s.wrap.memory} onChange={set("memory")} placeholder="一句話、一個人、一個畫面" />
        </Field>
        <Field label="剪輯要注意什麼？">
          <textarea rows={2} value={s.wrap.careful} onChange={set("careful")} placeholder="敏感的、重拍過的、業配一定要留的" />
        </Field>
      </div>
      <div className="actions">
        <button className="btn primary big" onClick={() => go(s.id, 3)}>
          寫好了
          <IconArrowRight size={18} />
        </button>
      </div>
      <p className="hint">要等剪輯做好 1A 才能走下一步。打字會自動存，之後再回來也可以。</p>
    </Section>
  );
}

// ---------- 3 對 1A ----------

function Align({ s, file, onFile }: { s: Session; file: File | null; onFile: (f: File | null) => void }) {
  const [job, setJob] = useState<{ value: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  useEffect(() => () => void run.current++, []);

  async function align(f: File | null) {
    if (!f) return;
    const me = ++run.current;
    onFile(f);
    setError(null);
    setJob({ value: 0, label: "讀 1A 的聲音" });
    try {
      const sync = await alignSession(s, f, (value, label) => me === run.current && setJob({ value, label }));
      if (me !== run.current) return;
      await patchSession(s.id, (x) => ({ ...x, sync }));
    } catch (e) {
      if (me === run.current) setError(String((e as Error)?.message ?? e));
    } finally {
      if (me === run.current) setJob(null);
    }
  }
  const placed = useMemo(() => placedMarks(s), [s]);
  const gone = placed.filter((p) => p.full === null).length;
  const pct = Math.round(matched(s) * 100);
  return (
    <>
      <Section title="放 1A 進來">
        <FileDrop accept="audio/*,video/*,.mp3,.wav,.m4a,.mp4,.mov" label="1A 的聲音" hint="在 Premiere 打開 1A，從開頭到結尾只匯出聲音（MP3 就可以）" file={file} onFile={(f) => void align(f)} />
        {job && <Progress value={job.value} label={job.label} />}
        {error && <Alert kind="error">{error}</Alert>}
        {!job && s.sync && (
          <Alert kind={pct >= 60 ? "success" : "warn"}>
            <IconCheck size={16} /> 對好了：現場錄音有 {pct}% 在 1A 裡找到。{gone > 0 && `有 ${gone} 顆記號不在 1A 裡（開拍前，或攝影機沒在錄）。`}
          </Alert>
        )}
        {!s.takes.length && <Alert kind="warn">這一場沒有錄音，沒辦法對時間。</Alert>}
      </Section>
      {s.sync && !job && <Marks s={s} file={file} />}
      {s.sync && !job && (
        <div className="actions">
          <button className="btn primary big" onClick={() => go(s.id, 4)}>
            寫剪輯腳本
            <IconArrowRight size={18} />
          </button>
        </div>
      )}
    </>
  );
}

/** 對好之後的清單：時間是 1A 的，按一下從前 10 秒開始聽 */
function Marks({ s, file }: { s: Session; file: File | null }) {
  const placed = useMemo(() => placedMarks(s), [s]);
  const player = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setSrc(null);
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const play = (at: number) => {
    const p = player.current;
    if (!p) return;
    p.currentTime = Math.max(0, at - 10);
    void p.play().catch(() => {});
  };
  return (
    <Section title={summary(s)} aside={<small>時間是 1A 的時間</small>}>
      {src && <audio ref={player} src={src} controls className="live-player" />}
      <ul className="live-marks">
        {placed.map(({ mark, full, guess }) => (
          <MarkRow key={mark.id} s={s} m={mark} when={full === null ? "不在 1A" : `${guess ? "約 " : ""}${hms(full)}`} onPlay={src && full !== null ? () => play(full) : undefined} />
        ))}
      </ul>
      {!src && <p className="hint">想聽的話，再放一次 1A。</p>}
    </Section>
  );
}

// ---------- 4 寫腳本 ----------

function Write({ s }: { s: Session; file: File | null }) {
  const [sheet, setSheet] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const lines = useMemo(() => readSheet(sheet, s.sync?.fullSec), [sheet, s.sync]);
  const merged = useMemo(() => (lines.length ? sheetWithMarks(lines, placedMarks(s)) : ""), [lines, s]);
  const timed = lines.some((l) => l.at !== null);

  async function read(f: File | null) {
    if (!f) return;
    setError(null);
    setSent(false);
    try {
      setSheet(/\.srt$/i.test(f.name) ? await readFileText(f) : await readScriptFile(f));
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  }
  async function ask() {
    const prompt = editPrompt(s, merged);
    const copied = await Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => !!navigator.clipboard, () => false);
    if (!copied) return setError("這個瀏覽器不讓網頁複製，請換 Chrome 或 Edge。");
    setSent(true);
    openApp(claudeLink(prompt, /Windows/.test(navigator.userAgent)).href);
  }

  if (!s.sync)
    return (
      <Section title="先對 1A">
        <p>對好時間，星星才知道要放在文字稿的哪一句。</p>
        <button className="btn primary big" onClick={() => go(s.id, 3)}>
          <IconClock size={20} />去對 1A
        </button>
      </Section>
    );
  return (
    <>
      <Section step={1} title="放文字稿">
        <FileDrop compact accept={`${SCRIPT_ACCEPT.replace(",.pdf", "")},.srt`} label="文字稿或字幕檔" hint="Google 文件請下載成 Word（.docx）；也可以貼在下面" file={null} onFile={(f) => void read(f)} />
        <textarea className="live-sheet" rows={6} value={sheet} onChange={(e) => (setSheet(e.target.value), setSent(false))} placeholder="或把文字稿貼在這裡（要有時間，例如 0213）" aria-label="文字稿" />
        {error && <Alert kind="error">{error}</Alert>}
        {lines.length > 0 && !timed && <Alert kind="warn">文字稿裡沒看到時間，星星只能放在最後面。請用有寫時間的文字稿，或 1A 的字幕檔。</Alert>}
      </Section>
      <Section step={2} title="請 Claude 寫初稿">
        <div className="actions">
          <button className="btn primary big" disabled={!merged} onClick={() => void ask()}>
            <IconSparkle size={20} />
            複製，打開 Claude
          </button>
          <button className="btn" disabled={!merged} onClick={() => downloadText(merged, `文字稿有星星_${safeName(s.title)}.txt`)}>
            <IconDownload size={18} />
            有星星的文字稿
          </button>
          {merged && <CopyButton text={editPrompt(s, merged)} label="只複製" />}
        </div>
        {sent && (
          <Alert kind="info">
            <IconUpload size={16} /> 已經複製好。在 Claude 的對話框貼上、送出就可以。它寫的是初稿，刪哪裡請你決定。
          </Alert>
        )}
        <p className="hint">用你們訂閱的 Claude，不用 key，不另外花錢。</p>
      </Section>
      {merged && (
        <Section title="星星放在這裡">
          <pre className="live-merged">{merged}</pre>
        </Section>
      )}
    </>
  );
}
