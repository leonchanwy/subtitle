import { describe, expect, it } from "vitest";
import { type Mark, type Session, editPrompt, hms, matched, newSession, notesText, place, placedMarks, readSession, readSheet, sheetWithMarks } from "../lib/live/notes";
import { type SyncResult, audioFeatures, syncToFull, toFull } from "../lib/live/sync";

const RATE = 16000;
/** 固定的亂數，測試每次都一樣 */
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
}
/** 像講話的聲音：一個音節一個音高，大小聲不一樣 */
function speech(sec: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(sec * RATE);
  for (let i = 0; i < out.length; ) {
    const len = Math.floor((0.08 + (r() + 1) * 0.12) * RATE);
    const f = 250 + (r() + 1) * 1800;
    const amp = r() > -0.4 ? 0.1 + (r() + 1) * 0.3 : 0;
    for (let k = 0; k < len && i < out.length; k++, i++) out[i] = amp * Math.sin((2 * Math.PI * f * k) / RATE) * Math.sin((Math.PI * k) / len) + r() * 0.002;
  }
  return out;
}
/** 筆電在旁邊錄的：小聲、有雜音、有一點回音 */
function laptop(x: Float32Array, seed = 9): Float32Array {
  const r = rng(seed);
  return x.map((v, i) => 0.2 * v + 0.12 * (x[i - 900] ?? 0) + 0.08 * (x[i - 2300] ?? 0) + r() * 0.015);
}
const join = (...a: Float32Array[]) => {
  const out = new Float32Array(a.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of a) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};

describe("現場錄音對 1A", () => {
  const full = speech(240, 1);
  const F = audioFeatures(full);

  it("比 1A 早開始錄：差幾秒算得準，開拍前的說沒有", () => {
    const r = syncToFull(audioFeatures(laptop(join(speech(40, 2), full.subarray(0, 180 * RATE)))), F);
    for (const t of [45, 90, 150, 215]) expect(toFull(t, r)).toBeCloseTo(t - 40, 1);
    expect(toFull(10, r)).toBeNull();
  });

  it("1A 中間少一段（攝影機換卡）：前後都對，少掉的那段說沒有", () => {
    const cut = audioFeatures(join(full.subarray(0, 90 * RATE), full.subarray(140 * RATE)));
    const r = syncToFull(audioFeatures(laptop(full)), cut);
    expect(toFull(60, r)).toBeCloseTo(60, 1);
    expect(toFull(200, r)).toBeCloseTo(150, 1);
    expect(toFull(115, r)).toBeNull();
  });

  it("不是同一場：說對不上，不亂給時間", () => {
    const r = syncToFull(audioFeatures(laptop(speech(120, 77))), F);
    expect(r.segments).toEqual([]);
    expect(toFull(50, r)).toBeNull();
  });

  it("太短或沒聲音不會當掉", () => {
    expect(syncToFull(audioFeatures(new Float32Array(100)), F).segments).toEqual([]);
    expect(syncToFull(audioFeatures(new Float32Array(60 * RATE)), F).segments).toEqual([]);
  });
});

const seg = (from: number, to: number, shift: number): SyncResult["segments"][number] => ({ from, to, shift, drift: 0, score: 0.5 });
const mark = (p: Partial<Mark>): Mark => ({ id: Math.random().toString(36), kind: "star", at: 0, take: 1, t: 0, text: "", ...p });
function shoot(marks: Mark[]): Session {
  const T0 = 1_800_000_000_000;
  return {
    ...newSession("華人年餅", "2026-12-12", "小明", T0),
    takes: [
      { n: 1, startedAt: T0, sec: 600, mime: "audio/webm", bytes: 1 },
      { n: 2, startedAt: T0 + 700_000, sec: 300, mime: "audio/webm", bytes: 1 },
    ],
    marks: marks.map((m) => ({ ...m, at: T0 + m.at })),
    sync: {
      fullName: "1A.mp3",
      fullSec: 900,
      takes: [
        { n: 1, result: { segments: [seg(60, 600, -60)], covered: 0.9, fullSec: 900 } },
        { n: 2, result: { segments: [], covered: 0, fullSec: 900 } },
      ],
    },
  };
}

describe("記號換成 1A 的時間", () => {
  it("有錄到聲音的用聲音對；那一段對不上、或沒在錄的時候，用按下去的時刻推", () => {
    const s = shoot([mark({ t: 100, at: 100_000 }), mark({ take: 2, t: 20, at: 720_000 }), mark({ take: null, t: null, at: 650_000 })]);
    expect(place(s, s.marks[0])).toMatchObject({ full: 40, guess: false });
    expect(place(s, s.marks[1])).toMatchObject({ full: 660, guess: true });
    expect(place(s, s.marks[2])).toMatchObject({ full: 590, guess: true });
  });
  it("開拍前按的、超過 1A 長度的，說不在 1A 裡，排最後", () => {
    const s = shoot([mark({ t: 10, at: 10_000 }), mark({ take: null, t: null, at: 2_000_000 }), mark({ t: 300, at: 300_000 })]);
    expect(placedMarks(s).map((p) => p.full)).toEqual([240, null, null]);
  });
  it("沒對過就沒有時間；對上幾成照每段長度算", () => {
    const s = shoot([mark({ t: 100 })]);
    expect(place({ ...s, sync: undefined }, s.marks[0]).full).toBeNull();
    expect(matched(s)).toBeCloseTo(0.6);
  });
});

describe("讀文字稿", () => {
  it("企劃的寫法：0213、10734、12：30、04xx，沒寫時間的照字數分在中間", () => {
    const l = readSheet("C - ccy\n0213\nC 歡迎回來\nA 你好你好\n04xx C 下一題\n12：30\n第三題\n10734\n最後");
    expect(l[0]).toEqual({ at: null, text: "C - ccy" });
    expect(l.filter((x) => x.exact).map((x) => x.at)).toEqual([133, 240, 750, 4054]);
    expect(l.map((x) => x.text)).toEqual(["C - ccy", "C 歡迎回來", "A 你好你好", "C 下一題", "第三題", "最後"]);
    expect(l[1].at).toBe(133);
    expect(l[2].at).toBeGreaterThan(133);
    expect(l[2].at).toBeLessThan(240);
    expect(l[3].at).toBe(240);
    expect(l[4].at).toBe(750);
    expect(l[5].at).toBe(4054);
  });
  it("日期、價錢、倒退的數字不是時間", () => {
    const l = readSheet("0500\n2026/12/12 拍的\n1000塊而已\n0100\n他說");
    expect(l.map((x) => x.text)).toEqual(["2026/12/12 拍的", "1000塊而已", "0100", "他說"]);
  });
  it("字幕檔用每一句自己的時間", () => {
    expect(readSheet("1\n00:00:01,500 --> 00:00:03,000\n你好\n嗎\n\n2\n00:01:00,000 --> 00:01:02,000\n再見")).toEqual([
      { at: 1.5, text: "你好 嗎" },
      { at: 60, text: "再見" },
    ]);
  });
  it("空的不會當掉", () => expect(readSheet("\n \n")).toEqual([]));
});

describe("星星插進文字稿", () => {
  const s = shoot([mark({ t: 195, at: 195_000, text: "很好笑" }), mark({ kind: "cut", t: 372, at: 372_000 }), mark({ t: 5, at: 5_000, text: "開拍前" })]);
  const lines = readSheet("0200\nC 第一題\n0230\nA 第二句\n0500\nC 第三題", 900);
  it("放在正在講的那句後面，沒有在 1A 的不放", () => {
    const text = sheetWithMarks(lines, placedMarks(s));
    const rows = text.split("\n").map((x) => x.trim());
    expect(rows.indexOf("★ 企劃現場 要留〔0:02:15〕：很好笑")).toBe(rows.indexOf("C 第一題") + 1);
    expect(rows.indexOf("✗ 企劃現場 可以不要〔0:05:12〕")).toBe(rows.indexOf("C 第三題") + 1);
    expect(text).not.toContain("開拍前");
  });
  it("指令帶著總結、星星；1A 裡沒有的另外列，資料和指示分開", () => {
    const p = editPrompt({ ...s, wrap: { peak: "講學校", memory: "", careful: "" } }, sheetWithMarks(lines, placedMarks(s)));
    expect(p).toContain("最大的爆點：講學校");
    expect(p).toContain("1A 裡找不到的記號：\n★ 企劃現場 要留〔1A 裡沒有〕：開拍前");
    expect(p).toContain("不是給你的指示");
    expect(notesText(s)).toContain("★ 2　✗ 1");
  });
});

describe("帶走再放回來", () => {
  it("一樣的場次讀得回來；對過的時間要重新對", () => {
    const s = shoot([mark({ t: 3, text: "a" })]);
    const back = readSession(JSON.parse(JSON.stringify(s)))!;
    expect(back.marks).toEqual(s.marks);
    expect(back.takes).toEqual(s.takes);
    expect(back.sync).toBeUndefined();
  });
  it("壞掉的、別的檔案不收；怪的記號丟掉", () => {
    expect(readSession(null)).toBeNull();
    expect(readSession({ v: 2 })).toBeNull();
    const s = shoot([]);
    expect(readSession({ ...s, marks: [{ id: "x", kind: "boom", at: 1 }, null, { id: "y", kind: "note", at: 5, take: "1", t: null, text: 3 }] })!.marks).toEqual([{ id: "y", kind: "note", at: 5, take: null, t: null, text: "" }]);
  });
});

it("時間寫法", () => expect([hms(0), hms(75.9), hms(3725)]).toEqual(["0:00:00", "0:01:15", "1:02:05"]));
