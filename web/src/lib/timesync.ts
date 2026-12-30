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
      if (Number.isFinite(fr) && fr > 0) return ntsc?.textContent?.trim().toLowerCase() === "true" ? (fr * 1000) / 1001 : fr;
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
      // 有轉場的片段 start 或 end 會寫 -1（不知道剪在哪），當成剪接點會把開頭的字幕貼到負的時間
      if (start && start !== "0" && start !== "-1") {
        const s = parseInt(start, 10);
        if (Number.isFinite(s) && s > 0) points.push(s);
      }
      if (end && end !== "-1") {
        const e = parseInt(end, 10);
        if (Number.isFinite(e) && e >= 0) points.push(e);
      }
    }
  }
  return points;
}

type Entry = { start: number; end: number; text: string }; // 毫秒

export function parseSimpleSrt(content: string): Entry[] {
  // 一句到「下一句的編號和時間」為止：字幕中間的空行拿掉（留著的話，別的軟體讀到空行就斷）；沒有字的一句不會把下一句的編號、時間當成它的字
  const re = /(\d+:\d+:\d+[,.]\d+) --> (\d+:\d+:\d+[,.]\d+)[^\S\n]*(?:\n|$)([\s\S]*?)(?=(?:^|\n)(?:\d+[^\S\n]*\n)?\d+:\d+:\d+[,.]\d+ --> |$)/g;
  const out: Entry[] = [];
  for (const m of content.replace(/\r\n?/g, "\n").matchAll(re)) {
    out.push({ start: srtTimeToMs(m[1]), end: srtTimeToMs(m[2]), text: m[3].trim().replace(/\n[^\S\n]*(?=\n)/g, "") });
  }
  return out;
}

export function srtTimeToMs(t: string): number {
  const [h, m, rest] = t.split(":");
  const [s, ms] = rest.split(/[,.]/);
  return ((+h * 60 + +m) * 60 + +s) * 1000 + +ms;
}

export function msToSrtTime(totalMs: number): string {
  const safe = Number.isFinite(totalMs) ? Math.max(0, totalMs) : 0;
  const ms = Math.floor(safe % 1000);
  const totalSec = Math.floor(safe / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

export function syncSubtitles(xmlText: string, srtText: string, maxDifferenceSeconds: number): { srt: string; frameRate: number; adjusted: number } {
  const { frameRate, cutPoints: frames } = parseEditXml(xmlText);
  if (!frames.length) throw new Error("這個 XML 裡找不到剪接點。請在 Premiere 用「檔案 > 匯出 > Final Cut Pro XML」匯出剪好的那條序列。");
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
  const times = entries.map((e) => {
    let start = closest(e.start) ?? e.start;
    let end = closest(e.end) ?? e.end;
    // 很短的一句，開頭和結尾會貼到同一個剪接點，長度變成 0、整句看不到：只貼一邊
    if (end <= start && e.end > e.start) {
      if (start < e.end) end = e.end;
      else start = e.start;
    }
    return { start, end };
  });
  // 只貼一邊的那句，前一句的結尾可能已經貼到它後面：收回來，不要重疊，也不要把前一句反轉成負長度
  times.forEach((t, i) => {
    const next = times[i + 1];
    if (next && t.end > next.start && entries[i].end <= entries[i + 1].start) {
      if (next.start > t.start) t.end = next.start;
      else if (t.end < next.end) next.start = t.end;
      else t.end = Math.max(t.start, entries[i].end);
    }
  });
  const out = entries.map((e, i) => {
    const { start, end } = times[i];
    if (start !== e.start || end !== e.end) adjusted++;
    return `${i + 1}\n${msToSrtTime(start)} --> ${msToSrtTime(end)}\n${e.text}\n\n`;
  });
  return { srt: out.join("").trimEnd(), frameRate, adjusted };
}
