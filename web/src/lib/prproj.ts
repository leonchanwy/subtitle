// 從 Premiere 專案檔（.prproj）讀出字幕軌：剪輯剪完直接放專案檔，不用另外匯出 SRT。
// 專案檔是 gzip 過的 XML，90 MB 的會展開到 2 GB 以上，所以邊解壓邊找要的物件，其他馬上丟掉。純函式，瀏覽器和命令列都能用。
import { formatTimestamp } from "./exactsub";

export type PrCue = { start: number; end: number; text: string };
/** 一個有字幕的序列；同一個專案常有好幾個版本、好幾支短片 */
export type PrSequence = { name: string; cues: PrCue[] };

/** Premiere 的時間單位：一秒幾個 tick */
const TICKS = 254016000000;
const CJK = /[\u3400-\u9fff]/;

/**
 * 一塊字幕的文字。內容是 FlatBuffers（前 12 位元組是長度和記號 0x11223344）：
 * 根表第 0 欄 → 表的第 0 欄是一段一段的陣列 → 每段的第 0 欄是文字。字型、動畫名稱在別的欄位，不會混進來。
 */
export function captionText(b64: string): string {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  } catch {
    return "";
  }
  if (bytes.length < 40) return "";
  const v = new DataView(bytes.buffer);
  if (v.getUint32(8, true) !== 0x11223344) return "";
  /** 表的第 k 欄指到哪裡；沒有這欄回傳 -1 */
  const field = (table: number, k: number): number => {
    const vt = table - v.getInt32(table, true);
    if (4 + 2 * k >= v.getUint16(vt, true)) return -1;
    const o = v.getUint16(vt + 4 + 2 * k, true);
    return o ? table + o + v.getUint32(table + o, true) : -1;
  };
  try {
    const body = field(12 + v.getUint32(12, true), 0);
    const runs = body < 0 ? -1 : field(body, 0);
    if (runs < 0) return "";
    const n = v.getUint32(runs, true);
    if (runs + 4 + 4 * n > bytes.length) return "";
    let out = "";
    for (let i = 0; i < n; i++) {
      const at = runs + 4 + 4 * i;
      const s = field(at + v.getUint32(at, true), 0);
      if (s < 0) continue;
      const len = v.getUint32(s, true);
      if (s + 4 + len > bytes.length) return "";
      out += new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(s + 4, s + 4 + len));
    }
    return out.replace(/\r\n?|[\u2028\u2029\u0003]/g, "\n").replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").trim();
  } catch {
    // 版本不同、資料壞掉：這一塊當作沒有字，不要整個檔案都讀不了
    return "";
  }
}

const OBJECT = /\n\t<(Block|CaptionDataClipTrackItem|CaptionDataClipTrack|DataTrackGroup|Sequence) ObjectU?ID="([^"]+)"/g;
/** 單一 XML 物件緩衝上限：避免少結尾標籤造成記憶體無限膨脹 */
const MAX_OBJECT_CHARS = 64 * 1024 * 1024;
/** 整份解壓縮上限：真實 90 MB 專案約展開 2–3 GB，設 8 GB 擋惡意壓縮炸彈 */
const MAX_PROJECT_BYTES = 8 * 1024 ** 3;
type Item = { start: number; end: number; blocks: string[] };

class Collector {
  private buf = "";
  private open: { tag: string; id: string; at: number } | null = null;
  private seek = 0;
  private readonly maxObjectChars: number;
  constructor(maxObjectChars = MAX_OBJECT_CHARS) {
    this.maxObjectChars = maxObjectChars;
  }
  /** 每塊字幕的代號（BinaryHash）；一樣的內容 Premiere 只存一次，其他塊只寫代號 */
  blocks = new Map<string, string>();
  texts = new Map<string, string>();
  items = new Map<string, Item>();
  tracks = new Map<string, { muted: boolean; items: string[] }>();
  groups = new Map<string, string[]>();
  sequences: { name: string; refs: string[] }[] = [];

  push(chunk: string) {
    this.buf += chunk;
    let done = 0;
    for (;;) {
      if (!this.open) {
        OBJECT.lastIndex = done;
        const m = OBJECT.exec(this.buf);
        if (!m) {
          // 標籤可能剛好斷在兩塊中間，留一小段
          this.buf = this.buf.slice(Math.max(done, this.buf.length - 200));
          this.seek = 0;
          return;
        }
        this.open = { tag: m[1], id: m[2], at: m.index };
        this.seek = m.index + m[0].length;
      }
      const close = `\n\t</${this.open.tag}>`;
      const end = this.buf.indexOf(close, this.seek);
      if (end < 0) {
        this.buf = this.buf.slice(this.open.at);
        if (this.buf.length > this.maxObjectChars) throw new ProjectError("這個專案檔太大或格式異常，讀不了，請匯出 SRT 再放。");
        this.seek = Math.max(1, this.buf.length - close.length);
        this.open.at = 0;
        return;
      }
      this.take(this.open.tag, this.open.id, this.buf.slice(this.open.at, end));
      done = end;
      this.open = null;
    }
  }

  private take(tag: string, id: string, x: string) {
    const all = (re: RegExp) => Array.from(x.matchAll(re), (m) => m[1]);
    const num = (t: string) => Number(x.match(new RegExp(`<${t}>(-?\\d+)<`))?.[1] ?? 0) / TICKS;
    if (tag === "Block") {
      const m = x.match(/<FormattedTextData ([^>]*)>([^<]*)/);
      if (!m) return;
      const hash = m[1].match(/BinaryHash="([^"]+)"/)?.[1] ?? `#${id}`;
      this.blocks.set(id, hash);
      const text = captionText(m[2]);
      if (text) this.texts.set(hash, text);
    } else if (tag === "CaptionDataClipTrackItem") this.items.set(id, { start: num("Start"), end: num("End"), blocks: all(/<BlockVectorItem [^>]*ObjectRef="(\d+)"/g) });
    else if (tag === "CaptionDataClipTrack") this.tracks.set(id, { muted: /<IsMuted>true</.test(x), items: all(/<TrackItem [^>]*ObjectRef="(\d+)"/g) });
    else if (tag === "DataTrackGroup") this.groups.set(id, all(/ObjectURef="([^"]+)"/g));
    else this.sequences.push({ name: unescapeXml(x.match(/<Name>([^<]*)</)?.[1] ?? ""), refs: all(/ObjectRef="(\d+)"/g) });
  }

  result(): PrSequence[] {
    const cuesOf = (uid: string): PrCue[] =>
      (this.tracks.get(uid)?.items ?? [])
        .map((i) => this.items.get(i))
        .filter((i): i is Item => !!i)
        .map((i) => ({ start: i.start, end: i.end, text: i.blocks.map((b) => this.texts.get(this.blocks.get(b) ?? "") ?? "").filter(Boolean).join("\n") }))
        .filter((c) => c.text && c.end > c.start)
        .sort((a, b) => a.start - b.start);
    // 中文句最多的；一樣多就拿句數多的，再一樣就拿兩行都有（中文加馬來文）的
    const rank = (c: PrCue[]) => [c.filter((x) => CJK.test(x.text)).length, c.length, c.filter((x) => x.text.includes("\n")).length];
    const better = (x: PrCue[], y: PrCue[]) => {
      const [p, q] = [rank(x), rank(y)];
      const k = p.findIndex((v, i) => v !== q[i]);
      return k >= 0 && p[k] > q[k];
    };
    return this.sequences.flatMap((s) => {
      const tracks = s.refs.flatMap((r) => this.groups.get(r) ?? []).flatMap((u) => (this.tracks.has(u) ? [{ muted: this.tracks.get(u)!.muted, cues: cuesOf(u) }] : [])).filter((t) => t.cues.length);
      if (!tracks.length) return [];
      // 一個序列可能有好幾條字幕軌（舊版本、只有馬來文的）：先看沒關掉的，拿中文句最多的那條
      const live = tracks.some((t) => !t.muted) ? tracks.filter((t) => !t.muted) : tracks;
      const best = live.reduce((a, b) => (better(b.cues, a.cues) ? b : a));
      return [{ name: s.name, cues: best.cues }];
    });
  }
}

const unescapeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]!);

export class ProjectError extends Error {}

/** 讀專案檔裡每個有字幕的序列。onProgress 給 0–1 */
export async function readProject(file: Blob, o: { onProgress?: (p: number) => void; signal?: AbortSignal; maxBytes?: number; maxObjectChars?: number } = {}): Promise<PrSequence[]> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  if (!gz && head[0] !== 0x3c) throw new ProjectError("這個檔案不是 Premiere 專案檔，請放 .prproj 或 SRT。");
  const maxBytes = o.maxBytes ?? MAX_PROJECT_BYTES;
  let read = 0;
  let decoded = 0;
  const counted = file.stream().pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, c) {
        read += chunk.byteLength;
        o.onProgress?.(file.size ? read / file.size : 1);
        c.enqueue(chunk);
      },
    }),
  );
  const reader = (gz ? counted.pipeThrough(new DecompressionStream("gzip")) : counted).getReader();
  const dec = new TextDecoder("utf-8");
  const col = new Collector(o.maxObjectChars ?? MAX_OBJECT_CHARS);
  try {
    for (;;) {
      if (o.signal?.aborted) throw new DOMException("已停止", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      decoded += value.byteLength;
      if (decoded > maxBytes) throw new ProjectError("這個專案檔太大或格式異常，讀不了，請匯出 SRT 再放。");
      col.push(dec.decode(value, { stream: true }));
    }
    col.push(dec.decode());
  } catch (e) {
    if ((e as Error)?.name === "AbortError" || e instanceof ProjectError) throw e;
    throw new ProjectError("這個專案檔讀到一半壞掉了，請在 Premiere 重新存檔再放一次。");
  } finally {
    reader.cancel().catch(() => {});
  }
  return col.result();
}

type Timed = { start: number; end: number; text: string };
const tokensOf = (t: string): string[] => t.toLowerCase().match(/[\u3400-\u9fff]|[\p{L}\p{N}'’]+/gu) ?? [];

/** 連續幾個字（中文三個字、其他語言兩個單字）當一個記號；第幾個記號從哪一句開始 */
function gramsOf(cues: Timed[], n: number): { grams: string[]; cue: number[] } {
  const toks: string[] = [];
  const at: number[] = [];
  cues.forEach((c, i) => {
    for (const t of tokensOf(c.text)) {
      toks.push(t);
      at.push(i);
    }
  });
  const grams: string[] = [];
  for (let i = 0; i + n <= toks.length; i++) grams.push(toks.slice(i, i + n).join(" "));
  return { grams, cue: at.slice(0, grams.length) };
}

/** 這條時間軸比這一集長很多：很多支短片排在一起，只拿像的那一段 */
const LONGER = 1.5;
/** 至少要像幾成。別集、別的節目最多像一成多 */
const SAME = 0.3;

/**
 * 專案裡哪些序列是這一集：和 AI 寫的字幕比。差不多像的都列出來（同一集常存好幾個版本），第一個最像；都不像回傳空的。
 * 好幾支短片排在同一條時間軸時，只拿這一支的句子，時間對回 AI 字幕的時間（從定稿學是照時間比的）。
 */
export function matchSequences(seqs: PrSequence[], ai: Timed[]): PrSequence[] {
  const zh = ai.filter((c) => CJK.test(c.text)).length * 2 > ai.length;
  const n = zh ? 3 : 2;
  const a = gramsOf(ai, n);
  if (!a.grams.length) return [];
  const where = new Map<string, number>();
  a.grams.forEach((g, i) => where.set(g, where.has(g) ? -1 : a.cue[i]));
  const aiSpan = ai[ai.length - 1].end - ai[0].start;
  const line = (t: string) => {
    const rows = t.split("\n");
    return rows.find((l) => CJK.test(l) === zh) ?? "";
  };
  const scored = seqs.map((s) => {
    const cues = s.cues.map((c) => ({ ...c, text: line(c.text) }));
    const b = gramsOf(cues, n);
    // 每一句有幾個記號、幾個在 AI 的字幕裡，累加起來，算任何一段都很快
    const all = new Array<number>(cues.length + 1).fill(0);
    const hit = new Array<number>(cues.length + 1).fill(0);
    b.grams.forEach((g, i) => {
      all[b.cue[i] + 1]++;
      if (where.has(g)) hit[b.cue[i] + 1]++;
    });
    for (let i = 1; i <= cues.length; i++) {
      all[i] += all[i - 1];
      hit[i] += hit[i - 1];
    }
    const score = (i: number, j: number) => (2 * Math.min(hit[j] - hit[i], a.grams.length)) / (a.grams.length + all[j] - all[i]);
    if (!cues.length || cues[cues.length - 1].end - cues[0].start <= aiSpan * LONGER + 5) return { s, score: score(0, cues.length) };
    let best = { score: 0, i: 0, j: 0 };
    for (let i = 0, j = 0; i < cues.length; i++) {
      while (j < cues.length && cues[j].end <= cues[i].start + aiSpan * 1.2 + 5) j++;
      const v = score(i, j);
      if (v > best.score) best = { score: v, i, j };
    }
    // 頭尾沒有一個字對得上的句子是前後別支的
    let { i, j } = best;
    while (i < j && hit[i + 1] === hit[i]) i++;
    while (j > i && hit[j] === hit[j - 1]) j--;
    const offs: number[] = [];
    b.grams.forEach((g, k) => {
      const at = where.get(g);
      if (b.cue[k] >= i && b.cue[k] < j && at !== undefined && at >= 0) offs.push(s.cues[b.cue[k]].start - ai[at].start);
    });
    offs.sort((x, y) => x - y);
    const shift = offs.length ? offs[offs.length >> 1] : s.cues[i]?.start ?? 0;
    const part = s.cues.slice(i, j).map((c) => ({ ...c, start: Math.max(0, c.start - shift), end: Math.max(0, c.end - shift) }));
    return { s: { name: s.name, cues: part.filter((c) => c.end > c.start) }, score: score(i, j) };
  });
  const ok = scored.filter((x) => x.score >= SAME && x.s.cues.length).sort((x, y) => y.score - x.score);
  return ok.filter((x) => x.score >= ok[0].score - 0.1).map((x) => x.s);
}

/** 存成 SRT（中文在上、馬來文在下照原樣） */
export const sequenceSrt = (s: PrSequence): string => s.cues.map((c, i) => `${i + 1}\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text}\n`).join("\n");
