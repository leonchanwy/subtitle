import { useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "../components";
import { displayLength, mergeCues, splitCue } from "../lib/presets";
import type { Cue } from "../lib/transcribe";

export type LookId = "outline" | "box" | "yellow";
export type PreviewLook = { size: number; position: number; look: LookId; safeArea: boolean };

export const LOOKS: { value: LookId; label: string }[] = [
  { value: "outline", label: "白字黑邊" },
  { value: "box", label: "白字黑底" },
  { value: "yellow", label: "黃字黑邊" },
];

export function defaultLook(kind: "long" | "short"): PreviewLook {
  return kind === "short" ? { size: 5.5, position: 30, look: "outline", safeArea: true } : { size: 5.5, position: 10, look: "outline", safeArea: false };
}

const LOOK_KEY = "atsub.previewLook";
export function loadLook(kind: "long" | "short"): PreviewLook {
  try {
    const v = JSON.parse(localStorage.getItem(`${LOOK_KEY}.${kind}`) ?? "null");
    if (v && typeof v.size === "number" && typeof v.position === "number") return { ...defaultLook(kind), ...v };
  } catch {
    /* ignore */
  }
  return defaultLook(kind);
}
export function saveLook(kind: "long" | "short", l: PreviewLook) {
  try {
    localStorage.setItem(`${LOOK_KEY}.${kind}`, JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, "0")}:${r.toFixed(1).padStart(4, "0")}`;
};

const isVideoFile = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);

export function findCue(cues: Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= t) lo = mid + 1;
    else if (cues[mid].start > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}

export default function SubtitlePreview({
  file,
  cues,
  onChange,
  look,
  onLook,
  kind,
  maxChars,
}: {
  file: File;
  cues: Cue[];
  onChange: (c: Cue[]) => void;
  look: PreviewLook;
  onLook: (l: PreviewLook) => void;
  kind: "long" | "short";
  maxChars: number;
}) {
  const url = useMemo(() => {
    try {
      return URL.createObjectURL(file);
    } catch {
      return "";
    }
  }, [file]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  const video = isVideoFile(file);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(0);
  const [aspect, setAspect] = useState(kind === "short" ? 9 / 16 : 16 / 9);
  const [selected, setSelected] = useState(0);
  const caret = useRef<{ i: number; pos: number } | null>(null);

  // 播放時用 requestAnimationFrame 更新時間，字幕切換比較準
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setTime(el.currentTime);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onSeek = () => setTime(el.currentTime);
    el.addEventListener("play", onPlay);
    el.addEventListener("seeked", onSeek);
    el.addEventListener("timeupdate", onSeek);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("seeked", onSeek);
      el.removeEventListener("timeupdate", onSeek);
    };
  }, [url]);

  const active = findCue(cues, time);
  const shown = active >= 0 ? cues[active] : null;

  // 播放中的那一句捲到清單可見範圍（只捲清單，不捲整頁）
  useEffect(() => {
    if (active < 0 || !list.current) return;
    const row = list.current.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (!row) return;
    const box = list.current;
    if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop - box.clientHeight / 3;
    }
  }, [active]);

  function seek(i: number) {
    setSelected(i);
    const el = media.current;
    if (el && cues[i]) {
      el.currentTime = cues[i].start + 0.01;
      setTime(cues[i].start + 0.01);
    }
  }
  function edit(i: number, text: string) {
    const next = cues.slice();
    next[i] = { ...next[i], text };
    onChange(next);
  }
  function merge(i: number) {
    if (i < 0 || i >= cues.length - 1) return;
    const next = cues.slice();
    next.splice(i, 2, mergeCues(cues[i], cues[i + 1]));
    onChange(next);
    setSelected(i);
  }
  function split(i: number) {
    const c = cues[i];
    const at = caret.current?.i === i ? caret.current.pos : Math.ceil([...c.text].length / 2);
    const r = splitCue(c, at);
    if (!r) return;
    const next = cues.slice();
    next.splice(i, 1, ...r);
    onChange(next);
    setSelected(i);
  }
  function remove(i: number) {
    const next = cues.slice();
    next.splice(i, 1);
    onChange(next);
  }

  const set = (p: Partial<PreviewLook>) => onLook({ ...look, ...p });

  return (
    <div className={`preview-wrap ${aspect < 1 ? "vertical" : ""}`}>
      <div className="preview-main">
        <div className={`stage ${video ? "" : "audio-only"}`} style={{ aspectRatio: String(aspect) }}>
          {video ? (
            <video
              ref={media}
              src={url}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
              }}
            />
          ) : (
            <>
              <div className="audio-note">只有聲音的檔案：邊聽邊看斷點</div>
              <audio ref={media} src={url} controls preload="metadata" />
            </>
          )}
          {look.safeArea && (
            <div className="safe-area" aria-hidden>
              <span>短影片平台的按鈕和說明文字會蓋住這裡</span>
            </div>
          )}
          {shown && (
            <div className={`sub-overlay look-${look.look}`} style={{ bottom: `${look.position}%`, fontSize: `max(14px, ${look.size}cqh)` }} data-testid="sub-overlay">
              <span>{shown.text}</span>
            </div>
          )}
        </div>
        <div className="look-controls">
          <label className="mini">
            <span>字幕大小</span>
            <input type="range" min={3} max={10} step={0.5} value={look.size} onChange={(e) => set({ size: +e.target.value })} aria-label="字幕大小" />
          </label>
          <label className="mini">
            <span>離底部</span>
            <input type="range" min={2} max={45} step={1} value={look.position} onChange={(e) => set({ position: +e.target.value })} aria-label="字幕位置" />
          </label>
          <Segmented label="字幕樣式" value={look.look} onChange={(v) => set({ look: v })} options={LOOKS} />
          <label className="check inline">
            <input type="checkbox" checked={look.safeArea} onChange={(e) => set({ safeArea: e.target.checked })} />
            <span>顯示短影片遮擋區</span>
          </label>
        </div>
      </div>

      <div className="cue-panel">
        <div className="cue-panel-head">
          <strong>{cues.length} 句</strong>
          <span className="hint">點一句跳到那裡；可直接改字</span>
        </div>
        <div className="cue-list" ref={list} role="list">
          {cues.map((c, i) => {
            const len = displayLength(c.text);
            const long = len > maxChars;
            return (
              <div
                key={`${i}-${c.start}`}
                data-i={i}
                role="listitem"
                className={`cue-row ${i === active ? "playing" : ""} ${i === selected ? "selected" : ""}`}
                onClick={() => seek(i)}
              >
                <div className="cue-meta">
                  <span className="time">{fmt(c.start)}</span>
                  <span className={`len ${long ? "over" : ""}`} title={long ? `超過 ${maxChars} 字` : undefined}>
                    {len} 字 · {(c.end - c.start).toFixed(1)}s
                  </span>
                </div>
                <input
                  className="cue-text"
                  value={c.text}
                  aria-label={`第 ${i + 1} 句`}
                  onFocus={() => setSelected(i)}
                  onChange={(e) => edit(i, e.target.value)}
                  onSelect={(e) => {
                    caret.current = { i, pos: [...e.currentTarget.value.slice(0, e.currentTarget.selectionStart ?? 0)].length };
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
                <div className="cue-actions">
                  <button type="button" className="icon-btn" title="在游標的位置拆成兩句" aria-label="拆開" onClick={(e) => (e.stopPropagation(), split(i))}>
                    ✂︎
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="和下一句合併"
                    aria-label="和下一句合併"
                    disabled={i === cues.length - 1}
                    onClick={(e) => (e.stopPropagation(), merge(i))}
                  >
                    ⤓
                  </button>
                  <button type="button" className="icon-btn" title="刪掉這句" aria-label="刪掉這句" onClick={(e) => (e.stopPropagation(), remove(i))}>
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
