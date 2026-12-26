// 命令列版流程（web/scripts/run-pipeline.mjs 會載入這個檔案）：在自己電腦上跑一段，輸出和網站測試模式一樣的結果檔。
// key 只從自己電腦的環境變數或 web/.env.local 讀，不會寫進結果檔、報告或錯誤訊息。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TARGET_SAMPLE_RATE } from "../lib/audio";
import { type Glossary, type GlossaryEntry, GROUPS, episodeNames, formatEntryLine, glossaryRules, parseGlossaryFile, defaultGlossary, glossaryEntries } from "../lib/glossary";
import { type KeySet, MissingKeyError, type RunDeps, createDeps, estimateRun, type FlowPlan, PLAN_LABEL, pickPlan } from "../lib/pipeline/deps";
import { type PipelineInput, type PipelineRun, expandTranscript, finishLines, runPipeline } from "../lib/pipeline/run";
import { readThrough } from "../lib/pipeline/readthrough";
import { judgeUsageRow } from "../lib/pipeline/judge";
import type { ChunkResult } from "../lib/transcribe";
import { loadTranscriptTraditional } from "../lib/zhConvert";
import { CCY_COLOR } from "../lib/translator";
import { MISSING, exportIssues, linesToSrt, lockNew } from "../lib/pipeline/lock";
import { type TranslateTarget, keepWords, planTranslation, translateLines } from "../lib/pipeline/translate";
import { translationSetup } from "../lib/pipeline/translateSetup";
import { malayBudget } from "../lib/checks";
import { lockedSystemPrompt } from "../lib/zhms";
import { type PresetId, PRESET_IDS, basePreset, writingOf, wordingRules, getPreset, optionsFromPreset, variantPairs, applyVariants } from "../lib/presets";
import { type TimeRange, formatClock, parseRanges } from "../lib/ranges";
import { runSummary } from "../lib/pipeline/runResult";
import { runReportMarkdown } from "../lib/runScore";
import { parseNameList } from "../lib/score";
import {
  type ScriptAiProvider,
  type ScriptAiResult,
  type ScriptState,
  SCRIPT_CLAUDE_MODEL,
  SCRIPT_GEMINI_MODEL,
  applyScriptAi,
  confirmedPeople,
  decodeText,
  episodeScriptFields,
  mergeTerms,
  newScript,
  organizeScript,
  readDocx,
  scriptAiCost,
} from "../lib/script";
import { llmCost, lockedTranslateCost, translateLinesCost, readCostFor } from "../lib/cost";
import { DEFAULT_TRANSLATE_MODEL, setClientOverridesForTests } from "../lib/llm";
import { defaultLanguage } from "../lib/lang";
import { tidyNotes } from "../lib/notes";
import type { LineRecord, RunResult } from "../lib/pipeline/types";
import { judgeFiles, loadOpenCc } from "./judgeCli";

export const RUN_USAGE = `用法：node web/scripts/run-pipeline.mjs 音訊或影片檔 [選項]

  --ranges "9:00-11:00,23:20-26:20"   只跑這幾段（不給就整集）
  --glossary 名詞檔.json 或 .csv        Audit 網頁版匯出的專有名詞檔
  --script 腳本.txt／.md／.docx        這集的腳本（只抽名詞和摘要，不會照腳本改字幕）
  --episode-notes 文字稿.txt／.md／.docx 這集的剪輯腳本或現場文字稿，整份給寫字幕的模型看，猜聽錯的字用
                                        （最準確、平衡才有；不寫進結果檔）
  --plan best                           怎麼定案（CCY 長影片預設 best；缺 key 時自動換）：
                                        best  最準確：兩家轉錄，GPT-6.3 Astra 聽著聲音直接寫出全中文版
                                        saver 平衡：價錢約三分之一，只用主稿，Gemini 聽著聲音直接寫出全中文版
                                        steps 分步的流程：重聽、Claude 判斷、通讀，先出原話版；全中文版另外用 --translate 翻
  --flex                                不趕時間：平衡的 Gemini 走半價慢速通道（要付費額度；滿了自動改走原價）
  --organize-script                     腳本再用便宜模型整理名詞和摘要（和網站的「AI 整理」一樣；要和 --script 一起用）
  --names "阿明,Aisyah"                  這集人名（也可以給一個檔案，一行或逗號分開）
  --budget 3                            花費上限（美元，預設 3）。預估就超過不跑，執行中超過就停
  --dry-run                             只算預估費用，不呼叫任何服務
  --out 結果檔.json                     結果檔放哪裡（預設：影片檔名.run.json，放在目前資料夾）
  --srt 字幕.srt                        另外存一份 SRT（給 Premiere 面板或其他程式接）
  --score 定稿.srt                      跑完直接和定稿比，寫出報告（結果檔名.report.md）
  --preset ccy-long                     斷句風格：${PRESET_IDS.join("、")}
  --writing zh                          寫法：zh 全部寫成中文、general 講什麼寫什麼、ccy 照 CCY 定稿（不給就照斷句風格）
  --language zh+ms                      語言：zh+ms 華馬混講（預設）、zh、ms、en
  --main elevenlabs                     主稿：elevenlabs（預設）或 gemini
  --reuse 結果檔.json                   用這個結果檔裡存的主稿和對照，不再付轉錄費（只重跑斷句、重聽、判斷）
  --rejudge                             和 --reuse 一起用：連第三家和重聽的結果也沿用，只重新判斷
  --third-diverge                       第三家（GPT Transcribe）只聽有分歧的片段（預設整段都聽，比較準）
  --no-second / --no-third / --no-listen / --no-judge
                                        關掉對照、第三家、重聽、Opus 判斷（後兩個只有 steps 有）
  --listener openai                     （steps）重聽用哪一家：openai（GPT-6.3 Astra，預設）或 gemini（Gemini 3.8 Flash）
  --translate zh                        判斷完接著做全中文版（zh）或雙語（bilingual，中文加馬來文），再一起評分
                                        （ccy-long 的 best、saver 本來就寫全中文版，只有要馬來文時才需要 bilingual）
  --keep                                和 --reuse、--translate 一起用：句子照結果檔，不重跑，只翻譯
  --reread                              和 --reuse 一起用：不重新轉錄、不重新判斷，只把整集通讀一遍改同音字和名詞
                                        （跑完才補人名時用，很便宜；加 --translate 只重翻改過的句子）
  --env-file 路徑                       key 檔（預設 web/.env.local）

key 從你自己電腦的環境變數讀：ELEVENLABS_API_KEY、GEMINI_API_KEY、OPENAI_API_KEY、ANTHROPIC_API_KEY，
或寫在 web/.env.local（這個檔案不會進 git）。不要把 key 貼到任何對話、文件或 repo。`;

export type CliArgs = {
  input: string;
  ranges: string | null;
  glossary: string | null;
  script: string | null;
  organizeScript: boolean;
  episodeNotes: string | null;
  names: string | null;
  budget: number;
  dryRun: boolean;
  out: string | null;
  score: string | null;
  /** 另外輸出 SRT（給 Premiere 面板、其他程式接） */
  srt: string | null;
  preset: PresetId;
  /** 寫法；null 是照斷句風格 */
  writing: "ccy" | "zh" | "general" | null;
  language: string;
  main: "elevenlabs" | "gemini";
  noSecond: boolean;
  noThird: boolean;
  noJudge: boolean;
  envFile: string | null;
  reuse: string | null;
  rejudge: boolean;
  thirdDiverge: boolean;
  noListen: boolean;
  listener: "openai" | "gemini" | null;
  listenThinking: Effort | null;
  judgeEffort: Effort | null;
  translate: TranslateTarget | null;
  keep: boolean;
  /** 和 --reuse 一起用：句子照結果檔，只重做整集通讀 */
  reread: boolean;
  /** 用哪個方案定案；null 是照有哪些 key 自動選 */
  plan: FlowPlan | null;
  /** 平衡的方案走 Gemini 半價慢速通道 */
  flex: boolean;
};

type Effort = "low" | "medium" | "high";

export const DEFAULT_BUDGET = 3;
const LANGS = ["zh+ms", "zh", "ms", "en", ""];

export function parseArgs(argv: string[]): { ok: true; args: CliArgs } | { ok: false; error: string; help?: boolean } {
  const a: Omit<CliArgs, "input"> = { writing: null, ranges: null, glossary: null, script: null, organizeScript: false, episodeNotes: null, names: null, budget: DEFAULT_BUDGET, dryRun: false, out: null, score: null, srt: null, preset: "ccy-long", language: "auto", main: "elevenlabs", noSecond: false, noThird: false, noJudge: false, envFile: null, reuse: null, rejudge: false, thirdDiverge: false, noListen: false, listener: null, listenThinking: null, judgeEffort: null, translate: null, keep: false, reread: false, plan: null, flex: false };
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
        case "--organize-script":
          a.organizeScript = true;
          break;
        case "--episode-notes":
          a.episodeNotes = val("文字稿檔");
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
        case "--srt":
          a.srt = val("SRT 要存的檔名");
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
        case "--writing": {
          const v = val("寫法");
          if (v !== "zh" && v !== "general" && v !== "ccy") return { ok: false, error: `--writing 只能是 zh、general、ccy，收到「${v}」` };
          a.writing = v;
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
        case "--reuse":
          a.reuse = val("結果檔（上次跑出來的 .run.json）");
          break;
        case "--rejudge":
          a.rejudge = true;
          break;
        case "--third-diverge":
          a.thirdDiverge = true;
          break;
        case "--no-listen":
          a.noListen = true;
          break;
        case "--listener": {
          const v = val("openai 或 gemini");
          if (v !== "openai" && v !== "gemini") return { ok: false, error: `--listener 只能是 openai 或 gemini，收到「${v}」` };
          a.listener = v;
          break;
        }
        case "--listen-thinking":
        case "--judge-effort": {
          const v = val("low、medium 或 high");
          if (v !== "low" && v !== "medium" && v !== "high") return { ok: false, error: `${x} 只能是 low、medium 或 high，收到「${v}」` };
          if (x === "--judge-effort") a.judgeEffort = v;
          else a.listenThinking = v;
          break;
        }
        case "--translate": {
          const v = val("zh 或 bilingual");
          if (v !== "zh" && v !== "bilingual") return { ok: false, error: `--translate 只能是 zh 或 bilingual，收到「${v}」` };
          a.translate = v;
          break;
        }
        case "--reread":
          a.reread = true;
          break;
        case "--keep":
          a.keep = true;
          break;
        case "--plan": {
          const v = val("best、saver 或 steps");
          if (v !== "best" && v !== "saver" && v !== "steps") return { ok: false, error: `--plan 只能是 best、saver 或 steps，收到「${v}」` };
          a.plan = v;
          break;
        }
        case "--flex":
          a.flex = true;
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
  if (a.flex && a.plan !== "saver") return { ok: false, error: "--flex 要和 --plan saver 一起用（只有 Gemini 有半價慢速通道）" };
  if (files.length !== 1) return { ok: false, error: files.length ? `只能給一個音訊或影片檔，收到 ${files.length} 個` : "要給一個音訊或影片檔" };
  if (a.organizeScript && !a.script) return { ok: false, error: "--organize-script 要和 --script 一起用（整理的是腳本）" };
  if (a.reread && !a.reuse) return { ok: false, error: "--reread 要和 --reuse 一起用（通讀結果檔裡的句子）" };
  if (a.keep && !(a.reuse && a.translate)) return { ok: false, error: "--keep 要和 --reuse、--translate 一起用（只翻譯結果檔裡的句子）" };
  // 這幾個選項只有分步的流程有：沒指定方案就用分步，指定了別的方案就說清楚
  const stepsOnly = [a.noJudge && "--no-judge", a.noListen && "--no-listen", a.listener && "--listener", a.judgeEffort && !a.reread && "--judge-effort", a.thirdDiverge && "--third-diverge"].filter(Boolean);
  if (stepsOnly.length && a.plan && a.plan !== "steps") return { ok: false, error: `${stepsOnly.join("、")} 只能和 --plan steps 一起用` };
  if (stepsOnly.length) a.plan = "steps";
  if (a.episodeNotes && (a.plan === "steps" || a.keep || a.reread)) return { ok: false, error: "--episode-notes 只有一次寫定稿（--plan best 或 saver）用得到" };
  if (a.ranges) {
    const r = parseRanges(a.ranges);
    if (r.errors.length) return { ok: false, error: r.errors.join(" ") };
  }
  // 沒給就照風格，和網站一樣
  if (a.language === "auto") a.language = defaultLanguage(a.preset);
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
    if (id === "fmt ") {
      if (size < 16 || o + 24 > bytes.length) throw new Error("WAV 檔頭格式不完整。");
      fmt = { format: dv.getUint16(o + 8, true), channels: dv.getUint16(o + 10, true), rate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
    }
    if (id === "data") data = { off: o + 8, len: Math.min(size, bytes.length - o - 8) };
    o += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV 檔缺少 fmt 或 data 區段。");
  const { channels, rate, bits } = fmt;
  if (channels < 1 || channels > 64 || rate <= 0 || rate > 768000) throw new Error("WAV 檔的聲道數或取樣率不正確。");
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

/** 寫進字幕的簡轉繁：和網站用同一個（看前後文）。評分時比對用的是 loadOpenCc，那個只動一定是簡體的字 */
async function writeTraditional(io: Pick<CliIo, "toTraditional">, say: (s: string) => void): Promise<((s: string) => string) | undefined> {
  if (io.toTraditional !== undefined) return io.toTraditional ?? undefined;
  return loadTranscriptTraditional().catch(() => (say("（沒有載入簡轉繁，寫出來可能有簡體字。在 web 資料夾跑 npm install 可以解決。）"), undefined));
}

/** 範圍前後多解幾秒，第三家重聽和斷句碰到範圍邊緣時有聲音可用 */
const RANGE_PAD = 15;

/** 和瀏覽器一樣：聲音晚開始就在前面補靜音（不然整份字幕會早那幾秒）；左右聲道平均，不要加大到破音 */
const MONO = `aresample=${TARGET_SAMPLE_RATE}:async=1:first_pts=0:ochl=mono:rematrix_maxval=1`;

function ffmpegPcm(path: string, from: number | null, len: number | null): Promise<Float32Array> {
  return new Promise((ok, fail) => {
    const inputPath = resolve(path);
    const args = ["-nostdin", "-v", "error", ...(from != null ? ["-ss", String(from)] : []), "-i", inputPath, ...(len != null ? ["-t", String(len)] : []), "-vn", "-af", MONO, "-f", "f32le", "pipe:1"];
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
    const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", resolve(path)], { encoding: "utf8" });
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

export type EpisodeContext = {
  /** 給旗標和第三家的人名：這集人名、名詞表的人名、腳本確認的人名（和網站的 flagNames 一樣） */
  names: string[];
  /** 評分用的人名：只有使用者給的這集人名和名詞表的人名，不含腳本找到的（開不開 --organize-script 都用同一份比） */
  scoreNames: string[];
  /** 這集的人名，只有正確的寫法：交給翻譯用 */
  episodeNames: string[];
  terms: string[];
  brands: string[];
  replacements: [string, string][];
  scriptSummary?: string;
  /** 摘要是誰做的：模型名稱或 program（和網站結果檔的 scriptSummaryBy 一樣） */
  scriptSummaryBy?: string;
  notes: string[];
};

/** 讀好的名詞檔、這集人名、腳本（還沒組成這集的名詞） */
export type EpisodeInputs = { glossary: Glossary; entries: GlossaryEntry[]; names: string[]; script: ScriptState | null; notes: string[] };

/** 名詞檔（Audit 網頁版匯出的 JSON 或 CSV）轉成名詞表；讀不懂的格式退回只讀人名欄 */
export function glossaryFromFile(text: string): { glossary: Glossary; entries: GlossaryEntry[]; note?: string } {
  const p = parseGlossaryFile(text);
  const glossary = Object.fromEntries(GROUPS.map((g) => [g, ""])) as Glossary;
  if (p.error || !p.entries.length) {
    const forms = parseNameList(text).flatMap((n) => n.forms);
    glossary.people = forms.join("\n");
    return { glossary, entries: forms.map((zh) => ({ group: "people", zh, ms: "", misheard: [] })), note: `名詞檔不是 Audit 網頁版匯出的格式${p.error ? `（${p.error}）` : ""}，只讀了 ${forms.length} 個名字。` };
  }
  for (const g of GROUPS) glossary[g] = p.entries.filter((e) => e.group === g).map((e) => formatEntryLine(e)).join("\n");
  return { glossary, entries: p.entries, ...(p.skipped.length ? { note: `名詞檔有 ${p.skipped.length} 行沒有讀進來。` } : {}) };
}

/** 讀名詞檔、這集人名、腳本（腳本只用程式抽詞，不花錢） */
export async function loadEpisodeInputs(a: Pick<CliArgs, "glossary" | "script" | "names"> & { preset?: PresetId }, read: (p: string) => Uint8Array, exists: (p: string) => boolean): Promise<EpisodeInputs> {
  const notes: string[] = [];
  const text = (p: string) => decodeText(read(p));
  // 沒給名詞檔就用這個風格的預設名單，和網站一樣（少了它，「種族奇事」會寫成「種族歧視」）
  let glossary = a.preset ? defaultGlossary(a.preset) : (Object.fromEntries(GROUPS.map((g) => [g, ""])) as Glossary);
  let entries: GlossaryEntry[] = glossaryEntries(glossary);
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
  return { glossary, entries, names, script, notes };
}

/** 整份文字稿：和網站從 Premiere 帶來的那份用同一個整理（notes.ts） */
async function readEpisodeNotes(path: string, io: Pick<CliIo, "readBytes" | "exists">): Promise<string> {
  if (!io.exists(path)) throw new Error(`找不到文字稿 ${path}`);
  const ext = extname(path).toLowerCase();
  if (ext === ".pdf") throw new Error("PDF 的文字讀不準（尤其是中文），請把文字稿存成 .txt、.md 或 .docx 再給。");
  const text = tidyNotes(ext === ".docx" ? await readDocx(io.readBytes(path)) : decodeText(io.readBytes(path)));
  if (!text) throw new Error(`文字稿 ${path} 裡沒有字`);
  return text;
}

/** 照網站的方式組這集的名詞：這集人名在前、再來腳本確認的詞、最後名詞表。script 有給時用它取代 inputs.script（例如 AI 整理過的） */
export function contextFrom(inputs: EpisodeInputs, script: ScriptState | null = inputs.script): EpisodeContext {
  const { glossary, entries, names } = inputs;
  const scriptTerms = script?.terms ?? [];
  const rules = glossaryRules(glossary, mergeTerms(names, scriptTerms));
  const sttTerms = mergeTerms([...names, ...scriptTerms], rules.terms);
  const fields = episodeScriptFields(sttTerms, script);
  const people = entries.filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms, ...e.misheard]).filter(Boolean);
  const scoreNames = [...new Set([...names, ...people])];
  return {
    names: [...new Set([...names, ...(script ? confirmedPeople(script) : []), ...people].map((n) => n.trim()).filter(Boolean))],
    scoreNames,
    episodeNames: [...new Set([...names, ...(script ? confirmedPeople(script) : [])].map((n) => n.trim()).filter(Boolean))],
    terms: fields.terms,
    brands: [...new Set(entries.filter((e) => e.group === "brands").flatMap((e) => [e.zh, e.ms]).filter(Boolean))],
    replacements: rules.replacements,
    ...(fields.scriptSummary ? { scriptSummary: fields.scriptSummary, scriptSummaryBy: script?.summaryBy ?? "program" } : {}),
    notes: inputs.notes,
  };
}

// ---------- 重用轉錄結果（--reuse） ----------

export type Reused = { main: ChunkResult; second: ChunkResult | null; ranges: TimeRange[] | null; lines: LineRecord[] };

/**
 * 從結果檔讀回主稿和對照。want 是這次要跑的範圍（沒給就照結果檔的範圍）：
 * 一定要在結果檔跑過的範圍裡，多出來的字先拿掉。服務和這次不同家時丟錯（時間和寫法會對不上）。
 */
export function reuseFrom(text: string, want: TimeRange[] | null, o: { main: string; second: string | null }): Reused {
  let raw: { episode?: { ranges?: TimeRange[] | null; lines?: LineRecord[] }; settings?: { ranges?: TimeRange[] | null; transcripts?: { main?: unknown; second?: unknown } } };
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("--reuse 的檔案不是結果檔（讀不懂 JSON）。");
  }
  const main = expandTranscript(raw.settings?.transcripts?.main);
  const second = expandTranscript(raw.settings?.transcripts?.second);
  if (!main) throw new Error("--reuse 的結果檔裡沒有存主稿的逐字結果，沒辦法重用。");
  if (main.provider && main.provider !== o.main) throw new Error(`--reuse 的結果檔主稿是 ${main.provider}，這次要用 ${o.main}，不能重用。`);
  const had = raw.settings?.ranges ?? raw.episode?.ranges ?? null;
  const ranges = want ?? had;
  if (want && had && !want.every((w) => had.some((h) => w.start >= h.start - 0.01 && w.end <= h.end + 0.01))) throw new Error("--ranges 超出 --reuse 結果檔跑過的範圍。");
  const cut = (t: ChunkResult): ChunkResult => {
    if (!want) return t;
    const inside = (x: { start: number; end: number }) => want.some((r) => (x.start + x.end) / 2 >= r.start - 0.5 && (x.start + x.end) / 2 <= r.end + 0.5);
    const words = t.words.filter(inside);
    return { ...t, words, segments: t.segments.filter(inside), events: t.events?.filter(inside), text: words.map((w) => w.text).join("") };
  };
  return { main: cut(main), second: second && o.second && (!second.provider || second.provider === o.second) ? cut(second) : null, ranges, lines: raw.episode?.lines ?? [] };
}

// ---------- AI 整理腳本（--organize-script） ----------

export type ScriptAiChoice = { provider: ScriptAiProvider; apiKey: string; model: string; label: string; keyId: keyof KeySet };

/** 和網站的腳本面板一樣：有 Claude 的 key 用 Claude Haiku（最便宜），沒有就用 Gemini Flash-Lite；都沒有回傳 null */
export function scriptAiFor(keys: KeySet): ScriptAiChoice | null {
  if (keys.anthropic) return { provider: "claude", apiKey: keys.anthropic, model: SCRIPT_CLAUDE_MODEL, label: "Claude Haiku", keyId: "anthropic" };
  if (keys.google) return { provider: "gemini", apiKey: keys.google, model: SCRIPT_GEMINI_MODEL, label: "Gemini Flash-Lite", keyId: "google" };
  return null;
}

/** 整理腳本的用量列：Claude 回報 token 時照實際算，Gemini 沒有回報就用預估 */
export function scriptUsageRow(ai: ScriptAiChoice, r: ScriptAiResult, estimate: number | null): RunResult["usage"][number] {
  const cost = r.usage ? llmCost(r.model, r.usage.inputTokens, r.usage.outputTokens) : estimate;
  return {
    provider: ai.provider === "claude" ? "anthropic" : "google",
    model: r.model,
    stage: "script",
    ...(r.usage ? { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens } : {}),
    costUsd: cost == null ? null : Math.round(cost * 1e6) / 1e6,
  };
}

// ---------- 全中文版、雙語（--translate） ----------

/** 鎖定原文、翻譯，把句子和花費寫回結果。翻到一半失敗時保留已經翻好的，寫一行警告 */
async function translateRun(result: RunResult, o: { target: TranslateTarget; apiKey: string; glossary: Glossary; names: string[]; preset: PresetId; spent: number; say: (s: string) => void; fetch?: typeof fetch }): Promise<RunResult> {
  const malay = getPreset("ccy-long").malay!;
  o.say(o.target === "zh" ? "Claude Opus 寫全中文版…" : "Claude Opus 寫中文行和馬來文行…");
  if (o.fetch) setClientOverridesForTests({ fetch: o.fetch });
  try {
    const r = await translateLines(lockNew(result.episode.lines), {
      apiKey: o.apiKey,
      provider: "Claude",
      model: DEFAULT_TRANSLATE_MODEL,
      target: o.target,
      zhRow: "zh",
      fromZh: result.episode.zhMain,
      setup: translationSetup(o.glossary, { preset: o.preset, extraPeople: o.names }),
      budgetOf: (sec) => malayBudget(sec, malay).max,
    });
    o.say(`翻好了：中文行 ${r.asked.zh} 句、馬來文行 ${r.asked.ms} 句送模型${r.costUsd == null ? "" : `，${usdText(r.costUsd)}`}。`);
    const warnings = [...(r.fatalError ? [r.fatalError] : []), ...r.failures.map((f) => `${f.ids.length} 句沒有翻成功：${f.message}`)];
    for (const w of warnings) o.say(`注意：${w}`);
    const costUsd = Math.round((o.spent + (r.costUsd ?? 0)) * 1e6) / 1e6;
    return { ...result, episode: { ...result.episode, lines: r.lines }, usage: [...result.usage, ...r.usage], settings: { ...result.settings, costUsd, translate: o.target, ...(warnings.length ? { translateWarnings: warnings } : {}) } };
  } finally {
    if (o.fetch) setClientOverridesForTests({});
  }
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

/** 翻譯重來一次。一次寫定稿的中文行就是定稿，不能清掉 */
const withoutTranslation = (lines: LineRecord[], zhMain = false): LineRecord[] => lines.map((l) => (zhMain ? { ...l, ms: undefined } : { ...l, zh: undefined, ms: undefined, locked: false }));

/** 翻譯這些句子大約多少錢 */
function keepCost(lines: LineRecord[], target: TranslateTarget, glossary: Glossary, names: string[], preset: PresetId, keepDone = false, zhMain = false): number | null {
  const setup = translationSetup(glossary, { preset, extraPeople: names });
  const fresh = lockNew(keepDone ? lines : withoutTranslation(lines, zhMain));
  return translateLinesCost(DEFAULT_TRANSLATE_MODEL, planTranslation(fresh, { target, zhRow: "zh", keep: keepWords(setup), fromZh: zhMain }), lockedSystemPrompt({ ...setup, fromZh: zhMain }).length);
}

type EstimatePart = { label: string; usd: number | null };

/** 預估：流程各步（estimateRun）前面加上開始前的步驟（例如 AI 整理腳本） */
function estimateLines(est: ReturnType<typeof estimateRun>, before: EstimatePart[] = []): string[] {
  const parts: EstimatePart[] = [...before, ...est.parts];
  const total = parts.reduce((s, p) => s + (p.usd ?? 0), 0);
  const unknown = parts.filter((p) => p.usd == null).map((p) => p.label);
  return [`預估費用（${est.minutes.toFixed(1)} 分鐘）：`, ...parts.map((p) => `  ${p.label}：${usdText(p.usd)}`), `  合計${total < 0.01 ? "" : "約 "}${usdText(total)}${unknown.length ? `（${unknown.join("、")} 價格未知，沒算進去）` : ""}`];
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

    const inputs = await loadEpisodeInputs(a, io.readBytes, io.exists);
    let ctx = contextFrom(inputs);
    const episodeNotes = a.episodeNotes ? await readEpisodeNotes(a.episodeNotes, io) : "";
    if (episodeNotes) say(`這集的文字稿 ${episodeNotes.length.toLocaleString("en-US")} 個字，給寫字幕的模型看。`);
    for (const n of ctx.notes) say(n);
    say(`這集人名 ${ctx.names.length} 個、名詞 ${ctx.terms.length} 個${ctx.scriptSummary ? "、有腳本摘要" : ""}`);

    // AI 整理腳本：開始前先決定用哪一家、算進預估；--dry-run 不呼叫
    const scriptNotes: string[] = [];
    const scriptAi = a.organizeScript && inputs.script ? scriptAiFor(keys) : null;
    if (a.organizeScript && inputs.script && !scriptAi) scriptNotes.push("沒有 Claude 或 Gemini 的 key，不用 AI 整理腳本，只用程式抽到的名詞。");
    const scriptEst = scriptAi && inputs.script ? scriptAiCost(scriptAi.model, inputs.script.text.length) : null;
    const before: EstimatePart[] = scriptAi ? [{ label: `整理腳本 ${scriptAi.label} ${scriptAi.model}`, usd: scriptEst }] : [];
    for (const n of scriptNotes) say(n);

    // 各家服務（缺 key 照網站退回）
    const picked = pickPlan(keys, { want: a.plan });
    if (picked.note) say(picked.note);
    if (episodeNotes && picked.plan === "steps") throw new Error("分步的流程用不到文字稿：請補 OpenAI 或 Gemini 的 key，或拿掉 --episode-notes");
    // CCY 的寫法寫好就是全中文版；一般寫法寫的是原文，要全中文版還是得翻
    const composing = picked.plan !== "steps" && (a.writing ?? writingOf(basePreset(a.preset))) !== "general";
    const choice = { plan: picked.plan, main: a.main, noSecond: a.noSecond, noThird: a.noThird, noJudge: a.noJudge, language: a.language, terms: ctx.terms, thirdDiverge: a.thirdDiverge, noListen: a.noListen, aiBreaks: !!basePreset(a.preset).aiBreaks, ...(a.flex ? { flex: true } : {}), ...(a.listener ? { listener: a.listener } : {}), ...(a.listenThinking ? { listenThinking: a.listenThinking } : {}), ...(a.judgeEffort ? { judgeEffort: a.judgeEffort } : {}) };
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

    let reused: Reused | null = null;
    if (a.reuse) {
      if (!io.exists(a.reuse)) throw new Error(`找不到結果檔 ${a.reuse}`);
      reused = reuseFrom(decodeText(io.readBytes(a.reuse)), ranges, { main: deps.main.provider, second: deps.second?.provider ?? null });
      ranges = reused.ranges;
      say(`重用 ${basename(a.reuse)} 的主稿${reused.second ? "和對照" : ""}，不再付轉錄費。`);
    }

    // 一次寫定稿本來就寫全中文版，只有雙語還要翻馬來文
    const translate = composing && a.translate === "zh" && !a.keep && !a.reread ? null : a.translate;
    if (a.translate && !translate) say(`「${PLAN_LABEL[picked.plan]}」的方案本來就會寫全中文版，不用另外翻。`);
    if (translate && !keys.anthropic) throw new Error("--translate 要有 Claude 的 key。");
    const translateOpts = (spent: number) => ({ target: a.translate!, apiKey: keys.anthropic!, glossary: inputs.glossary, names: ctx.episodeNames, preset: a.preset, spent, say, fetch: io.fetch });
    const score = async (out: string) => {
      if (!a.score) return;
      if (!io.exists(a.score)) throw new Error(`找不到定稿 ${a.score}`);
      const read = (p: string) => decodeText(io.readBytes(p));
      const conv = io.toTraditional === null ? undefined : (io.toTraditional ?? (await loadOpenCc(say)));
      // 評分只用使用者給的人名和名詞表的人名，不含腳本找到的，開不開 --organize-script 都用同一份比
      const names = ctx.scoreNames.length ? ctx.scoreNames.map((n) => ({ forms: [n] })) : undefined;
      const report = judgeFiles(out, a.score, { read }, { names, toTraditional: conv });
      const reportPath = out.replace(/\.json$/, "") + ".report.md";
      io.write(reportPath, clean(runReportMarkdown(report, { refName: basename(a.score) })) + "\n");
      say(`評分報告寫到 ${reportPath}`);
    };

    /** --srt：有馬來文行就雙語（CCY 長影片包深藍字），有寫中文行就全中文，不然就是原話 */
    const writeSrt = (r: RunResult) => {
      if (!a.srt || !r.episode.lines.length) return;
      const lines = lockNew(r.episode.lines);
      const ccy = (a.writing ?? writingOf(basePreset(a.preset))) !== "general";
      const both = a.translate === "bilingual";
      const wrote = !!(r.settings.services as { composer?: unknown } | undefined)?.composer;
      const mode = both ? "bilingual" : a.translate === "zh" || (ccy && wrote) ? "zh" : "source";
      io.write(a.srt, linesToSrt(lines, mode, both && ccy && a.preset === "ccy-long" ? { color: CCY_COLOR } : {}));
      const missing = mode === "source" ? 0 : exportIssues(lines, mode).missing;
      const blank = lines.filter((l) => exportIssues([l], mode).missing).slice(0, 8).map((l) => `${Math.floor(l.start / 60)}:${String(Math.floor(l.start % 60)).padStart(2, "0")}`);
      say(`字幕存到 ${a.srt}（${{ bilingual: "雙語", zh: "全中文", source: "原話" }[mode]}）。${missing ? `注意：有 ${missing} 句還沒翻，檔案裡寫「${MISSING}」（${blank.join("、")}${missing > blank.length ? "…" : ""}），上片前要自己補。` : ""}`);
    };

    // --reread：句子照結果檔，整集通讀一遍；沒改到的句子留著原本的翻譯
    if (a.reread) {
      if (!keys.anthropic) throw new Error("--reread 要有 Claude 的 key。");
      const kept = JSON.parse(decodeText(io.readBytes(a.reuse!))) as RunResult;
      if ((kept.settings.services as { composer?: unknown } | undefined)?.composer) throw new Error("這個結果檔的字幕是一次寫好的，--reread 只通讀分步流程的原話版。要補人名的話，改用 --reuse 加 --rejudge 重寫一次（不用再付轉錄費）。");
      const pairs = variantPairs(basePreset(a.preset).variants);
      const est = readCostFor(kept.episode.lines.length);
      say(`通讀 ${kept.episode.lines.length} 句，預估約 ${usdText(est)}${a.translate ? "，加上改過的句子重新翻譯" : ""}；花費上限：${budgetText(a.budget)}`);
      if (a.dryRun) return 0;
      if (est > a.budget) {
        say("預估超過上限，這次沒有跑。");
        return 2;
      }
      const conv = await writeTraditional(io, say);
      if (io.fetch) setClientOverridesForTests({ fetch: io.fetch });
      const read = await readThrough(kept.episode.lines, { apiKey: keys.anthropic, terms: ctx.terms, scriptSummary: ctx.scriptSummary, toTraditional: conv, ...(a.judgeEffort ? { effort: a.judgeEffort } : {}) }).finally(() => {
        if (io.fetch) setClientOverridesForTests({});
      });
      if (read.failure) throw new Error(`整集通讀沒有完成：${read.failure}`);
      for (const f of read.applied) say(`  ${f.id}：「${f.from}」→「${f.to}」${f.reason ? `（${f.reason}）` : ""}`);
      say(`通讀改了 ${read.applied.length} 處，${usdText(read.usage.costUsd)}。`);
      const touched = new Set(read.applied.map((f) => f.id));
      const lines = finishLines(read.lines, { punct: getPreset(a.preset).punct, variants: pairs }).map((l) =>
        touched.has(l.id) || a.keep ? { ...l, zh: undefined, ms: undefined, locked: false } : l.zh?.text ? { ...l, zh: { ...l.zh, text: applyVariants(l.zh.text, pairs) } } : l,
      );
      const spent = read.usage.costUsd ?? 0;
      let next: RunResult = { ...kept, episode: { ...kept.episode, lines }, usage: [judgeUsageRow(read.usage)], settings: { ...kept.settings, costUsd: spent, names: ctx.scoreNames } };
      if (a.translate) {
        const usd = keepCost(lines, a.translate, inputs.glossary, ctx.episodeNames, a.preset, true) ?? 0;
        if (spent + usd > a.budget) say(`翻譯估計要 ${usdText(usd)}，加上已經花的會超過上限，先不做。`);
        else next = await translateRun(next, translateOpts(spent));
      }
      const out = a.out ?? `${basename(a.reuse!).replace(/(\.run)?\.json$/, "")}-reread.run.json`;
      io.write(out, clean(JSON.stringify(next, null, 2)) + "\n");
      writeSrt(next);
      say(`結果檔寫到 ${out}`);
      await score(out);
      io.out(out);
      return 0;
    }

    // --keep：句子照結果檔，只翻譯、評分
    if (a.keep && a.translate) {
      const kept = JSON.parse(decodeText(io.readBytes(a.reuse!))) as RunResult;
      const n = kept.episode.lines.filter((l) => l.source.trim()).length;
      // 舊的結果檔沒有 zhMain：有 composer 又是 CCY 寫法，中文行就是定稿
      const wrote = kept.settings.writing as string | undefined;
      const zhMain = kept.episode.zhMain ?? (!!(kept.settings.services as { composer?: unknown } | undefined)?.composer && (wrote ? wrote !== "general" : a.preset === "ccy-long"));
      const usd = keepCost(kept.episode.lines, a.translate, inputs.glossary, ctx.episodeNames, a.preset, false, zhMain);
      say(`只翻譯 ${n} 句，預估約 ${usdText(usd)}；花費上限：${budgetText(a.budget)}`);
      if (a.dryRun) return 0;
      if ((usd ?? 0) > a.budget) {
        say("預估超過上限，這次沒有跑。");
        return 2;
      }
      const out = a.out ?? `${basename(a.reuse!).replace(/(\.run)?\.json$/, "")}-${a.translate}.run.json`;
      const fresh: RunResult = { ...kept, episode: { ...kept.episode, ...(zhMain ? { zhMain } : {}), lines: withoutTranslation(kept.episode.lines, zhMain) }, usage: [] };
      const done = await translateRun(fresh, translateOpts(0));
      io.write(out, clean(JSON.stringify(done, null, 2)) + "\n");
      writeSrt(done);
      say(`結果檔寫到 ${out}`);
      await score(out);
      io.out(out);
      return 0;
    }

    // --rejudge 沿用結果檔裡的第三家和重聽；結果檔裡沒有的那一家還是要跑、要算錢
    const hasHeard = (s: "third" | "fourth") => !!reused && a.rejudge && reused.lines.some((l) => l.candidates.some((c) => c.source === s));
    const est = estimateRun({ duration, ranges, reuse: { main: !!reused, second: !!reused?.second, third: hasHeard("third"), heard: hasHeard("fourth") }, notesChars: episodeNotes.length }, deps);
    if (translate) est.parts.push({ stage: translate === "zh" ? "translate-zh" : "translate-ms", label: `${translate === "zh" ? "全中文版" : "中文行和馬來文行"} ${DEFAULT_TRANSLATE_MODEL}`, usd: lockedTranslateCost(est.minutes, translate, DEFAULT_TRANSLATE_MODEL) });
    est.total = est.parts.reduce((s, p) => s + (p.usd ?? 0), 0);
    const estTotal = est.total + (scriptEst ?? 0);
    for (const l of estimateLines(est, before)) say(l);
    say(`花費上限：${budgetText(a.budget)}`);
    if (a.dryRun) {
      io.out(estTotal > a.budget ? `預估超過上限，正式跑時不會開始。` : `預估在上限內。拿掉 --dry-run 就會正式跑。`);
      return 0;
    }
    if (estTotal > a.budget) {
      say(`預估約 ${usdText(estTotal)}，超過上限 ${budgetText(a.budget)}，這次沒有跑。可以縮短 --ranges，或把 --budget 調高。`);
      return 2;
    }

    // AI 整理腳本（和網站腳本面板的「AI 整理」一樣）：失敗就用程式抽到的名詞繼續，寫一行警告
    const priorUsage: RunResult["usage"] = [];
    const scriptWarnings: string[] = [];
    if (scriptAi && inputs.script) {
      say(`${scriptAi.label} 整理這集的腳本…`);
      if (io.fetch) setClientOverridesForTests({ fetch: io.fetch });
      try {
        const r = await organizeScript(inputs.script.text, inputs.script.candidates, { provider: scriptAi.provider, apiKey: scriptAi.apiKey, model: scriptAi.model });
        priorUsage.push(scriptUsageRow(scriptAi, r, scriptEst));
        const organized = applyScriptAi(inputs.script, r);
        ctx = contextFrom(inputs, organized);
        const people = confirmedPeople(organized);
        say(`腳本整理好了：名詞 ${organized.terms.length} 個${people.length ? `，人名 ${people.join("、")}` : ""}${r.summary ? "，有摘要" : ""}。`);
        deps = createDeps(keys, { ...choice, terms: ctx.terms, fetch: io.fetch, sleep: io.sleep });
      } catch (e) {
        const w = `AI 整理腳本失敗，改用程式抽到的名詞：${(e as Error)?.message ?? String(e)}`;
        scriptWarnings.push(w);
        say(`注意：${w}`);
      } finally {
        if (io.fetch) setClientOverridesForTests({});
      }
    }

    // 解聲音
    if (!samples) {
      say(ff ? "用 ffmpeg 解成 16 kHz 單聲道…" : "讀 WAV…");
      samples = ff ? await io.audio.decode(a.input, duration, ranges) : decodeWav(io.readBytes(a.input));
    }
    // 轉錄和寫好的字都用同一個，和網站一樣
    const toTraditional = await writeTraditional(io, say);
    const transcriptTraditional = toTraditional;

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
      style: wordingRules(preset),
      writing: a.writing ?? writingOf(preset),
      collapseRepeats: !!preset.collapseRepeats,
      ...(ctx.scriptSummary ? { scriptSummary: ctx.scriptSummary } : {}),
      ...(episodeNotes ? { episodeNotes } : {}),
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
        names: ctx.scoreNames,
        ...(ctx.scriptSummary ? { scriptSummaryBy: ctx.scriptSummaryBy ?? "program" } : {}),
        ...(a.organizeScript ? { organizeScript: true } : {}),
        ...(episodeNotes ? { episodeNotesChars: episodeNotes.length } : {}),
        rangesText: a.ranges ?? "",
        cli: true,
        ...(a.reuse ? { reusedTranscripts: true } : {}),
        notes: [...deps.notes, ...scriptNotes],
        ...(scriptWarnings.length ? { scriptWarnings } : {}),
      },
    };
    let lastLabel = "";
    const run = await runPipeline(input, { ...deps, toTraditional, ...(transcriptTraditional ? { transcriptTraditional } : {}) }, {
      ranges,
      ...(reused ? { reuse: { main: reused.main, second: reused.second, ...(a.rejudge ? { heard: reused.lines } : {}) } } : {}),
      budgetUsd: a.budget,
      estimate: { totalUsd: Math.round(estTotal * 10000) / 10000, parts: [...before, ...est.parts].map((p) => ({ label: p.label, usd: p.usd })) },
      priorUsage,
      onProgress: (p) => {
        // 同一步的進度只印一次說明
        if (p.label !== lastLabel) say(p.label);
        lastLabel = p.label;
      },
    });
    let result = io.createdAt ? { ...run.result, createdAt: io.createdAt } : run.result;
    if (translate && run.main && !run.stopped) {
      const spent = (result.settings as { costUsd?: number }).costUsd ?? 0;
      const usd = keepCost(result.episode.lines, translate, inputs.glossary, ctx.episodeNames, a.preset, composing, result.episode.zhMain) ?? 0;
      if (spent + usd > a.budget) say(`全中文版估計要 ${usdText(usd)}，加上已經花的會超過上限，先不做。可以之後用 --reuse ${a.out ?? "結果檔"} --keep --translate ${translate} 補。`);
      else result = await translateRun(result, translateOpts(spent));
    }
    const out = a.out ?? `${basename(a.input).replace(/\.[^.]+$/, "")}.run.json`;
    const json = clean(JSON.stringify(result, null, 2));
    io.write(out, json + "\n");
    writeSrt(result);
    reportRun(run, out, say);
    if (!run.main) {
      // 預算連主稿都不夠：結果檔只有設定，沒有句子
      io.out(out);
      return 2;
    }
    await score(out);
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
