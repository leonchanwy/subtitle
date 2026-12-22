// 下載頁「挑短片」：AI 看整集字幕，列出適合剪成短片的片段；人看過決定要哪幾段，拿時間回 Premiere 的長片時間軸剪。
// 只給建議，不會動到字幕。挑選的邏輯在 lib/pipeline/highlights.ts。
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Advanced, Alert, CopyButton } from "../components";
import { IconDownload, IconPlay, IconScissors } from "../icons";
import { aboutUsd } from "../lib/cost";
import { friendlyError } from "../lib/llm";
import { type Highlight, findHighlights, highlighterFor, highlightsText, timecode } from "../lib/pipeline/highlights";
import { formatClock } from "../lib/ranges";
import { saveHighlights } from "../lib/work";
import { type ZipEntry, makeZip } from "../lib/zip";

type Cue = { start: number; end: number; text: string };

/** 正在挑的工作放在元件外面：挑到一半換頁、換步驟，回來還在 */
type Job = { busy: boolean; error: string | null; found: Highlight[] | null };
const IDLE: Job = { busy: false, error: null, found: null };
const jobs = new Map<string, Job>();
export const fileKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
const watchers = new Set<() => void>();
const setJob = (id: string, job: Job) => {
  jobs.set(id, job);
  watchers.forEach((f) => f());
};
const watch = (f: () => void) => {
  watchers.add(f);
  return () => watchers.delete(f);
};

/** 同一支影片重新做：上一份字幕挑的不算，還在路上的也不要 */
export const dropHighlightJob = (f: File) => {
  jobs.delete(fileKey(f));
  watchers.forEach((x) => x());
};
/** 放在整頁：不管人在哪一步，挑好就收下來 */
export function useHighlightJob(f: File | null, onFound: (h: Highlight[]) => void) {
  const id = f ? fileKey(f) : "";
  const found = useSyncExternalStore(watch, () => jobs.get(id)?.found ?? null);
  useEffect(() => {
    if (!found) return;
    onFound(found);
    setJob(id, IDLE);
  }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);

export default function HighlightsPanel({
  name,
  file,
  cues,
  ccy,
  keys,
  found,
  wait,
  srtOf,
}: {
  name: string;
  file: File;
  cues: Cue[];
  ccy: boolean;
  keys: { openai?: string; google?: string };
  found: Highlight[] | null;
  /** 字幕還不能下載的原因（例如馬來文還在寫） */
  wait: string | null;
  /** 這一段的 SRT，時間從 0 開始 */
  srtOf: (h: Highlight) => string;
}) {
  const id = fileKey(file);
  const job = useSyncExternalStore(watch, () => jobs.get(id) ?? IDLE);
  const finder = highlighterFor(keys);
  const [playing, setPlaying] = useState<Highlight | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  /** 播到這裡自動停一次；停過、或人自己拉到後面，就不再管 */
  const stopAt = useRef(Infinity);

  // 影片只在按了播放才打開
  const [url, setUrl] = useState<string | null>(null);
  const open = !!playing;
  useEffect(() => {
    if (!open) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => {
      setUrl(null);
      URL.revokeObjectURL(u);
    };
  }, [open, file]);
  useEffect(() => {
    const v = video.current;
    if (!v || !playing || !url) return;
    v.currentTime = playing.start;
    stopAt.current = playing.end;
    void Promise.resolve(v.play?.()).catch(() => {});
  }, [playing, url]);

  async function run() {
    if (!finder || jobs.get(id)?.busy) return;
    const mine: Job = { ...IDLE, busy: true };
    setJob(id, mine);
    const done = (job: Job) => jobs.get(id) === mine && (setJob(id, job), true);
    try {
      const list = await findHighlights(cues, { ask: finder.ask(), ccy });
      if (!done({ ...IDLE, found: list })) return;
      saveHighlights(file, list);
      setPlaying(null);
    } catch (e) {
      done({ ...IDLE, error: friendlyError(e) });
    }
  }

  function downloadAll() {
    if (!found) return;
    const entries: ZipEntry[] = [{ name: "清單.txt", content: `${highlightsText(found)}\n` }];
    [...found].sort((a, b) => a.start - b.start).forEach((h, i) => entries.push({ name: `${String(i + 1).padStart(2, "0")}_${safeName(h.title)}.srt`, content: srtOf(h) }));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([makeZip(entries) as BlobPart], { type: "application/zip" }));
    a.download = `${name}_短片.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return (
    <section className="highlights" aria-label="挑短片">
      <div className="highlights-head">
        <h3>
          <IconScissors size={20} />
          挑短片
        </h3>
        {found?.length ? (
          <button className="link-btn" onClick={() => void run()} disabled={job.busy || !finder}>
            {job.busy ? "正在重新挑…" : "重新挑"}
          </button>
        ) : null}
      </div>
      {job.error && <Alert kind="error">{job.error}</Alert>}
      {!found?.length ? (
        <>
          <button className="btn big" onClick={() => void run()} disabled={job.busy || !finder}>
            {job.busy ? <span className="spinner" aria-hidden /> : <IconScissors size={22} />}
            {job.busy ? "正在看整集，約 15 秒…" : "找出適合剪短片的片段"}
          </button>
          <small>{finder ? `AI 看整集字幕，列出時間和標題，照著回 Premiere 剪。${aboutUsd(finder.estimate(cues))}。` : "要先填 OpenAI 或 Gemini 的 key。"}</small>
        </>
      ) : (
        <>
          <p className="hint">AI 挑了 {found.length} 段，越前面越有把握。按 ▶ 看，決定要剪哪幾段。</p>
          {playing && url && (
            <video
              ref={video}
              src={url}
              controls
              playsInline
              onLoadedMetadata={(e) => (e.currentTarget.currentTime = playing.start)}
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                if (t < stopAt.current || e.currentTarget.paused) return;
                if (t < stopAt.current + 1.5) e.currentTarget.pause();
                stopAt.current = Infinity;
              }}
            />
          )}
          <ol>
            {found.map((h) => (
              <li key={`${h.start}-${h.end}`} className={playing?.start === h.start ? "on" : undefined}>
                <button className="play" onClick={() => setPlaying({ ...h })} aria-label={`播放「${h.title}」`}>
                  <IconPlay size={18} />
                </button>
                <div>
                  <strong>{h.title}</strong>
                  <small>
                    {formatClock(h.start)}–{formatClock(h.end)}（{Math.round(h.end - h.start)} 秒）{h.why && ` · ${h.why}`}
                  </small>
                </div>
                <CopyButton small text={timecode(h.start)} label="複製時間" title={`${timecode(h.start)}，貼進 Premiere 就會跳到這裡`} />
              </li>
            ))}
          </ol>
          <div className="actions">
            <CopyButton text={highlightsText(found)} label="複製整張清單" />
          </div>
          <p className="hint how">
            <strong>怎麼剪：</strong>
            打開 Premiere 的長片時間軸，按「複製時間」，點時間軸左上角的時間貼上，就會跳到那一段，剪成短片。字幕會跟著時間軸一起過去。
          </p>
          <Advanced title="短片字幕" summary="不是從時間軸剪、用輸出好的影片另外剪，才需要">
            <div className="actions">
              <button className="btn" onClick={downloadAll} disabled={!!wait}>
                <IconDownload size={18} />
                下載每一段的字幕（.zip）
              </button>
            </div>
            <p className="hint">{wait ?? "每一段一個 SRT，時間從 0 開始，和清單上的開始時間對齊。"}</p>
          </Advanced>
        </>
      )}
    </section>
  );
}
