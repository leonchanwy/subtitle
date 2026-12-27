// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { build, bunzip, download, modelUrls, redactUrls } from "../../scripts/fetch-model.mjs";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function tarHeader(name: string, size: number, { typeflag = "0", rawSize }: { typeflag?: string; rawSize?: string | Buffer } = {}): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8");
  h.write("0000644\0", 100, "ascii");
  h.write("0000000\0", 108, "ascii");
  h.write("0000000\0", 116, "ascii");
  if (Buffer.isBuffer(rawSize)) rawSize.copy(h, 124);
  else h.write(rawSize ?? `${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  h.write("00000000000\0", 136, "ascii");
  h.write("        ", 148, "ascii");
  h.write(typeflag, 156, "ascii");
  h.write("ustar\x00", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return h;
}

function makeRawArchive(header: Buffer, body = Buffer.alloc(0)): Buffer {
  const pad = body.length % 512 ? Buffer.alloc(512 - (body.length % 512)) : Buffer.alloc(0);
  const tar = Buffer.concat([header, body, pad, Buffer.alloc(1024)]);
  return execFileSync("bzip2", ["-c"], { input: tar });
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

  it("ignores invalid MODEL_BASE_URL schemes, credentials, queries, delimiters, or control chars", () => {
    const warn = vi.fn();
    const invalid = [
      "http://cdn.example.com/models",
      "javascript:alert(1)",
      "https://user:pass@cdn.example.com/models",
      "https://@cdn.example.com/models",
      "https://cdn.example.com/models?token=1",
      "https://cdn.example.com/models?",
      "https://cdn.example.com/models#frag",
      "https://cdn.example.com/models#",
      "https://cdn.example.com/\nmodels",
      "https://cdn.example.com/models\r\nX-Injected: 1",
      "https://cdn.example.com/\tmodels",
      "https://cdn.example.com\\path",
      "https://cdn.example.com/models\x00",
      "https://cdn.example.com/models\x7f",
      "https://cdn.example.com/models\n",
      "not-a-url",
    ];
    for (const bad of invalid) {
      expect(modelUrls("demo", { MODEL_BASE_URL: bad }, warn)).toEqual([
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/demo.tar.bz2",
      ]);
    }
    expect(warn).toHaveBeenCalledTimes(invalid.length);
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

  it("redacts full URLs from primary error messages in warning logs", async () => {
    for (const thrown of [
      new Error("fetch failed for https://cdn.example.com/secret-path/tok123/demo.tar.bz2?token=LEAKME"),
      "proxy error at http://internal.example.com/secret-path?key=SECRET2",
    ]) {
      const warns: string[] = [];
      const fetchImpl = vi.fn(async (url: string | URL | Request) => {
        if (String(url) === primary) throw thrown;
        return res(GOOD_TAR);
      });
      const out = await download([primary, fallback], {
        fetchImpl,
        retryDelayMs: 0,
        expectedSha: GOOD_SHA,
        log: () => {},
        warn: (msg) => warns.push(msg),
      });
      expect(out["model.int8.onnx"]).toEqual(GOOD_MODEL);
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("<url>");
      expect(warns[0]).not.toMatch(/secret-path|tok123|LEAKME|SECRET2/);
    }
  });

  it("falls back cleanly on negative/malformed tar sizes, unsafe typeflags, and traversal paths", async () => {
    const badArchives = [
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { rawSize: "-0000001000\0" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { rawSize: "00000000999\0" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { rawSize: "000 123\0" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { rawSize: Buffer.from([0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]) })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { rawSize: "00000077777\0" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { typeflag: "2" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { typeflag: "1" })),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { typeflag: "3" })),
      makeRawArchive(tarHeader("../evil/model.int8.onnx", GOOD_MODEL.length), GOOD_MODEL),
      makeRawArchive(tarHeader("pkg/../../evil/tokens.txt", GOOD_TOKENS.length), GOOD_TOKENS),
      makeRawArchive(tarHeader("pkg\\..\\evil", GOOD_MODEL.length), GOOD_MODEL),
      makeRawArchive(tarHeader("pkg/model.int8.onnx", 0, { typeflag: "5" })),
    ];
    for (const badBody of badArchives) {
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

  it("forwards opts.warn to modelUrls during build()", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-model-warn-"));
    const prev = process.env.MODEL_BASE_URL;
    const warns: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      process.env.MODEL_BASE_URL = "https://cdn.example.com/models?";
      const fetchImpl = vi.fn(async () => res(GOOD_TAR));
      await build(join(dir, "dist"), join(dir, "cache"), {
        fetchImpl,
        retryDelayMs: 0,
        expectedSha: GOOD_SHA,
        log: () => {},
        warn: (msg) => warns.push(msg),
      });
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("MODEL_BASE_URL");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      if (prev === undefined) delete process.env.MODEL_BASE_URL;
      else process.env.MODEL_BASE_URL = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function fakeProc() {
  const p = new EventEmitter() as EventEmitter & { stdout: PassThrough; stdin: Writable };
  p.stdout = new PassThrough();
  p.stdin = new Writable({ write(_chunk, _enc, cb) { cb(); } });
  return p;
}

describe("fetch-model redactUrls", () => {
  it("redacts scheme URLs, scheme-relative URLs, userinfo strings, and query-string secrets", () => {
    expect(redactUrls("fetch https://cdn.example.com/secret/path?token=LEAK1")).toBe("fetch <url>");
    expect(redactUrls("proxy http://user:pass@cdn.example.com/p?k=LEAK2")).toBe("proxy <url>");
    expect(redactUrls("alt ftp://files.example.com/private/demo.tar.bz2")).toBe("alt <url>");
    expect(redactUrls("mirror //cdn.example.com/secret/demo.tar.bz2?sig=LEAK3")).toBe("mirror <url>");
    expect(redactUrls("mirror //user:pass@cdn.example.com/secret?k=LEAK4")).toBe("mirror <url>");
    expect(redactUrls("auth user:pass@cdn.example.com/secret?sig=LEAK5")).toBe("auth <url>");
    expect(redactUrls("path /models/demo.tar.bz2?X-Amz-Signature=LEAK6&token=LEAK7")).toBe(
      "path /models/demo.tar.bz2?<redacted>&<redacted>",
    );
    expect(redactUrls("param ?next=https://secret.example.com/tok")).toBe("param ?<redacted>");
    expect(redactUrls("quoted (//cdn.example.com/secret?k=LEAK8)")).toBe("quoted (<url>");
  });

  it("keeps ordinary error messages intact and runs cleanly on long pathological inputs", () => {
    expect(redactUrls("HTTP 503")).toBe("HTTP 503");
    expect(redactUrls("壓縮檔缺少必要檔案")).toBe("壓縮檔缺少必要檔案");
    expect(redactUrls("bzip2 解壓失敗（exit 2）")).toBe("bzip2 解壓失敗（exit 2）");
    expect(redactUrls("failed? Retry later.")).toBe("failed? Retry later.");
    expect(redactUrls(null)).toBe("");
    for (const s of ["a".repeat(50_000), `?${"a".repeat(50_000)}`, "a@".repeat(25_000), "a=1&".repeat(12_500)]) {
      const start = Date.now();
      redactUrls(s);
      expect(Date.now() - start).toBeLessThan(1000);
    }
  });
});

describe("fetch-model bunzip", () => {
  it("rejects on corrupt input with real bzip2 non-zero exit code", async () => {
    await expect(bunzip(Buffer.from("not-valid-bzip2"))).rejects.toThrow(/bzip2 解壓失敗（exit [1-9]\d*）/);
  });

  it("rejects when bzip2 closes with non-zero exit code or signal even after partial stdout", async () => {
    const procCode = fakeProc();
    const p1 = bunzip(Buffer.from("data"), { spawnImpl: (() => procCode) as never });
    procCode.emit("spawn");
    procCode.stdout.end(Buffer.from("partial"));
    procCode.emit("close", 2, null);
    await expect(p1).rejects.toThrow("bzip2 解壓失敗（exit 2）");

    const procSig = fakeProc();
    const p2 = bunzip(Buffer.from("data"), { spawnImpl: (() => procSig) as never });
    procSig.emit("spawn");
    procSig.emit("close", null, "SIGKILL");
    await expect(p2).rejects.toThrow("bzip2 解壓失敗（signal SIGKILL）");
  });

  it("resolves on exit code 0 regardless of stdout end vs close order", async () => {
    const procA = fakeProc();
    const pA = bunzip(Buffer.from("data"), { spawnImpl: (() => procA) as never });
    procA.emit("spawn");
    procA.stdout.end(Buffer.from("ok-a"));
    procA.emit("close", 0, null);
    expect(await pA).toEqual(Buffer.from("ok-a"));

    const procB = fakeProc();
    const pB = bunzip(Buffer.from("data"), { spawnImpl: (() => procB) as never });
    procB.emit("spawn");
    procB.emit("close", 0, null);
    procB.stdout.end(Buffer.from("ok-b"));
    expect(await pB).toEqual(Buffer.from("ok-b"));
  });

  it("falls back to JS decompression when spawn emits error followed by close", async () => {
    const proc = fakeProc();
    const expected = Buffer.from("hello-fallback");
    const compressed = execFileSync("bzip2", ["-c"], { input: expected });
    const p = bunzip(compressed, { spawnImpl: (() => proc) as never });
    proc.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    proc.emit("close", -2, null);
    expect(await p).toEqual(expected);
  });

  it("does not double-settle when error fires after non-zero close", async () => {
    const proc = fakeProc();
    const p = bunzip(Buffer.from("data"), { spawnImpl: (() => proc) as never });
    proc.emit("spawn");
    proc.emit("close", 2, null);
    proc.emit("error", new Error("late error"));
    await expect(p).rejects.toThrow("bzip2 解壓失敗（exit 2）");
  });
});

