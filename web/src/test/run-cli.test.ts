// 命令列版：參數、key 讀取不外洩、缺 key 退回、預算上限、WAV 解析。全部用假的服務和假的聲音，句子是編的。
import { describe, expect, it } from "vitest";
import { type AudioTools, type CliIo, DEFAULT_BUDGET, decodeWav, loadKeys, main, parseArgs, parseEnvFile, redactor } from "../cli/runCli";
import { validateRunResult } from "../lib/pipeline/runResult";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { fakeFetch, noSleep, type Said } from "./helpers/fakeServices";

describe("參數", () => {
  it("讀得懂全部選項", () => {
    const p = parseArgs(["片.mp4", "--ranges", "9:00-11:00,23:20-26:20", "--glossary", "g.json", "--script", "s.md", "--organize-script", "--names", "阿明,Aisyah", "--budget", "1.5", "--out", "r.json", "--score", "f.srt", "--no-third", "--main", "gemini"]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.args).toMatchObject({ input: "片.mp4", ranges: "9:00-11:00,23:20-26:20", glossary: "g.json", script: "s.md", organizeScript: true, names: "阿明,Aisyah", budget: 1.5, out: "r.json", score: "f.srt", noThird: true, main: "gemini", dryRun: false });
    // 沒給語言就照風格，和網站一樣
    expect(["ccy-long", "long"].map((x) => (parseArgs(["片.mp4", "--preset", x]) as { args: { language: string } }).args.language)).toEqual(["zh+ms", "zh"]);
    expect(parseArgs(["片.mp4"]).ok && (parseArgs(["片.mp4"]) as { args: { organizeScript: boolean } }).args.organizeScript).toBe(false);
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
    expect(err(["a.mp4", "--organize-script"])).toContain("--script");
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
  it("整集通讀：各家都聽成同一個同音字也會改回來，寫進結果檔", async () => {
    const said: Said = [
      { start: 0, end: 2, text: "對方的攻勢很強", speaker: "1" },
      { start: 4, end: 6, text: "我們公事也不弱", speaker: "2" },
    ];
    const ff = fakeFetch({ main: said, second: said, read: (p) => [{ id: /\[(l\d+)\] 我們公/.exec(p)![1], from: "公事", to: "攻勢", reason: "和前面同一個詞" }] });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch });
    expect(await main(["片.mp4", "--plan", "steps", "--out", "結果.json"], t.io)).toBe(0);
    const lines = JSON.parse(t.written["結果.json"]).episode.lines as { source: string; decision: { reason?: string } }[];
    expect(lines.map((l) => l.source)).toEqual(["對方的攻勢很強", "我們攻勢也不弱"]);
    expect(lines[1].decision.reason).toContain("通讀");
  });

  it("四把 key：輸出結果檔，結果檔、印出的訊息都不含 key", async () => {
    const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }) });
    const t = fakeIo({ env: KEYS, fetch: ff.fetch });
    const code = await main(["片.mp4", "--plan", "steps", "--names", "阿明", "--out", "結果.json"], t.io);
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
    const code = await main(["片.mp4", "--plan", "steps", "--names", "阿明", "--budget", "1", "--out", "r.json"], t.io);
    expect(code).toBe(2);
    expect(ff.calls.some((c) => c.url.includes("openai"))).toBe(true);
    expect(ff.calls.some((c) => c.url.includes("anthropic"))).toBe(false);
    const run = JSON.parse(t.written["r.json"]);
    expect(validateRunResult(run).ok).toBe(true);
    expect(run.settings.stopped.stage).toBe("relisten");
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

  describe("--organize-script（AI 整理腳本）", () => {
    // 編的腳本：說話者寫成「M- 小美」這種圖例，程式抽不到人名；模型看得出來
    const SCRIPT = "第 3 集 夜市\nM- meimei\nA- aming\nM 我想吃 nasi lemak\nA aming 帶路\n";
    const AI = () => ({
      terms: [
        { text: "meimei", group: "people", sure: true, note: "來賓" },
        { text: "aming", group: "people", sure: true, note: "主持人" },
        { text: "nasi lemak", group: "foreign", sure: true, note: "椰漿飯" },
      ],
      summary: "第 3 集逛夜市，主持人 aming、來賓 meimei。",
    });

    it("整理後的名詞、人名、摘要送進流程；用量和費用記進結果檔；評分人名不受影響", async () => {
      const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }), scriptAi: AI });
      const t = fakeIo({ env: KEYS, fetch: ff.fetch, files: { "腳本.md": SCRIPT } });
      const code = await main(["片.mp4", "--plan", "steps", "--script", "腳本.md", "--organize-script", "--names", "阿明", "--out", "r.json"], t.io);
      expect(t.errLines.join("\n")).not.toContain("錯誤");
      expect(code).toBe(0);
      const scriptCalls = ff.calls.filter((c) => c.url.includes("anthropic") && (c.body as { model?: string }).model === "claude-haiku-5-5");
      expect(scriptCalls).toHaveLength(1);
      // 腳本整理在轉錄之前
      expect(ff.calls.indexOf(scriptCalls[0])).toBe(0);
      const run = JSON.parse(t.written["r.json"]);
      expect(validateRunResult(run).ok).toBe(true);
      expect(run.episode.terms).toEqual(expect.arrayContaining(["阿明", "meimei", "aming", "nasi lemak"]));
      expect(run.episode.scriptSummary).toContain("夜市");
      expect(run.settings.scriptSummaryBy).toBe("claude-haiku-5-5");
      expect(run.settings.organizeScript).toBe(true);
      // 評分用的人名只有使用者給的
      expect(run.settings.names).toEqual(["阿明", "小胖", "Lim Li"]);
      // 主稿收到整理後的名詞
      const el = ff.calls.find((c) => c.url.includes("elevenlabs"))!;
      expect((el.body as FormData).getAll("keyterms")).toEqual(expect.arrayContaining(["meimei", "aming", "nasi lemak"]));
      const row = run.usage.find((u: { stage: string }) => u.stage === "script");
      expect(row).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 600 });
      expect(row.costUsd).toBeCloseTo((2000 * 0.1 + 600 * 0.5) / 1e6, 8);
      // 實際累計含腳本整理；預估裡也多一行
      const others = run.usage.filter((u: { stage: string }) => u.stage !== "script").reduce((s: number, u: { costUsd?: number }) => s + (u.costUsd ?? 0), 0);
      expect(run.settings.costUsd).toBeCloseTo(others + row.costUsd, 4);
      expect(run.settings.estimate.parts[0].label).toContain("整理腳本");
      expect(t.all()).toMatch(/人名 (meimei、aming|aming、meimei)/);
      for (const k of Object.values(KEYS)) expect(t.written["r.json"]).not.toContain(k);
    });

    it("沒開選項：不呼叫整理腳本的模型，摘要是程式擷取的", async () => {
      const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }), scriptAi: AI });
      const t = fakeIo({ env: KEYS, fetch: ff.fetch, files: { "腳本.md": SCRIPT } });
      expect(await main(["片.mp4", "--script", "腳本.md", "--out", "r.json"], t.io)).toBe(0);
      expect(ff.calls.some((c) => (c.body as { model?: string })?.model === "claude-haiku-5-5")).toBe(false);
      const run = JSON.parse(t.written["r.json"]);
      expect(run.settings.scriptSummaryBy).toBe("program");
      expect(run.episode.terms).not.toContain("meimei");
      expect(run.usage.some((u: { stage: string }) => u.stage === "script")).toBe(false);
    });

    it("--dry-run：預估多一行整理腳本，不呼叫任何服務", async () => {
      const ff = fakeFetch({ main: MAIN, scriptAi: AI });
      const t = fakeIo({ env: KEYS, fetch: ff.fetch, files: { "腳本.md": SCRIPT } });
      expect(await main(["片.mp4", "--script", "腳本.md", "--organize-script", "--dry-run"], t.io)).toBe(0);
      expect(ff.calls).toHaveLength(0);
      expect(t.all()).toContain("整理腳本 Claude Haiku claude-haiku-5-5");
    });

    it("整理失敗：寫一行警告，用程式抽到的名詞繼續跑完", async () => {
      const ff = fakeFetch({ main: MAIN, second: SECOND, judge: () => ({ pick: "A" }), scriptAi: AI });
      const failing: typeof fetch = async (input, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        if (body.includes("claude-haiku-5-5")) return new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "忙線" } }), { status: 529 });
        return ff.fetch(input, init);
      };
      const t = fakeIo({ env: { ...KEYS, OPENAI_API_KEY: "" }, fetch: failing, files: { "腳本.md": SCRIPT } });
      expect(await main(["片.mp4", "--script", "腳本.md", "--organize-script", "--out", "r.json"], t.io)).toBe(0);
      expect(t.all()).toContain("AI 整理腳本失敗");
      const run = JSON.parse(t.written["r.json"]);
      expect(run.settings.scriptSummaryBy).toBe("program");
      expect(run.settings.scriptWarnings).toEqual([expect.stringContaining("AI 整理腳本失敗")]);
      expect(run.usage.some((u: { stage: string }) => u.stage === "script")).toBe(false);
    });

    it("沒有 Claude 也沒有 Gemini 的 key：說明一行，不整理", async () => {
      const ff = fakeFetch({ main: MAIN });
      const t = fakeIo({ env: { ELEVENLABS_API_KEY: KEYS.ELEVENLABS_API_KEY }, fetch: ff.fetch, files: { "腳本.md": SCRIPT } });
      expect(await main(["片.mp4", "--script", "腳本.md", "--organize-script", "--out", "r.json"], t.io)).toBe(0);
      expect(t.all()).toContain("不用 AI 整理腳本");
      expect(ff.calls.every((c) => c.url.includes("elevenlabs"))).toBe(true);
      expect(JSON.parse(t.written["r.json"]).settings.notes).toEqual(expect.arrayContaining([expect.stringContaining("不用 AI 整理腳本")]));
    });
  });

  describe("全中文版和沿用結果檔", () => {
    const services = () => fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼", judge: () => ({ pick: "A" }), listen: () => ({ text: "你要吃什麼" }) });
    const run1 = async () => {
      const t = fakeIo({ env: KEYS, fetch: services().fetch });
      expect(await main(["片.mp4", "--plan", "steps", "--names", "阿明", "--out", "r.json"], t.io)).toBe(0);
      return t.written["r.json"];
    };

    it("--reuse：不再呼叫主稿和對照；加 --rejudge 連第三家和重聽都沿用，只判斷", async () => {
      const saved = await run1();
      const hosts = (ff: ReturnType<typeof services>) => new Set(ff.calls.map((c) => new URL(c.url).host));
      const a = services();
      expect(await main(["片.mp4", "--plan", "steps", "--names", "阿明", "--reuse", "r.json", "--out", "a.json"], fakeIo({ env: KEYS, fetch: a.fetch, files: { "r.json": saved } }).io)).toBe(0);
      expect(hosts(a)).toEqual(new Set(["api.openai.com", "api.anthropic.com"]));
      const b = services();
      const t = fakeIo({ env: KEYS, fetch: b.fetch, files: { "r.json": saved } });
      expect(await main(["片.mp4", "--plan", "steps", "--names", "阿明", "--reuse", "r.json", "--rejudge", "--out", "b.json"], t.io)).toBe(0);
      expect(hosts(b)).toEqual(new Set(["api.anthropic.com"]));
      const lines = JSON.parse(t.written["b.json"]).episode.lines as { candidates: { source: string }[] }[];
      expect(lines.some((l) => l.candidates.some((c) => c.source === "fourth"))).toBe(true);
    });

    it("--reread：不重新轉錄、不重新判斷，只叫 Claude 通讀一次，補上的人名會送過去", async () => {
      const first = fakeFetch({ main: MAIN, second: SECOND });
      const one = fakeIo({ env: KEYS, fetch: first.fetch });
      expect(await main(["片.mp4", "--plan", "steps", "--out", "a.json"], one.io)).toBe(0);
      const b = fakeFetch({ main: [], read: (p) => [{ id: /\[(l\d+)\] [^\n]*阿明/.exec(p)![1], from: "阿明", to: "阿銘", reason: "人名" }] });
      const t = fakeIo({ env: KEYS, fetch: b.fetch, files: { "a.json": one.written["a.json"] } });
      expect(await main(["片.mp4", "--names", "阿銘", "--reuse", "a.json", "--reread", "--out", "b.json"], t.io)).toBe(0);
      expect(b.calls).toHaveLength(1);
      expect(JSON.stringify(b.calls[0].body)).toContain("阿銘");
      const src = (f: Record<string, string>, k: string) => (JSON.parse(f[k]).episode.lines as { source: string }[]).map((l) => l.source);
      expect(src(t.written, "b.json")).toEqual(src(one.written, "a.json").map((s) => s.replace("阿明", "阿銘")));
      expect(parseArgs(["片.mp4", "--reread"])).toMatchObject({ ok: false });
    });

    it("--translate 的費用算進預估；--keep 要和 --reuse、--translate 一起用", async () => {
      const t = fakeIo({ env: KEYS });
      expect(await main(["片.mp4", "--plan", "steps", "--translate", "zh", "--dry-run"], t.io)).toBe(0);
      expect(t.all()).toContain("全中文版 claude-opus-5-5");
      expect(parseArgs(["片.mp4", "--keep", "--translate", "zh"])).toMatchObject({ ok: false });
      expect(parseArgs(["片.mp4", "--translate", "en"])).toMatchObject({ ok: false });
      expect(parseArgs(["片.mp4", "--listener", "x"])).toMatchObject({ ok: false });
      expect(parseArgs(["片.mp4", "--reuse", "r.json", "--keep", "--translate", "zh", "--third-diverge", "--no-listen"]).ok).toBe(true);
    });
  });

  describe("--plan（怎麼定案）", () => {
    const only = (fetch: typeof globalThis.fetch, files: Record<string, string> = {}) => fakeIo({ env: KEYS, fetch, files });

    it("不給就用最準確：全中文版一次寫好，不呼叫 Claude；加 --translate zh 說明不用另外翻", async () => {
      const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼" });
      const t = only(ff.fetch);
      expect(await main(["片.mp4", "--names", "阿明", "--translate", "zh", "--out", "r.json"], t.io)).toBe(0);
      const run = JSON.parse(t.written["r.json"]);
      expect(validateRunResult(run).ok).toBe(true);
      expect(run.settings.services.composer).toEqual({ provider: "openai", model: "gpt-6.3-astra" });
      expect(run.episode.lines.map((l: { zh: { text: string } }) => l.zh.text)).toEqual(["大家好我是阿明", "今天我們去夜市", "你要吃什麼"]);
      expect(ff.calls.some((c) => c.url.includes("anthropic"))).toBe(false);
      expect(t.all()).toContain("本來就會寫全中文版");
      for (const k of Object.values(KEYS)) expect(t.written["r.json"] + t.all()).not.toContain(k);
    });

    it("--plan saver 只呼叫主稿和 Gemini；沒有 OpenAI 的 key 時自動換成平衡並說明", async () => {
      const a = fakeFetch({ main: MAIN });
      expect(await main(["片.mp4", "--plan", "saver", "--out", "r.json"], only(a.fetch).io)).toBe(0);
      expect(a.calls.map((c) => new URL(c.url).host)).toEqual(["api.elevenlabs.io", "generativelanguage.googleapis.com"]);
      const b = fakeFetch({ main: MAIN });
      const t = fakeIo({ env: { ...KEYS, OPENAI_API_KEY: "" }, fetch: b.fetch });
      expect(await main(["片.mp4", "--out", "r.json"], t.io)).toBe(0);
      expect(t.all()).toContain("這次改用「平衡」");
      expect(JSON.parse(t.written["r.json"]).settings.services.composer.model).toBe("gemini-helium");
    });

    it("--episode-notes 整份文字稿送給寫字幕的模型，不寫進結果檔；分步、檔案不在時說清楚", async () => {
      const files = { "稿.txt": "M- 小明\n\nM\t去夜市吃蚵仔煎\n" };
      const run = async (args: string[]) => {
        const ff = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼" });
        const t = only(ff.fetch, files);
        const code = await main(["片.mp4", ...args, "--out", "r.json"], t.io);
        return { code, t, asked: ff.calls.filter((c) => c.url.endsWith("/v1/responses")).map((c) => JSON.stringify(c.body)).join("") };
      };
      const a = await run(["--episode-notes", "稿.txt"]);
      expect(a.code).toBe(0);
      expect(a.asked).toContain("<notes>\\nM- 小明\\nM 去夜市吃蚵仔煎\\n</notes>");
      expect(a.t.written["r.json"]).not.toContain("蚵仔煎");
      expect(JSON.parse(a.t.written["r.json"]).settings.episodeNotesChars).toBe(15);
      const b = await run([]);
      expect(b.asked).not.toContain("<notes>");
      expect(b.t.written["r.json"]).not.toContain("episodeNotesChars");
      expect((await run(["--episode-notes", "沒有.txt"])).code).toBe(1);
      expect(parseArgs(["片.mp4", "--plan", "steps", "--episode-notes", "稿.txt"]).ok).toBe(false);
    });

    it("--reuse --rejudge 重寫一次不用再付轉錄費；--reread 用在一次寫好的結果檔會說明", async () => {
      const first = fakeFetch({ main: MAIN, second: SECOND, third: () => "你要吃什麼" });
      const one = only(first.fetch);
      expect(await main(["片.mp4", "--out", "a.json"], one.io)).toBe(0);
      const again = fakeFetch({ main: MAIN });
      const t = only(again.fetch, { "a.json": one.written["a.json"] });
      expect(await main(["片.mp4", "--names", "阿銘", "--reuse", "a.json", "--rejudge", "--out", "b.json"], t.io)).toBe(0);
      expect(again.calls.map((c) => c.url)).toEqual(["https://api.openai.com/v1/responses"]);
      expect(JSON.stringify(again.calls[0].body)).toContain("阿銘");
      const r = only(again.fetch, { "a.json": one.written["a.json"] });
      expect(await main(["片.mp4", "--reuse", "a.json", "--reread", "--out", "c.json"], r.io)).toBe(1);
      expect(r.all()).toContain("--rejudge");
      expect(again.calls).toHaveLength(1);
    });

    it("只有分步才有的選項：沒指定方案就用分步，和別的方案一起給就說清楚", () => {
      const plan = (...x: string[]) => {
        const p = parseArgs(["片.mp4", ...x]);
        return p.ok ? p.args.plan : p.error;
      };
      expect(plan()).toBeNull();
      expect(plan("--no-judge")).toBe("steps");
      expect(plan("--plan", "best", "--no-judge")).toContain("--no-judge 只能和 --plan steps 一起用");
      expect(plan("--plan", "cheap")).toContain("--plan 只能是");
    });
  });

  it("範圍超過影片長度：給看得懂的錯誤", async () => {
    const t = fakeIo({ env: KEYS, duration: 60 });
    expect(await main(["片.mp4", "--ranges", "2:00-3:00", "--dry-run"], t.io)).toBe(1);
    expect(t.all()).toContain("超過影片長度");
  });
});
