// 命令列版：參數、key 讀取不外洩、缺 key 退回、預算上限、WAV 解析。全部用假的服務和假的聲音，句子是編的。
import { describe, expect, it } from "vitest";
import { type AudioTools, type CliIo, DEFAULT_BUDGET, decodeWav, loadKeys, main, parseArgs, parseEnvFile, redactor } from "../cli/runCli";
import { validateRunResult } from "../lib/pipeline/runResult";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { fakeFetch, noSleep, type Said } from "./helpers/fakeServices";

describe("參數", () => {
  it("讀得懂全部選項", () => {
    const p = parseArgs(["片.mp4", "--ranges", "9:00-11:00,23:20-26:20", "--glossary", "g.json", "--script", "s.md", "--names", "阿明,Aisyah", "--budget", "1.5", "--out", "r.json", "--score", "f.srt", "--no-third", "--main", "gemini"]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.args).toMatchObject({ input: "片.mp4", ranges: "9:00-11:00,23:20-26:20", glossary: "g.json", script: "s.md", names: "阿明,Aisyah", budget: 1.5, out: "r.json", score: "f.srt", noThird: true, main: "gemini", dryRun: false });
  });

  it("沒給上限時用預設值", () => {
    const p = parseArgs(["片.mp4"]);
    expect(p.ok && p.args.budget).toBe(DEFAULT_BUDGET);
  });

  it("錯的參數給看得懂的錯誤", () => {
    const err = (argv: string[]) => {
      const p = parseArgs(argv);
      return p.ok ? "" : p.error;
    };
    expect(err([])).toContain("要給一個音訊或影片檔");
    expect(err(["a.mp4", "b.mp4"])).toContain("只能給一個");
    expect(err(["a.mp4", "--budget", "很多"])).toContain("--budget");
    expect(err(["a.mp4", "--budget", "-1"])).toContain("--budget");
    expect(err(["a.mp4", "--ranges", "11:00-9:00"])).toContain("結束時間要比開始晚");
    expect(err(["a.mp4", "--ranges"])).toContain("--ranges 後面要接");
    expect(err(["a.mp4", "--whatever"])).toContain("不認得的選項");
    expect(err(["a.mp4", "--main", "groq"])).toContain("--main");
    const h = parseArgs(["--help"]);
    expect(!h.ok && h.help).toBe(true);
  });
});

describe("key", () => {
  it("讀 .env 格式：export、引號、註解", () => {
    expect(parseEnvFile('export ANTHROPIC_API_KEY="abc def"\n# 註解\nGEMINI_API_KEY=xyz # 後面的註解\nBAD LINE\n')).toEqual({ ANTHROPIC_API_KEY: "abc def", GEMINI_API_KEY: "xyz" });
  });

  it("環境變數優先，其次 .env.local；GOOGLE_API_KEY 也算 Gemini；回報來源但不含值", () => {
    const { keys, from } = loadKeys({ ELEVENLABS_API_KEY: "el-from-env", GOOGLE_API_KEY: "g-from-env" }, "ELEVENLABS_API_KEY=el-from-file\nANTHROPIC_API_KEY=a-from-file\n");
    expect(keys).toEqual({ elevenlabs: "el-from-env", google: "g-from-env", anthropic: "a-from-file" });
    expect(from.elevenlabs).toBe("環境變數 ELEVENLABS_API_KEY");
    expect(from.anthropic).toBe(".env.local 的 ANTHROPIC_API_KEY");
    expect(JSON.stringify(from)).not.toContain("from-");
  });

  it("訊息裡出現的 key 都換掉", () => {
    const clean = redactor({ openai: "sk-proj-abcdef123", anthropic: "sk-ant-zzzzzz999" });
    expect(clean("錯誤：sk-proj-abcdef123 被拒絕，sk-ant-zzzzzz999 也是")).toBe("錯誤：〔key〕 被拒絕，〔key〕 也是");
  });
});

/** 編一個 WAV：channels 聲道、rate 取樣率、16 位元 */
function wav(samples: number[][], rate: number): Uint8Array {
  const ch = samples.length;
  const n = samples[0].length;
  const buf = new ArrayBuffer(44 + n * ch * 2);
  const dv = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  dv.setUint32(4, 36 + n * ch * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, ch, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * ch * 2, true);
  dv.setUint16(32, ch * 2, true);
  dv.setUint16(34, 16, true);
  w(36, "data");
  dv.setUint32(40, n * ch * 2, true);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) dv.setInt16(44 + (i * ch + c) * 2, Math.round(samples[c][i] * 32767), true);
  return new Uint8Array(buf);
}

describe("WAV（沒有 ffmpeg 時）", () => {
  it("雙聲道 32 kHz 混成單聲道、降成 16 kHz", () => {
    const n = 32000;
    const out = decodeWav(wav([Array(n).fill(0.5), Array(n).fill(-0.1)], 32000));
    expect(out.length).toBe(16000);
    expect(out[100]).toBeCloseTo(0.2, 2);
  });

  it("16 kHz 單聲道原樣讀", () => {
    const out = decodeWav(wav([[0, 0.25, -0.25, 1]], 16000));
    expect(Array.from(out).map((x) => Math.round(x * 100) / 100)).toEqual([0, 0.25, -0.25, 1]);
  });

  it("不是 WAV 給看得懂的錯誤", () => {
    expect(() => decodeWav(new TextEncoder().encode("hello world, not a wav"))).toThrow("不是 WAV");
  });
});

// ---------- main() ----------

const KEYS = { ELEVENLABS_API_KEY: "el-cli-secret-1111", GEMINI_API_KEY: "AIzaCliSecret2222", OPENAI_API_KEY: "sk-proj-cli-3333", ANTHROPIC_API_KEY: "sk-ant-cli-4444" };
const MAIN: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明" },
  { start: 3.5, end: 5, text: "今天我們去夜市" },
  { start: 6, end: 7.2, text: "你要吃什麼" },
];
const SECOND: Said = [
  { start: 1, end: 2.6, text: "大家好我是阿明" },
  { start: 3.5, end: 5, text: "今天我們去夜市" },
  { start: 6, end: 7.2, text: "kau nak makan apa" },
];

function fakeIo(o: { env?: Record<string, string>; files?: Record<string, string>; duration?: number; ffmpeg?: boolean; fetch?: typeof fetch } = {}) {
  const written: Record<string, string> = {};
  const outLines: string[] = [];
  const errLines: string[] = [];
  const files: Record<string, string> = { "片.mp4": "（假的影片）", ...o.files };
  const audio: AudioTools = {
    hasFfmpeg: () => o.ffmpeg !== false,
    probe: () => o.duration ?? 30,
    decode: async () => new Float32Array(Math.round((o.duration ?? 30) * TARGET_SAMPLE_RATE)),
  };
  const io: CliIo = {
    env: o.env ?? {},
    readBytes: (p) => {
      if (p.endsWith("package.json")) return new TextEncoder().encode('{"version":"9.9.9"}');
      if (!(p in files)) throw new Error(`測試裡沒有 ${p}`);
      return new TextEncoder().encode(files[p]);
    },
    exists: (p) => p in files || p.endsWith("package.json"),
    write: (p, s) => {
      written[p] = s;
    },
    out: (s) => outLines.push(s),
    err: (s) => errLines.push(s),
    audio,
    fetch: o.fetch,
    sleep: noSleep,
    webDir: "/web",
    createdAt: "2026-12-20T00:00:00Z",
    toTraditional: null,
  };
  return { io, written, outLines, errLines, all: () => [...outLines, ...errLines].join("\n") };
}

describe("命令列跑一次", () => {
  it("四把 key：輸出結果檔，結果檔、印出的訊息都不含 key", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }) });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch });
    const code = await main(["片.mp4", "--names", "阿明", "--out", "結果.json"], t.io);
    expect(t.errLines.join("\n")).not.toContain("錯誤");
    expect(code).toBe(0);
    const run = JSON.parse(t.written["結果.json"]);
    expect(validateRunResult(run).ok).toBe(true);
    expect(run.appVersion).toBe("cli-9.9.9");
    expect(run.sourceName).toBe("片.mp4");
    for (const k of Object.values(KEYS)) {
      expect(t.written["結果.json"]).not.toContain(k);
      expect(t.all()).not.toContain(k);
    }
    expect(new Set(ff.calls.map((c) => new URL(c.url).host))).toEqual(new Set(["api.elevenlabs.io", "generativelanguage.googleapis.com", "api.openai.com", "api.anthropic.com"]));
  });

  it("key 從 web/.env.local 讀", async () => {
    const ff = fakeFetch({ main: MAIN });
    const t = fakeIo({ files: { "/web/.env.local": "ELEVENLABS_API_KEY=el-from-file-5555\n" }, fetch: ff.fetch });
    expect(await main(["片.mp4", "--out", "r.json"], t.io)).toBe(0);
    expect(ff.calls[0].headers["xi-api-key"]).toBe("el-from-file-5555");
    expect(t.all()).toContain(".env.local 的 ELEVENLABS_API_KEY");
    expect(t.all()).not.toContain("el-from-file-5555");
  });

  it("服務回的錯誤訊息裡夾著 key：印出來前換掉", async () => {
    const ff = fakeFetch({ main: MAIN, fail: { elevenlabs: { status: 401, body: JSON.stringify({ detail: `invalid key ${KEYS.ELEVENLABS_API_KEY}` }) } } });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch });
    const code = await main(["片.mp4"], t.io);
    expect(code).toBe(1);
    expect(t.all()).toContain("401");
    expect(t.all()).toContain("〔key〕");
    expect(t.all()).not.toContain(KEYS.ELEVENLABS_API_KEY);
  });

  it("只有 ElevenLabs 的 key：照網站退回，每種退回一行說明，只呼叫 ElevenLabs", async () => {
    const ff = fakeFetch({ main: MAIN });
    const t = fakeIo({ env: { ELEVENLABS_API_KEY: KEYS.ELEVENLABS_API_KEY }, fetch: ff.fetch });
    expect(await main(["片.mp4", "--out", "r.json"], t.io)).toBe(0);
    expect(t.all()).toContain("這次只用主稿");
    expect(t.all()).toContain("還沒有 Claude 的 key");
    expect(ff.calls.every((c) => c.url.includes("elevenlabs"))).toBe(true);
    const run = JSON.parse(t.written["r.json"]);
    expect(run.settings.services).toEqual({ main: { provider: "elevenlabs", model: "scribe_v3" }, second: null, third: null, judge: null });
    // 退回的說明也記進結果檔
    expect(run.settings.notes).toEqual([expect.stringContaining("只用主稿"), expect.stringContaining("OpenAI"), expect.stringContaining("Claude")]);
    // 沒有 Claude：每句都用主稿定案
    expect(run.episode.lines.every((l: { decision?: { by: string } }) => l.decision?.by === "main")).toBe(true);
  });

  it("執行中累計會超過上限：停在下一步之前，那一步不呼叫，已完成的部分照樣寫出結果檔、結束碼 2", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }) });
    // 第三家回報聽了很久（用量照服務回報的秒數算），實際花費遠超過預估
    const pricey: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("openai")) {
        ff.calls.push({ url, headers: {}, body: null });
        return new Response(JSON.stringify({ text: "你要吃什麼", usage: { type: "duration", seconds: 360000 } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return ff.fetch(input, init);
    };
    const t = fakeIo({ env: KEYS, fetch: pricey });
    const code = await main(["片.mp4", "--names", "阿明", "--budget", "1", "--out", "r.json"], t.io);
    expect(code).toBe(2);
    expect(ff.calls.some((c) => c.url.includes("openai"))).toBe(true);
    expect(ff.calls.some((c) => c.url.includes("anthropic"))).toBe(false);
    const run = JSON.parse(t.written["r.json"]);
    expect(validateRunResult(run).ok).toBe(true);
    expect(run.settings.stopped.stage).toBe("judge");
    expect(run.episode.lines.length).toBeGreaterThan(0);
    expect(t.all()).toContain("中途停了");
    for (const k of Object.values(KEYS)) expect(t.written["r.json"]).not.toContain(k);
  });

  it("主稿沒有 key：不跑，說明要設哪個環境變數，不呼叫任何服務", async () => {
    const ff = fakeFetch({ main: MAIN });
    const t = fakeIo({ env: { GEMINI_API_KEY: KEYS.GEMINI_API_KEY }, fetch: ff.fetch });
    expect(await main(["片.mp4"], t.io)).toBe(1);
    expect(t.all()).toContain("ELEVENLABS_API_KEY");
    expect(t.all()).toContain("--main gemini");
    expect(ff.calls).toHaveLength(0);
  });

  it("--dry-run 只算預估，不呼叫任何服務、不寫檔", async () => {
    const ff = fakeFetch({ main: MAIN });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch });
    expect(await main(["片.mp4", "--dry-run", "--ranges", "0:05-0:20"], t.io)).toBe(0);
    expect(ff.calls).toHaveLength(0);
    expect(Object.keys(t.written)).toHaveLength(0);
    expect(t.all()).toContain("預估費用（0.3 分鐘）");
  });

  it("預估就超過上限：不跑、結束碼 2、不呼叫任何服務", async () => {
    const ff = fakeFetch({ main: MAIN });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch, duration: 3600 });
    expect(await main(["片.mp4", "--budget", "0.05"], t.io)).toBe(2);
    expect(ff.calls).toHaveLength(0);
    expect(t.all()).toContain("超過上限");
    expect(Object.keys(t.written)).toHaveLength(0);
  });

  it("沒有 ffmpeg 又不是 WAV：說明怎麼裝", async () => {
    const t = fakeIo({ env: KEYS, ffmpeg: false });
    expect(await main(["片.mp4"], t.io)).toBe(1);
    expect(t.all()).toContain("brew install ffmpeg");
  });

  it("範圍超過影片長度：給看得懂的錯誤", async () => {
    const t = fakeIo({ env: KEYS, duration: 60 });
    expect(await main(["片.mp4", "--ranges", "2:00-3:00", "--dry-run"], t.io)).toBe(1);
    expect(t.all()).toContain("超過影片長度");
  });
});
