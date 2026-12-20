// 讀 Premiere 匯出的 Final Cut Pro XML，把成品序列的片段對回來源檔。
// 這裡的 XML 都是自己編的最小例子，檔名也是假的。
import { describe, expect, it } from "vitest";
import {
  EditXmlError,
  PPRO_TICKS_PER_SECOND,
  baseName,
  decodePathUrl,
  parseFcpXml,
  sourcePieces,
  sourceUsage,
} from "../lib/premiereXml";

const rate = (tb: number, ntsc = false) => `<rate><timebase>${tb}</timebase><ntsc>${ntsc ? "TRUE" : "FALSE"}</ntsc></rate>`;

/** 一條音訊軌上的片段 */
function audioItem(o: {
  id: string;
  name?: string;
  start: number;
  end: number;
  in: number;
  out: number;
  file: string;
  enabled?: boolean;
  ticks?: [number, number];
  channel?: number;
}): string {
  return `<clipitem id="${o.id}"><name>${o.name ?? o.id}</name><enabled>${o.enabled === false ? "FALSE" : "TRUE"}</enabled>
${rate(25)}<start>${o.start}</start><end>${o.end}</end><in>${o.in}</in><out>${o.out}</out>
${o.ticks ? `<pproTicksIn>${o.ticks[0]}</pproTicksIn><pproTicksOut>${o.ticks[1]}</pproTicksOut>` : ""}
${o.file}<sourcetrack><mediatype>audio</mediatype><trackindex>${o.channel ?? 1}</trackindex></sourcetrack></clipitem>`;
}

const fileDef = (id: string, name: string, url: string) =>
  `<file id="${id}"><name>${name}</name><pathurl>${url}</pathurl>${rate(25)}<duration>90000</duration></file>`;
const fileRef = (id: string) => `<file id="${id}"/>`;

function sequence(name: string, audioTracks: string[][], extra = "", duration?: number, r = rate(25)): string {
  return `<sequence id="seq-${name}"><name>${name}</name>${duration !== undefined ? `<duration>${duration}</duration>` : ""}${r}
<media><video>${extra}</video><audio>${audioTracks.map((t) => `<track>${t.join("")}</track>`).join("")}</audio></media></sequence>`;
}

const wrap = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">${body}</xmeml>`;

describe("路徑小工具", () => {
  it("把 file 網址解成路徑，空白和中文都還原", () => {
    expect(decodePathUrl("file://localhost/Volumes/%E9%8C%84%E9%9F%B3/host%2001.wav")).toBe("/Volumes/錄音/host 01.wav");
    expect(decodePathUrl("file://localhost/C:/rec/a.wav")).toBe("C:/rec/a.wav");
  });

  it("取檔名時同時接受兩種斜線", () => {
    expect(baseName("/a/b/c.wav")).toBe("c.wav");
    expect(baseName("C:\\a\\d.wav")).toBe("d.wav");
  });
});

describe("parseFcpXml 基本對應", () => {
  const xml = wrap(
    sequence(
      "成品",
      [
        [
          audioItem({ id: "a1", start: 0, end: 250, in: 1000, out: 1250, file: fileDef("f1", "host-01.wav", "file://localhost/rec/host%2001.wav") }),
          audioItem({ id: "a2", start: 250, end: 500, in: 2000, out: 2250, file: fileRef("f1") }),
        ],
        [audioItem({ id: "b1", start: 0, end: 500, in: 975, out: 1475, file: fileDef("f2", "guest-01.wav", "file://localhost/rec/guest-01.wav"), channel: 2 })],
      ],
      "",
      500,
    ),
  );
  const edit = parseFcpXml(xml);

  it("讀到序列名稱、影格率和長度", () => {
    expect(edit.sequenceName).toBe("成品");
    expect(edit.frameRate).toBe(25);
    expect(edit.duration).toBe(20);
    expect(edit.sequenceNames).toEqual(["成品"]);
    expect(edit.warnings).toEqual([]);
  });

  it("每個片段都對回來源檔、來源入出點和時間軸位置", () => {
    expect(edit.clips).toHaveLength(3);
    const [a1, a2, b1] = edit.clips;
    expect(a1).toMatchObject({ sourceFile: "host 01.wav", sourcePath: "/rec/host 01.wav", sourceIn: 40, sourceOut: 50, timelineStart: 0, timelineEnd: 10, track: 1, kind: "audio", enabled: true, speed: 1, via: [] });
    // 第二次出現只寫 <file id="f1"/>，也要找得到同一個檔案
    expect(a2).toMatchObject({ sourceFile: "host 01.wav", sourceIn: 80, sourceOut: 90, timelineStart: 10, timelineEnd: 20 });
    expect(b1).toMatchObject({ sourceFile: "guest-01.wav", track: 2, channel: 2, sourceIn: 39, timelineEnd: 20 });
  });

  it("只要視訊時不回傳音訊片段", () => {
    expect(parseFcpXml(xml, { kinds: ["video"] }).clips).toEqual([]);
  });

  it("算出每個檔案用了多久、位移是多少", () => {
    const usage = sourceUsage(edit.clips);
    const host = usage.find((u) => u.sourceFile === "host 01.wav");
    expect(host).toMatchObject({ clipCount: 2, usedSeconds: 20, tracks: [1] });
    expect(host?.offsets).toEqual([
      { offset: -40, seconds: 10 },
      { offset: -70, seconds: 10 },
    ]);
  });

  it("一句跨過剪接點時拆成兩段，各自對到來源的時間", () => {
    const pieces = sourcePieces(edit.clips, 9, 11, (c) => c.track === 1);
    expect(pieces.map((p) => [p.sourceStart, p.sourceEnd])).toEqual([
      [49, 50],
      [80, 81],
    ]);
    expect(pieces.map((p) => [p.timelineStart, p.timelineEnd])).toEqual([
      [9, 10],
      [10, 11],
    ]);
  });
});

describe("parseFcpXml 特殊情況", () => {
  it("NTSC 影格率換算成 29.97", () => {
    const xml = wrap(sequence("s", [[]], "", 0, rate(30, true)));
    expect(parseFcpXml(xml).frameRate).toBeCloseTo(29.97, 2);
  });

  it("有 pproTicksIn 時用它，比影格更精準", () => {
    const t = PPRO_TICKS_PER_SECOND;
    const xml = wrap(
      sequence("s", [[audioItem({ id: "a", start: 0, end: 25, in: 100, out: 125, ticks: [Math.round(4.013 * t), Math.round(5.013 * t)], file: fileDef("f", "x.wav", "file://localhost/x.wav") })]]),
    );
    const [c] = parseFcpXml(xml).clips;
    expect(c.sourceIn).toBeCloseTo(4.013, 6);
    expect(c.sourceOut).toBeCloseTo(5.013, 6);
  });

  it("轉場讓 start 或 end 變成 -1 時，用來源長度推回來", () => {
    const xml = wrap(
      sequence("s", [
        [
          audioItem({ id: "a", start: 0, end: -1, in: 0, out: 50, file: fileDef("f", "x.wav", "file://localhost/x.wav") }),
          audioItem({ id: "b", start: -1, end: 100, in: 500, out: 550, file: fileRef("f") }),
        ],
      ]),
    );
    const [a, b] = parseFcpXml(xml).clips;
    expect([a.timelineStart, a.timelineEnd]).toEqual([0, 2]);
    expect([b.timelineStart, b.timelineEnd]).toEqual([2, 4]);
  });

  it("取消啟用的片段標成 enabled: false", () => {
    const xml = wrap(sequence("s", [[audioItem({ id: "a", start: 0, end: 25, in: 0, out: 25, enabled: false, file: fileDef("f", "x.wav", "file://localhost/x.wav") })]]));
    expect(parseFcpXml(xml).clips[0].enabled).toBe(false);
  });

  it("展開巢狀序列，只留被用到的那段，並換算到成品時間軸", () => {
    // 內層序列：0–4 秒用 inner.wav 的 100–104 秒，4–8 秒用 104–108 秒（兩個片段）
    const inner = sequence("內層", [
      [
        audioItem({ id: "i1", start: 0, end: 100, in: 2500, out: 2600, file: fileDef("fi", "inner.wav", "file://localhost/inner.wav") }),
        audioItem({ id: "i2", start: 100, end: 200, in: 2600, out: 2700, file: fileRef("fi") }),
      ],
    ]);
    // 外層：把內層 2–6 秒放在成品 10–14 秒，在音訊第 2 軌；同一個內層再用一次（只寫 id）
    const outer = sequence(
      "成品",
      [
        [],
        [
          `<clipitem id="n1"><name>內層</name>${rate(25)}<start>250</start><end>350</end><in>50</in><out>150</out>${inner}</clipitem>`,
          `<clipitem id="n2"><name>內層</name>${rate(25)}<start>500</start><end>525</end><in>0</in><out>25</out><sequence id="seq-內層"/></clipitem>`,
        ],
      ],
      "",
      600,
    );
    const edit = parseFcpXml(wrap(outer));
    expect(edit.sequenceName).toBe("成品");
    expect(edit.sequenceNames).toEqual(["成品"]);
    const rows = edit.clips.map((c) => [c.timelineStart, c.timelineEnd, c.sourceIn, c.sourceOut, c.track, c.via.join("/")]);
    expect(rows).toEqual([
      [10, 12, 102, 104, 2, "內層"],
      [12, 14, 104, 106, 2, "內層"],
      [20, 21, 100, 101, 2, "內層"],
    ]);
  });

  it("多機位片段和變速片段會留下警告", () => {
    const xml = wrap(
      sequence("s", [
        [
          `<clipitem id="m"><name>多機位</name>${rate(25)}<start>0</start><end>25</end><in>0</in><out>25</out><multiclip id="mc"/></clipitem>`,
          audioItem({ id: "fast", name: "快轉", start: 25, end: 50, in: 0, out: 50, file: fileDef("f", "x.wav", "file://localhost/x.wav") }),
        ],
      ]),
    );
    const edit = parseFcpXml(xml);
    expect(edit.clips).toHaveLength(1);
    expect(edit.clips[0].speed).toBe(2);
    expect(edit.warnings.some((w) => w.includes("多機位"))).toBe(true);
    expect(edit.warnings.some((w) => w.includes("變速"))).toBe(true);
  });

  it("沒有來源檔的產生器（例如文字）不會出現在結果裡", () => {
    const gen = `<track><clipitem id="g"><name>文字</name><start>0</start><end>25</end><in>0</in><out>25</out><effect><name>Text</name></effect></clipitem></track>`;
    expect(parseFcpXml(wrap(sequence("s", [[]], gen))).clips).toEqual([]);
  });

  it("有好幾個序列時預設挑最長的，也可以指定名稱", () => {
    const xml = wrap(`<project><children>${sequence("短", [[]], "", 100)}${sequence("長", [[]], "", 900)}</children></project>`);
    expect(parseFcpXml(xml).sequenceName).toBe("長");
    expect(parseFcpXml(xml, { sequenceName: "短" }).duration).toBe(4);
    expect(() => parseFcpXml(xml, { sequenceName: "沒有" })).toThrow(EditXmlError);
  });

  it("不是 FCP XML 或格式壞掉時給清楚的錯誤", () => {
    expect(() => parseFcpXml("<PremiereData/>")).toThrow(/Final Cut Pro XML/);
    expect(() => parseFcpXml("<xmeml><sequence>")).toThrow(EditXmlError);
    expect(() => parseFcpXml(wrap(""))).toThrow(/找不到序列/);
  });
});
