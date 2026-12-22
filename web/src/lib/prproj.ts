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
    let out = "";
    for (let i = 0, n = v.getUint32(runs, true); i < n; i++) {
      const at = runs + 4 + 4 * i;
      const s = field(at + v.getUint32(at, true), 0);
      if (s < 0) continue;
      out += new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(s + 4, s + 4 + v.getUint32(s, true)));
    }
    return out.replace(/\r\n?|[\u2028\u2029\u0003]/g, "\n").replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").trim();
  } catch {
    // 版本不同、資料壞掉：這一塊當作沒有字，不要整個檔案都讀不了
    return "";
  }
}

const OBJECT = /\n\t<(Block|CaptionDataClipTrackItem|CaptionDataClipTrack|DataTrackGroup|Sequence) ObjectU?ID="([^"]+)"/g;
type Item = { start: number; end: number; blocks: string[] };

class Collector {
  private buf = "";
  private open: { tag: string; id: string; at: number } | null = null;
  private seek = 0;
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
    const zh = (c: PrCue[]) => c.filter((x) => CJK.test(x.text)).length;
    return this.sequences.flatMap((s) => {
      const tracks = s.refs.flatMap((r) => this.groups.get(r) ?? []).flatMap((u) => (this.tracks.has(u) ? [{ muted: this.tracks.get(u)!.muted, cues: cuesOf(u) }] : [])).filter((t) => t.cues.length);
      if (!tracks.length) return [];
      // 一個序列可能有好幾條字幕軌（舊版本、只有馬來文的）：先看沒關掉的，拿中文句最多的那條
      const live = tracks.some((t) => !t.muted) ? tracks.filter((t) => !t.muted) : tracks;
      const best = live.reduce((a, b) => (zh(b.cues) > zh(a.cues) || (zh(b.cues) === zh(a.cues) && b.cues.length > a.cues.length) ? b : a));
      return [{ name: s.name, cues: best.cues }];
    });
  }
}

const unescapeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]!);

export class ProjectError extends Error {}

/** 讀專案檔裡每個有字幕的序列。onProgress 給 0–1 */
export async function readProject(file: Blob, o: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<PrSequence[]> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  if (!gz && head[0] !== 0x3c) throw new ProjectError("這個檔案不是 Premiere 專案檔，請放 .prproj 或 SRT。");
  let read = 0;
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
  const col = new Collector();
  try {
    for (;;) {
      if (o.signal?.aborted) throw new DOMException("已停止", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      col.push(dec.decode(value, { stream: true }));
    }
    col.push(dec.decode());
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    throw new ProjectError("這個專案檔讀到一半壞掉了，請在 Premiere 重新存檔再放一次。");
  } finally {
    reader.cancel().catch(() => {});
  }
  return col.result();
}

const pairs = (t: string) => {
  const s = Array.from(t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) out.add(s[i] + s[i + 1]);
  return out;
};

/**
 * 專案裡哪些序列是這一集：和 AI 寫的字幕比，內容重複得最多的。
 * 差不多像的都列出來（同一集常存好幾個版本），第一個最像；都不像回傳空的。
 */
export function matchSequences(seqs: PrSequence[], aiText: string): PrSequence[] {
  const a = pairs(aiText);
  if (!a.size) return [];
  const scored = seqs
    .map((s) => {
      const b = pairs(s.cues.map((c) => c.text.split("\n").filter((l) => CJK.test(l))[0] ?? c.text).join(""));
      let same = 0;
      for (const x of b) if (a.has(x)) same++;
      return { s, score: b.size ? (2 * same) / (a.size + b.size) : 0 };
    })
    .filter((x) => x.score >= 0.35)
    .sort((x, y) => y.score - x.score);
  return scored.filter((x) => x.score >= scored[0].score - 0.1).map((x) => x.s);
}

/** 存成 SRT（中文在上、馬來文在下照原樣） */
export const sequenceSrt = (s: PrSequence): string => s.cues.map((c, i) => `${i + 1}\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text}\n`).join("\n");
