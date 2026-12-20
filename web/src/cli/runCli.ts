// 命令列版流程（web/scripts/run-pipeline.mjs 會載入這個檔案）：在自己電腦上跑一段，輸出和網站測試模式一樣的結果檔。
// key 只從自己電腦的環境變數或 web/.env.local 讀，不會寫進結果檔、報告或錯誤訊息。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { type Glossary, type GlossaryEntry, GROUPS, episodeNames, formatEntryLine, glossaryRules, parseGlossaryFile } from "../lib/glossary";
import { type KeySet, MissingKeyError, type RunDeps, createDeps, estimateRun } from "../lib/pipeline/deps";
import { type PipelineInput, type PipelineRun, runPipeline } from "../lib/pipeline/run";
import { type PresetId, PRESET_IDS, basePreset, optionsFromPreset, variantPairs } from "../lib/presets";
import { type TimeRange, formatClock, parseRanges } from "../lib/ranges";
import { runSummary } from "../lib/pipeline/runResult";
import { runReportMarkdown } from "../lib/runScore";
import { parseNameList } from "../lib/score";
import { decodeText, episodeScriptFields, mergeTerms, newScript, readDocx } from "../lib/script";
import { judgeFiles, loadOpenCc } from "./judgeCli";

export const RUN_USAGE = `用法：node web/scripts/run-pipeline.mjs 音訊或影片檔 [選項]

  --ranges "9:00-11:00,23:20-26:20"   只跑這幾段（不給就整集）
  --glossary 名詞檔.json 或 .csv        字幕台匯出的專有名詞檔
  --script 腳本.txt／.md／.docx        這集的腳本（只抽名詞和摘要，不會照腳本改字幕）
  --names "阿明,Aisyah"                  這集人名（也可以給一個檔案，一行或逗號分開）
  --budget 3                            花費上限（美元，預設 3）。預估就超過不跑，執行中超過就停
  --dry-run                             只算預估費用，不呼叫任何服務
  --out 結果檔.json                     結果檔放哪裡（預設：影片檔名.run.json，放在目前資料夾）
  --score 定稿.srt                      跑完直接和定稿比，寫出報告（結果檔名.report.md）
  --preset ccy-long                     斷句風格：${PRESET_IDS.join("、")}
  --language zh+ms                      語言：zh+ms 華馬混講（預設）、zh、ms、en
  --main elevenlabs                     主稿：elevenlabs（預設）或 gemini
  --no-second / --no-third / --no-judge 關掉對照、第三家、Opus 判斷
  --env-file 路徑                       key 檔（預設 web/.env.local）

key 從你自己電腦的環境變數讀：ELEVENLABS_API_KEY、GEMINI_API_KEY、OPENAI_API_KEY、ANTHROPIC_API_KEY，
或寫在 web/.env.local（這個檔案不會進 git）。不要把 key 貼到任何對話、文件或 repo。`;

export type CliArgs = {
  input: string;
  ranges: string | null;
  glossary: string | null;
  script: string | null;
  names: string | null;
  budget: number;
  dryRun: boolean;
  out: string | null;
  score: string | null;
  preset: PresetId;
  language: string;
  main: "elevenlabs" | "gemini";
  noSecond: boolean;
  noThird: boolean;
  noJudge: boolean;
  envFile: string | null;
};

export const DEFAULT_BUDGET = 3;
const LANGS = ["zh+ms", "zh", "ms", "en", ""];

export function parseArgs(argv: string[]): { ok: true; args: CliArgs } | { ok: false; error: string; help?: boolean } {
  const a: Omit<CliArgs, "input"> = { ranges: null, glossary: null, script: null, names: null, budget: DEFAULT_BUDGET, dryRun: false, out: null, score: null, preset: "ccy-long", language: "zh+ms", main: "elevenlabs", noSecond: false, noThird: false, noJudge: false, envFile: null };
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const val = (what: string): string => {
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith("--") && v.length > 2)) throw new Error(`${x} 後面要接${what}`);
      i++;
      return v;
    };
    try {
      switch (x) {
        case "-h":
        case "--help":
          return { ok: false, error: "", help: true };
        case "--ranges":
          a.ranges = val("時間範圍，例如 \"9:00-11:00,23:20-26:20\"");
          break;
        case "--glossary":
          a.glossary = val("名詞檔");
          break;
        case "--script":
          a.script = val("腳本檔");
          break;
        case "--names":
          a.names = val("人名或人名檔");
          break;
        case "--budget": {
          const v = val("美元金額，例如 3");
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0) return { ok: false, error: `--budget 要是 0 以上的數字（美元），收到「${v}」` };
          a.budget = n;
          break;
        }
        case "--dry-run":
          a.dryRun = true;
          break;
        case "--out":
          a.out = val("結果檔名");
          break;
        case "--score":
          a.score = val("定稿 SRT");
          break;
        case "--preset": {
          const v = val("斷句風格");
          if (!PRESET_IDS.includes(v as PresetId)) return { ok: false, error: `--preset 只能是 ${PRESET_IDS.join("、")}，收到「${v}」` };
          a.preset = v as PresetId;
          break;
        }
        case "--language": {
          const v = val("語言");
          if (!LANGS.includes(v)) return { ok: false, error: `--language 只能是 zh+ms、zh、ms、en，收到「${v}」` };
          a.language = v;
          break;
        }
        case "--main": {
          const v = val("主稿服務");
          if (v !== "elevenlabs" && v !== "gemini") return { ok: false, error: `--main 只能是 elevenlabs 或 gemini，收到「${v}」` };
          a.main = v;
          break;
        }
        case "--no-second":
          a.noSecond = true;
          break;
        case "--no-third":
          a.noThird = true;
          break;
        case "--no-judge":
          a.noJudge = true;
          break;
        case "--env-file":
          a.envFile = val("key 檔路徑");
          break;
        default:
          if (x.startsWith("--")) return { ok: false, error: `不認得的選項 ${x}` };
          files.push(x);
      }
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  if (files.length !== 1) return { ok: false, error: files.length ? `只能給一個音訊或影片檔，收到 ${files.length} 個` : "要給一個音訊或影片檔" };
  if (a.ranges) {
    const r = parseRanges(a.ranges);
    if (r.errors.length) return { ok: false, error: r.errors.join(" ") };
  }
  return { ok: true, args: { ...a, input: files[0] } };
}

// ---------- key ----------

/** 每把 key 讀哪些環境變數（前面的優先） */
export const ENV_NAMES: Record<keyof KeySet, string[]> = {
  elevenlabs: ["ELEVENLABS_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
};

/** 讀 .env 格式：KEY=VALUE，可以有 export、引號、# 註解 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    out[m[1]] = v;
  }
  return out;
}

/** 環境變數優先，其次 .env.local；回傳 key 和每把從哪裡來（不含值） */
export function loadKeys(env: Record<string, string | undefined>, fileText: string | null): { keys: KeySet; from: Partial<Record<keyof KeySet, string>> } {
  const file = fileText ? parseEnvFile(fileText) : {};
  const keys: KeySet = {};
  const from: Partial<Record<keyof KeySet, string>> = {};
  for (const [k, names] of Object.entries(ENV_NAMES) as [keyof KeySet, string[]][]) {
    for (const n of names) {
      const e = env[n]?.trim();
      if (e) {
        keys[k] = e;
        from[k] = `環境變數 ${n}`;
        break;
      }
      const f = file[n]?.trim();
      if (f) {
        keys[k] = f;
        from[k] = `.env.local 的 ${n}`;
        break;
      }
    }
  }
  return { keys, from };
}

/** 把任何出現的 key 換成「〔key〕」：印出來的訊息、寫出去的檔案都先過這一關 */
export function redactor(keys: KeySet): (s: string) => string {
  const vals = Object.values(keys).filter((v): v is string => !!v && v.length >= 6).sort((a, b) => b.length - a.length);
  return (s: string) => {
    let t = s;
    for (const v of vals) t = t.split(v).join("〔key〕");
    return t;
  };
}

// ---------- 聲音 ----------

export type AudioTools = {
  /** ffmpeg 在不在 */
  hasFfmpeg: () => boolean;
  /** 檔案長度（秒）；量不到回傳 null */
  probe: (path: string) => number | null;
  /** 解成 16 kHz 單聲道；ranges 有給時只解那幾段（前後多留 pad 秒），其他地方是 0 */
  decode: (path: string, duration: number | null, ranges: TimeRange[] | null) => Promise<Float32Array>;
};

export const FFMPEG_HELP = [
  "找不到 ffmpeg。命令列版用 ffmpeg 把影片或音訊解成 16 kHz 單聲道，請先安裝：",
  "  Mac：先裝 Homebrew（https://brew.sh），再在終端機輸入 brew install ffmpeg",
  "  Windows：winget install ffmpeg",
  "  其他：https://ffmpeg.org/download.html",
  "裝好後重新打開終端機，輸入 ffmpeg -version 確認。沒有 ffmpeg 時只能讀 .wav 檔。",
].join("\n");

/** 讀 WAV（PCM 16／24／32 位元或 32 位元浮點），混成單聲道並轉成 16 kHz */
export function decodeWav(bytes: Uint8Array): Float32Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("不是 WAV 檔（開頭不是 RIFF／WAVE）。");
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: { off: number; len: number } | null = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o);
    const size = dv.getUint32(o + 4, true);
    if (id === "fmt ") fmt = { format: dv.getUint16(o + 8, true), channels: dv.getUint16(o + 10, true), rate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
    if (id === "data") data = { off: o + 8, len: Math.min(size, bytes.length - o - 8) };
    o += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV 檔缺少 fmt 或 data 區段。");
  const { channels, rate, bits } = fmt;
  const format = fmt.format === 0xfffe ? (bits === 32 ? 3 : 1) : fmt.format;
  const bps = bits / 8;
  if (!(format === 1 && [16, 24, 32].includes(bits)) && !(format === 3 && bits === 32)) throw new Error(`這個 WAV 的格式讀不了（格式 ${fmt.format}、${bits} 位元），請用 ffmpeg 轉檔。`);
  const frames = Math.floor(data.len / (bps * channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) {
      const p = data.off + (i * channels + c) * bps;
      s += format === 3 ? dv.getFloat32(p, true) : bits === 16 ? dv.getInt16(p, true) / 32768 : bits === 24 ? ((dv.getUint8(p) | (dv.getUint8(p + 1) << 8) | (dv.getInt8(p + 2) << 16)) / 8388608) : dv.getInt32(p, true) / 2147483648;
    }
    mono[i] = s / channels;
  }
  if (rate === TARGET_SAMPLE_RATE) return mono;
  // 降頻（或升頻）：每個輸出點取對應範圍的平均（降頻時等於簡單的低通），升頻時線性內插
  const outLen = Math.floor((frames * TARGET_SAMPLE_RATE) / rate);
  const out = new Float32Array(outLen);
  const ratio = rate / TARGET_SAMPLE_RATE;
  for (let j = 0; j < outLen; j++) {
    const a = j * ratio;
    const b = a + ratio;
    if (ratio <= 1) {
      const i = Math.floor(a);
      const f = a - i;
      out[j] = mono[i] * (1 - f) + (mono[Math.min(frames - 1, i + 1)] ?? 0) * f;
    } else {
      let s = 0;
      let n = 0;
      for (let i = Math.floor(a); i < Math.min(frames, Math.ceil(b)); i++, n++) s += mono[i];
      out[j] = n ? s / n : 0;
    }
  }
  return out;
}

/** 範圍前後多解幾秒，第三家重聽和斷句碰到範圍邊緣時有聲音可用 */
const RANGE_PAD = 15;

function ffmpegPcm(path: string, from: number | null, len: number | null): Promise<Float32Array> {
  return new Promise((ok, fail) => {
    const args = ["-nostdin", "-v", "error", ...(from != null ? ["-ss", String(from)] : []), "-i", path, ...(len != null ? ["-t", String(len)] : []), "-vn", "-ac", "1", "-ar", String(TARGET_SAMPLE_RATE), "-f", "f32le", "pipe:1"];
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let errText = "";
    p.stdout.on("data", (b: Buffer) => chunks.push(b));
    p.stderr.on("data", (b: Buffer) => (errText += b.toString()));
    p.on("error", (e) => fail(new Error(`ffmpeg 沒辦法執行：${e.message}`)));
    p.on("close", (code) => {
      if (code !== 0) return fail(new Error(`ffmpeg 解不開這個檔案（結束碼 ${code}）：${errText.trim().split("\n").slice(-2).join(" ")}`));
      const buf = Buffer.concat(chunks);
      const f = new Float32Array(Math.floor(buf.length / 4));
      new Uint8Array(f.buffer).set(buf.subarray(0, f.length * 4));
      ok(f);
    });
  });
}

export const nodeAudio: AudioTools = {
  hasFfmpeg: () => !spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error,
  probe(path) {
    const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path], { encoding: "utf8" });
    const n = Number(String(r.stdout ?? "").trim());
    return r.error || !Number.isFinite(n) || n <= 0 ? null : n;
  },
  async decode(path, duration, ranges) {
    if (!ranges?.length || duration == null) return ffmpegPcm(path, null, null);
    // 只解選的範圍，放回整集時間軸；沒解的地方是 0（大陣列沒寫到的部分不會真的佔記憶體）
    const all = new Float32Array(Math.ceil(duration * TARGET_SAMPLE_RATE) + TARGET_SAMPLE_RATE);
    for (const r of ranges) {
      const from = Math.max(0, r.start - RANGE_PAD);
      const to = Math.min(duration, r.end + RANGE_PAD);
      const pcm = await ffmpegPcm(path, from, to - from);
      const at = Math.round(from * TARGET_SAMPLE_RATE);
      all.set(pcm.subarray(0, Math.max(0, all.length - at)), at);
    }
    return all;
  },
};

// ---------- 名詞、腳本、人名 ----------

export type EpisodeContext = { names: string[]; terms: string[]; brands: string[]; replacements: [string, string][]; scriptSummary?: string; notes: string[] };

/** 名詞檔（字幕台匯出的 JSON 或 CSV）轉成名詞表；讀不懂的格式退回只讀人名欄 */
export function glossaryFromFile(text: string): { glossary: Glossary; entries: GlossaryEntry[]; note?: string } {
  const p = parseGlossaryFile(text);
  const glossary = Object.fromEntries(GROUPS.map((g) => [g, ""])) as Glossary;
  if (p.error || !p.entries.length) {
    const forms = parseNameList(text).flatMap((n) => n.forms);
    glossary.people = forms.join("\n");
    return { glossary, entries: forms.map((zh) => ({ group: "people", zh, ms: "", misheard: [] })), note: `名詞檔不是字幕台匯出的格式${p.error ? `（${p.error}）` : ""}，只讀了 ${forms.length} 個名字。` };
  }
  for (const g of GROUPS) glossary[g] = p.entries.filter((e) => e.group === g).map((e) => formatEntryLine(e)).join("\n");
  return { glossary, entries: p.entries, ...(p.skipped.length ? { note: `名詞檔有 ${p.skipped.length} 行沒有讀進來。` } : {}) };
}

/** 照網站的方式組這集的名詞：這集人名在前、再來腳本確認的詞、最後名詞表 */
export async function episodeContext(a: Pick<CliArgs, "glossary" | "script" | "names">, read: (p: string) => Uint8Array, exists: (p: string) => boolean): Promise<EpisodeContext> {
  const notes: string[] = [];
  const text = (p: string) => decodeText(read(p));
  let glossary = Object.fromEntries(GROUPS.map((g) => [g, ""])) as Glossary;
  let entries: GlossaryEntry[] = [];
  if (a.glossary) {
    if (!exists(a.glossary)) throw new Error(`找不到名詞檔 ${a.glossary}`);
    const g = glossaryFromFile(text(a.glossary));
    glossary = g.glossary;
    entries = g.entries;
    if (g.note) notes.push(g.note);
  }
  const namesRaw = a.names ? (exists(a.names) ? text(a.names) : a.names) : "";
  const names = episodeNames(namesRaw);
  let script = null;
  if (a.script) {
    if (!exists(a.script)) throw new Error(`找不到腳本 ${a.script}`);
    const ext = extname(a.script).toLowerCase();
    if (ext === ".pdf") throw new Error("PDF 的文字讀不準（尤其是中文），請把腳本存成 .txt、.md 或 .docx 再給。");
    const body = ext === ".docx" ? await readDocx(read(a.script)) : text(a.script);
    script = newScript(body, basename(a.script), glossary);
  }
  const scriptTerms = script?.terms ?? [];
  const rules = glossaryRules(glossary, mergeTerms(names, scriptTerms));
  const sttTerms = mergeTerms([...names, ...scriptTerms], rules.terms);
  const fields = episodeScriptFields(sttTerms, script);
  const people = entries.filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms, ...e.misheard]).filter(Boolean);
  return {
    names: [...new Set([...names, ...people])],
    terms: fields.terms,
    brands: entries.filter((e) => e.group === "brands").map((e) => e.zh),
    replacements: rules.replacements,
    ...(fields.scriptSummary ? { scriptSummary: fields.scriptSummary } : {}),
    notes,
  };
}

// ---------- 主程式 ----------

export type CliIo = {
  env: Record<string, string | undefined>;
  readBytes: (p: string) => Uint8Array;
  exists: (p: string) => boolean;
  write: (p: string, s: string) => void;
  out: (s: string) => void;
  err: (s: string) => void;
  audio: AudioTools;
  /** 測試時注入假的 fetch；正式跑用全域 fetch */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** web 資料夾（找 .env.local、package.json） */
  webDir: string;
  createdAt?: string;
  toTraditional?: ((s: string) => string) | null;
};

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const nodeIo = (): CliIo => ({
  env: process.env,
  readBytes: (p) => new Uint8Array(readFileSync(p)),
  exists: (p) => existsSync(p),
  write: (p, s) => writeFileSync(p, s),
  out: (s) => console.log(s),
  err: (s) => console.error(s),
  audio: nodeAudio,
  webDir: WEB_DIR,
});

const usdText = (n: number | null) => (n == null ? "價格未知" : n < 0.01 ? "不到 US$0.01" : `US$${n.toFixed(2)}`);
/** 上限照使用者給的寫，不四捨五入（0.001 不要寫成 0.00） */
const budgetText = (n: number) => `US$${n >= 0.01 ? n.toFixed(2) : String(n)}`;

function estimateLines(est: ReturnType<typeof estimateRun>): string[] {
  return [`預估費用（${est.minutes.toFixed(1)} 分鐘）：`, ...est.parts.map((p) => `  ${p.label}：${usdText(p.usd)}`), `  合計${est.total < 0.01 ? "" : "約 "}${usdText(est.total)}${est.unknown.length ? `（${est.unknown.join("、")} 價格未知，沒算進去）` : ""}`];
}

export async function main(argv: string[], io: CliIo = nodeIo()): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    if (parsed.help) {
      io.out(RUN_USAGE);
      return 0;
    }
    io.err(`錯誤：${parsed.error}\n\n${RUN_USAGE}`);
    return 1;
  }
  const a = parsed.args;
  const envPath = a.envFile ?? join(io.webDir, ".env.local");
  let envText: string | null = null;
  if (io.exists(envPath)) envText = decodeText(io.readBytes(envPath));
  else if (a.envFile) {
    io.err(`錯誤：找不到 key 檔 ${a.envFile}`);
    return 1;
  }
  const { keys, from } = loadKeys(io.env, envText);
  const clean = redactor(keys);
  const say = (s: string) => io.err(clean(s));
  try {
    if (!io.exists(a.input)) throw new Error(`找不到檔案 ${a.input}`);
    const isWav = extname(a.input).toLowerCase() === ".wav";
    const ff = io.audio.hasFfmpeg();
    if (!ff && !isWav) {
      io.err(FFMPEG_HELP);
      return 1;
    }

    // 長度和範圍
    let samples: Float32Array | null = null;
    let duration = ff ? io.audio.probe(a.input) : null;
    if (duration == null) {
      samples = ff ? await io.audio.decode(a.input, null, null) : decodeWav(io.readBytes(a.input));
      duration = samples.length / TARGET_SAMPLE_RATE;
    }
    let ranges: TimeRange[] | null = null;
    if (a.ranges) {
      const r = parseRanges(a.ranges, duration);
      if (r.errors.length) throw new Error(r.errors.join(" "));
      ranges = r.ranges.map((x) => ({ start: x.start, end: Math.min(x.end, duration!) }));
    }
    say(`檔案：${basename(a.input)}，長度 ${formatClock(duration)}${ranges ? `，只跑 ${ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}` : "，整集"}`);

    const ctx = await episodeContext(a, io.readBytes, io.exists);
    for (const n of ctx.notes) say(n);
    say(`這集人名 ${ctx.names.length} 個、名詞 ${ctx.terms.length} 個${ctx.scriptSummary ? "、有腳本摘要" : ""}`);

    // 各家服務（缺 key 照網站退回）
    const choice = { main: a.main, noSecond: a.noSecond, noThird: a.noThird, noJudge: a.noJudge, language: a.language, terms: ctx.terms };
    let deps: RunDeps;
    try {
      deps = createDeps(keys, { ...choice, fetch: io.fetch, sleep: io.sleep });
    } catch (e) {
      if (!(e instanceof MissingKeyError)) throw e;
      const envName = ENV_NAMES[a.main === "gemini" ? "google" : "elevenlabs"][0];
      const hint = `${e.message}請在自己電腦設定環境變數 ${envName}，或寫進 web/.env.local（說明見 web/scripts/README.md）${a.main === "elevenlabs" ? "；只有 Gemini 的 key 時可以加 --main gemini" : ""}。`;
      if (!a.dryRun) {
        say(`錯誤：${hint}`);
        return 1;
      }
      say(hint);
      // 只是為了算預估：用一個不會送出去的佔位字串
      deps = createDeps({ ...keys, [a.main === "gemini" ? "google" : "elevenlabs"]: "dry-run-placeholder" }, choice);
    }
    for (const n of deps.notes) say(n);
    for (const [k, f] of Object.entries(from)) say(`  ${k} 的 key：${f}`);

    const est = estimateRun({ duration, ranges }, deps);
    for (const l of estimateLines(est)) say(l);
    say(`花費上限：${budgetText(a.budget)}`);
    if (a.dryRun) {
      io.out(est.total > a.budget ? `預估超過上限，正式跑時不會開始。` : `預估在上限內。拿掉 --dry-run 就會正式跑。`);
      return 0;
    }
    if (est.total > a.budget) {
      say(`預估約 ${usdText(est.total)}，超過上限 ${budgetText(a.budget)}，這次沒有跑。可以縮短 --ranges，或把 --budget 調高。`);
      return 2;
    }

    // 解聲音
    if (!samples) {
      say(ff ? "用 ffmpeg 解成 16 kHz 單聲道…" : "讀 WAV…");
      samples = ff ? await io.audio.decode(a.input, duration, ranges) : decodeWav(io.readBytes(a.input));
    }
    const toTraditional = io.toTraditional === null ? undefined : (io.toTraditional ?? (await loadOpenCc(say)));

    let appVersion = "cli";
    try {
      appVersion = `cli-${JSON.parse(decodeText(io.readBytes(join(io.webDir, "package.json")))).version}`;
    } catch {
      // 讀不到版本就算了
    }
    // 和網站（Transcribe.tsx）組一樣的輸入，走同一個 runPipeline
    const preset = basePreset(a.preset);
    const mixed = a.language === "zh+ms";
    const input: PipelineInput = {
      sourceName: basename(a.input),
      pcm: samples,
      segment: (sample) => optionsFromPreset(preset, sample),
      terms: ctx.terms,
      names: ctx.names,
      brands: ctx.brands,
      replacements: ctx.replacements,
      variants: variantPairs(preset.variants),
      ...(ctx.scriptSummary ? { scriptSummary: ctx.scriptSummary } : {}),
      limits: { msMaxChars: preset.malay?.maxChars },
      mixed,
      toTraditional: !!toTraditional,
      appVersion,
      audioId: { name: basename(a.input), duration },
      settings: {
        preset: a.preset,
        language: a.language,
        mixed,
        diarize: true,
        toTraditional: !!toTraditional,
        names: ctx.names,
        rangesText: a.ranges ?? "",
        cli: true,
        notes: deps.notes,
      },
    };
    let lastLabel = "";
    const run = await runPipeline(input, { ...deps, toTraditional }, {
      ranges,
      budgetUsd: a.budget,
      estimate: { totalUsd: Math.round(est.total * 10000) / 10000, parts: est.parts.map((p) => ({ label: p.label, usd: p.usd })) },
      onProgress: (p) => {
        // 同一步的進度只印一次說明
        if (p.label !== lastLabel) say(p.label);
        lastLabel = p.label;
      },
    });
    const result = io.createdAt ? { ...run.result, createdAt: io.createdAt } : run.result;
    const out = a.out ?? `${basename(a.input).replace(/\.[^.]+$/, "")}.run.json`;
    const json = clean(JSON.stringify(result, null, 2));
    io.write(out, json + "\n");
    reportRun(run, out, say);
    if (!run.main) {
      // 預算連主稿都不夠：結果檔只有設定，沒有句子
      io.out(out);
      return 2;
    }
    if (a.score) {
      if (!io.exists(a.score)) throw new Error(`找不到定稿 ${a.score}`);
      const read = (p: string) => decodeText(io.readBytes(p));
      const names = ctx.names.length ? ctx.names.map((n) => ({ forms: [n] })) : undefined;
      const report = judgeFiles(out, a.score, { read }, { names, toTraditional });
      const reportPath = out.replace(/\.json$/, "") + ".report.md";
      io.write(reportPath, clean(runReportMarkdown(report, { refName: basename(a.score) })) + "\n");
      say(`評分報告寫到 ${reportPath}`);
    }
    io.out(out);
    return run.stopped ? 2 : 0;
  } catch (e) {
    say(`錯誤：${(e as Error)?.message ?? String(e)}`);
    return 1;
  }
}

function reportRun(run: PipelineRun, out: string, say: (s: string) => void) {
  const s = runSummary(run.result);
  const spent = (run.result.settings as { costUsd?: number }).costUsd ?? 0;
  for (const w of run.warnings) say(`注意：${w}`);
  say(`完成：${s.lines} 句，要確認 ${s.needsReview} 句；花費${spent < 0.01 ? "" : "約 "}${usdText(spent)}。`);
  if (run.stopped) say(`中途停了：${run.stopped.message}`);
  say(`結果檔寫到 ${out}（裡面沒有任何 key，可以直接交給我們）。`);
}
