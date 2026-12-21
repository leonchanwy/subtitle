import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CUT_TABLE_VERSION,
  CutFinder,
  CutScanner,
  type CutTable,
  GRID_H,
  GRID_W,
  type Frame,
  type ScanState,
  type WorkerIn,
  type WorkerOut,
  chooseWorkers,
  covers,
  estimateEta,
  etaText,
  fileKey,
  findCuts,
  gridFromLuma,
  gridFromRgba,
  isComplete,
  makeFrame,
  mergeCuts,
  mergeRanges,
  missingRanges,
  onlyBrightnessChanged,
  prefixUntil,
  readyFor,
  snapWithTable,
  splitRanges,
} from "../lib/cutscan";
import { MAX_TABLES, hydrateCuts, loadCuts, resetCutsForTests, saveCuts } from "../lib/cutCache";
import { kvGet, memoryBackend, setBackend } from "../lib/store";

// ───────── 做假的畫面 ─────────

/** 可重現的亂數 */
function rng(seed: number) {
  let x = seed * 9301 + 49297;
  return () => {
    x = (x * 9301 + 49297) % 233280;
    return x / 233280;
  };
}
const N = GRID_W * GRID_H;
/** 一個「鏡頭」：固定的圖案 */
function scene(seed: number): Float32Array {
  const r = rng(seed);
  const g = new Float32Array(N);
  for (let i = 0; i < N; i++) g[i] = 0.15 + 0.7 * r();
  return g;
}
/** 圖案加一點雜訊（每格不同），模擬真實影片的小變化 */
function jitter(g: Float32Array, seed: number, amount = 0.01): Float32Array {
  const r = rng(seed);
  return g.map((v) => Math.min(1, Math.max(0, v + (r() - 0.5) * amount)));
}
/** 平滑的風景（真實畫面相鄰的格子亮度接近），往右平移 dx 格（可以是小數，模擬鏡頭橫移） */
function landscape(dx: number): Float32Array {
  const out = new Float32Array(N);
  for (let y = 0; y < GRID_H; y++)
    for (let x = 0; x < GRID_W; x++) {
      const u = (x - dx) / GRID_W;
      out[y * GRID_W + x] = 0.5 + 0.2 * Math.sin(u * 6.3 + y * 0.2) + 0.15 * Math.sin(u * 17 + 1) * Math.cos(y * 0.4);
    }
  return out;
}
const mix = (a: Float32Array, b: Float32Array, f: number) => a.map((v, i) => v * (1 - f) + b[i] * f);
const fill = (v: number) => new Float32Array(N).fill(v);

const FPS = 25;
/** 依時間決定每一格長什麼樣子，做出 seconds 秒的畫面 */
function video(seconds: number, at: (t: number, i: number) => Float32Array): Frame[] {
  const out: Frame[] = [];
  for (let i = 0; i < Math.round(seconds * FPS); i++) {
    const t = i / FPS;
    out.push(makeFrame(t, jitter(at(t, i), i)));
  }
  return out;
}
const near = (cuts: number[], want: number[], tol = 0.05) => {
  expect(cuts.length).toBe(want.length);
  want.forEach((w, k) => expect(Math.abs(cuts[k] - w)).toBeLessThanOrEqual(tol));
};

describe("一格畫面的指紋", () => {
  it("亮度平面縮成格子：左半白、右半黑", () => {
    const w = 64;
    const h = 36;
    const stride = 70; // 每行後面有多餘的位元組
    const buf = new Uint8Array(stride * h + 10);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) buf[10 + y * stride + x] = x < w / 2 ? 235 : 16;
    const g = gridFromLuma(buf, { offset: 10, stride }, w, h);
    expect(g.length).toBe(GRID_W * GRID_H);
    expect(g[0]).toBeCloseTo(1, 3);
    expect(g[GRID_W - 1]).toBeCloseTo(0, 3);
  });
  it("10 位元的影片（每個取樣 2 bytes）也算得對", () => {
    const w = 64;
    const h = 36;
    const buf = new Uint8Array(w * h * 2);
    const v = new DataView(buf.buffer);
    for (let i = 0; i < w * h; i++) v.setUint16(i * 2, 64 + 438, true); // 大約一半亮
    const g = gridFromLuma(buf, { offset: 0, stride: w * 2 }, w, h, 10);
    expect(g[5]).toBeCloseTo(0.5, 2);
  });
  it("RGBA 和 BGRA 的紅色亮度一樣", () => {
    const w = 32;
    const h = 18;
    const rgba = new Uint8Array(w * h * 4);
    const bgra = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba.set([255, 0, 0, 255], i * 4);
      bgra.set([0, 0, 255, 255], i * 4);
    }
    const a = gridFromRgba(rgba, { offset: 0, stride: w * 4 }, w, h, "rgba");
    const b = gridFromRgba(bgra, { offset: 0, stride: w * 4 }, w, h, "bgra");
    expect(a[0]).toBeCloseTo(0.299, 2);
    expect(b[0]).toBeCloseTo(a[0], 5);
  });
  it("整體變亮變暗（曝光、淡入淡出）認得出來，換了畫面不算", () => {
    const a = makeFrame(0, scene(1));
    expect(onlyBrightnessChanged(a, makeFrame(0.04, scene(1).map((v) => v * 0.8)))).toBe(true);
    expect(onlyBrightnessChanged(a, makeFrame(0.04, scene(2)))).toBe(false);
  });
});

describe("找切鏡頭", () => {
  it("硬切，包括只有 0.2 秒和 0.32 秒的快速鏡頭", () => {
    const shots = [0, 3, 3.2, 3.52, 6];
    const frames = video(8, (t) => scene(shots.filter((s) => t >= s).length));
    near(findCuts(frames, 0, Infinity), [3, 3.2, 3.52, 6]);
  });
  it("鏡頭一直橫移（沒有切）不算切鏡頭", () => {
    // 一秒移動畫面寬度的四分之一，算很快的橫移
    const frames = video(6, (t) => landscape(t * 8));
    expect(findCuts(frames, 0, Infinity)).toEqual([]);
  });
  it("同一個鏡頭裡拍到閃光：不算切鏡頭", () => {
    const frames = video(5, (t) => (t >= 2 && t < 2.12 ? fill(0.97) : scene(3)));
    expect(findCuts(frames, 0, Infinity)).toEqual([]);
  });
  it("閃白轉場：算一個切點，放在新鏡頭出現的那一格", () => {
    const frames = video(5, (t) => (t < 2.4 ? scene(3) : t < 2.52 ? fill(0.97) : scene(4)));
    near(findCuts(frames, 0, Infinity), [2.52]);
  });
  it("淡出到黑、再淡入：黑畫面開始和結束各一個切點", () => {
    const a = scene(5);
    const b = scene(6);
    const frames = video(8, (t) => (t < 3 ? a : t < 4 ? a.map((v) => v * (4 - t)) : t < 4.6 ? fill(0) : t < 5.6 ? b.map((v) => v * (t - 4.6)) : b));
    const cuts = findCuts(frames, 0, Infinity);
    expect(cuts.length).toBe(2);
    expect(cuts[0]).toBeGreaterThan(3.8);
    expect(cuts[0]).toBeLessThanOrEqual(4.05);
    expect(cuts[1]).toBeGreaterThanOrEqual(4.55);
    expect(cuts[1]).toBeLessThan(4.8);
  });
  it("溶接（交叉淡化 1 秒）：一個切點在中間附近", () => {
    const a = scene(8);
    const b = scene(9);
    const frames = video(8, (t) => (t < 3.5 ? a : t < 4.5 ? mix(a, b, t - 3.5) : b));
    near(findCuts(frames, 0, Infinity), [4], 0.25);
  });
  it("只回傳範圍內的切點，範圍外的畫面只當參考", () => {
    const frames = video(8, (t) => scene(t < 2 ? 1 : t < 5 ? 2 : 3));
    near(findCuts(frames, 0, 3), [2]);
    near(findCuts(frames, 3, 8), [5]);
  });
  it("邊收邊找（CutFinder）和一次全部找的結果一樣", () => {
    const shots = [0, 2, 2.3, 7, 11.4, 15, 19.96];
    const frames = video(22, (t) => scene(shots.filter((s) => t >= s).length + 10));
    const all = findCuts(frames, 0, Infinity);
    const f = new CutFinder(0);
    const got: number[] = [];
    for (const fr of frames) got.push(...f.push(fr));
    got.push(...f.flush());
    expect(got).toEqual(all);
    near(all, shots.slice(1));
  });
  it("分段給不同 worker 找，合起來和整段一樣", () => {
    const shots = [0, 4, 9.98, 10.02, 15];
    const frames = video(20, (t) => scene(shots.filter((s) => t >= s).length + 20));
    const seg = (a: number, b: number) => {
      const f = new CutFinder(a);
      const out: number[] = [];
      for (const fr of frames.filter((x) => x.t >= a - 1.6 && x.t < b + 1.6)) out.push(...f.push(fr).filter((c) => c < b));
      out.push(...f.flush(b).filter((c) => c < b));
      return out;
    };
    expect(mergeCuts(seg(0, 10), seg(10, 20))).toEqual(mergeCuts(findCuts(frames, 0, Infinity)));
  });
});

describe("範圍和進度", () => {
  it("合併、找缺口、分段", () => {
    expect(
      mergeRanges([
        [5, 8],
        [0, 2],
        [2, 3],
        [7, 9],
      ]),
    ).toEqual([
      [0, 3],
      [5, 9],
    ]);
    expect(
      missingRanges(
        [
          [0, 3],
          [5, 9],
        ],
        12,
      ),
    ).toEqual([
      [3, 5],
      [9, 12],
    ]);
    expect(missingRanges([], 10)).toEqual([[0, 10]]);
    const parts = splitRanges([[0, 1680]], 3);
    expect(parts.length).toBe(3);
    expect(parts[0][0]).toBe(0);
    expect(parts[2][1]).toBe(1680);
    // 很短的影片不切
    expect(splitRanges([[0, 40]], 4)).toEqual([[0, 40]]);
  });
  it("涵蓋範圍、從頭連續分析到哪", () => {
    const s: [number, number][] = [
      [0, 10],
      [20, 30],
    ];
    expect(covers(s, 2, 8)).toBe(true);
    expect(covers(s, 8, 12)).toBe(false);
    expect(prefixUntil(s)).toBe(10);
    expect(prefixUntil([[5, 9]])).toBe(0);
  });
  it("worker 數量：核心少或用電池時只用 1 個，最多 4 個", () => {
    expect(chooseWorkers(2)).toBe(1);
    expect(chooseWorkers(4)).toBe(3);
    expect(chooseWorkers(16)).toBe(4);
    expect(chooseWorkers(16, true)).toBe(1);
    expect(chooseWorkers(undefined)).toBe(1);
  });
  it("剩下時間的估算和說法", () => {
    expect(estimateEta(10, 100, 1)).toBeNull();
    expect(estimateEta(50, 100, 30)).toBeCloseTo(30);
    expect(etaText(null)).toBe("正在估算剩下的時間");
    expect(etaText(20)).toBe("不到 1 分鐘");
    expect(etaText(130)).toBe("約還要 3 分鐘");
  });
  it("合併切點時，0.1 秒內的算同一個", () => {
    expect(mergeCuts([1, 5], [1.04, 3])).toEqual([1, 3, 5]);
  });
});

describe("查表對齊", () => {
  const cues = [
    { start: 1.0, end: 2.9, text: "第一句" },
    { start: 2.9, end: 5.0, text: "第二句" },
    { start: 20.2, end: 22.0, text: "第三句" },
  ];
  it("整支分析好：斷點貼到附近的切鏡頭", () => {
    const r = snapWithTable(cues, { cuts: [3.1, 20], scanned: [[0, 30]] }, { maxMove: 0.5, minDuration: 0.3 });
    expect(r.cues[0].end).toBe(3.1);
    expect(r.cues[1].start).toBe(3.1);
    expect(r.cues[2].start).toBe(20);
    expect(r.changed).toBe(3);
    expect(r.outside).toBe(0);
  });
  it("只分析了一部分：範圍外的斷點不動，範圍內的照樣對齊", () => {
    const r = snapWithTable(cues, { cuts: [3.1, 20], scanned: [[0, 10]] }, { maxMove: 0.5, minDuration: 0.3 });
    expect(r.cues[0].end).toBe(3.1);
    expect(r.cues[2].start).toBe(20.2); // 20 秒附近還沒分析，可能有更近的切點
    expect(r.outside).toBeGreaterThan(0);
  });
  it("斷點就在分析範圍的邊上：前後 maxMove 秒沒有都分析過就不動", () => {
    const r = snapWithTable([{ start: 9.8, end: 12, text: "邊上" }], { cuts: [9.6], scanned: [[0, 10]] }, { maxMove: 0.5, minDuration: 0.3 });
    expect(r.cues[0].start).toBe(9.8);
  });
  it("自動對齊要等到字幕涵蓋的範圍都分析過", () => {
    expect(readyFor({ scanned: [[0, 10]], duration: 30 }, cues, 0.5)).toBe(false);
    expect(readyFor({ scanned: [[0, 23]], duration: 30 }, cues, 0.5)).toBe(true);
    expect(readyFor(null, cues, 0.5)).toBe(false);
  });
});

describe("切點表存在瀏覽器", () => {
  beforeEach(() => {
    localStorage.clear();
    resetCutsForTests();
    setBackend(memoryBackend());
  });
  const table = (k: string): CutTable => ({ fileKey: k, duration: 60, cuts: [1.23456, 7], scanned: [[0, 60]], scannedUntil: 60, version: CUT_TABLE_VERSION });
  it("存了讀得回來；同一支影片重開不用重算", () => {
    saveCuts(table("a.mp4|1|2"));
    const t = loadCuts("a.mp4|1|2");
    expect(t?.cuts).toEqual([1.235, 7]);
    expect(t && isComplete(t)).toBe(true);
    expect(loadCuts("b.mp4|1|2")).toBeNull();
  });
  it(`最多留 ${MAX_TABLES} 支，刪最久沒用的`, () => {
    for (let i = 0; i < MAX_TABLES + 2; i++) saveCuts({ ...table(`v${i}`) });
    expect(loadCuts("v0")).toBeNull();
    expect(loadCuts("v1")).toBeNull();
    expect(loadCuts(`v${MAX_TABLES + 1}`)).not.toBeNull();
  });
  it("舊版演算法算的表不用", () => {
    saveCuts({ ...table("old"), version: CUT_TABLE_VERSION - 1 });
    expect(loadCuts("old")).toBeNull();
  });
  it("和紀錄共用同一套儲存：寫進資料庫，重開時讀回來；舊版 localStorage 的會搬過去", async () => {
    localStorage.setItem("atsub.cutTables", JSON.stringify([{ ...table("legacy"), savedAt: 1 }]));
    await hydrateCuts();
    expect(loadCuts("legacy")).not.toBeNull();
    expect(localStorage.getItem("atsub.cutTables")).toBeNull();
    saveCuts(table("new"));
    await new Promise((r) => setTimeout(r, 0));
    resetCutsForTests();
    await hydrateCuts();
    expect(loadCuts("new")).not.toBeNull();
    expect(((await kvGet<unknown[]>("cuts")) ?? []).length).toBe(2);
  });
  it("存檔壞掉時當作沒有", () => {
    localStorage.setItem("atsub.cutTables", "{壞掉");
    expect(loadCuts("a")).toBeNull();
    saveCuts(table("a"));
    expect(loadCuts("a")).not.toBeNull();
  });
});

// ───────── 控制器：用假的 worker ─────────

class FakeWorker {
  onmessage: ((e: MessageEvent<WorkerOut>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  got: WorkerIn[] = [];
  terminated = false;
  private readonly script: (w: FakeWorker, m: WorkerIn) => void;
  constructor(script: (w: FakeWorker, m: WorkerIn) => void) {
    this.script = script;
  }
  postMessage(m: WorkerIn) {
    this.got.push(m);
    queueMicrotask(() => this.script(this, m));
  }
  send(m: WorkerOut) {
    this.onmessage?.({ data: m } as MessageEvent<WorkerOut>);
  }
  terminate() {
    this.terminated = true;
  }
}

function file(name: string, type: string) {
  return new File([new Uint8Array(10)], name, { type, lastModified: 1000 });
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("CutScanner（管理背景分析）", () => {
  let saved: CutTable[];
  let states: ScanState[];
  beforeEach(() => {
    saved = [];
    states = [];
  });
  afterEach(() => localStorage.clear());

  /** 假 worker：probe 回傳長度；scan 每段回報一半進度、再回報完成，切點放在每段的中間 */
  const script = (duration: number) => (w: FakeWorker, m: WorkerIn) => {
    if (m.type === "probe") w.send({ type: "meta", duration, codec: "avc1" });
    if (m.type === "scan")
      for (const s of m.segs) {
        w.send({ type: "progress", seg: s.seg, doneUntil: (s.start + s.end) / 2, cuts: [] });
        w.send({ type: "segdone", seg: s.seg, cuts: [Math.round((s.start + s.end) / 2)] });
      }
  };

  it("音檔直接略過", async () => {
    const sc = new CutScanner(file("a.mp3", "audio/mpeg"), { onState: (s) => states.push(s), cache: { load: () => null, save: () => {} } });
    await sc.start();
    expect(states.at(-1)?.status).toBe("skipped");
  });

  it("分給 3 個 worker 掃完，存進快取", async () => {
    const workers: FakeWorker[] = [];
    const sc = new CutScanner(file("v.mp4", "video/mp4"), {
      workers: 3,
      onState: (s) => states.push(s),
      cache: { load: () => null, save: (t) => saved.push(t) },
      makeWorker: () => {
        const w = new FakeWorker(script(600));
        workers.push(w);
        return w as unknown as Worker;
      },
    });
    await sc.start();
    await flush();
    await flush();
    const last = states.at(-1)!;
    expect(last.status).toBe("done");
    expect(last.table?.cuts).toEqual([100, 300, 500]);
    expect(last.table?.scanned).toEqual([[0, 600]]);
    expect(last.table?.scannedUntil).toBe(600);
    expect(workers.length).toBe(3);
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(saved.at(-1)?.fileKey).toBe(fileKey({ name: "v.mp4", size: 10, lastModified: 1000 }));
    // 中途有「掃描中」和進度
    expect(states.some((s) => s.status === "scanning" && s.progress > 0 && s.progress < 1)).toBe(true);
  });

  it("快取裡有完整的表：不用重算", async () => {
    const t: CutTable = { fileKey: fileKey({ name: "v.mp4", size: 10, lastModified: 1000 }), duration: 60, cuts: [5], scanned: [[0, 60]], scannedUntil: 60, version: CUT_TABLE_VERSION };
    let made = 0;
    const sc = new CutScanner(file("v.mp4", "video/mp4"), {
      onState: (s) => states.push(s),
      cache: { load: () => t, save: () => {} },
      makeWorker: () => (made++, new FakeWorker(script(60)) as unknown as Worker),
    });
    await sc.start();
    expect(made).toBe(0);
    expect(states.at(-1)?.status).toBe("done");
    expect(states.at(-1)?.table?.cuts).toEqual([5]);
  });

  it("上次只掃了一半：只掃剩下的部分", async () => {
    const t: CutTable = { fileKey: "x", duration: 200, cuts: [50], scanned: [[0, 120]], scannedUntil: 120, version: CUT_TABLE_VERSION };
    const workers: FakeWorker[] = [];
    const sc = new CutScanner(file("v.mp4", "video/mp4"), {
      workers: 1,
      onState: (s) => states.push(s),
      cache: { load: () => t, save: () => {} },
      makeWorker: () => {
        const w = new FakeWorker(script(200));
        workers.push(w);
        return w as unknown as Worker;
      },
    });
    await sc.start();
    await flush();
    await flush();
    const scan = workers[0].got.find((m) => m.type === "scan");
    expect(scan && scan.type === "scan" && scan.segs.map((s) => [s.start, s.end])).toEqual([[120, 200]]);
    expect(states.at(-1)?.table?.cuts).toEqual([50, 160]);
    expect(states.at(-1)?.status).toBe("done");
  });

  it("影片裡沒有畫面：失敗並說明原因", async () => {
    const sc = new CutScanner(file("v.mp4", "video/mp4"), {
      onState: (s) => states.push(s),
      cache: { load: () => null, save: () => {} },
      makeWorker: () => new FakeWorker((w) => w.send({ type: "error", code: "no-video", message: "" })) as unknown as Worker,
    });
    await sc.start();
    expect(states.at(-1)?.status).toBe("failed");
    expect(states.at(-1)?.note).toContain("沒有畫面");
  });

  it("暫停、繼續、頁面不在前景時降速，都會告訴 worker", async () => {
    const workers: FakeWorker[] = [];
    // 這個 worker 收到 scan 後不回報，模擬還在掃
    const sc = new CutScanner(file("v.mp4", "video/mp4"), {
      workers: 1,
      onState: (s) => states.push(s),
      cache: { load: () => null, save: () => {} },
      makeWorker: () => {
        const w = new FakeWorker((ww, m) => m.type === "probe" && ww.send({ type: "meta", duration: 100, codec: "avc1" }));
        workers.push(w);
        return w as unknown as Worker;
      },
    });
    await sc.start();
    sc.pause();
    expect(states.at(-1)?.status).toBe("paused");
    sc.setHidden(true);
    sc.resume();
    expect(states.at(-1)?.status).toBe("scanning");
    expect(workers[0].got.map((m) => m.type)).toEqual(["probe", "scan", "pause", "throttle", "resume"]);
    sc.cancel();
    expect(workers[0].terminated).toBe(true);
  });
});
