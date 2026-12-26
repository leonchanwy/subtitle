// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { download, modelUrls } from "../../scripts/fetch-model.mjs";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function tarHeader(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8");
  h.write("0000644\0", 100, "ascii");
  h.write("0000000\0", 108, "ascii");
  h.write("0000000\0", 116, "ascii");
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  h.write("00000000000\0", 136, "ascii");
  h.write("        ", 148, "ascii");
  h.write("0", 156, "ascii");
  h.write("ustar\x00", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return h;
}

function makeArchive(modelData: Buffer, tokensData: Buffer): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, data] of [
    ["pkg/model.int8.onnx", modelData],
    ["pkg/tokens.txt", tokensData],
  ] as const) {
    chunks.push(tarHeader(name, data.length));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  const tar = Buffer.concat(chunks);
  return execFileSync("bzip2", ["-c"], { input: tar });
}

const GOOD_MODEL = Buffer.from("fake-onnx-model-bytes");
const GOOD_TOKENS = Buffer.from("a 0\nb 1\n");
const GOOD_SHA = { model: sha(GOOD_MODEL), tokens: sha(GOOD_TOKENS) };
const GOOD_TAR = makeArchive(GOOD_MODEL, GOOD_TOKENS);
const BAD_TAR = makeArchive(Buffer.from("corrupted-model"), GOOD_TOKENS);

const res = (body: Buffer | string, status = 200) =>
  new Response(body as BodyInit, { status });

describe("fetch-model modelUrls", () => {
  it("defaults to GitHub Releases when MODEL_BASE_URL is unset or empty", () => {
    expect(modelUrls("demo", {})).toEqual([
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
    ]);
    expect(modelUrls("demo", { MODEL_BASE_URL: "   " })).toEqual([
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
    ]);
  });

  it("prepends validated HTTPS mirror, trims trailing slash, and dedupes fallback", () => {
    expect(modelUrls("demo", { MODEL_BASE_URL: "https://cdn.example.com/models///" })).toEqual([
      "https://cdn.example.com/models/demo.tar.bz2",
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
    ]);
    expect(
      modelUrls("demo", { MODEL_BASE_URL: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models" }),
    ).toEqual([
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
    ]);
  });

  it("ignores invalid MODEL_BASE_URL schemes, credentials, queries, or malformed URLs", () => {
    const warn = vi.fn();
    for (const bad of [
      "http://cdn.example.com/models",
      "javascript:alert(1)",
      "https://user:pass@cdn.example.com/models",
      "https://cdn.example.com/models?token=1",
      "https://cdn.example.com/models#frag",
      "not-a-url",
    ]) {
      expect(modelUrls("demo", { MODEL_BASE_URL: bad }, warn)).toEqual([
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
      ]);
    }
    expect(warn).toHaveBeenCalledTimes(6);
  });
});

describe("fetch-model download fallback", () => {
  const primary = "https://cdn.example.com/models/demo.tar.bz2";
  const fallback = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2";

  it("returns primary archive without touching fallback on success", async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      seen.push(String(url));
      return res(GOOD_TAR);
    });
    const out = await download([primary, fallback], { fetchImpl, retryDelayMs: 0, expectedSha: GOOD_SHA, log: () => {}, warn: () => {} });
    expect(seen).toEqual([primary]);
    expect(out["model.int8.onnx"]).toEqual(GOOD_MODEL);
    expect(out["tokens.txt"]).toEqual(GOOD_TOKENS);
  });

  it("falls back to GitHub Releases on HTTP 404, 500, or network errors", async () => {
    for (const fail of [
      async () => res("not found", 404),
      async () => res("boom", 500),
      async () => { throw new TypeError("network down"); },
    ]) {
      const seen: string[] = [];
      const fetchImpl = vi.fn(async (url: string | URL | Request) => {
        const s = String(url);
        seen.push(s);
        if (s === primary) return fail();
        return res(GOOD_TAR);
      });
      const out = await download([primary, fallback], { fetchImpl, retryDelayMs: 0, expectedSha: GOOD_SHA, log: () => {}, warn: () => {} });
      expect(seen).toEqual([primary, primary, fallback]);
      expect(out["model.int8.onnx"]).toEqual(GOOD_MODEL);
    }
  });

  it("falls back when primary SHA-256 verification or archive extraction fails", async () => {
    for (const badBody of [BAD_TAR, Buffer.from("not-valid-bzip2")]) {
      const seen: string[] = [];
      const fetchImpl = vi.fn(async (url: string | URL | Request) => {
        const s = String(url);
        seen.push(s);
        return res(s === primary ? badBody : GOOD_TAR);
      });
      const out = await download([primary, fallback], { fetchImpl, retryDelayMs: 0, expectedSha: GOOD_SHA, log: () => {}, warn: () => {} });
      expect(seen).toEqual([primary, primary, fallback]);
      expect(out["model.int8.onnx"]).toEqual(GOOD_MODEL);
    }
  });

  it("throws when both primary and fallback fail", async () => {
    const fetchImpl = vi.fn(async () => res("unavailable", 503));
    await expect(
      download([primary, fallback], { fetchImpl, retryDelayMs: 0, expectedSha: GOOD_SHA, log: () => {}, warn: () => {} }),
    ).rejects.toThrow("HTTP 503");
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
});
