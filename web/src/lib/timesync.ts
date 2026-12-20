// 字幕時間軸同步：把字幕起訖時間對齊到剪接 XML 的剪接點（對應 SubtitleX 的 subtitle_time_sync）

export const DEFAULT_MAX_DIFFERENCE = 0.5;
export const DEFAULT_FRAME_RATE = 29.97;

export function parseEditXml(xmlText: string): { frameRate: number; cutPoints: number[] } {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("XML 檔案格式不正確。");
  return { frameRate: detectFrameRate(doc), cutPoints: cutPoints(doc) };
}

function child(el: Element, name: string): Element | null {
  for (const c of Array.from(el.children)) if (c.tagName === name) return c;
  return null;
}

function detectFrameRate(doc: Document): number {
  for (const rate of Array.from(doc.getElementsByTagName("rate"))) {
    const timebase = child(rate, "timebase");
    const ntsc = child(rate, "ntsc");
    const text = timebase?.textContent?.trim();
    if (text) {
      const fr = Number(text);
      if (!Number.isNaN(fr)) return ntsc?.textContent?.trim().toLowerCase() === "true" ? (fr * 1000) / 1001 : fr;
    }
  }
  return DEFAULT_FRAME_RATE;
}

function cutPoints(doc: Document): number[] {
  // Python 版的 .//video/track 與 .//video 會重複找到同一個 clipitem，這裡保留同樣行為（重複的剪接點不影響結果）
  const points: number[] = [];
  const videos = Array.from(doc.getElementsByTagName("video"));
  const tracks = videos.flatMap((v) => Array.from(v.getElementsByTagName("track")).filter((t) => t.parentElement === v));
  for (const container of [...tracks, ...videos]) {
    const clipitems = new Set<Element>([
      ...Array.from(container.getElementsByTagName("clipitem")),
    ]);
    for (const clip of clipitems) {
      const start = child(clip, "start")?.textContent?.trim();
      const end = child(clip, "end")?.textContent?.trim();
      if (start && start !== "0") points.push(parseInt(start, 10));
      if (end && end !== "-1") points.push(parseInt(end, 10));
    }
  }
  return points;
}

type Entry = { start: number; end: number; text: string }; // 毫秒

export function parseSimpleSrt(content: string): Entry[] {
  const re = /(\d+:\d+:\d+,\d+) --> (\d+:\d+:\d+,\d+)\n([\s\S]*?)(?=\n\n|$)/g;
  const out: Entry[] = [];
  for (const m of content.replace(/\r\n/g, "\n").matchAll(re)) {
    out.push({ start: srtTimeToMs(m[1]), end: srtTimeToMs(m[2]), text: m[3].trim() });
  }
  return out;
}

export function srtTimeToMs(t: string): number {
  const [h, m, rest] = t.split(":");
  const [s, ms] = rest.split(",");
  return ((+h * 60 + +m) * 60 + +s) * 1000 + +ms;
}

export function msToSrtTime(totalMs: number): string {
  const ms = Math.floor(totalMs % 1000);
  const totalSec = Math.floor(totalMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

export function syncSubtitles(xmlText: string, srtText: string, maxDifferenceSeconds: number): { srt: string; frameRate: number; adjusted: number } {
  const { frameRate, cutPoints: frames } = parseEditXml(xmlText);
  const cuts = frames.map((f) => (f / frameRate) * 1000);
  const entries = parseSimpleSrt(srtText);
  if (!entries.length) throw new Error("SRT 裡找不到字幕。");
  const maxDiff = maxDifferenceSeconds * 1000;
  let adjusted = 0;
  const closest = (t: number): number | null => {
    let best: number | null = null;
    let min = Infinity;
    for (const c of cuts) {
      const d = Math.abs(c - t);
      if (d < min) {
        min = d;
        best = c;
      }
    }
    return best !== null && min <= maxDiff ? best : null;
  };
  const out = entries.map((e, i) => {
    const ns = closest(e.start) ?? e.start;
    const ne = closest(e.end) ?? e.end;
    if (ns !== e.start || ne !== e.end) adjusted++;
    return `${i + 1}\n${msToSrtTime(ns)} --> ${msToSrtTime(ne)}\n${e.text}\n\n`;
  });
  return { srt: out.join("").trimEnd(), frameRate, adjusted };
}
