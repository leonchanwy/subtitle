// 下載頁「挑短片」：AI 看整集字幕，列出適合剪成短片的片段；可以馬上播那一段、下載那一段的字幕。
// 只給建議，不會動到字幕。挑選的邏輯在 lib/pipeline/highlights.ts。
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, CopyButton } from "../components";
import { IconDownload, IconPlay, IconScissors } from "../icons";
import { aboutUsd } from "../lib/cost";
import { friendlyError } from "../lib/llm";
import { type Highlight, findHighlights, highlighterFor, highlightsText } from "../lib/pipeline/highlights";
import { formatClock } from "../lib/ranges";
import { downloadText } from "../lib/srt";
import { type ZipEntry, makeZip } from "../lib/zip";

type Cue = { start: number; end: number; text: string };

/** 正在挑的工作放在元件外面：挑到一半換頁，回來還在；已經付過錢的結果不會不見 */
type Job = { busy: boolean; error: string | null; found: Highlight[] | null };
const IDLE: Job = { busy: false, error: null, found: null };
const jobs = new Map<string, Job>();
const watchers = new Set<() => void>();
const setJob = (id: string, job: Job) => {
  jobs.set(id, job);
  watchers.forEach((f) => f());
};
const watch = (f: () => void) => {
  watchers.add(f);
  return () => watchers.delete(f);
};

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);

export default function HighlightsPanel({
  id,
  name,
  file,
  cues,
  ccy,
  keys,
  found,
  onFound,
  srtOf,
}: {
  /** 這支影片的代號：同一支只跑一次 */
  id: string;
  name: string;
  file: File | null;
  cues: Cue[];
  ccy: boolean;
  keys: { openai?: string; google?: string };
  found: Highlight[] | null;
  onFound: (h: Highlight[]) => void;
  /** 這一段的 SRT，時間從 0 開始 */
  srtOf: (h: Highlight) => string;
}) {
  const job = useSyncExternalStore(watch, () => jobs.get(id) ?? IDLE);
  const finder = highlighterFor(keys);
  const [playing, setPlaying] = useState<Highlight | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!job.found) return;
    onFound(job.found);
    setJob(id, IDLE);
  }, [job.found]); // eslint-disable-line react-hooks/exhaustive-deps

  // 影片只在按了播放才打開
  const [url, setUrl] = useState<string | null>(null);
  const open = !!playing;
  useEffect(() => {
    if (!open || !file) return;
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
    void Promise.resolve(v.play?.()).catch(() => {});
  }, [playing, url]);

  async function run() {
    if (!finder || jobs.get(id)?.busy) return;
    setJob(id, { ...IDLE, busy: true });
    try {
      setJob(id, { ...IDLE, found: await findHighlights(cues, { ask: finder.ask(), ccy }) });
      setPlaying(null);
    } catch (e) {
      setJob(id, { ...IDLE, error: friendlyError(e) });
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
          <small>{finder ? `AI 看整集字幕，列出時間、標題和字幕。${aboutUsd(finder.estimate(cues))}。` : "要先填 OpenAI 或 Gemini 的 key。"}</small>
        </>
      ) : (
        <>
          <p className="hint">AI 挑了 {found.length} 段，越前面越有把握。</p>
          {playing && url && (
            <video
              ref={video}
              src={url}
              controls
              playsInline
              onLoadedMetadata={(e) => (e.currentTarget.currentTime = playing.start)}
              onTimeUpdate={(e) => {
                if (e.currentTarget.currentTime >= playing.end && !e.currentTarget.paused) e.currentTarget.pause();
              }}
            />
          )}
          <ol>
            {found.map((h) => (
              <li key={`${h.start}-${h.end}`} className={playing?.start === h.start ? "on" : undefined}>
                {file ? (
                  <button className="play" onClick={() => setPlaying({ ...h })} aria-label={`播放「${h.title}」`}>
                    <IconPlay size={18} />
                  </button>
                ) : (
                  <span />
                )}
                <div>
                  <strong>{h.title}</strong>
                  <small>
                    {formatClock(h.start)}–{formatClock(h.end)}（{Math.round(h.end - h.start)} 秒）{h.why && ` · ${h.why}`}
                  </small>
                </div>
                <button className="btn small" onClick={() => downloadText(srtOf(h), `${name}_${safeName(h.title)}.srt`)} aria-label={`下載「${h.title}」的字幕`}>
                  <IconDownload size={16} />
                  字幕
                </button>
              </li>
            ))}
          </ol>
          <div className="actions">
            <button className="btn" onClick={downloadAll}>
              <IconDownload size={18} />
              全部字幕和清單
            </button>
            <CopyButton text={highlightsText(found)} label="複製清單" />
          </div>
        </>
      )}
    </section>
  );
}
