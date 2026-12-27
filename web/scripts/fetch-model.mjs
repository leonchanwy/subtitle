// 建置最後一步：把聽寫模型（SenseVoice，免費、可以轉放）下載、核對、切塊壓縮，放進 dist/listen/，跟網站一起上線。
// 模型兩百多 MB，不進 repo；Cloudflare 一個檔最多 25 MB，所以切塊。下載過的放 node_modules/.cache，下次不用再抓。
// 在 CI 抓不到就讓建置失敗：舊版網站會留著，不會換上一個少了模型的版本。本機抓不到只提醒，網頁會自己把功能收起來。
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import bz2 from "unbzip2-stream";
import { Readable } from "node:stream";

const M = JSON.parse(readFileSync(new URL("../src/lib/sense/model.json", import.meta.url), "utf8"));
export const VERSION = M.version;
const FALLBACK_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";
const PART = 30 * 1024 * 1024;
const LIMIT = 25 * 1024 * 1024;
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** 驗證可選的 HTTPS 模型鏡像網址；不接受非 https、內嵌帳密、查詢字串或無效格式 */
function validHttpsBase(raw) {
  const rawStr = typeof raw === "string" ? raw : "";
  const s = rawStr.trim();
  if (!s || /[?#@\\\x00-\x1f\x7f]/.test(rawStr)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, "");
}

/** 回傳依序嘗試的模型下載網址：若有合法 MODEL_BASE_URL 先試鏡像，再退回 GitHub Releases */
export function modelUrls(name, env = process.env, warn = console.warn) {
  const raw = env?.MODEL_BASE_URL;
  const fallback = `${FALLBACK_BASE}/${name}.tar.bz2`;
  const list = [];
  if (typeof raw === "string" && raw.trim()) {
    const base = validHttpsBase(raw);
    if (base) list.push(`${base}/${name}.tar.bz2`);
    else warn("忽略無效的 MODEL_BASE_URL（僅接受不含帳密與參數的 https:// 網址），改用 GitHub Releases。");
  }
  list.push(fallback);
  return [...new Set(list)];
}

/** 日誌用來源標籤，只顯示 origin 避免洩漏路徑或參數 */
function sourceLabel(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "unknown";
  }
}

/** 把錯誤訊息裡的網址、帳密與查詢參數遮蔽，避免路徑或憑證外洩進日誌 */
export function redactUrls(msg) {
  return String(msg ?? "")
    .replace(/\b[a-z][a-z0-9+.-]{0,15}:\/\/\S+/gi, "<url>")
    .replace(/(^|[\s(['"<])\/\/[^\s/]\S*/g, "$1<url>")
    .replace(/(^|[\s(['"<])[^\s@()[\]'"<>]+@[^\s@()[\]'"<>]+\S*/g, "$1<url>")
    .replace(/([?&])[a-z0-9_.~%-]+=[^\s&#]*/gi, "$1<redacted>");
}

/** 從 tar 裡拿出要的檔案 */
function untar(tar, wanted) {
  const out = {};
  for (let p = 0; p + 512 <= tar.length; ) {
    const head = tar.subarray(p, p + 512);
    const name = head.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    if (name.split(/[\\/]/).includes("..")) throw new Error("壓縮檔包含不安全路徑");
    const typeflag = String.fromCharCode(head[156]);
    if (typeflag !== "0" && typeflag !== "\0" && typeflag !== "5") throw new Error("壓縮檔包含不支援的檔案類型");
    const rawSize = head.subarray(124, 136).toString("latin1").replace(/\0.*$/s, "");
    const trimmedSize = rawSize.trim();
    if (!/^[0-7]*$/.test(trimmedSize)) throw new Error("壓縮檔格式錯誤");
    const size = trimmedSize ? parseInt(trimmedSize, 8) : 0;
    if (!Number.isFinite(size) || size < 0 || p + 512 + size > tar.length) throw new Error("壓縮檔格式錯誤");
    const base = name.split("/").pop();
    if (typeflag !== "5" && wanted.includes(base)) out[base] = tar.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

/** 系統有 bzip2 就用它（快很多），沒有才用 JS 解 */
export function bunzip(data, { spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let fellBack = false;
    const ok = (buf) => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const collect = (stream, onEnd) => {
      const out = [];
      stream.on("data", (c) => out.push(c)).on("end", () => onEnd(Buffer.concat(out))).on("error", fail);
    };
    const js = () => {
      if (fellBack || settled) return;
      fellBack = true;
      const s = bz2();
      collect(s, ok);
      Readable.from((function* () { for (let i = 0; i < data.length; i += 1 << 20) yield data.subarray(i, i + (1 << 20)); })()).pipe(s);
    };
    if (process.env.NO_BZIP2) return js();
    const p = spawnImpl("bzip2", ["-dc"], { stdio: ["pipe", "pipe", "ignore"] });
    let out = null;
    let stdoutDone = false;
    let closed = false;
    const finish = () => {
      if (fellBack || settled || !stdoutDone || !closed) return;
      ok(out);
    };
    p.on("error", js);
    p.on("close", (code, signal) => {
      if (fellBack) return;
      if (code !== 0 || signal) {
        return fail(new Error(`bzip2 解壓失敗（${signal ? `signal ${signal}` : `exit ${code}`}）`));
      }
      closed = true;
      finish();
    });
    p.on("spawn", () => {
      collect(p.stdout, (buf) => {
        out = buf;
        stdoutDone = true;
        finish();
      });
      p.stdin.on("error", () => {});
      p.stdin.end(data);
    });
  });
}

export async function download(
  urls = modelUrls(M.name),
  { fetchImpl = fetch, retryDelayMs = 3000, expectedSha = { model: M.sha256, tokens: M.tokensSha256 }, log = console.log, warn = console.warn } = {},
) {
  let last;
  for (let u = 0; u < urls.length; u++) {
    const url = urls[u];
    const isFallback = u === urls.length - 1;
    const retries = urls.length > 1 && !isFallback ? 2 : 4;
    const label = `${isFallback ? "fallback" : "primary mirror"} (${sourceLabel(url)})`;
    for (let i = 0; i < retries; i++) {
      try {
        const r = await fetchImpl(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const f = untar(await bunzip(Buffer.from(await r.arrayBuffer())), ["model.int8.onnx", "tokens.txt"]);
        if (!f["model.int8.onnx"] || !f["tokens.txt"]) throw new Error("壓縮檔缺少必要檔案");
        if (sha(f["model.int8.onnx"]) !== expectedSha.model || sha(f["tokens.txt"]) !== expectedSha.tokens) throw new Error("下載的模型和預期的不一樣");
        log(`聽寫模型下載成功：${label}`);
        return f;
      } catch (e) {
        last = e;
        if (i + 1 < retries && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs * (i + 1)));
      }
    }
    if (!isFallback) warn(`聽寫模型來源失敗，改試下一個來源：${label}（${redactUrls(last?.message ?? last)}）`);
  }
  throw last ?? new Error("沒有可用的模型下載來源");
}

/** 上次留下的齊不齊：少一塊、大小不對、或是舊的寫法，就重新下載 */
function complete(dir) {
  try {
    const { parts } = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    return parts.some((p) => p.name === "tokens.json") && parts.every((p) => statSync(join(dir, p.name)).size === p.bytes);
  } catch {
    return false;
  }
}

export async function build(dist, cache, opts) {
  const ready = join(cache, VERSION);
  if (!complete(ready)) {
    const f = await download(modelUrls(M.name, process.env, opts?.warn), opts);
    const tmp = `${ready}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const model = f["model.int8.onnx"];
    const parts = [];
    for (let i = 0; i * PART < model.length; i++) {
      const gz = gzipSync(model.subarray(i * PART, (i + 1) * PART), { level: 6 });
      if (gz.length > LIMIT) throw new Error(`第 ${i} 塊壓完還有 ${gz.length} bytes，超過 Cloudflare 的上限`);
      const name = `p${String(i).padStart(2, "0")}.bin`;
      writeFileSync(join(tmp, name), gz);
      parts.push({ name, bytes: gz.length });
    }
    const tokens = f["tokens.txt"].toString("utf8").split("\n").filter(Boolean).map((l) => l.slice(0, l.lastIndexOf(" ")));
    const words = JSON.stringify(tokens);
    writeFileSync(join(tmp, "tokens.json"), words);
    parts.push({ name: "tokens.json", bytes: Buffer.byteLength(words) });
    writeFileSync(join(tmp, "manifest.json"), JSON.stringify({ version: VERSION, model: "SenseVoiceSmall", source: "https://github.com/FunAudioLLM/SenseVoice", license: "FunASR Model Open Source License Agreement 1.1", converted: "k2-fsa/sherpa-onnx", size: model.length, sha256: M.sha256, parts }));
    rmSync(ready, { recursive: true, force: true });
    renameSync(tmp, ready);
  }
  cpSync(ready, join(dist, "listen", VERSION), { recursive: true });
  const m = JSON.parse(readFileSync(join(ready, "manifest.json"), "utf8"));
  return m.parts.reduce((n, p) => n + p.bytes, 0);
}

const isEntry = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isEntry) {
  const t = Date.now();
  try {
    const n = await build("dist", join("node_modules", ".cache", "listen"));
    console.log(`聽寫模型放好了：下載量 ${(n / 1024 / 1024).toFixed(0)} MB，花 ${((Date.now() - t) / 1000).toFixed(0)} 秒`);
  } catch (e) {
    console.error(`聽寫模型抓不到：${redactUrls(e?.message ?? e)}`);
    if (process.env.CI || process.env.WORKERS_CI) process.exit(1);
  }
}
