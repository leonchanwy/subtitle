// 「挑短片」：Claude 看整集字幕，列出適合剪成短片的片段；人看過、改過，決定要剪哪幾支，
// 預設用訂閱的 Claude（複製指令、貼回答案，不用 key 不另外花錢）；有 key 的可以直接挑。
// 交給 Claude 在 Premiere 裡剪（CCY），或拿時間回長片時間軸自己剪。
// 只給建議，不會動到字幕。挑選的邏輯在 lib/pipeline/highlights.ts。
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Advanced, Alert, CopyButton, openApp } from "../components";
import { IconCheck, IconDownload, IconPlay, IconScissors, IconSparkle } from "../icons";
import { claudeLink, clipsPrompt } from "../lib/claudeClips";
import { aboutUsd } from "../lib/cost";
import { friendlyError } from "../lib/llm";
import { embedWith, forecastUsd, usePastShorts } from "../lib/pastShorts";
import { FORECAST_MODEL, forecast, similar } from "../lib/pipeline/forecast";
import { type Highlight, claudeAsk, cutsOf, findHighlights, highlighterFor, highlightsText, lengthOf, linesIn, readClaude, settle, timecode } from "../lib/pipeline/highlights";
import { defaultAsk } from "../lib/pipeline/translate";
import { formatClock } from "../lib/ranges";
import { type ZipEntry, makeZip } from "../lib/zip";
import ClipCut from "./ClipCut";

type Cue = { start: number; end: number; text: string };

/** 正在做的工作放在元件外面：挑到一半換頁、換步驟，回來還在。run 是第幾次，被新的一次取代就不算 */
type Job = { run: number; stage: "find" | "guess" | null; error: string | null; found: Highlight[] | null };
const IDLE: Job = { run: 0, stage: null, error: null, found: null };
let runs = 0;
const jobs = new Map<string, Job>();
/** 請訂閱的 Claude 挑的時候，那一份字幕長怎樣：等回答的時候人可能又改了字、換了頁 */
const asked = new Map<string, Cue[]>();
/** 畫面上現在的清單：猜的時候人可能又改了，要合進最新的 */
const latest = new Map<string, Highlight[]>();
export const fileKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
const watchers = new Set<() => void>();
const setJob = (id: string, job: Job) => {
  jobs.set(id, job);
  watchers.forEach((f) => f());
};
const patchJob = (id: string, p: Partial<Job>) => setJob(id, { ...(jobs.get(id) ?? IDLE), ...p });
const watch = (f: () => void) => {
  watchers.add(f);
  return () => watchers.delete(f);
};

/** 同一支影片重新做：上一份字幕挑的不算，還在路上的也不要 */
export const dropHighlightJob = (id: string) => {
  jobs.delete(id);
  watchers.forEach((x) => x());
};
/** 放在整頁：不管人在哪一步，挑好就收下來 */
export function useHighlightJob(id: string, onFound: (h: Highlight[]) => void) {
  const found = useSyncExternalStore(watch, () => jobs.get(id)?.found ?? null);
  useEffect(() => {
    if (!found) return;
    onFound(found);
    patchJob(id, { found: null });
  }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);

export default function HighlightsPanel({
  id,
  name,
  file,
  cues,
  ccy,
  keys,
  found: saved,
  wait,
  note,
  video,
  srtOf,
  onChange,
  save,
}: {
  /** 哪一份字幕：挑到一半換頁，回來靠它認 */
  id: string;
  name: string;
  /** 沒有影片也能挑，只是不能預覽 */
  file: File | null;
  cues: Cue[];
  ccy: boolean;
  keys: { anthropic?: string; openai?: string; google?: string };
  found: Highlight[] | null;
  /** 字幕還不能下載的原因（例如馬來文還在寫） */
  wait: string | null;
  /** 可以交，但要先知道的（例如馬來文還沒跟著更新） */
  note: string | null;
  /** 給 Claude 認出是哪一條長片時間軸：全長（秒），知道時間軸名字更好 */
  video: { name: string; seconds: number | null; sequence?: string };
  /** 這一支的 SRT，時間從 0 開始。whole：照清單上的整秒剪 */
  srtOf: (h: Highlight, whole: boolean) => string;
  /** 改了留哪幾句 */
  onChange: (list: Highlight[]) => void;
  /** 挑好、改過就存；人可能已經換頁了 */
  save: (list: Highlight[]) => void;
}) {
  const job = useSyncExternalStore(watch, () => jobs.get(id) ?? IDLE);
  const finder = highlighterFor(keys);
  // 挑完之後字幕可能又改過：照現在的句子重新對一次
  const found = useMemo(() => saved?.map((h) => settle(cues, h)) ?? null, [saved, cues]);
  const picked = found?.filter((h) => h.picked) ?? [];
  /** 打開哪一支（第幾個、按了幾次：同一支再按一次就重播） */
  const [open, setOpen] = useState<{ k: number; n: number } | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  // 換了一份清單：打開的、說過的都不算
  const titles = saved?.map((h) => h.title).join("\n");
  useEffect(() => {
    setOpen(null);
    setSent(null);
  }, [titles]);

  /** 已經挑過，要請 Claude 再挑一次 */
  const [again, setAgain] = useState(false);
  /** 貼上的回答有問題；null 是還沒貼 */
  const [answerError, setAnswerError] = useState<string | null>(null);
  /** 瀏覽器不讓網頁讀剪貼簿：給一格讓人自己貼 */
  const [typing, setTyping] = useState(false);
  const [askedNow, setAskedNow] = useState(asked.has(id));

  if (found) latest.set(id, found);
  const busy = job.stage !== null;
  const past = usePastShorts();
  // 只拿 CCY 的短片考過，其他影片不猜
  const canGuess = ccy && !!keys.openai;

  const mayReplace = () => !found?.some((h) => h.ai || h.picked) || window.confirm("重新挑會換掉現在這幾支，勾過、改過的都會不見。要重新挑嗎？");

  /** 先複製再打開：指令很長，多半要人自己貼 */
  async function askSubscription() {
    const prompt = claudeAsk(cues, ccy);
    setAnswerError(null);
    const copied = await Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => !!navigator.clipboard, () => false);
    if (!copied) return setAnswerError("這個瀏覽器不讓網頁複製，請換 Chrome 或 Edge。");
    asked.set(id, cues);
    setAskedNow(true);
    openApp(claudeLink(prompt, /Windows/.test(navigator.userAgent)).href);
  }

  function takeAnswer(text: string) {
    let list: Highlight[];
    try {
      list = readClaude(text, cues, asked.get(id));
    } catch (e) {
      return setAnswerError((e as Error).message);
    }
    if (!mayReplace()) return;
    // 用 key 挑到一半的不要了
    setJob(id, { ...IDLE, run: ++runs });
    asked.delete(id);
    setAskedNow(false);
    setAnswerError(null);
    setTyping(false);
    setAgain(false);
    latest.set(id, list);
    onChange(list);
    save(list);
  }
  async function pasteAnswer() {
    const text = await Promise.resolve(navigator.clipboard?.readText?.()).catch(() => undefined);
    if (text === undefined) return setTyping(true);
    takeAnswer(text);
  }

  async function run() {
    if (!finder || jobs.get(id)?.stage || !mayReplace()) return;
    setAgain(false);
    const n = ++runs;
    setJob(id, { run: n, stage: "find", error: null, found: null });
    const alive = () => jobs.get(id)?.run === n;
    try {
      const list = await findHighlights(cues, { ask: finder.ask(), ccy });
      if (!alive()) return;
      save(list);
      latest.set(id, list);
      patchJob(id, { found: list, stage: canGuess ? "guess" : null });
      if (canGuess) await guess(list, n);
    } catch (e) {
      if (alive()) patchJob(id, { stage: null, error: friendlyError(e) });
    }
  }

  /** 猜哪支會紅，再找以前類似的。挑好的已經存了，這一步失敗不影響 */
  async function guess(list: Highlight[], n = ++runs) {
    if (!canGuess || !keys.openai) return;
    patchJob(id, { run: n, stage: "guess", error: null });
    const alive = () => jobs.get(id)?.run === n;
    try {
      const clips = list.map((h) => ({ title: h.title, text: linesIn(cues, h, false).map((l) => l.text).join(" ") }));
      const [scores, like] = await Promise.all([
        forecast(clips.map((c) => c.title), { ask: defaultAsk({ apiKey: keys.openai, provider: "OpenAI", model: FORECAST_MODEL, reasoningEffort: "low" }) }),
        past ? similar(clips, past, embedWith(keys.openai, past)).catch(() => []) : [],
      ]);
      if (!alive()) return;
      const next = (latest.get(id) ?? list).map((h) => {
        const i = list.findIndex((x) => x.title === h.title);
        const score = scores[i];
        return i < 0 || score == null ? h : { ...h, guess: { score, like: like[i] ?? [] } };
      });
      save(next);
      patchJob(id, { found: next, stage: null });
    } catch (e) {
      if (alive()) patchJob(id, { stage: null, error: `短片挑好了，但猜哪支會紅沒有成功：${friendlyError(e)}` });
    }
  }

  function downloadAll() {
    if (!found) return;
    const entries: ZipEntry[] = [{ name: "清單.txt", content: `${highlightsText(found)}\n` }];
    [...found].sort((a, b) => a.start - b.start).forEach((h, i) => entries.push({ name: `${String(i + 1).padStart(2, "0")}_${safeName(h.title)}.srt`, content: srtOf(h, true) }));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([makeZip(entries) as BlobPart], { type: "application/zip" }));
    a.download = `${name}_短片.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function change(k: number, h: Highlight) {
    if (!found) return;
    const list = found.map((x, i) => (i === k ? h : x));
    onChange(list);
    save(list);
    setSent(null);
  }

  /** 指令一定先複製：Claude 沒打開、或太長填不進去，貼上就好 */
  async function handOver() {
    if (!found) return;
    const clips = picked.map((h) => ({ h, srt: srtOf(h, false) }));
    const prompt = clipsPrompt(clips, video);
    const { href, filled } = claudeLink(prompt, /Windows/.test(navigator.userAgent));
    const copied = await Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => !!navigator.clipboard, () => false);
    openApp(href);
    setSent(filled ? "Claude 打開後，指令已經填好，看過按送出。沒有打開就自己開 Claude 桌面版貼上，指令已經複製好了。" : "指令已經複製好了：Claude 打開後貼上，看過按送出。");
    if (!copied) setSent(filled ? "Claude 打開後，指令已經填好，看過按送出。" : "這個瀏覽器不讓網頁複製，請少勾幾支再試一次。");
  }

  return (
    <section className="highlights" aria-label="挑短片">
      <div className="highlights-head">
        <h3>
          <IconScissors size={20} />
          挑短片
        </h3>
        {found?.length ? (
          <button className="link-btn" onClick={() => setAgain(!again)} disabled={busy}>
            {job.stage === "find" ? "正在重新挑…" : again ? "不重新挑了" : "重新挑"}
          </button>
        ) : null}
      </div>
      {job.error && <Alert kind="error">{job.error}</Alert>}
      {(!found?.length || again) && (
        <div className="ask-claude">
          <ol>
            <li className={askedNow ? "done" : "now"}>
              <button className={askedNow ? "btn" : "btn primary"} onClick={() => void askSubscription()} disabled={busy}>
                {askedNow ? <IconCheck size={18} /> : <IconSparkle size={18} />}
                {askedNow ? "再複製一次，打開 Claude" : "請 Claude 挑短片"}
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
              <button className={askedNow ? "btn primary" : "btn"} onClick={() => void pasteAnswer()} disabled={busy}>
                <IconDownload size={18} />
                貼上 Claude 的回答
              </button>
              <small>在 Claude 的回答按複製，再回來按這裡。</small>
              {typing && <textarea autoFocus rows={2} value="" placeholder="在這裡按 Ctrl+V（Mac 按 ⌘V）" aria-label="Claude 的回答" onChange={(e) => takeAnswer(e.target.value)} />}
            </li>
          </ol>
          {answerError && <Alert kind="error">{answerError}</Alert>}
          {finder && (
            <button className="link-btn" onClick={() => void run()} disabled={busy}>
              {busy ? `正在看整集，約 ${finder.wait}…` : `不想貼來貼去：用 key 直接挑（${aboutUsd(finder.estimate(cues))}）`}
            </button>
          )}
        </div>
      )}
      {!!found?.length && (
        <>
          <p className="hint">AI 挑了 {found.length} 支，越前面越有把握。按 ▶ 看它怎麼拼，不要的句子點掉。</p>
          {job.stage === "guess" ? (
            <p className="hint" role="status">
              <span className="spinner" aria-hidden /> 正在猜哪支會紅…
            </p>
          ) : found.some((h) => h.guess) ? (
            <p className="hint">「看好」是 AI 看標題猜的，50 是平常。只能參考：隨便兩支比，猜對大約六成。</p>
          ) : (
            canGuess && (
              <button className="link-btn" onClick={() => void guess(found)}>
                猜哪支會紅（{aboutUsd(forecastUsd(found.length))}）
              </button>
            )
          )}
          <ol>
            {found.map((h, k) => {
              const cuts = cutsOf(h, true);
              return (
                <li key={k} className={open?.k === k ? "on" : undefined}>
                  <button className="play" onClick={() => setOpen({ k, n: (open?.n ?? 0) + 1 })} aria-label={`播放「${h.title}」`}>
                    <IconPlay size={18} />
                  </button>
                  <div>
                    <strong>
                      {h.title}
                      {h.guess && <span className={`guess${h.guess.score >= 60 ? " hot" : ""}`}>看好 {h.guess.score}</span>}
                    </strong>
                    <small>
                      {formatClock(h.start)}–{formatClock(h.end)}（{cuts.length > 1 && `留 ${cuts.length} 段，`}
                      {Math.round(lengthOf(h))} 秒）{h.why && ` · ${h.why}`}
                    </small>
                  </div>
                  {ccy ? (
                    <label className="pick">
                      <input
                        type="checkbox"
                        checked={!!h.picked}
                        onChange={() => change(k, { ...h, picked: h.picked ? undefined : true })}
                        aria-label={`要剪「${h.title}」`}
                      />
                      要剪
                    </label>
                  ) : (
                    <CopyButton small text={timecode(h.start)} label="複製時間" title={`${timecode(h.start)}，貼進 Premiere 就會跳到這裡`} />
                  )}
                  {open?.k === k && (
                    <ClipCut key={open.n} file={file} cues={cues} h={h} onChange={(x) => change(k, x)}>
                      {!!h.guess?.like.length && (
                        <div className="like">
                          <p>以前類似的短片（贏過同期幾成的片）</p>
                          {h.guess.like.map((p, i) => (
                            <p key={i}>
                              <b>贏過 {Math.round(p.score)}%</b>{" "}
                              {p.url ? (
                                <a href={p.url} target="_blank" rel="noreferrer">
                                  {p.title}
                                </a>
                              ) : (
                                p.title
                              )}
                            </p>
                          ))}
                        </div>
                      )}
                    </ClipCut>
                  )}
                </li>
              );
            })}
          </ol>
          {ccy && (
            <>
              <div className="actions">
                <button className="btn primary" onClick={() => void handOver()} disabled={!picked.length || !!wait}>
                  <IconSparkle size={18} />
                  {picked.length ? `交給 Claude 剪 ${picked.length} 支` : "先勾要剪的"}
                </button>
              </div>
              {note && !wait && <Alert kind="info">{note}</Alert>}
              <p className="hint how" role="status">
                {wait ?? sent ?? "先打開 Premiere 的長片專案、Sweetice 面板、Claude 桌面版。Claude 會照你看到的拼法做成新的直式時間軸、放好字幕；長片時間軸不會動。"}
              </p>
            </>
          )}
          <Advanced title="自己剪" summary="複製時間，回 Premiere 的長片時間軸剪" open={!ccy}>
            <div className="actions">
              <CopyButton text={highlightsText(found)} label="複製整張清單" />
            </div>
            <p className="hint">把清單上的時間貼到長片時間軸左上角，就會跳到那一段。從時間軸剪，字幕會跟著一起過去。</p>
          </Advanced>
          <Advanced title="短片字幕" summary="用輸出好的影片另外剪才需要">
            <div className="actions">
              <button className="btn" onClick={downloadAll} disabled={!!wait}>
                <IconDownload size={18} />
                下載每一支的字幕（.zip）
              </button>
            </div>
            <p className="hint">{wait ?? "每一支一個 SRT，時間從 0 開始，照清單上的時間剪就對得上。"}</p>
          </Advanced>
        </>
      )}
    </section>
  );
}
