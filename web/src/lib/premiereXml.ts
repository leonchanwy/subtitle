// 讀 Premiere 匯出的「Final Cut Pro XML」（FCP7 xmeml），把成品序列上的每個片段對回來源檔：
// 用了哪個檔案、從來源的第幾秒到第幾秒、放在成品時間軸的第幾秒、在第幾軌。
//
// 用途：
// 1. 分軌收音：知道成品某一秒用的是每個人麥克風錄音檔的哪一秒，才能在瀏覽器裡按位移讀那一小段。
// 2. 對齊鏡頭：視訊片段的開始和結束就是剪接點。
//
// 支援：檔案只在第一次出現時寫完整（之後用 id 引用）、巢狀序列（會展開並換算位移）、
// 轉場造成的 start 或 end 是 -1、Premiere 額外寫的 pproTicksIn／pproTicksOut（比影格更精準）。
// 不支援：多機位片段（multiclip）、變速片段的精確換算，遇到會放進 warnings，不會默默算錯。

/** Premiere 內部的時間單位：一秒 254016000000 ticks */
export const PPRO_TICKS_PER_SECOND = 254016000000;

export type MediaKind = "audio" | "video";

/** 成品時間軸上的一段，對回來源檔的一段 */
export type ClipRef = {
  /** 來源檔名（不含資料夾），例如「host-01.wav」 */
  sourceFile: string;
  /** 來源檔完整路徑（從 pathurl 解碼），沒有就是空字串 */
  sourcePath: string;
  /** 用到來源檔的哪一段（秒） */
  sourceIn: number;
  sourceOut: number;
  /** 放在成品時間軸的哪一段（秒） */
  timelineStart: number;
  timelineEnd: number;
  /** 成品序列裡的第幾軌（從 1 開始），音訊和視訊分開算 */
  track: number;
  kind: MediaKind;
  /** 片段有沒有啟用（在 Premiere 裡取消「啟用」的片段聽不到也看不到） */
  enabled: boolean;
  /** 音訊片段用的是來源檔的第幾個聲道（從 1 開始），沒寫就是 undefined */
  channel?: number;
  /** 速度（1 是原速）；不是 1 時位移只是近似值 */
  speed: number;
  /** 經過哪些巢狀序列（由外到內的序列名稱），直接放在成品序列上就是空陣列 */
  via: string[];
};

export type ParsedEdit = {
  /** 成品序列的名稱 */
  sequenceName: string;
  /** 成品序列的影格率（每秒幾格，NTSC 已換算成 29.97 這類數字） */
  frameRate: number;
  /** 成品序列長度（秒） */
  duration: number;
  /** 依軌道種類、軌道、時間排好的片段 */
  clips: ClipRef[];
  /** 檔案裡所有最外層序列的名稱，用來讓使用者挑選 */
  sequenceNames: string[];
  /** 解析時發現但沒辦法處理的地方，例如多機位片段 */
  warnings: string[];
};

export type ParseOptions = {
  /** 要解析哪個序列（名稱完全相同）；沒給就挑最長的那個 */
  sequenceName?: string;
  /** 只要哪幾種軌道，預設音訊和視訊都要 */
  kinds?: MediaKind[];
};

export class EditXmlError extends Error {}

// ---------- 小工具 ----------

function child(el: Element, name: string): Element | null {
  for (const c of Array.from(el.children)) if (c.tagName === name) return c;
  return null;
}

function children(el: Element, name: string): Element[] {
  return Array.from(el.children).filter((c) => c.tagName === name);
}

function num(el: Element | null, name: string): number | null {
  if (!el) return null;
  const t = child(el, name)?.textContent?.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function isInside(el: Element, tag: string): boolean {
  for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === tag) return true;
  return false;
}

/** 讀 <rate>：timebase 加上 ntsc，回傳每秒幾格 */
function rateOf(el: Element | null): number | null {
  const rate = el ? child(el, "rate") : null;
  if (!rate) return null;
  const tb = num(rate, "timebase");
  if (!tb) return null;
  const ntsc = child(rate, "ntsc")?.textContent?.trim().toLowerCase() === "true";
  return ntsc ? (tb * 1000) / 1001 : tb;
}

/** 把 file://localhost/Volumes/My%20Disk/a.wav 這類網址解成路徑 */
export function decodePathUrl(url: string): string {
  let s = url.trim().replace(/^file:\/\/localhost/i, "").replace(/^file:\/\//i, "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // 編碼壞掉時保留原字串
  }
  // Windows 路徑會寫成 /C:/...，去掉開頭的斜線
  if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
  return s;
}

/** 路徑最後的檔名（同時接受 / 和 \） */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

// ---------- 主程式 ----------

type Ctx = {
  files: Map<string, Element>;
  sequences: Map<string, Element>;
  warnings: Set<string>;
  kinds: Set<MediaKind>;
};

/** 依 id 找出完整的定義（xmeml 裡同一個檔案或序列只有第一次出現時有內容） */
function resolveDef(el: Element, map: Map<string, Element>): Element {
  if (el.children.length > 0) return el;
  const id = el.getAttribute("id");
  return (id && map.get(id)) || el;
}

function indexDefs(doc: Document, tag: string): Map<string, Element> {
  const map = new Map<string, Element>();
  for (const el of Array.from(doc.getElementsByTagName(tag))) {
    const id = el.getAttribute("id");
    if (id && el.children.length > 0 && !map.has(id)) map.set(id, el);
  }
  return map;
}

function sequenceDuration(seq: Element, rate: number): number {
  const d = num(seq, "duration");
  if (d !== null && d > 0) return d / rate;
  // 沒寫 duration 時用最後一個片段的結束時間
  let maxEnd = 0;
  for (const ci of Array.from(seq.getElementsByTagName("clipitem"))) {
    const e = num(ci, "end");
    if (e !== null && e > maxEnd) maxEnd = e;
  }
  return maxEnd / rate;
}

/** 一個序列上的所有片段，時間以這個序列自己的時間軸（秒）表示 */
function clipsOfSequence(seq: Element, ctx: Ctx, via: string[], depth: number): ClipRef[] {
  const seqRate = rateOf(seq) ?? 30;
  const media = child(seq, "media");
  if (!media) return [];
  const out: ClipRef[] = [];
  for (const kind of ["video", "audio"] as const) {
    if (!ctx.kinds.has(kind)) continue;
    const group = child(media, kind);
    if (!group) continue;
    children(group, "track").forEach((track, ti) => {
      for (const item of children(track, "clipitem")) {
        out.push(...clipsOfItem(item, kind, ti + 1, seqRate, ctx, via, depth));
      }
    });
  }
  return out;
}

function clipsOfItem(
  item: Element,
  kind: MediaKind,
  track: number,
  seqRate: number,
  ctx: Ctx,
  via: string[],
  depth: number,
): ClipRef[] {
  const name = child(item, "name")?.textContent?.trim() ?? "";
  const enabled = child(item, "enabled")?.textContent?.trim().toUpperCase() !== "FALSE";
  const clipRate = rateOf(item) ?? seqRate;
  let start = num(item, "start");
  let end = num(item, "end");
  const inF = num(item, "in") ?? 0;
  const outF = num(item, "out");
  const ticksIn = num(item, "pproTicksIn");
  const ticksOut = num(item, "pproTicksOut");
  const srcIn = ticksIn !== null ? ticksIn / PPRO_TICKS_PER_SECOND : inF / clipRate;
  const srcOut = ticksOut !== null ? ticksOut / PPRO_TICKS_PER_SECOND : outF !== null ? outF / clipRate : null;
  if (srcOut === null) {
    ctx.warnings.add(`片段「${name}」沒有出點，已略過。`);
    return [];
  }
  const srcLen = srcOut - srcIn;
  // 轉場蓋住開頭或結尾時，start 或 end 會寫 -1，用來源長度推回來
  if ((start === null || start < 0) && end !== null && end >= 0) start = end - srcLen * seqRate;
  if ((end === null || end < 0) && start !== null && start >= 0) end = start + srcLen * seqRate;
  if (start === null || end === null || start < 0 || end < 0) {
    ctx.warnings.add(`片段「${name}」的開始和結束都被轉場蓋住，已略過。`);
    return [];
  }
  const tlStart = start / seqRate;
  const tlEnd = end / seqRate;
  const tlLen = tlEnd - tlStart;
  if (tlLen <= 0) return [];
  const rawSpeed = srcLen > 0 ? srcLen / tlLen : 1;
  const speed = Math.round(rawSpeed * 1000) / 1000 || rawSpeed;
  if (Math.abs(speed - 1) > 0.01) ctx.warnings.add(`片段「${name}」有變速（約 ${speed} 倍），位移只是近似值。`);

  if (child(item, "multiclip")) {
    ctx.warnings.add(`片段「${name}」是多機位片段，目前沒有展開；請先在 Premiere 裡「平面化」多機位片段再匯出。`);
    return [];
  }

  const nestedRef = child(item, "sequence");
  if (nestedRef) {
    if (depth >= 8) {
      ctx.warnings.add(`巢狀序列太多層（超過 8 層），「${name}」以下已略過。`);
      return [];
    }
    const nested = resolveDef(nestedRef, ctx.sequences);
    const nestedName = child(nested, "name")?.textContent?.trim() || name;
    const inner = clipsOfSequence(nested, { ...ctx, kinds: new Set([kind]) }, [...via, nestedName], depth + 1);
    // 只保留巢狀序列裡被用到的那一段 [srcIn, srcOut)，換算到外面的時間軸
    const res: ClipRef[] = [];
    for (const c of inner) {
      const a = Math.max(c.timelineStart, srcIn);
      const b = Math.min(c.timelineEnd, srcOut);
      if (b <= a) continue;
      res.push({
        ...c,
        sourceIn: c.sourceIn + (a - c.timelineStart) * c.speed,
        sourceOut: c.sourceIn + (b - c.timelineStart) * c.speed,
        timelineStart: tlStart + (a - srcIn) / speed,
        timelineEnd: tlStart + (b - srcIn) / speed,
        track,
        enabled: enabled && c.enabled,
        speed: c.speed * speed,
      });
    }
    return res;
  }

  const fileRef = child(item, "file");
  if (!fileRef) {
    // 文字、色塊之類的產生器沒有來源檔
    return [];
  }
  const file = resolveDef(fileRef, ctx.files);
  const pathurl = child(file, "pathurl")?.textContent ?? "";
  const sourcePath = pathurl ? decodePathUrl(pathurl) : "";
  const sourceFile = sourcePath ? baseName(sourcePath) : child(file, "name")?.textContent?.trim() || name;
  const st = child(item, "sourcetrack");
  const channel = st ? (num(st, "trackindex") ?? undefined) : undefined;
  return [
    {
      sourceFile,
      sourcePath,
      sourceIn: srcIn,
      sourceOut: srcOut,
      timelineStart: tlStart,
      timelineEnd: tlEnd,
      track,
      kind,
      enabled,
      channel,
      speed,
      via,
    },
  ];
}

/** 解析 FCP7 XML 文字 */
export function parseFcpXml(xmlText: string, opts: ParseOptions = {}): ParsedEdit {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new EditXmlError("XML 檔案格式不正確，沒辦法讀取。");
  if (doc.documentElement.tagName !== "xmeml") {
    throw new EditXmlError("這不是 Final Cut Pro XML。請在 Premiere 選「檔案 → 匯出 → Final Cut Pro XML」。");
  }
  const ctx: Ctx = {
    files: indexDefs(doc, "file"),
    sequences: indexDefs(doc, "sequence"),
    warnings: new Set(),
    kinds: new Set(opts.kinds ?? ["audio", "video"]),
  };
  // 最外層的序列：有內容、不在任何片段裡面
  const tops = Array.from(doc.getElementsByTagName("sequence")).filter(
    (s) => child(s, "media") && !isInside(s, "clipitem"),
  );
  if (tops.length === 0) throw new EditXmlError("XML 裡找不到序列。");
  const nameOf = (s: Element) => child(s, "name")?.textContent?.trim() ?? "";
  let seq: Element | undefined;
  if (opts.sequenceName !== undefined) {
    seq = tops.find((s) => nameOf(s) === opts.sequenceName);
    if (!seq) throw new EditXmlError(`XML 裡沒有叫「${opts.sequenceName}」的序列。`);
  } else {
    seq = tops.reduce((best, s) =>
      sequenceDuration(s, rateOf(s) ?? 30) > sequenceDuration(best, rateOf(best) ?? 30) ? s : best,
    );
  }
  const frameRate = rateOf(seq) ?? 30;
  const order: Record<MediaKind, number> = { video: 0, audio: 1 };
  const clips = clipsOfSequence(seq, ctx, [], 0).sort(
    (a, b) => order[a.kind] - order[b.kind] || a.track - b.track || a.timelineStart - b.timelineStart,
  );
  return {
    sequenceName: nameOf(seq),
    frameRate,
    duration: sequenceDuration(seq, frameRate),
    clips,
    sequenceNames: tops.map(nameOf),
    warnings: [...ctx.warnings],
  };
}

// ---------- 換算 ----------

/** 一段成品時間落在某個來源檔的哪裡 */
export type SourcePiece = {
  clip: ClipRef;
  /** 成品時間軸上的這一小段（秒），已經裁到片段範圍內 */
  timelineStart: number;
  timelineEnd: number;
  /** 對應的來源檔時間（秒） */
  sourceStart: number;
  sourceEnd: number;
};

/**
 * 成品時間軸上 [start, end) 這段，被哪些片段蓋到、各自對到來源檔的哪一段。
 * 一句字幕跨過剪接點時會拆成好幾段。filter 可以只看某些片段，例如只看某個人的錄音檔。
 */
export function sourcePieces(
  clips: ClipRef[],
  start: number,
  end: number,
  filter: (c: ClipRef) => boolean = () => true,
): SourcePiece[] {
  const out: SourcePiece[] = [];
  for (const c of clips) {
    if (!filter(c)) continue;
    const a = Math.max(start, c.timelineStart);
    const b = Math.min(end, c.timelineEnd);
    if (b <= a) continue;
    out.push({
      clip: c,
      timelineStart: a,
      timelineEnd: b,
      sourceStart: c.sourceIn + (a - c.timelineStart) * c.speed,
      sourceEnd: c.sourceIn + (b - c.timelineStart) * c.speed,
    });
  }
  return out.sort((x, y) => x.timelineStart - y.timelineStart || x.clip.track - y.clip.track);
}

/** 依來源檔分組，算出每個檔案在成品裡用了多少秒、成品時間減來源時間的位移有哪些 */
export type SourceUsage = {
  sourceFile: string;
  kind: MediaKind;
  tracks: number[];
  clipCount: number;
  usedSeconds: number;
  /** 成品時間 - 來源時間（秒），四捨五入到 0.01 秒，從多到少排；同步收音通常只有少數幾個值 */
  offsets: { offset: number; seconds: number }[];
};

export function sourceUsage(clips: ClipRef[]): SourceUsage[] {
  const map = new Map<string, SourceUsage & { offsetMap: Map<number, number> }>();
  for (const c of clips) {
    const key = `${c.kind}\u0000${c.sourceFile}`;
    let u = map.get(key);
    if (!u) {
      u = { sourceFile: c.sourceFile, kind: c.kind, tracks: [], clipCount: 0, usedSeconds: 0, offsets: [], offsetMap: new Map() };
      map.set(key, u);
    }
    if (!u.tracks.includes(c.track)) u.tracks.push(c.track);
    u.clipCount++;
    const len = c.timelineEnd - c.timelineStart;
    u.usedSeconds += len;
    const off = Math.round((c.timelineStart - c.sourceIn) * 100) / 100;
    u.offsetMap.set(off, (u.offsetMap.get(off) ?? 0) + len);
  }
  return [...map.values()].map(({ offsetMap, ...u }) => ({
    ...u,
    tracks: u.tracks.sort((a, b) => a - b),
    offsets: [...offsetMap.entries()].map(([offset, seconds]) => ({ offset, seconds })).sort((a, b) => b.seconds - a.seconds),
  }));
}
