// 建置最後一步：把聽寫模型（SenseVoice，免費、可以轉放）下載、核對、切塊壓縮，放進 dist/listen/，跟網站一起上線。
// 模型兩百多 MB，不進 repo；Cloudflare 一個檔最多 25 MB，所以切塊。下載過的放 node_modules/.cache，下次不用再抓。
// 在 CI 抓不到就讓建置失敗：舊版網站會留著，不會換上一個少了模型的版本。本機抓不到只提醒，網頁會自己把功能收起來。
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import bz2 from "unbzip2-stream";
import { Readable } from "node:stream";

const M = JSON.parse(readFileSync(new URL("../src/lib/sense/model.json", import.meta.url), "utf8"));
export const VERSION = M.version;
const URL_ = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${M.name}.tar.bz2`;
const PART = 30 * 1024 * 1024;
const LIMIT = 25 * 1024 * 1024;
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** 從 tar 裡拿出要的檔案 */
function untar(tar, wanted) {
  const out = {};
  for (let p = 0; p + 512 <= tar.length; ) {
    const head = tar.subarray(p, p + 512);
    const name = head.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    const size = parseInt(head.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim() || "0", 8);
    const base = name.split("/").pop();
    if (wanted.includes(base)) out[base] = tar.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

/** 系統有 bzip2 就用它（快很多），沒有才用 JS 解 */
function bunzip(data) {
  return new Promise((resolve, reject) => {
    const collect = (stream) => {
      const out = [];
      stream.on("data", (c) => out.push(c)).on("end", () => resolve(Buffer.concat(out))).on("error", reject);
    };
    const js = () => {
      const s = bz2();
      collect(s);
      Readable.from((function* () { for (let i = 0; i < data.length; i += 1 << 20) yield data.subarray(i, i + (1 << 20)); })()).pipe(s);
    };
    if (process.env.NO_BZIP2) return js();
    const p = spawn("bzip2", ["-dc"], { stdio: ["pipe", "pipe", "ignore"] });
    p.on("error", js);
    p.on("spawn", () => {
      collect(p.stdout);
      p.stdin.on("error", () => {});
      p.stdin.end(data);
    });
  });
}

async function download() {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(URL_);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const f = untar(await bunzip(Buffer.from(await r.arrayBuffer())), ["model.int8.onnx", "tokens.txt"]);
      if (sha(f["model.int8.onnx"]) !== M.sha256 || sha(f["tokens.txt"]) !== M.tokensSha256) throw new Error("下載的模型和預期的不一樣");
      return f;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
  throw last;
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

export async function build(dist, cache) {
  const ready = join(cache, VERSION);
  if (!complete(ready)) {
    const f = await download();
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

if (process.argv[1]?.endsWith("fetch-model.mjs")) {
  const t = Date.now();
  try {
    const n = await build("dist", join("node_modules", ".cache", "listen"));
    console.log(`聽寫模型放好了：下載量 ${(n / 1024 / 1024).toFixed(0)} MB，花 ${((Date.now() - t) / 1000).toFixed(0)} 秒`);
  } catch (e) {
    console.error(`聽寫模型抓不到：${e?.message ?? e}`);
    if (process.env.CI || process.env.WORKERS_CI) process.exit(1);
  }
}
