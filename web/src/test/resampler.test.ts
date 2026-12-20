import { describe, expect, it } from "vitest";
import { StreamResampler, formatSize } from "../lib/audio";

function tone(rate: number, seconds: number, hz: number) {
  const n = Math.round(rate * seconds);
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.sin((2 * Math.PI * hz * i) / rate);
  return a;
}

function feed(r: StreamResampler, data: Float32Array, block: number, startSec = 0, rate = 48000) {
  for (let i = 0; i < data.length; i += block) r.push(data.subarray(i, i + block), startSec + i / rate);
}

describe("StreamResampler", () => {
  it("48k → 16k 長度正確，不管一次給多少", () => {
    const src = tone(48000, 10, 440);
    for (const block of [1024, 997, 48000]) {
      const r = new StreamResampler(48000, 10);
      feed(r, src, block);
      const out = r.finish();
      expect(Math.abs(out.length - 160000)).toBeLessThanOrEqual(1);
    }
  });

  it("講話頻段的聲音保留下來，超過 8kHz 的被濾掉大部分", () => {
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    const r1 = new StreamResampler(48000, 2);
    feed(r1, tone(48000, 2, 300), 1024);
    expect(rms(r1.finish())).toBeGreaterThan(0.6);
    const r2 = new StreamResampler(48000, 2);
    feed(r2, tone(48000, 2, 15000), 1024);
    expect(rms(r2.finish())).toBeLessThan(0.35);
  });

  it("聲音的位置不會飄：第 9 秒的嗶聲還在第 9 秒", () => {
    const rate = 44100;
    const src = new Float32Array(rate * 10);
    for (let i = Math.round(9 * rate); i < Math.round(9.2 * rate); i++) src[i] = 1;
    const r = new StreamResampler(rate, 10);
    feed(r, src, 1024, 0, rate);
    const out = r.finish();
    const first = out.findIndex((v) => v > 0.5);
    expect(Math.abs(first / 16000 - 9)).toBeLessThan(0.002);
  });

  it("開頭時間是負的就丟掉 0 秒以前的部分；不是 0 就往後放", () => {
    const src = new Float32Array(48000).fill(1);
    const neg = new StreamResampler(48000, 1);
    neg.push(src, -0.5);
    expect(Math.abs(neg.finish().length - 8000)).toBeLessThanOrEqual(1);
    const late = new StreamResampler(48000, 2);
    late.push(src, 1);
    const out = late.finish();
    expect(out[100]).toBe(0);
    expect(Math.abs(out.length - 32000)).toBeLessThanOrEqual(1);
  });

  it("8k 的檔案往上補到 16k", () => {
    const r = new StreamResampler(8000, 1);
    feed(r, tone(8000, 1, 200), 500, 0, 8000);
    expect(Math.abs(r.finish().length - 16000)).toBeLessThanOrEqual(2);
  });

  it("檔案大小顯示", () => {
    expect(formatSize(3.77 * 1024 ** 3)).toBe("3.77 GB");
    expect(formatSize(5 * 1024 ** 2)).toBe("5 MB");
  });
});
