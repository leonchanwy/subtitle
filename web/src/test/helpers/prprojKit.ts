// 測試用：做一個小的 Premiere 專案檔（gzip 過的 XML，字幕文字包成 FlatBuffers，和真的一樣）
import { gzipSync } from "node:zlib";
import { File as NodeFile } from "node:buffer";

/** 一段一段的文字包成 FormattedTextData 的內容；另外放一個字型名稱在別的欄位 */
export function captionBlob(runs: string[]): string {
  const out: number[] = [];
  const u16 = (n: number) => out.push(n & 255, n >> 8);
  const u32 = (n: number) => out.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
  const put32 = (at: number, n: number) => [0, 8, 16, 24].forEach((s, i) => (out[at + i] = (n >>> s) & 255));
  const pad = () => { while (out.length % 4) out.push(0); };
  /** 一個表：vtable 在前面，欄位都是指標；回傳表的位置和每一欄要填的位置 */
  const table = (fields: number) => {
    pad();
    const vt = out.length;
    u16(4 + 2 * fields);
    u16(4 + 4 * fields);
    for (let i = 0; i < fields; i++) u16(4 + 4 * i);
    pad();
    const t = out.length;
    u32(t - vt);
    for (let i = 0; i < fields; i++) u32(0);
    return { t, slot: (i: number) => t + 4 + 4 * i };
  };
  const string = (s: string) => {
    pad();
    const at = out.length;
    const b = new TextEncoder().encode(s);
    u32(b.length);
    out.push(...b, 0);
    pad();
    return at;
  };
  u32(0); u32(0); u32(0x11223344); u32(0);
  const root = table(2);
  put32(12, root.t - 12);
  const font = string("ArialMT");
  put32(root.slot(1), font - root.slot(1));
  const body = table(1);
  put32(root.slot(0), body.t - root.slot(0));
  pad();
  const vec = out.length;
  u32(runs.length);
  runs.forEach(() => u32(0));
  put32(body.slot(0), vec - body.slot(0));
  runs.forEach((r, i) => {
    const run = table(1);
    put32(vec + 4 + 4 * i, run.t - (vec + 4 + 4 * i));
    const s = string(r);
    put32(run.slot(0), s - run.slot(0));
  });
  put32(0, out.length);
  return Buffer.from(out).toString("base64");
}

export type FakeTrack = { muted?: boolean; cues: [number, number, string | string[]][] };

/** sequences：序列名稱 → 字幕軌。一樣的字只存一次，之後只寫代號（Premiere 就是這樣存） */
export function projectXml(sequences: Record<string, FakeTrack[]>): string {
  const TICK = 254016000000;
  let id = 100;
  const seen = new Map<string, string>();
  const head: string[] = [];
  const tail: string[] = [];
  Object.entries(sequences).forEach(([name, tracks], si) => {
    const uids = tracks.map((_, k) => `uid-${si}-${k}`);
    const group = id++;
    head.push(`\t<Sequence ObjectUID="seq-${si}" ClassID="x" Version="11">\n\t\t<TrackGroups Version="1">\n\t\t\t<TrackGroup Version="1" Index="0">\n\t\t\t\t<Second ObjectRef="${group}"/>\n\t\t\t</TrackGroup>\n\t\t</TrackGroups>\n\t\t<Name>${name.replace(/&/g, "&amp;")}</Name>\n\t</Sequence>`);
    head.push(`\t<DataTrackGroup ObjectID="${group}" ClassID="x">\n${uids.map((u) => `\t\t<Track ObjectURef="${u}"/>`).join("\n")}\n\t</DataTrackGroup>`);
    tracks.forEach((t, k) => {
      const items = t.cues.map(() => id++);
      head.push(`\t<CaptionDataClipTrack ObjectUID="${uids[k]}" ClassID="x">\n\t\t<IsMuted>${!!t.muted}</IsMuted>\n${items.map((i, n) => `\t\t<TrackItem Index="${n}" ObjectRef="${i}"/>`).join("\n")}\n\t</CaptionDataClipTrack>`);
      t.cues.forEach(([a, b, text], n) => {
        const block = id++;
        head.push(`\t<CaptionDataClipTrackItem ObjectID="${items[n]}" ClassID="x">\n\t\t<Start>${Math.round(a * TICK)}</Start>\n\t\t<End>${Math.round(b * TICK)}</End>\n\t\t<BlockVectorItem Index="0" ObjectRef="${block}"/>\n\t</CaptionDataClipTrackItem>`);
        const runs = Array.isArray(text) ? text : [text];
        const key = runs.join("\u0001");
        const hash = seen.get(key);
        tail.push(`\t<Block ObjectID="${block}" ClassID="x" Version="1">\n\t\t${hash ? `<FormattedTextData Encoding="base64" BinaryHash="${hash}"/>` : `<FormattedTextData Encoding="base64" BinaryHash="h${block}">${captionBlob(runs)}\n\t\t</FormattedTextData>`}\n\t</Block>`);
        if (!hash) seen.set(key, `h${block}`);
      });
    });
  });
  const junk = Array.from({ length: 30 }, (_, i) => `\t<VideoClip ObjectID="${9000 + i}">\n\t\t<Name>畫面 ${i}</Name>\n\t</VideoClip>`);
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3">\n${[...head, ...junk, ...tail].join("\n")}\n</PremiereData>\n`;
}

export const projectFile = (sequences: Record<string, FakeTrack[]>, name = "這一集.prproj"): File => new NodeFile([gzipSync(projectXml(sequences))], name) as unknown as File;
