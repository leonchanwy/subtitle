// 匯出到 Premiere：分層 SRT、zip、FCP7 XML、時間碼、面板 JSON
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as nodeCrc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { Card } from "../lib/cards";
import {
  buildLayers,
  buildPremiereFiles,
  buildPremiereZip,
  dialogPositions,
  exportFcpXml,
  exportLayerSrts,
  exportPanelJson,
  packTracks,
  validatePanelDoc,
} from "../lib/premiere";
import { FPS_LIST, type FrameRate, framesToSeconds, framesToTimecode, rateInfo, secondsToFrames, timecodeToFrames } from "../lib/timecode";
import { crc32, makeZip } from "../lib/zip";

/** 自己編的範例字卡：兩人對話、一個開場標題、一個花字 */
const SAMPLE_CARDS: Card[] = [
  { id: "t1", kind: "big", bigUse: "title", start: 0, end: 1.8, text: "為什麼大家愛喝熱茶", color: "#15FDAF" },
  { id: "l1", kind: "label", start: 2, end: 3.5, text: "阿明", role: "host" },
  { id: "d1", kind: "dialog", start: 2, end: 3.5, text: "我每天早上都要喝", role: "host" },
  { id: "d2", kind: "dialog", start: 3.5, end: 5, text: "喝了整個人就很", role: "host" },
  { id: "b1", kind: "big", bigUse: "complete", start: 4.4, end: 5, text: "清醒" },
  { id: "l2", kind: "label", start: 5.2, end: 6.4, text: "小美", role: "second" },
  { id: "d3", kind: "dialog", start: 5.2, end: 6.4, text: "可是天氣很熱啊", role: "second" },
  { id: "v1", kind: "variety", varietyType: "reaction", start: 6.4, end: 7.4, text: "蛤?!" },
];

const RATE: FrameRate = { fps: 29.97 };

/** 讀 store 模式的 zip（測試用），順便檢查每個欄位 */
function readZip(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  expect(cdOffset + cdSize).toBe(eocd);
  const dec = new TextDecoder();
  const files: { name: string; data: Uint8Array }[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    expect(v.getUint16(p + 8, true) & 0x0800).toBe(0x0800);
    expect(v.getUint16(p + 10, true)).toBe(0);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint32(local + 14, true)).toBe(crc);
    const localNameLen = v.getUint16(local + 26, true);
    const data = bytes.subarray(local + 30 + localNameLen, local + 30 + localNameLen + size);
    expect(nodeCrc32(data) >>> 0).toBe(crc);
    files.push({ name, data });
    p += 46 + nameLen;
  }
  return files;
}

function hasCommand(cmd: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("時間碼", () => {
  it("每種影格率的 timebase 和 NTSC", () => {
    expect(FPS_LIST.map((fps) => [rateInfo({ fps }).timebase, rateInfo({ fps }).ntsc])).toEqual([
      [24, true],
      [24, false],
      [25, false],
      [30, true],
      [30, false],
      [50, false],
      [60, true],
      [60, false],
    ]);
  });

  it("秒數和影格互換", () => {
    expect(secondsToFrames(1, { fps: 25 })).toBe(25);
    expect(secondsToFrames(1, { fps: 23.976 })).toBe(24);
    expect(secondsToFrames(1001, { fps: 23.976 })).toBe(24000);
    expect(secondsToFrames(1001, { fps: 29.97 })).toBe(30000);
    expect(secondsToFrames(1001, { fps: 59.94 })).toBe(60000);
    expect(framesToSeconds(30000, { fps: 29.97 })).toBeCloseTo(1001, 9);
    expect(secondsToFrames(0.5, { fps: 50 })).toBe(25);
  });

  it("non-drop 時間碼", () => {
    expect(framesToTimecode(0, { fps: 24 })).toBe("00:00:00:00");
    expect(framesToTimecode(86400, { fps: 24 })).toBe("01:00:00:00");
    expect(framesToTimecode(1799, { fps: 29.97 })).toBe("00:00:59:29");
    expect(framesToTimecode(1800, { fps: 29.97 })).toBe("00:01:00:00");
    expect(framesToTimecode(3001, { fps: 50 })).toBe("00:01:00:01");
    expect(framesToTimecode(24 * 3600 - 1, { fps: 23.976 })).toBe("00:59:59:23");
  });

  it("29.97 drop frame：每分鐘跳過 :00 和 :01，每 10 分鐘不跳", () => {
    const df = { fps: 29.97, dropFrame: true } as const;
    expect(framesToTimecode(1799, df)).toBe("00:00:59;29");
    expect(framesToTimecode(1800, df)).toBe("00:01:00;02");
    expect(framesToTimecode(17982, df)).toBe("00:10:00;00");
    expect(framesToTimecode(107892, df)).toBe("01:00:00;00");
    expect(timecodeToFrames("00:01:00;02", df)).toBe(1800);
    expect(timecodeToFrames("01:00:00;00", df)).toBe(107892);
  });

  it("59.94 drop frame：每分鐘跳過 4 格", () => {
    const df = { fps: 59.94, dropFrame: true } as const;
    expect(framesToTimecode(3600, df)).toBe("00:01:00;04");
    expect(framesToTimecode(215784, df)).toBe("01:00:00;00");
  });

  it("時間碼來回換算一致（每種影格率）", () => {
    const rates: FrameRate[] = [...FPS_LIST.map((fps) => ({ fps })), { fps: 29.97, dropFrame: true }, { fps: 59.94, dropFrame: true }];
    for (const r of rates) {
      for (const f of [0, 1, 59, 1799, 1800, 1801, 17981, 17982, 17983, 54321, 107891, 107892, 400000]) {
        expect(timecodeToFrames(framesToTimecode(f, r), r)).toBe(f);
      }
    }
  });

  it("不是 29.97、59.94 卻要 drop frame 會報錯", () => {
    expect(() => rateInfo({ fps: 25, dropFrame: true })).toThrow();
    expect(() => timecodeToFrames("00:00:00:30", { fps: 30 })).toThrow();
  });
});

describe("分層 SRT", () => {
  it("每一層一份，兩個以上角色時小字依角色分檔", () => {
    const files = exportLayerSrts(SAMPLE_CARDS, { baseName: "示範片.mp4" });
    expect(files.map((f) => f.name)).toEqual([
      "示範片_01-dialog-host.srt",
      "示範片_02-dialog-second.srt",
      "示範片_03-big.srt",
      "示範片_04-label.srt",
      "示範片_05-variety.srt",
    ]);
    expect(files[0].content).toBe("1\n00:00:02,000 --> 00:00:03,500\n我每天早上都要喝\n\n2\n00:00:03,500 --> 00:00:05,000\n喝了整個人就很\n");
    expect(files[2].content).toContain("為什麼大家愛喝熱茶");
    expect(files[2].content).toContain("2\n00:00:04,400 --> 00:00:05,000\n清醒");
  });

  it("可以不依角色分；同一層時間重疊的句子分到 -2 檔", () => {
    const cards: Card[] = [
      { id: "a", kind: "dialog", start: 0, end: 2, text: "我先說" },
      { id: "b", kind: "dialog", start: 1, end: 3, text: "我也說" },
      { id: "c", kind: "dialog", start: 3, end: 4, text: "輪到我" },
    ];
    const files = exportLayerSrts(cards, { splitRoles: false });
    expect(files.map((f) => f.name)).toEqual(["01-dialog.srt", "01-dialog-2.srt"]);
    expect(files[0].content).toContain("我先說");
    expect(files[0].content).toContain("輪到我");
    expect(files[1].content).toBe("1\n00:00:01,000 --> 00:00:03,000\n我也說\n");
  });

  it("packTracks 用最少的子軌", () => {
    const t = packTracks([
      { id: "a", kind: "big", start: 0, end: 1, text: "一" },
      { id: "b", kind: "big", start: 0.5, end: 1.5, text: "二" },
      { id: "c", kind: "big", start: 1, end: 2, text: "三" },
    ]);
    expect(t.map((x) => x.map((c) => c.id))).toEqual([["a", "c"], ["b"]]);
  });

  it("內心話自己一層", () => {
    const layers = buildLayers([{ id: "i", kind: "variety", varietyType: "inner", start: 0, end: 1, text: "(好累)" }]);
    expect(layers.map((l) => l.key)).toEqual(["inner"]);
  });
});

describe("zip", () => {
  it("CRC32 和 Node 的結果一樣", () => {
    const data = new TextEncoder().encode("字幕台 subtitle 123");
    expect(crc32(data)).toBe(nodeCrc32(data) >>> 0);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("結構正確，檔名和內容讀得回來", () => {
    const bytes = makeZip(
      [
        { name: "a.txt", content: "hello" },
        { name: "中文/字幕.srt", content: "1\n00:00:00,000 --> 00:00:01,000\n你好\n" },
        { name: "空檔案.txt", content: new Uint8Array() },
      ],
      new Date(2026, 11, 20, 10, 30, 0),
    );
    const files = readZip(bytes);
    expect(files.map((f) => f.name)).toEqual(["a.txt", "中文/字幕.srt", "空檔案.txt"]);
    expect(new TextDecoder().decode(files[1].data)).toContain("你好");
    expect(files[2].data.length).toBe(0);
  });

  it("檔名重複或空白會報錯", () => {
    expect(() => makeZip([{ name: "a", content: "1" }, { name: "a", content: "2" }])).toThrow();
    expect(() => makeZip([{ name: "", content: "1" }])).toThrow();
  });

  it("系統的解壓縮工具打得開（有 python3 或 unzip 時）", () => {
    const bytes = buildPremiereZip(SAMPLE_CARDS, { frameRate: RATE, baseName: "示範片" }, new Date(2026, 11, 20));
    const dir = mkdtempSync(join(tmpdir(), "zip-test-"));
    try {
      const file = join(dir, "out.zip");
      writeFileSync(file, bytes);
      if (hasCommand("python3")) {
        const out = execFileSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip());print('\\n'.join(z.namelist()))", file], { encoding: "utf8" });
        const lines = out.trim().split("\n");
        expect(lines[0]).toBe("None");
        expect(lines).toContain("示範片_cards.xml");
        expect(lines).toContain("README.txt");
      }
      if (hasCommand("unzip")) {
        const out = execFileSync("unzip", ["-t", file], { encoding: "utf8" });
        expect(out).toContain("No errors detected");
        execFileSync("unzip", ["-q", file, "-d", join(dir, "x")]);
        expect(readFileSync(join(dir, "x", "示範片_01-dialog-host.srt"), "utf8")).toContain("我每天早上都要喝");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("FCP7 XML", () => {
  const xml = exportFcpXml(SAMPLE_CARDS, { frameRate: RATE, sequenceName: "示範 & 測試" });
  const doc = new DOMParser().parseFromString(xml, "application/xml");

  it("DOMParser 解析得了", () => {
    expect(doc.getElementsByTagName("parsererror").length).toBe(0);
    expect(doc.documentElement.tagName).toBe("xmeml");
    expect(doc.querySelector("sequence > name")?.textContent).toBe("示範 & 測試");
  });

  it("影格率、畫面大小、軌道和片段數量", () => {
    expect(doc.querySelector("sequence > rate > timebase")?.textContent).toBe("30");
    expect(doc.querySelector("sequence > rate > ntsc")?.textContent).toBe("TRUE");
    expect(doc.querySelector("samplecharacteristics > width")?.textContent).toBe("1080");
    expect(doc.querySelector("samplecharacteristics > height")?.textContent).toBe("1920");
    const tracks = [...doc.querySelectorAll("video > track")];
    expect(tracks.map((t) => t.querySelector("name")?.textContent)).toEqual([
      "小字對白（主持人或主角）",
      "小字對白（第二人）",
      "黃色大字",
      "人物標籤",
      "綜藝花字",
    ]);
    expect(doc.querySelectorAll("generatoritem").length).toBe(SAMPLE_CARDS.length);
  });

  it("每個片段的時間、文字、顏色和位置", () => {
    const items = [...doc.querySelectorAll("generatoritem")];
    const byText = (t: string) => items.find((i) => i.querySelector("parameter > value")?.textContent === t)!;
    const clear = byText("清醒");
    // 4.4 秒 × 29.97 = 131.868 → 132 格；5 秒 → 149.85 → 150 格
    expect(clear.querySelector(":scope > start")?.textContent).toBe("132");
    expect(clear.querySelector(":scope > end")?.textContent).toBe("150");
    expect(clear.querySelector(":scope > out")?.textContent).toBe("18");
    const p = (el: Element, id: string) => [...el.querySelectorAll("parameter")].find((x) => x.querySelector("parameterid")?.textContent === id)!;
    expect(p(clear, "fontsize").querySelector("value")?.textContent).toBe("140");
    expect(p(clear, "fontcolor").querySelector("red")?.textContent).toBe("247");
    expect(p(clear, "fontcolor").querySelector("blue")?.textContent).toBe("11");
    const d3 = byText("可是天氣很熱啊");
    expect(p(d3, "fontcolor").querySelector("red")?.textContent).toBe("127");
    // 小字中心 y 1400 → (1400 - 960) / 1920
    expect(p(d3, "origin").querySelector("vert")?.textContent).toBe("0.2292");
    expect(p(d3, "origin").querySelector("horiz")?.textContent).toBe("0.0000");
    const huh = byText("蛤?!");
    expect(p(huh, "rotation").querySelector("value")?.textContent).toBe("-5");
    expect(p(byText("我每天早上都要喝"), "fontname").querySelector("value")?.textContent).toBe("Source Han Sans TC");
  });

  it("drop frame 時寫 DF，時間碼用分號", () => {
    const x = exportFcpXml(SAMPLE_CARDS, { frameRate: { fps: 29.97, dropFrame: true } });
    const d = new DOMParser().parseFromString(x, "application/xml");
    expect(d.querySelector("timecode > displayformat")?.textContent).toBe("DF");
    expect(d.querySelector("timecode > string")?.textContent).toBe("00:00:00;00");
  });

  it("特殊字元有跳脫", () => {
    const x = exportFcpXml([{ id: "a", kind: "big", start: 0, end: 1, text: "<A&B>" }], { frameRate: { fps: 25 } });
    const d = new DOMParser().parseFromString(x, "application/xml");
    expect(d.getElementsByTagName("parsererror").length).toBe(0);
    expect(d.querySelector("generatoritem > name")?.textContent).toBe("<A&B>");
  });
});

describe("面板 JSON", () => {
  const doc = exportPanelJson(SAMPLE_CARDS, { frameRate: { fps: 30 } });

  it("符合格式", () => {
    expect(validatePanelDoc(doc)).toEqual([]);
    expect(validatePanelDoc(JSON.parse(JSON.stringify(doc)))).toEqual([]);
    expect(doc.format).toBe("subtitle-cards");
    expect(doc.usesRoleColors).toBe(true);
    expect(doc.frameRate).toEqual({ fps: 30, timebase: 30, ntsc: false, dropFrame: false, num: 30, den: 1 });
  });

  it("每張卡有影格、時間碼、軌道、樣式", () => {
    const d1 = doc.cards.find((c) => c.id === "d1")!;
    expect(d1).toMatchObject({ startFrame: 60, endFrame: 105, startTimecode: "00:00:02:00", endTimecode: "00:00:03:15", style: "dialog-host", color: "#FFFFFF", fontSize: 54 });
    expect(doc.tracks[d1.track].layer).toBe("dialog-host");
    const t1 = doc.cards.find((c) => c.id === "t1")!;
    expect(t1.color).toBe("#15FDAF");
    expect(doc.styles["big-title"].color).toBe("#F7F30B");
    expect(doc.styles["dialog-second"].box).toEqual({ color: "#000000", opacity: 0.5, rounded: true });
    expect(doc.styles.variety.stroke).toEqual({ color: "#000000", width: 10 });
    expect(doc.styles.variety.template).toBe("subtitle-variety");
    expect(doc.styles["dialog-host"].template).toBe("subtitle-dialog");
  });

  it("檢查結果一起帶上", () => {
    expect(Array.isArray(doc.checks)).toBe(true);
    expect(doc.checks.every((v) => v.rule !== "big-with-variety")).toBe(true);
  });

  it("格式不對時會列出問題", () => {
    expect(validatePanelDoc(null)).toEqual(["不是 JSON 物件"]);
    const bad = JSON.parse(JSON.stringify(doc));
    bad.cards[0].endFrame = bad.cards[0].startFrame;
    bad.cards[1].style = "沒有這個";
    expect(validatePanelDoc(bad).length).toBe(2);
  });

  it("說明文件裡的 JSON 範例和程式輸出一致", () => {
    const example = JSON.parse(readFileSync(join(__dirname, "../../docs/premiere-panel-example.json"), "utf8"));
    expect(validatePanelDoc(example)).toEqual([]);
    expect(example).toEqual(JSON.parse(JSON.stringify(exportPanelJson(SAMPLE_CARDS, { frameRate: { fps: 29.97 } }))));
  });
});

describe("兩人同時說話的位置", () => {
  it("先說的放上行 1290", () => {
    const pos = dialogPositions([
      { id: "a", kind: "dialog", start: 0, end: 2, text: "我先說" },
      { id: "b", kind: "dialog", start: 1, end: 3, text: "我也說" },
    ]);
    expect(pos.get("a")).toEqual({ x: 540, y: 1290 });
    expect(pos.has("b")).toBe(false);
  });
});

describe("打包", () => {
  it("zip 裡有 SRT、XML、JSON 和說明", () => {
    const files = buildPremiereFiles(SAMPLE_CARDS, { frameRate: RATE });
    expect(files.map((f) => f.name)).toEqual([
      "01-dialog-host.srt",
      "02-dialog-second.srt",
      "03-big.srt",
      "04-label.srt",
      "05-variety.srt",
      "cards.xml",
      "cards.json",
      "README.txt",
    ]);
    const unpacked = readZip(buildPremiereZip(SAMPLE_CARDS, { frameRate: RATE }));
    expect(unpacked.map((f) => f.name)).toEqual(files.map((f) => f.name));
    expect(JSON.parse(new TextDecoder().decode(unpacked[6].data)).format).toBe("subtitle-cards");
  });
});
