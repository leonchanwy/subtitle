// 一支短片的預覽：照 AI 拼的順序連著播，下面列出每一句，點一下拿掉或加回來。只改「留哪幾句」，不動字幕本身。
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Highlight, asPicked, cutRows, cutsOf, partsOf, toggleRow } from "../lib/pipeline/highlights";
import { formatClock } from "../lib/ranges";

type Cue = { start: number; end: number; text: string };
const DONE = -1;
const OUT = -2;
/** 中間一次跳過很多句時，只列頭尾幾句 */
const EDGE = 3;

export default function ClipCut({ file, cues, h, onChange, plain, children }: { file: File | null; cues: Cue[]; h: Highlight; onChange: (h: Highlight) => void; /** 只播，不列每一句（片頭預告） */ plain?: boolean; children?: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null);
  const cuts = useMemo(() => partsOf(h), [h]);
  const rows = useMemo(() => (plain ? [] : cutRows(cues, h)), [cues, h, plain]);
  /** 正在播第幾段。DONE＝播完了，再按播放就從頭；OUT＝人拉到沒留的地方，讓他看，進到留著的那段再接 */
  const at = useRef(0);
  const [part, setPart] = useState(0);
  const [now, setNow] = useState(0);

  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setUrl(null);
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const go = (k: number) => {
    at.current = k;
    setPart(k);
    if (video.current && cuts[k]) video.current.currentTime = cuts[k].start;
  };
  /** 現在的時間落在哪一段。跳過去時會差一兩格，所以還在原本那段附近就不換 */
  const place = (t: number) => {
    const p = cuts[at.current];
    if (p && t >= p.start - 0.5 && t < p.end) return;
    const k = cuts.findIndex((c) => t >= c.start - 0.05 && t < c.end);
    at.current = k >= 0 ? k : OUT;
    if (k >= 0) setPart(k);
  };
  const next = () => {
    if (at.current + 1 < cuts.length) {
      go(at.current + 1);
      return true;
    }
    at.current = DONE;
    return false;
  };
  /** 焦點給影片：剪輯習慣按空白鍵暫停，焦點留在按鈕上會變成重播 */
  const play = () => {
    video.current?.focus({ preventScroll: true });
    void Promise.resolve(video.current?.play?.()).catch(() => {});
  };
  const tick = () => {
    const v = video.current;
    if (!v) return;
    const t = v.currentTime;
    setNow(t);
    if (v.paused || v.seeking || at.current === DONE) return;
    const p = cuts[at.current];
    if (!p || t < p.start - 0.5 || t >= p.end + 1.5) place(t);
    else if (t >= p.end && !next()) v.pause();
  };
  const tickNow = useRef(tick);
  tickNow.current = tick;

  // 打開就從第一段播。timeupdate 一秒只有四次，接點會多聽到半句，所以播的時候每一格都看
  useEffect(() => {
    if (!url) return;
    // 上一支收起來，這一支會往上跑：標題和影片要留在畫面裡
    const li = video.current?.closest("li");
    const top = li?.getBoundingClientRect().top ?? 100;
    if (top < 64 || top > window.innerHeight * 0.4) li?.scrollIntoView?.({ block: "start" });
    go(0);
    play();
    let raf = requestAnimationFrame(function loop() {
      tickNow.current();
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  // 改了留哪幾句：正在播的那一段重新對；正在播的那句被拿掉，就跳到後面留著的那一段
  const was = useRef(cuts);
  useEffect(() => {
    if (was.current === cuts) return;
    was.current = cuts;
    const v = video.current;
    if (!v) return;
    const t = v.currentTime;
    const k = cuts.findIndex((c) => t >= c.start - 0.05 && t < c.end);
    if (k >= 0) {
      at.current = k;
      setPart(k);
    } else if (at.current >= 0) {
      const after = cuts.reduce((m, c, j) => (c.start >= t && (m < 0 || c.start < cuts[m].start) ? j : m), -1);
      if (after >= 0 || at.current < cuts.length - 1) go(Math.max(0, after));
      else {
        at.current = DONE;
        v.pause();
      }
    }
  }, [cuts]); // eslint-disable-line react-hooks/exhaustive-deps

  // 播到哪一句，清單跟到哪一句（只捲清單，不動整頁）
  const list = useRef<HTMLDivElement>(null);
  /** 人在看清單的時候先不要跟 */
  const touched = useRef(-Infinity);
  const touch = () => (touched.current = performance.now());
  const nowAt = rows.findIndex((r) => r.on && now >= r.start && now < r.end);
  useEffect(() => {
    const box = list.current;
    const line = box?.querySelector<HTMLElement>(".now");
    if (!box || !line || video.current?.paused || performance.now() - touched.current < 5000) return;
    const top = line.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + line.offsetHeight * 2 > box.scrollTop + box.clientHeight) box.scrollTop = top - line.offsetHeight * 2;
  }, [nowAt]);

  // 加長、縮短時清單的列數、上面的按鈕會變：點的那一句留在手指底下，不然連點兩下會點到別句
  const held = useRef<{ el: HTMLElement; top: number; box: number } | null>(null);
  useLayoutEffect(() => {
    const [box, h] = [list.current, held.current];
    held.current = null;
    if (!box || !h?.el.isConnected) return;
    const down = box.getBoundingClientRect().top - h.box;
    if (down) window.scrollBy(0, down);
    box.scrollTop += h.el.getBoundingClientRect().top - h.top;
  }, [rows]);

  const kept = rows.filter((r) => r.on).length;
  const [all, setAll] = useState(false);
  /** 要列出來的：第幾句，或「跳過幾句」。AI 選過的一定列，點掉了才加得回來 */
  const shown = useMemo(() => {
    const out: (number | { skip: number })[] = [];
    for (let k = 0; k < rows.length; ) {
      let n = k;
      while (n < rows.length && !rows[n].on && !rows[n].ai) n++;
      if (!all && k > 0 && n < rows.length && !rows[n].back && n - k > EDGE * 2 + 1) out.push(k, k + 1, k + 2, { skip: n - k - EDGE * 2 }, n - 3, n - 2, n - 1);
      else for (let j = k; j < n; j++) out.push(j);
      if (n < rows.length) out.push(n);
      k = n + 1;
    }
    return out;
  }, [rows, all]);
  return (
    <div className="clip-cut">
      <div>
        {!file && <p className="hint">放影片就能照這個拼法預覽。</p>}
        {url && (
          <video ref={video} src={url} controls playsInline onLoadedMetadata={() => go(Math.max(0, at.current))} onTimeUpdate={() => tick()} onSeeked={(e) => place(e.currentTarget.currentTime)} onPlay={() => at.current === DONE && go(0)} onEnded={() => at.current >= 0 && next() && play()} />
        )}
        {file && cuts.length > 1 && (
          <div className="clip-parts" aria-label={`第 ${part + 1} 段，共 ${cuts.length} 段`}>
            {cutsOf(h).map((c, k) => (
              <button key={k} className={k === part ? "on" : undefined} style={{ flexGrow: Math.max(1, c.end - c.start) }} title={`從第 ${k + 1} 段播`} onClick={() => (go(k), play())}>
                {formatClock(c.start)}
              </button>
            ))}
          </div>
        )}
        {h.ai && (
          <button className="link-btn undo" onClick={() => onChange(asPicked(h))}>
            回到 AI 拼的
          </button>
        )}
        {children}
      </div>
      {!plain && <div className="clip-lines" ref={list} role="group" aria-label="留哪幾句" onWheel={touch} onTouchMove={touch} onPointerDown={touch} onKeyDown={touch}>
        {shown.map((k, n) => {
          if (typeof k !== "number")
            return (
              <button key={`skip${n}`} className="link-btn" onClick={() => setAll(true)}>
                ⋯ 跳過 {k.skip} 句，點開來看
              </button>
            );
          const r = rows[k];
          return (
            <label key={r.i} className={`${r.on ? "" : "off"}${k === nowAt ? " now" : ""}${r.back ? " back" : ""}`}>
              <input type="checkbox" checked={r.on} disabled={r.on && kept === 1} onChange={(e) => {
                  const el = e.currentTarget.closest("label")!;
                  held.current = { el, top: el.getBoundingClientRect().top, box: list.current?.getBoundingClientRect().top ?? 0 };
                  onChange(toggleRow(cues, h, k));
                }}
              />
              <span>{r.text.replace(/\s*\n\s*/g, " ")}</span>
            </label>
          );
        })}
      </div>}
    </div>
  );
}
