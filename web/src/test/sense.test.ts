// @vitest-environment node
// jsdom 的 Blob 不能讀成串流，這裡用 Node 自己的
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cmvn from "../lib/sense/cmvn.json";
import { cuesToText, pieces, stillHeard, toCues } from "../lib/sense/cut";
import { greedy, joinTokens, senseFeatures } from "../lib/sense/feats";
import { howMany, listen } from "../lib/sense/listen";
import { type Manifest, fetchModel, findModel, hasModel, modelBases, readModel } from "../lib/sense/store";
import { readSheet } from "../lib/live/notes";
import type { SenseIn, SenseOut } from "../workers/sense.worker";

const RATE = 16000;

describe("聲音特徵", () => {
  it("和 kaldi 原版工具算的一樣（差一點點就會聽錯很多字）", () => {
    const x = Float32Array.from({ length: RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * (200 + i * 0.05) * i) / RATE) + 0.1 * Math.sin((2 * Math.PI * 1800 * i) / RATE) * (Math.floor(i / 3000) % 2 ? 1 : 0.2));
    const f = senseFeatures(x, cmvn)!;
    expect(f.frames).toBe(17);
    for (const [t, d, want] of REF) expect(f.data[t * 560 + d]).toBeCloseTo(want, 2);
  });
  it("太短的不聽", () => expect(senseFeatures(new Float32Array(300), cmvn)).toBeNull());
});

const REF: [number, number, number][] = [
  [0, 0, 1.045], [0, 37, -0.2139], [0, 79, -0.2401], [0, 200, 1.1818], [0, 333, -0.1487], [0, 559, -0.4415],
  [7, 0, 0.8101], [7, 37, 0.034], [7, 79, -0.4204], [7, 200, 1.1806], [7, 333, 0.069], [7, 559, 0.151],
  [16, 0, 0.5573], [16, 37, 1.5667], [16, 79, 0.5434], [16, 200, 1.7757], [16, 333, -0.1346], [16, 559, 0.2808],
];

describe("字和時間", () => {
  const vocab = ["<blk>", "▁hello", "▁world", "你", "好", "。", "<|zh|>"];
  const logits = (ids: number[]) => {
    const out = new Float32Array(ids.length * vocab.length);
    ids.forEach((k, t) => (out[t * vocab.length + k] = 1));
    return out;
  };
  it("重複的只算一次、空白分開的算兩次，前四格標記不要，時間從第五格算", () => {
    const t = greedy(logits([6, 6, 6, 6, 3, 3, 0, 3, 4, 5, 1, 2]), 12, vocab);
    expect(t.map((x) => x.text).join("")).toBe("你你好。▁hello▁world");
    expect(t[0].at).toBe(0);
    expect(t[1].at).toBeCloseTo(0.18);
    expect(joinTokens(t)).toBe("你你好。 hello world");
  });
});

describe("切段", () => {
  it("在 7 到 15 秒之間最安靜的地方切，接起來剛好一整條；整段沒聲音的不聽", () => {
    const x = new Float32Array(60 * RATE).map((_, i) => (i < 40 * RATE ? 0.1 * Math.sin(i / 5) : 0));
    x.fill(0, 9.5 * RATE, 9.9 * RATE);
    const p = pieces(x);
    expect(p[0].from).toBe(0);
    expect(p[0].to / RATE).toBeGreaterThan(9.4);
    expect(p[0].to / RATE).toBeLessThan(10);
    p.slice(1).forEach((q, i) => expect(q.from).toBe(p[i].to));
    p.forEach((q) => expect((q.to - q.from) / RATE).toBeLessThanOrEqual(15));
    expect(p[p.length - 1].to / RATE).toBeLessThan(56);
    expect(pieces(new Float32Array(30 * RATE))).toEqual([]);
    expect(pieces(new Float32Array(0))).toEqual([]);
  });
});

describe("排成一句一行", () => {
  const T = (s: string, at: number, gap = 0.2) => [...s].map((text, i) => ({ text, at: at + i * gap }));
  it("標點、停一秒以上就換行；時間加上這一段的開頭", () => {
    const c = toCues([...T("你好。再見", 0), ...T("等很久", 5)], 100, 110);
    expect(c.map((x) => x.text)).toEqual(["你好。", "再見", "等很久"]);
    expect(c[0].start).toBe(100);
    expect(c[1].end).toBeLessThan(102);
    expect(c[2]).toMatchObject({ start: 105, end: 110 });
  });
  it("小數點不換行；只有標點的不要；出來的字幕，文字稿那邊讀得懂", () => {
    expect(toCues(T("要2.5元。", 0), 0, 5).map((x) => x.text)).toEqual(["要2.5元。"]);
    expect(toCues(T("。", 0), 0, 5)).toEqual([]);
    expect(readSheet(cuesToText([{ start: 61.5, end: 62, text: "你好" }])).lines).toEqual([{ at: 61.5, text: "你好" }]);
  });
});

describe("還算不算電腦聽的", () => {
  const heard = cuesToText(["你好", "再見", "吃飯", "睡覺"].map((text, i) => ({ start: i, end: i + 1, text })));
  it("改幾個字還算，整份換成自己的就不算", () => {
    expect(stillHeard(heard, heard.replace("再見", "掰掰"))).toBe(true);
    expect(stillHeard(heard, "0000\n小明：大家好\n0040\n小美：去神廟約會")).toBe(false);
    expect(stillHeard(heard, "")).toBe(false);
  });
});

describe("幾個一起聽", () => {
  it("看核心和記憶體決定開幾個", () => {
    expect([howMany(8, 8), howMany(4, 8), howMany(16, 4), howMany(2, 2), howMany(1, 8)]).toEqual([2, 2, 2, 1, 1]);
    expect(howMany(8, 16)).toBe(3);
  });

  const manifest = { version: "x", size: 1, sha256: "", parts: [] } as Manifest;
  /** 假的背景程式：記下開了幾個；fail 決定哪一次要掛 */
  let made = 0;
  let all: { dead: boolean }[] = [];
  function fake(openFails: (n: number) => boolean, hearFails: (n: number, id: number) => boolean, silent: (n: number, id: number) => boolean = () => false) {
    made = 0;
    all = [];
    vi.stubGlobal("caches", { keys: async () => [], open: async () => ({ match: async () => new Response("[]"), put: async () => {}, keys: async () => [] }), delete: async () => true });
    vi.stubGlobal(
      "Worker",
      class {
        n = made++;
        dead = false;
        constructor() {
          all.push(this);
        }
        onmessage: ((e: { data: SenseOut }) => void) | null = null;
        onerror = null;
        postMessage(m: SenseIn) {
          setTimeout(() => {
            if (this.dead) return;
            if (m.type === "open") this.onmessage!({ data: openFails(this.n) ? { type: "error", message: "Can't create a session. ERROR_MESSAGE: std::bad_alloc" } : { type: "ready" } });
            else if (silent(this.n, m.id)) return;
            else if (hearFails(this.n, m.id)) this.onmessage!({ data: { type: "error", id: m.id, message: "掛了" } });
            else this.onmessage!({ data: { type: "heard", id: m.id, cues: [{ start: m.offset, end: m.offset + 1, text: `第${m.id}段` }] } });
          }, 1);
        }
        terminate() {
          this.dead = true;
        }
      },
    );
  }
  afterEach(() => vi.unstubAllGlobals());
  const pcm = new Float32Array(100 * RATE).map((_, i) => 0.1 * Math.sin(i / 7));
  const want = pieces(pcm).map((_, i) => `第${i}段`);
  const run = (hands: number, signal?: AbortSignal) => listen(pcm, manifest, { hands, signal, onProgress: () => {} });

  it("分給三個聽，照時間接回來", async () => {
    fake(() => false, () => false);
    const c = await run(3);
    expect(c.missed).toEqual([]);
    expect(c.cues.map((x) => x.text)).toEqual(want);
    expect(made).toBe(3);
  });
  it("只開得起一個、聽到一半掛一個：剩下的補完，不會少一段", async () => {
    fake((n) => n >= 1 && n < 3, () => false);
    expect((await run(3)).cues.map((x) => x.text)).toEqual(want);
    fake(() => false, (n, id) => n === 0 && id >= 2);
    expect((await run(1)).cues.map((x) => x.text)).toEqual(want);
  });
  it("有一段怎麼聽都出錯：其他的照樣留下，說是哪一段", async () => {
    fake(() => false, (_, id) => id === 3);
    const c = await run(2);
    expect(c.cues.map((x) => x.text)).toEqual(want.filter((_, i) => i !== 3));
    expect(c.missed).toHaveLength(1);
    expect(c.missed[0].from).toBeCloseTo(pieces(pcm)[3].from / RATE);
  });
  it("聽到快完，剩下的都開不起來：留下聽好的", async () => {
    fake((n) => n >= 1, (n, id) => n === 0 && id === want.length - 1);
    const c = await run(1);
    expect(c.cues).toHaveLength(want.length - 1);
    expect(c.missed).toHaveLength(1);
  });
  it("一個都開不起來：說原因，不會一直等", async () => {
    fake(() => true, () => false);
    await expect(run(2)).rejects.toThrow("記憶體不夠。請關掉其他分頁");
  });
  it("按停就停，不等這一段聽完，背景程式都關掉", async () => {
    fake(() => false, () => false);
    const a = new AbortController();
    const p = run(1, a.signal);
    a.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    // 聽到一半、背景程式卡住的時候按停，也要馬上停
    fake(() => false, () => false, () => true);
    const b = new AbortController();
    const q = run(2, b.signal);
    // 等兩個都開好、卡住了再按停（不要算死時間，機器忙的時候會不準）
    const busy = setInterval(() => all.length === 2 && (clearInterval(busy), setTimeout(() => b.abort(), 20)), 2);
    await expect(q).rejects.toMatchObject({ name: "AbortError" });
    expect(all.length).toBe(2);
    expect(all.every((w) => w.dead)).toBe(true);
  });
  it("背景程式無聲無息死掉：等一陣子就換人補，不會永遠卡住", async () => {
    vi.useFakeTimers();
    fake(() => false, () => false, (n, id) => n === 0 && id === 3);
    const p = run(2);
    await vi.advanceTimersByTimeAsync(200_000);
    vi.useRealTimers();
    expect((await p).cues.map((x) => x.text)).toEqual(want);
  });
});

describe("聽寫模型的下載", () => {
  const gz = async (b: Uint8Array) => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  const box = new Map<string, Uint8Array>();
  let full = false;
  let served: Record<string, Uint8Array> = {};
  let asked: string[] = [];
  let m: Manifest;
  beforeEach(async () => {
    box.clear();
    full = false;
    asked = [];
    served = { "p00.bin": await gz(new Uint8Array([1, 2, 3])), "p01.bin": await gz(new Uint8Array([4, 5])), "tokens.json": new TextEncoder().encode('["a","b"]') };
    m = { version: "x", size: 5, sha256: "", parts: Object.entries(served).map(([name, b]) => ({ name, bytes: b.length })) };
    const name = (u: unknown) => String(u).split("/").pop()!;
    vi.stubGlobal("caches", {
      keys: async () => [],
      delete: async () => (box.clear(), true),
      open: async () => ({
        match: async (u: string) => (box.has(name(u)) ? new Response(box.get(name(u)) as BodyInit) : undefined),
        put: async (u: string, r: Response) => {
          if (full) throw new DOMException("Quota exceeded.", "QuotaExceededError");
          box.set(name(u), new Uint8Array(await r.arrayBuffer()));
        },
        keys: async () => [...box.keys()].map((k) => ({ url: `https://x/listen/sensevoice-2024-07-17/${k}` })),
      }),
    });
    vi.stubGlobal("fetch", async (u: string) => (asked.push(name(u)), new Response(served[name(u)] as BodyInit)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("下載一次就存著，拿出來和原本一樣，第二次不用再下載", async () => {
    const seen: number[] = [];
    await fetchModel(m, (f) => seen.push(f));
    expect(seen[seen.length - 1]).toBe(1);
    expect(await hasModel(m)).toBe(true);
    expect(await readModel(m)).toEqual({ model: new Uint8Array([1, 2, 3, 4, 5]), tokens: ["a", "b"] });
    asked = [];
    await fetchModel(m, () => {});
    expect(asked).toEqual([]);
  });
  it("拿到的是網頁不是模型（網站剛好在換版）：不存，修好之後再按就好", async () => {
    const good = served["tokens.json"];
    served["tokens.json"] = new TextEncoder().encode("<!doctype html><title>x</title>");
    await expect(fetchModel(m, () => {})).rejects.toThrow("再按一次會接著下載");
    expect(await hasModel(m)).toBe(false);
    served["tokens.json"] = good;
    asked = [];
    await fetchModel(m, () => {});
    expect(asked).toEqual(["tokens.json"]);
  });
  it("空間不夠說中文、說要多少", async () => {
    full = true;
    await expect(fetchModel(m, () => {})).rejects.toThrow("空間不夠");
  });
  it("存著的壞掉：整份清掉，下次會重新下載", async () => {
    await fetchModel(m, () => {});
    box.set("p01.bin", new Uint8Array([9, 9, 9]));
    await expect(readModel(m)).rejects.toThrow("會重新下載");
    expect(await hasModel(m)).toBe(false);
  });
});

describe("聽寫模型鏡像來源與跨來源快取鍵", () => {
  const version = "sensevoice-2024-07-17";
  const localBase = `/listen/${version}/`;
  const mirrorBase = `https://cdn.example.com/models/${version}/`;
  const gz = async (b: Uint8Array) =>
    new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());

  afterEach(() => vi.unstubAllGlobals());

  it("modelBases 僅接受合法 https:// 網址，並固定保留同源 fallback", () => {
    expect(modelBases(undefined)).toEqual([localBase]);
    expect(modelBases("")).toEqual([localBase]);
    expect(modelBases("https://cdn.example.com/models///")).toEqual([mirrorBase, localBase]);
    for (const bad of [
      "http://cdn.example.com",
      "javascript:alert(1)",
      "https://u:p@cdn.example.com",
      "https://@cdn.example.com/models",
      "https://cdn.example.com?a=1",
      "https://cdn.example.com/models?",
      "https://cdn.example.com/models#",
      "https://cdn.example.com/\nmodels",
      "https://cdn.example.com/models\r\nX-Injected: 1",
      "https://cdn.example.com/\tmodels",
      "https://cdn.example.com\\path",
      "https://cdn.example.com/models\x00",
      "https://cdn.example.com/models\x7f",
      "https://cdn.example.com/models\n",
      "not-a-url",
    ]) {
      expect(modelBases(bad)).toEqual([localBase]);
    }
  });

  it("findModel 優先使用鏡像，失敗或版本不符時退回同源", async () => {
    const valid: Manifest = { version, size: 1, sha256: "", parts: [] };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      return new Response(JSON.stringify(valid));
    });
    expect(await findModel([mirrorBase, localBase])).toEqual(valid);
    expect(calls).toEqual([`${mirrorBase}manifest.json`]);

    calls.length = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (u.startsWith(mirrorBase)) return new Response(JSON.stringify({ ...valid, version: "wrong" }));
      return new Response(JSON.stringify(valid));
    });
    expect(await findModel([mirrorBase, localBase])).toEqual(valid);
    expect(calls).toEqual([`${mirrorBase}manifest.json`, `${localBase}manifest.json`]);

    calls.length = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (u.startsWith(mirrorBase)) throw new TypeError("offline");
      return new Response("nope", { status: 404 });
    });
    expect(await findModel([mirrorBase, localBase])).toBeNull();
    expect(calls).toEqual([`${mirrorBase}manifest.json`, `${localBase}manifest.json`]);
  });

  it("從鏡像下載的分片會以本地路徑存進快取，失敗退回同源並可跨來源續傳", async () => {
    const served: Record<string, Uint8Array> = {
      "p00.bin": await gz(new Uint8Array([1, 2])),
      "p01.bin": await gz(new Uint8Array([3, 4])),
      "tokens.json": new TextEncoder().encode('["hi"]'),
    };
    const m: Manifest = { version, size: 4, sha256: "", parts: Object.entries(served).map(([name, b]) => ({ name, bytes: b.length })) };
    const storeMap = new Map<string, Uint8Array>();
    const putKeys: string[] = [];
    const fetched: string[] = [];

    vi.stubGlobal("caches", {
      keys: async () => [],
      delete: async () => (storeMap.clear(), true),
      open: async () => ({
        match: async (k: string) => (storeMap.has(k) ? new Response(storeMap.get(k) as BodyInit) : undefined),
        put: async (k: string, r: Response) => {
          putKeys.push(k);
          storeMap.set(k, new Uint8Array(await r.arrayBuffer()));
        },
        keys: async () => [...storeMap.keys()].map((k) => ({ url: `https://site.example.com${k}` })),
      }),
    });

    // p00 succeeds on mirror, p01 returns 500 on mirror -> falls back to local, tokens.json truncated on mirror -> falls back to local
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      const part = u.split("/").pop()!;
      if (u.startsWith(mirrorBase) && part === "p01.bin") return new Response("err", { status: 500 });
      if (u.startsWith(mirrorBase) && part === "tokens.json") return new Response(served[part].subarray(0, 1) as BodyInit);
      return new Response(served[part] as BodyInit);
    });

    await fetchModel(m, () => {}, undefined, [mirrorBase, localBase]);
    expect(putKeys).toEqual([`${localBase}p00.bin`, `${localBase}p01.bin`, `${localBase}tokens.json`]);
    expect(fetched).toEqual([
      `${mirrorBase}p00.bin`,
      `${mirrorBase}p01.bin`,
      `${localBase}p01.bin`,
      `${mirrorBase}tokens.json`,
      `${localBase}tokens.json`,
    ]);
    expect(await hasModel(m)).toBe(true);
    expect(await readModel(m)).toEqual({ model: new Uint8Array([1, 2, 3, 4]), tokens: ["hi"] });

    // Resume using same-origin only: zero re-downloads because cache keys are canonical local paths
    fetched.length = 0;
    await fetchModel(m, () => {}, undefined, [localBase]);
    expect(fetched).toEqual([]);
  });

  it("AbortSignal 取消時（含自訂原因、字串原因與已快取命中）立刻停止，不會改試下一個來源", async () => {
    const m: Manifest = { version, size: 1, sha256: "", parts: [{ name: "p00.bin", bytes: 4 }] };
    const fetched: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => [],
      delete: async () => true,
      open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [] }),
    });

    // 預設 abort() -> AbortError
    const acDefault = new AbortController();
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      fetched.push(u);
      acDefault.abort();
      throw init?.signal?.reason;
    });
    await expect(fetchModel(m, () => {}, acDefault.signal, [mirrorBase, localBase])).rejects.toMatchObject({ name: "AbortError" });
    expect(fetched).toEqual([`${mirrorBase}p00.bin`]);

    // 自訂 Error 原因
    fetched.length = 0;
    const acErr = new AbortController();
    const stopErr = new Error("user-stop");
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      fetched.push(u);
      acErr.abort(stopErr);
      throw init?.signal?.reason;
    });
    await expect(fetchModel(m, () => {}, acErr.signal, [mirrorBase, localBase])).rejects.toBe(stopErr);
    expect(fetched).toEqual([`${mirrorBase}p00.bin`]);

    // 字串原因
    fetched.length = 0;
    const acStr = new AbortController();
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      fetched.push(u);
      acStr.abort("cancel");
      throw init?.signal?.reason;
    });
    await expect(fetchModel(m, () => {}, acStr.signal, [mirrorBase, localBase])).rejects.toBe("cancel");
    expect(fetched).toEqual([`${mirrorBase}p00.bin`]);

    // 非 ok 回應但在等待期間已中止，也不改試下一個來源
    fetched.length = 0;
    const acHttp = new AbortController();
    const httpStop = new Error("stop-on-500");
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      acHttp.abort(httpStop);
      return new Response("err", { status: 500 });
    });
    await expect(fetchModel(m, () => {}, acHttp.signal, [mirrorBase, localBase])).rejects.toBe(httpStop);
    expect(fetched).toEqual([`${mirrorBase}p00.bin`]);

    // 分片已存在快取但 signal 已中止：直接丟出中止原因，不回傳快取命中
    fetched.length = 0;
    const acCached = new AbortController();
    const cachedStop = new Error("already-stopped");
    acCached.abort(cachedStop);
    vi.stubGlobal("caches", {
      keys: async () => [],
      delete: async () => true,
      open: async () => ({ match: async () => new Response(new Uint8Array([1, 2, 3, 4])), put: async () => {}, keys: async () => [] }),
    });
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      return new Response(new Uint8Array([1, 2, 3, 4]));
    });
    await expect(fetchModel(m, () => {}, acCached.signal, [mirrorBase, localBase])).rejects.toBe(cachedStop);
    expect(fetched).toEqual([]);

    // findModel 在中止時立刻停止，不改試下一個來源
    fetched.length = 0;
    const acFind = new AbortController();
    const findStop = new Error("find-stop");
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      fetched.push(u);
      acFind.abort(findStop);
      throw init?.signal?.reason;
    });
    await expect(findModel([mirrorBase, localBase], acFind.signal)).rejects.toBe(findStop);
    expect(fetched).toEqual([`${mirrorBase}manifest.json`]);
  });
});
