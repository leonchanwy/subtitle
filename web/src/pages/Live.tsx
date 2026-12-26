// 「現場筆記」：企劃拍攝時開著錄音，覺得好就按星星、覺得冷就按 ✗、想到什麼就打字；拍完寫總結。
// 剪輯做好 1A 之後，用聲音把現場的時間換成 1A 的時間，再連同文字稿交給訂閱的 Claude 寫剪輯腳本初稿。
// 錄音和筆記只在這台電腦的瀏覽器裡；要給別人就「帶走」一個檔案。
import { type KeyboardEvent as ReactKey, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Alert, CopyButton, Field, FileDrop, PageHeader, Progress, Section, openApp, useLeaveWarning } from "../components";
import { IconAlert, IconArrowRight, IconCheck, IconClapper, IconClock, IconCross, IconDownload, IconMic, IconPencil, IconPlay, IconSparkle, IconStar, IconStop, IconUpload } from "../icons";
import { claudeLink } from "../lib/claudeClips";
import { KIND_LABEL, type Mark, type MarkKind, NOTES_FILE, type Session, type Sheet, type Take, audioName, backupJson, backupName, editPrompt, editorNotes, handout, handoutName, hms, matched, needsBackup, nameIt, newSession, newerTakes, notesText, placedMarks, readSession, readSheet, readTime, recordedSec, sceneTime, sheetWithMarks, shootName, summary, taped } from "../lib/live/notes";
import { biggest } from "../lib/laugh/find";
import { startAligning, useAligning } from "../lib/live/aligning";
import { findSessionLaughs, useLaughing } from "../lib/live/laughing";
import { addMark, stamp, startRecording, stopRecording, useRecorder } from "../lib/live/recorder";
import { addSession, dropSession, getSession, patchSession, useDetour, useSaveFailed, useSessions } from "../lib/live/sessions";
import { addChunk, readTake, saveRest, useUnsavedTape } from "../lib/live/tape";
import { dropHearing, saveSheet, startHearing, stopHearing, useHearing } from "../lib/live/hearing";
import { stillHeard } from "../lib/sense/cut";
import { type Manifest, findModel, hasModel, totalBytes } from "../lib/sense/store";
import { SCRIPT_ACCEPT, readScriptFile, unzipEntry } from "../lib/script";
import { downloadText, readFileText } from "../lib/srt";
import { type ZipEntry, downloadZip, makeZip } from "../lib/zip";

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const readHash = () => {
  const [, rawId, step] = window.location.hash.replace(/^#\/?/, "").split("/");
  let id: string | null = null;
  if (rawId) {
    try {
      id = decodeURIComponent(rawId);
    } catch {
      id = null;
    }
  }
  return { id, step: Number(step) ? Math.min(4, Math.max(1, Number(step))) : null };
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
  const saveFailed = useSaveFailed();
  const detour = useDetour();
  const rec = useRecorder();
  const session = at.id ? list.find((s) => s.id === at.id) : undefined;
  return (
    <div className="live">
      <PageHeader icon={<IconClapper size={24} />} title="現場筆記" desc="拍攝時開著錄音，好的地方按星星。剪輯做好 1A 之後，星星會自動對到那一句。" beta />
      {saveFailed && <Alert kind="error">這台電腦現在存不進筆記（多半是硬碟滿了），新的星星只暫時留在這個分頁，會一直重試。先不要關掉；{rec.phase === "off" ? "請現在就按「下載備份」。" : "清出一點空間就會自己存好。"}</Alert>}
      {detour && <Alert kind="warn">這台電腦的資料庫打不開，之前的場次可能沒有列出來。請重新整理一次；還是不行就換一個瀏覽器。</Alert>}
      {!ready ? <div className="loading">載入中…</div> : session ? <Shoot key={session.id} s={session} step={at.step} /> : <Start list={list} missing={!!at.id} />}
    </div>
  );
}

// ---------- 選哪一場 ----------

function Start({ list, missing }: { list: Session[]; missing: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const rec = useRecorder();
  const recording = (id: string) => rec.phase !== "off" && rec.session === id;

  const opening = useRef(false);
  /** 已經拍完、沒有現場錄音的，直接去放 1A */
  async function begin(step = 1) {
    // 連點兩下不要開出兩場
    if (opening.current) return;
    opening.current = true;
    const s = newSession("", today(), "");
    await addSession(step === 3 ? { ...s, late: true } : s);
    go(s.id, step);
  }
  async function bring(file: File | null) {
    if (!file) return;
    setError(null);
    setNote(null);
    // 有人會解壓縮看過再壓回去，外面多一層資料夾；Mac 還會多一份 __MACOSX
    const named = (want: string) => (name: string) => !name.startsWith("__MACOSX/") && name.split("/").pop() === want;
    let s: Session | null = null;
    const audio: { take: Take; data: Uint8Array }[] = [];
    try {
      const zip = new Uint8Array(await file.arrayBuffer());
      const json = await unzipEntry(zip, named(NOTES_FILE));
      s = json && readSession(JSON.parse(new TextDecoder().decode(json)));
      // 全部讀得出來才動這台電腦的資料
      for (const take of s?.takes ?? []) {
        const data = await unzipEntry(zip, named(audioName(take)));
        if (data?.length) audio.push({ take, data });
      }
    } catch {
      s = null;
    }
    if (!s) return setError("這個檔案打不開。請放企劃按「下載備份」拿到的 .zip（檔名開頭是「現場筆記_」）；如果就是那一個，可能沒有下載完整，請再下載一次。");
    if (recording(s.id)) return setError(`「${shootName(s)}」正在這台電腦錄音，先停下來再放。`);
    const old = getSession(s.id);
    const size = (x: Session) => `錄了 ${hms(recordedSec(x))}、${x.marks.length} 個記號`;
    if (old && !window.confirm(`這台電腦已經有「${shootName(old)}」。\n這台電腦的：${size(old)}，最後改 ${new Date(old.updatedAt).toLocaleString()}\n檔案裡的：${size(s)}，最後改 ${new Date(s.updatedAt).toLocaleString()}\n\n要用檔案裡的換掉嗎？`)) return;
    if (old?.takes.length && audio.length < s.takes.length && !window.confirm("檔案裡少了錄音，換掉的話這台電腦的錄音也會不見。還是要換嗎？")) return;
    dropHearing(s.id);
    await dropSession(s.id);
    let kept = true;
    for (const { take, data } of audio) kept = (await addChunk(s.id, take.n, 0, new Blob([data as BlobPart], { type: take.mime }))) && kept;
    await addSession(s);
    const lost = s.takes.filter((t) => t.sec > 0 && !audio.some((a) => a.take.n === t.n));
    if (lost.length) setNote(`放好了，但檔案裡沒有第 ${lost.map((t) => t.n).join("、")} 段的錄音。`);
    else if (kept) go(s.id, 3);
    else setNote("放好了，但這台電腦存不進錄音。先不要關掉這個分頁。");
  }
  return (
    <>
      {missing && <Alert kind="warn">這台電腦找不到那一場。錄音和筆記只存在當時那台電腦。</Alert>}
      <Section title="今天的拍攝">
        <form
          className="live-new"
          onSubmit={(e) => {
            e.preventDefault();
            void begin();
          }}
        >
          <button className="btn primary big" type="submit">
            <IconMic size={20} />
            開始現場筆記
          </button>
          <button className="btn live-late" type="button" onClick={() => void begin(3)}>
            <IconUpload size={18} />
            已經拍完了，沒有現場錄音？直接放 1A
          </button>
        </form>
        <p className="hint">什麼都不用先填，影片 CODE 等下載檔案的時候再填。錄音和筆記只存在這台電腦的瀏覽器，不會上傳。</p>
      </Section>
      {list.length > 0 && (
        <Section title="之前的場次">
          <ul className="live-list">
            {list.map((s) => (
              <li key={s.id}>
                <a href={`#/live/${encodeURIComponent(s.id)}`}>
                  <strong>{shootName(s)}</strong>
                  <small>
                    {s.title && s.code && `${s.code}・`}
                    {s.date}
                    {s.planner && `・${s.planner}`}・錄了 {hms(recordedSec(s))}・{summary(s)}
                  </small>
                </a>
                {recording(s.id) ? (
                  <span className="pill rec">錄音中</span>
                ) : (
                  <>
                    {needsBackup(s) && <span className="pill warn">還沒備份</span>}
                    <span className={`pill ${s.sync ? "ok" : ""}`}>{s.sync ? "對好 1A" : "還沒對 1A"}</span>
                  </>
                )}
                <button
                  disabled={recording(s.id)}
                  className="ghost small"
                  aria-label={`刪除 ${shootName(s)}`}
                  onClick={() => {
                    if (window.confirm(`刪除「${shootName(s)}」的錄音和筆記？刪掉就找不回來。`)) {
                      dropHearing(s.id);
                      void dropSession(s.id);
                    }
                  }}
                >
                  刪除
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="在別台電腦錄的">
        <FileDrop compact accept=".zip" label="放備份檔（.zip）" hint="企劃按「下載備份」拿到的" file={null} onFile={(f) => void bring(f)} />
        {error && <Alert kind="error">{error}</Alert>}
        {note && <Alert kind="warn">{note}</Alert>}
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
  const recording = mine && rec.phase !== "off";
  /** 只在記憶體的錄音：關掉分頁就不見，下載過才放心 */
  const loose = useUnsavedTape(s.id) > 0 && needsBackup(s);
  const { file: full, job, error: alignError } = useAligning(s.id);
  const laughing = useLaughing(s.id).progress !== null;
  // 沒指定就從還沒做的那一步開始；正在錄就一定在錄音那一步
  const step = recording ? 1 : (asked ?? (!taped(s).length && !s.sync ? (s.late || job ? 3 : 1) : !s.sync ? (Object.values(s.wrap).some((v) => v.trim()) ? 3 : 2) : 4));
  const hearing = useHearing(s.id);
  /** 在第 4 步另外放的 1A。和第 3 步的分開：放錯了不會弄亂那邊 */
  const [earFile, setEarFile] = useState<File | null>(null);
  useLeaveWarning(loose);
  const [packing, setPacking] = useState(false);
  const [packed, setPacked] = useState<{ ok: boolean; text: string } | null>(null);

  /** 檔案要叫什麼：下載的時候才問，問過就記住 */
  const [ask, setAsk] = useState<{ name: (s: Session) => string; go: (s: Session) => void } | null>(null);
  const named = (name: (s: Session) => string, go: (s: Session) => void) => (s.code || s.title ? go(s) : setAsk({ name, go }));

  async function backup(s: Session) {
    setPacking(true);
    setPacked(null);
    try {
      await saveRest(s.id);
      const short: string[] = [];
      const audio: ZipEntry[] = [];
      for (const t of s.takes) {
        const blob = await readTake(s.id, t.n, t.mime).catch(() => null);
        const data = blob && new Uint8Array(await blob.arrayBuffer().catch(() => new ArrayBuffer(0)));
        if (data?.length) audio.push({ name: audioName(t), content: data });
        if (t.sec > 0 && (data?.length ?? 0) < t.bytes) short.push(data?.length ? `第 ${t.n} 段錄音不完整` : `第 ${t.n} 段錄音不在這台電腦`);
      }
      const warn = short.length ? `注意：${short.join("、")}。` : "";
      const files: ZipEntry[] = [{ name: NOTES_FILE, content: backupJson(s) }, { name: "現場筆記.txt", content: notesText(s) + (warn && `\n${warn}\n`) }, ...audio];
      downloadZip(makeZip(files), backupName(s));
      if (!short.length) await patchSession(s.id, (x) => ({ ...x, backupAt: Date.now() }));
      setPacked(short.length ? { ok: false, text: `已經下載，但是${warn}其他都在。` } : { ok: true, text: `下載好了：${backupName(s)}。請放進這一集的 Drive 資料夾${s.sync ? "" : "，跟剪輯師說一聲。1A 做好之後，你或剪輯師都可以在這一頁打開它來對時間"}。${laughing ? "還在找大家笑的地方，找完請再下載一次。" : ""}` });
    } catch (e) {
      setPacked({ ok: false, text: `下載不了：${(e as Error)?.message ?? e}。先不要關掉這個分頁，再按一次。` });
    } finally {
      setPacking(false);
    }
  }
  const saveButton = (big: boolean) => (
    <button className={`btn ${big ? "primary big" : "small"}`} onClick={() => named(backupName, (x) => void backup(x))} disabled={packing || recording || !(s.takes.length || s.marks.length || s.sync)}>
      <IconDownload size={big ? 20 : 16} />
      {packing ? "打包中…" : big ? "下載備份，今天完成" : "下載備份"}
    </button>
  );

  return (
    <>
      <div className="live-head">
        <a href="#/live" className="ghost small">
          ← 所有場次
        </a>
        <strong>{shootName(s)}</strong>
        <small>
          {s.title && s.code && `${s.code}・`}
          {(s.title || s.code) && s.date}
          {s.planner && `・${s.planner}`}
        </small>
        {saveButton(false)}
      </div>
      {packed && (
        <Alert kind={packed.ok ? "success" : "error"}>
          {packed.text}
          {packed.ok && !recording && (
            <button type="button" className="link-btn" onClick={() => setAsk({ name: backupName, go: (x) => void backup(x) })}>
              改檔名
            </button>
          )}
        </Alert>
      )}
      {ask && (
        <AskName
          s={s}
          name={ask.name}
          onClose={() => setAsk(null)}
          onOk={(x) => {
            setAsk(null);
            // 記住：畫面和備份裡都用這個，之後下載不用再填
            void patchSession(s.id, ({ code: _, ...now }) => ({ ...now, title: x.title, date: x.date, ...(x.code && { code: x.code }) }));
            ask.go(x);
          }}
        />
      )}
      {loose && <Alert kind="error">有一段錄音存不進這台電腦（硬碟滿了，或瀏覽器不給存），只暫時留在這個分頁。先不要關掉；{recording ? "停下來之後，" : ""}請馬上按「下載備份」。</Alert>}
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
      {step === 2 && <WrapUp s={s} save={saveButton(true)} />}
      {step === 3 && <Align s={s} file={full} job={job} error={alignError} onFile={(f) => f && startAligning(s.id, f)} />}
      {step === 4 && <Write s={s} named={named} save={saveButton(false)} hearing={hearing} file={earFile ?? (full?.name === s.sync?.fullName ? full : null)} onFile={setEarFile} />}
    </>
  );
}

/** 下載之前問影片 CODE，直接看得到檔名。沒有 CODE 也能下載 */
function AskName({ s, name, onOk, onClose }: { s: Session; name: (s: Session) => string; onOk: (s: Session) => void; onClose: () => void }) {
  const [typed, setTyped] = useState(s.code ?? "");
  const [date, setDate] = useState(s.date);
  const next = nameIt({ ...s, date: date || s.date }, typed);
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="live-ask" role="dialog" aria-modal="true" aria-label="檔案名稱">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onOk(next);
        }}
      >
        <Field label="影片 CODE">
          <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="例如 RW_MY_0021" autoFocus />
        </Field>
        {/* 拍完才開的場次，今天不一定是拍攝那天 */}
        {s.late && (
          <Field label="哪一天拍的">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        )}
        <p className="hint">
          檔名：<b>{name(next)}</b>
        </p>
        <div className="actions">
          <button className="btn primary" type="submit">
            <IconDownload size={18} />
            {typed.trim() ? "下載" : "沒有 CODE，直接下載"}
          </button>
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------- 1 錄音 ----------

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
const pressable = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("button, a, [role=button]");
/** 滑鼠點過的按鈕不要留著焦點，不然接著按空白鍵會變成再按它一次 */
const letGo = (e: { detail: number; currentTarget: HTMLElement }) => e.detail > 0 && e.currentTarget.blur();
/** 中文輸入法選字的 Enter、空白都不算 */
const composing = (e: ReactKey) => e.nativeEvent.isComposing || e.keyCode === 229;

function Record({ s }: { s: Session }) {
  const rec = useRecorder();
  const mine = rec.session === s.id;
  const phase = mine ? rec.phase : "off";
  const lost = phase === "lost" || (phase === "starting" && rec.resuming);
  const live = phase === "on" || lost;
  const elsewhere = !mine && rec.phase !== "off";
  /** 停著（休息、忘了接著錄）也能按星星：先用時刻記下來 */
  const canMark = live || (s.takes.length > 0 && !elsewhere);
  const [text, setText] = useState("");
  /** 開始打字的那一刻：評論講的是那時候的事，不是打完的時候 */
  const from = useRef<ReturnType<typeof stamp> | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useState<{ kind: MarkKind; n: number } | null>(null);
  /** 沒在錄的時候按的 */
  const [offMark, setOffMark] = useState(false);
  /** 焦點在清單的「補一句」 */
  const [inList, setInList] = useState(false);

  const press = (kind: MarkKind, words = "", when = stamp()) => {
    addMark(s.id, kind, words, when);
    setFlash((f) => ({ kind, n: (f?.n ?? 0) + 1 }));
    if (when.take === null) setOffMark(true);
  };
  function send() {
    if (text.trim()) press("note", text.trim(), from.current ?? stamp());
    setText("");
    from.current = null;
  }
  const latest = useRef({ press, send, text });
  latest.current = { press, send, text };
  // 打到一半切到別頁：打好的先存起來
  useEffect(() => () => void (latest.current.text.trim() && addMark(s.id, "note", latest.current.text.trim(), from.current ?? stamp())), [s.id]);
  useEffect(() => {
    if (phase === "on") setOffMark(false);
  }, [phase]);

  useEffect(() => {
    if (!canMark) return;
    const on = (e: KeyboardEvent) => {
      // 下載視窗、API Key 開著的時候，按鍵都是給它的
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector('[aria-modal="true"]')) return;
      // 看按鍵位置，不看字：開著中文輸入法也能按
      const enter = e.code === "Enter" || e.code === "NumpadEnter";
      const kind = e.code === "Space" ? "star" : e.code === "KeyX" ? "cut" : null;
      if (!kind && !enter) return;
      // 用鍵盤移到按鈕上的人：空白鍵和 Enter 是按那顆按鈕
      if (e.code !== "KeyX" && pressable(e.target)) return;
      // 按住不放也要擋，不然頁面會往下捲
      e.preventDefault();
      if (e.repeat) return;
      if (kind) latest.current.press(kind);
      else box.current?.focus();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [canMark]);

  const now = s.takes.find((t) => t.n === rec.take)?.sec ?? 0;
  const done = recordedSec(s) - (live ? now : 0);
  const marks = [...s.marks].sort((a, b) => b.at - a.at);
  const start = (
    <button className="btn primary big" onClick={(e) => (letGo(e), void startRecording(s.id))} disabled={phase === "starting" || elsewhere}>
      <IconMic size={22} />
      {phase === "starting" ? "等麥克風…" : s.takes.length ? "接著錄" : "開始錄音"}
    </button>
  );

  return (
    <>
      <Section className={`live-rec ${lost ? "lost" : phase}`}>
        {elsewhere && (
          <Alert kind="warn">
            另一場正在錄音，要先停下來才能錄這一場。
            <button className="btn small" onClick={() => void stopRecording()}>
              停下那一場
            </button>
          </Alert>
        )}
        {mine && rec.error && <Alert kind="error">{rec.error}</Alert>}
        {offMark && !live && <Alert kind="error">現在沒有在錄音！記號先用時刻記下了，請按「接著錄」。</Alert>}
        {!live ? (
          <div className="live-go">
            {start}
            {s.takes.length > 0 && (
              <button className="btn big" onClick={() => go(s.id, 2)}>
                拍完了
                <IconArrowRight size={18} />
              </button>
            )}
            <p className="hint">
              {phase === "starting"
                ? "瀏覽器在網址列附近問能不能用麥克風，請按「允許」。"
                : s.takes.length
                  ? `已經錄了 ${hms(recordedSec(s))}，${s.takes.length} 段。`
                  : "電腦放在聽得到現場的地方就好，不用接現場的麥克風。插著電，不要闔上。請用一般視窗，不要用無痕視窗。"}
            </p>
          </div>
        ) : (
          <>
            <div className="live-bar">
              <span className={`live-dot ${lost ? "lost" : "on"}`} aria-hidden />
              <strong className="live-clock" role="timer">
                {hms(done + (phase === "on" ? rec.sec : now))}
              </strong>
              {lost ? (
                <>
                  <span className="live-level-text">沒有在錄音</span>
                  {start}
                </>
              ) : (
                <span className="live-level" aria-hidden title={rec.mic}>
                  <i style={{ width: `${Math.min(100, Math.sqrt(rec.level) * 180)}%` }} />
                </span>
              )}
              <button
                className="btn"
                disabled={phase === "starting"}
                onClick={(e) => {
                  letGo(e);
                  // 打好還沒送出的評論一起存
                  send();
                  void stopRecording();
                }}
              >
                <IconStop size={18} />
                停
              </button>
            </div>
            {phase === "on" && rec.quiet && (
              <Alert kind="warn">
                <IconAlert size={16} /> 好一陣子沒聽到聲音。請看麥克風有沒有開對{rec.mic && `（現在用「${rec.mic}」）`}。
              </Alert>
            )}
            {phase === "on" && rec.hole > 0 && <Alert kind="warn">中間有大約 {rec.hole} 秒沒錄到（電腦睡著或卡住了）。現在有在錄，星星的時間不會錯。請讓電腦插著電、不要休眠。</Alert>}
          </>
        )}
        {canMark && (
          <>
            <div className="live-keys">
              <button className="live-key star" onClick={(e) => (letGo(e), press("star"))}>
                <IconStar size={40} />
                <b>要留</b>
                <kbd>空白鍵</kbd>
              </button>
              <button className="live-key cut" onClick={(e) => (letGo(e), press("cut"))}>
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
                onKeyDown={(e) => {
                  if (composing(e)) return;
                  // 打開了又不想寫：空白鍵還是星星
                  const star = e.code === "Space" && !text;
                  if (e.key !== "Enter" && e.key !== "Escape" && !star) return;
                  e.preventDefault();
                  if (e.repeat) return;
                  if (star) press("star");
                  else if (e.key === "Enter") send();
                  box.current?.blur();
                }}
              />
            </div>
            {inList ? (
              <span className="live-flash typing" role="status">
                正在打字。按 Enter 打完，才能繼續用快捷鍵。
              </span>
            ) : (
              <span key={flash?.n} className={`live-flash ${flash?.kind ?? ""}`} role="status">
                {flash ? `記下了：${KIND_LABEL[flash.kind]}` : ""}
              </span>
            )}
          </>
        )}
      </Section>
      {marks.length > 0 && (
        <Section title={summary(s)}>
          <ul className="live-marks" onFocus={(e) => setInList(typing(e.target))} onBlur={() => setInList(false)}>
            {marks.map((m) => (
              <MarkRow key={m.id} s={s} m={m} when={m.take === null ? `約 ${hms(sceneTime(s, m))}` : hms(sceneTime(s, m))} />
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
      <input type="text" value={m.text} placeholder="補一句" aria-label={`${KIND_LABEL[m.kind]} ${when} 的說明`} onChange={(e) => change({ text: e.target.value })} onKeyDown={(e) => !composing(e) && (e.key === "Enter" || e.key === "Escape") && e.currentTarget.blur()} />
      <button className="ghost small" aria-label={`拿掉 ${when}`} onClick={() => void patchSession(s.id, (x) => ({ ...x, marks: x.marks.filter((k) => k.id !== m.id) }))}>
        ×
      </button>
    </li>
  );
}

// ---------- 2 總結 ----------

function WrapUp({ s, save }: { s: Session; save: ReactNode }) {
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
        {save}
        <button className="btn" onClick={() => go(s.id, 3)}>
          已經有 1A，下一步
          <IconArrowRight size={18} />
        </button>
      </div>
      <p className="hint">錄音只在這台電腦的瀏覽器裡，請下載一份放進 Drive，跟剪輯師說一聲。1A 做好之後，你或剪輯師打開這一份就能對時間。</p>
    </Section>
  );
}

// ---------- 3 對 1A ----------

function Align({ s, file, job, error, onFile }: { s: Session; file: File | null; job: { value: number; label: string } | null; error: string | null; onFile: (f: File | null) => void }) {
  const placed = useMemo(() => placedMarks(s), [s]);
  const gone = placed.filter((p) => p.full === null).length;
  const pct = Math.round(matched(s) * 100);
  const newer = newerTakes(s).length;
  /** 新放的檔案對不上：以前對好的還在，但不要讓人以為是這個檔的 */
  const old = !!error && !!s.sync;
  return (
    <>
      <Section title="放 1A 進來">
        <FileDrop accept="audio/*,video/*,.mp3,.wav,.m4a,.mp4,.mov" label="1A 的聲音" hint="在 Premiere 打開整場的時間軸（1A 或 speaker cut），從開頭到結尾只匯出聲音（MP3 就可以）" file={file} onFile={onFile} />
        {job && <Progress value={job.value} label={job.label} />}
        {error && (
          <Alert kind="error">
            {error}
            {old && ` 現在用的還是上一個檔「${s.sync!.fullName}」的時間。`}
          </Alert>
        )}
        {!job && !error && newer > 0 && <Alert kind="warn">放 1A 之後又錄了 {newer} 段，還沒對時間。請再放一次 1A。</Alert>}
        {!job && !error && !newer && s.sync && !taped(s).length && (
          <Alert kind="success">
            <IconCheck size={16} /> 「{s.sync.fullName}」放好了。這一場沒有現場錄音，一樣可以讓電腦聽文字、找大家笑的地方。
          </Alert>
        )}
        {!job && !error && !newer && s.sync && taped(s).length > 0 && (
          <Alert kind={pct >= 60 ? "success" : "warn"}>
            <IconCheck size={16} /> 和「{s.sync.fullName}」對好了：現場錄音有 {pct}% 在 1A 裡找到。{gone > 0 && `有 ${gone} 個記號不在 1A 裡（開拍前，或攝影機沒在錄）。`}
          </Alert>
        )}
        {!taped(s).length && !s.sync && !job && !error && <p className="hint">這一場沒有現場錄音也可以放：電腦會寫出文字稿、標出大家笑的地方。</p>}
      </Section>
      {s.sync && !job && <Marks s={s} file={error ? null : file} />}
      {s.sync && !job && !error && (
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

/** 電腦聽到的笑聲：給人抽聽幾個，看準不準 */
function Laughs({ s, file, play }: { s: Session; file: File | null; play: ((at: number) => void) | null }) {
  const { progress, failed } = useLaughing(s.id);
  const all = s.sync?.laughs;
  const top = useMemo(() => biggest(all ?? [], 12), [all]);
  if (progress !== null) return <Progress value={progress} label="在找大家笑的地方（可以先做別的事，這個分頁不要關）" />;
  // 找到一半重新整理過、或以前就對好的場次，都還沒有笑聲：要說出來，不然人以為現場沒人笑
  if (!all)
    return (
      <p className="live-nolaugh">
        {failed ? "這次沒辦法找大家笑的地方，其他都不受影響。" : "還沒找大家笑的地方。"}
        {file ? (
          <button className="btn small" onClick={() => findSessionLaughs(s.id, file)}>
            {failed ? "再試一次" : "現在找"}
          </button>
        ) : (
          "再放一次 1A 就會找。"
        )}
      </p>
    );
  if (!all.length) return <p className="hint">電腦沒有聽到笑聲。</p>;
  return (
    <div className="live-laughs">
      <p>
        電腦聽到大家笑了 <b>{all.length} 次</b>，最大的 {top.length} 次在這裡，點一下聽聽看。給剪輯師的筆記和文字稿會自動帶上。
      </p>
      <ul>
        {top.map((l) => (
          <li key={l.at}>
            <button className="btn small" disabled={!play} onClick={() => play?.(l.at)} aria-label={`聽 ${hms(l.at)} 的笑聲`}>
              <IconPlay size={14} />
              {hms(l.at)}
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">有些會聽錯。有笑聲只代表現場有人笑，要不要留還是你決定。</p>
    </div>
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
    <Section title={s.marks.length ? summary(s) : "大家在笑的地方"} aside={<small>時間是 1A 的時間</small>}>
      {src && <audio ref={player} src={src} controls className="live-player" />}
      <Laughs s={s} file={file} play={src ? play : null} />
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

/** 笑聲會放進筆記和文字稿：還沒找完就複製，裡面不會有，要先說 */
function LaughsLeft({ s }: { s: Session }) {
  const { progress, failed } = useLaughing(s.id);
  if (progress !== null) return <Progress value={progress} label="還在找大家笑的地方，找完再複製，筆記和文字稿才會有" />;
  if (s.sync?.laughs) return null;
  return (
    <p className="live-nolaugh">
      {failed ? "大家笑的地方這次沒找成，筆記裡不會有。" : "還沒找大家笑的地方，筆記裡不會有。"}
      <button className="btn small" onClick={() => go(s.id, 3)}>
        回第 3 步找
      </button>
    </p>
  );
}

const LEFT = (sec: number) => (sec < 90 ? "快好了" : `大約還要 ${Math.ceil(sec / 60)} 分鐘`);

function Write({
  s,
  hearing: { sheet: kept, progress: hearing, error: hearError, elsewhere },
  save,
  named,
  file,
  onFile,
}: {
  s: Session;
  hearing: ReturnType<typeof useHearing>;
  save: ReactNode;
  /** 下載檔案之前先問影片 CODE */
  named: (name: (s: Session) => string, go: (s: Session) => void) => void;
  /** 要聽的 1A：第 3 步對好的那個，或在這一步另外放的 */
  file: File | null;
  onFile: (f: File) => void;
}) {
  const { text: sheet, heard } = kept;
  /** 這個網站有放聽寫模型才給這個選項；have 是已經下載過 */
  const [model, setModel] = useState<{ m: Manifest; have: boolean } | null>(null);
  useEffect(() => {
    let on = true;
    void findModel().then(async (m) => m && on && setModel({ m, have: await hasModel(m) }));
    return () => void (on = false);
  }, [hearing === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  /** 人填的「那裡是 1A 的幾分幾秒」 */
  const [starts, setStarts] = useState<string[]>([]);
  const read1: Sheet = useMemo(() => readSheet(sheet, s.sync?.fullSec, starts.map((v) => (v ? readTime(v) : null))), [sheet, s.sync, starts]);
  const { lines, parts, over } = read1;
  const merged = useMemo(() => (lines.length ? sheetWithMarks(lines, placedMarks(s), s.sync?.laughs) : ""), [lines, s]);
  const timed = lines.some((l) => l.at !== null);
  const setSheet = (v: string, byEar = heard && stillHeard(sheet, v)) => {
    void saveSheet(s.id, { text: v, heard: byEar, ...(byEar && kept.of && { of: kept.of }) }).catch(() => {});
    setStarts([]);
    setSent(false);
  };

  const hear = (f: File) => {
    if (sheet && !window.confirm("要用電腦聽的換掉現在的文字稿嗎？")) return;
    setStarts([]);
    setSent(false);
    void startHearing(s, f, model!.m);
  };
  async function read(f: File | null) {
    if (!f) return;
    setError(null);
    try {
      setSheet(/\.srt$/i.test(f.name) ? await readFileText(f) : await readScriptFile(f), false);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  }
  async function ask() {
    const prompt = editPrompt(s, merged, timed, heard);
    const copied = await Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => !!navigator.clipboard, () => false);
    if (!copied) return setError("這個瀏覽器不讓網頁複製，請換 Chrome 或 Edge。");
    setSent(true);
    openApp(claudeLink(prompt, /Windows/.test(navigator.userAgent)).href);
  }

  /** 之後換過 1A：這份文字稿的時間是舊的，和新的笑聲、星星對不起來 */
  const stale = heard && !!kept.of && !!s.sync && (kept.of.name !== s.sync.fullName || Math.abs(kept.of.sec - s.sync.fullSec) > 1);
  const ready = !!merged && !stale;
  if (!s.sync)
    return (
      <Section title="先放 1A">
        <p>{taped(s).length ? "對好時間，星星才知道要放在文字稿的哪一句。" : "放整場的聲音，電腦才能寫文字稿、找大家笑的地方。"}</p>
        <button className="btn primary big" onClick={() => go(s.id, 3)}>
          <IconClock size={20} />去放 1A
        </button>
      </Section>
    );
  const marked = s.marks.length > 0 || Object.values(s.wrap).some((v) => v.trim());
  return (
    <>
      <Section title="交給剪輯師">
        <p>剪輯師有用 Premiere 外掛的話，<b>做這個就好</b>：按下面複製，傳給剪輯師，請對方做剪輯腳本的時候一起貼給 Claude。AI 只看逐字稿，看不出哪裡好笑。</p>
        {newerTakes(s).length > 0 && (
          <Alert kind="warn">
            放 1A 之後又錄了音，新的星星還沒對時間。
            <button className="btn small" onClick={() => go(s.id, 3)}>
              回第 3 步再放一次 1A
            </button>
          </Alert>
        )}
        <LaughsLeft s={s} />
        <div className="actions">
          <CopyButton text={editorNotes(s)} label="複製現場筆記" />
          {needsBackup(s) && save}
        </div>
        {needsBackup(s) && <p className="hint">備份請再下載一次，放進這一集的 Drive 資料夾（裡面多了 1A 的時間）。{s.marks.length > 0 && "片子剪完就能自動算出，你按的星星最後留下幾成。"}</p>}
        {!marked && <p className="hint">{s.sync.laughs?.length ? "這一場沒有星星、評論或總結，筆記裡只有電腦聽到的笑聲。" : "這一場還沒有星星、評論或總結。"}</p>}
      </Section>
      <h2 className="live-or">剪輯師沒有用外掛？請 Claude 先寫剪輯腳本初稿</h2>
      <Section step={1} title="文字稿">
        {model && !hearing && elsewhere && <p className="hint">電腦正在聽《{elsewhere}》，聽完才能聽這一場。</p>}
        {model && !hearing && !elsewhere && (
          <>
            {file && (
              <div className="actions">
                <button className={`btn big ${merged ? "" : "primary"}`} onClick={() => hear(file)}>
                  <IconMic size={20} />
                  {heard ? "再聽一遍" : "讓電腦聽一遍，不用自己打"}
                </button>
              </div>
            )}
            {/* 檔案有問題的時候，一定要有地方換 */}
            {(!file || hearError) && (
              <FileDrop compact accept="audio/*,video/*,.mp3,.wav,.m4a,.mp4,.mov" label={file ? "換一個檔" : "再放一次 1A，讓電腦聽一遍"} hint={`要放第 3 步對好的那個：${s.sync.fullName}`} file={null} onFile={(f) => f && (onFile(f), hear(f))} />
            )}
            <p className="hint">
              {file && `要聽的是 ${file.name}。`}不花錢、不用 key，聲音不會上傳。{!model.have && `第一次要下載 ${Math.round(totalBytes(model.m) / 1048576)} MB 的聽寫程式。`}會有錯字，看得懂在講什麼就好；<b>馬來話聽不懂</b>，馬來話多的集數請用自己的文字稿。
              <br />
              聽寫用的是 FunAudioLLM 的 SenseVoice 模型（<a href="./licenses.txt" target="_blank" rel="noopener noreferrer">授權</a>）。
            </p>
          </>
        )}
        {hearing && (
          <>
            <Progress value={hearing.value} label={hearing.step === "model" ? "下載聽寫程式（只要一次）" : hearing.step === "open" ? "準備中" : `正在聽${hearing.left !== undefined ? `，${LEFT(hearing.left)}` : ""}`} />
            <div className="actions">
              <button className="btn" onClick={() => stopHearing(s.id)}>
                <IconStop size={18} />
                停
              </button>
            </div>
            <p className="hint">80 分鐘的 1A 大約要 10 分鐘，舊電腦會更久。可以先去做別的事，這個分頁不要關。</p>
          </>
        )}
        {hearError && <Alert kind="error">{hearError}</Alert>}
        {stale && !hearing && (
          <Alert kind="warn">
            這份文字稿是聽舊的 1A「{kept.of!.name}」寫的，現在的 1A 是「{s.sync.fullName}」，時間可能對不起來。請再聽一遍。
            <button className="btn small" onClick={() => void saveSheet(s.id, { ...kept, of: { name: s.sync!.fullName, sec: s.sync!.fullSec } }).catch(() => {})}>
              內容一樣，繼續用
            </button>
          </Alert>
        )}
        {heard && !stale && !hearing && lines.length > 0 && (
          <Alert kind="success">
            <IconCheck size={16} /> 電腦聽好了，{lines.length} 句。錯字不用改，Claude 看得懂；人名、數字再自己確認。
          </Alert>
        )}
        {/* 聽的時候收起來：聽完會填進來，會蓋掉剛打的 */}
        {!hearing && (
          <>
            <FileDrop compact accept={`${SCRIPT_ACCEPT.replace(",.pdf", "")},.srt`} label="自己的文字稿或字幕檔" hint="Google 文件請下載成 Word（.docx）；也可以貼在下面" file={null} onFile={(f) => void read(f)} />
        <textarea className="live-sheet" rows={6} value={sheet} onChange={(e) => setSheet(e.target.value)} placeholder="或把文字稿貼在這裡（要有時間，例如 0213）" aria-label="文字稿" />
          </>
        )}
        {error && <Alert kind="error">{error}</Alert>}
        {lines.length > 0 && !timed && <Alert kind="warn">文字稿裡沒看到時間，星星只能放在最後面，大家笑的地方放不進去。請用有寫時間的文字稿，或 1A 的字幕檔。</Alert>}
        {parts.map((p, i) => (
          <div className="live-part" key={i}>
            <p>
              {p.line === 0 ? "文字稿的時間比 1A 還長，可能是攝影機的時間。" : `文字稿從第 ${p.line + 1} 句開始，時間又重新算（換卡之後）。`}
              <small>「{lines[p.line]?.text.slice(0, 24)}」</small>
            </p>
            <Field label={`寫 ${hms(p.written)} 的地方，是 1A 的幾分幾秒？`}>
              <input type="text" value={starts[i] ?? ""} placeholder={`${hms(p.start)}（猜的）`} onChange={(e) => setStarts((v) => Object.assign([...v], { [i]: e.target.value }))} />
            </Field>
          </div>
        ))}
        {parts.length > 0 && <Alert kind="warn">上面的時間請在 1A 找到那一句，填對了，星星才會放到對的地方。</Alert>}
        {over && <Alert kind="warn">文字稿有些時間比 1A 還長，後面的星星可能放不準。請確認文字稿和 1A 是同一場。</Alert>}
      </Section>
      <Section step={2} title="請 Claude 寫初稿">
        <div className="actions">
          <button className="btn primary big" disabled={!ready} onClick={() => void ask()}>
            <IconSparkle size={20} />
            複製，打開 Claude
          </button>
          <button className="btn" disabled={!ready} onClick={() => named(handoutName, (x) => downloadText(handout(x, merged), handoutName(x)))}>
            <IconDownload size={18} />
            有星星的文字稿
          </button>
          {ready && <CopyButton text={editPrompt(s, merged, timed, heard)} label="只複製" />}
        </div>
        {sent && (
          <Alert kind="info">
            <IconUpload size={16} /> 已經複製好。在 Claude 的對話框貼上、送出就可以。它寫的是初稿，刪哪裡請你決定。
          </Alert>
        )}
        <p className="hint">用你們訂閱的 Claude，不用 key，不另外花錢。</p>
      </Section>
      {ready && (
        <Section title={s.marks.length ? "星星放在這裡" : "文字稿"}>
          <pre className="live-merged">{merged}</pre>
        </Section>
      )}
    </>
  );
}
