// 對方一直不回、回一半、一直壞：會停下來，說的是人話
import { describe, expect, it, vi } from "vitest";
import { Stuck, withDeadline } from "../lib/deadline";
import { friendlyError, geminiText, setClientOverridesForTests } from "../lib/llm";

describe("不會一直等", () => {
  it.each(["Failed to fetch", "Load failed", "Connection to api.anthropic.com failed: TypeError", "Request timed out.", "Unterminated string in JSON at position 25", "Unexpected end of JSON input"])("%s 說成連不到", (m) => {
    expect(friendlyError(new Error(m), "Claude")).toMatch(/連不到/);
  });

  it("連續幾批不行才停，中間做成一批就重新算", () => {
    const s = new Stuck(2);
    expect(s.failed(new Error("x"))).toBeNull();
    s.ok();
    expect(s.failed(new Error("x"))).toBeNull();
    expect(s.failed(new Error("模型沒有回傳有效的 JSON"))?.message).toContain("模型沒有回傳有效的 JSON");
  });

  it("時間內做完就照常；人按停止的照原樣丟", async () => {
    const late = () => new Error("太久");
    await expect(withDeadline(50, undefined, late, async () => 1)).resolves.toBe(1);
    const c = new AbortController();
    const wait = (s: AbortSignal) => new Promise((_ok, no) => s.addEventListener("abort", () => no(new DOMException("x", "AbortError"))));
    const got = expect(withDeadline(1e6, c.signal, late, wait)).rejects.toMatchObject({ name: "AbortError" });
    c.abort();
    await got;
    await expect(withDeadline(5, undefined, late, wait)).rejects.toThrow("太久");
  });

  it("Gemini 接了卻不回：五分鐘後說；回到一半斷了不會當成沒有內容", async () => {
    vi.useFakeTimers();
    try {
      setClientOverridesForTests({ fetch: ((_: string, i: RequestInit) => new Promise((_ok, no) => i.signal!.addEventListener("abort", () => no(new DOMException("x", "AbortError"))))) as unknown as typeof fetch });
      const p = expect(geminiText("k", { model: "m", system: "", messages: [] })).rejects.toThrow(/Gemini 超過 300 秒沒有回應/);
      await vi.advanceTimersByTimeAsync(300_001);
      await p;
      setClientOverridesForTests({ fetch: (async () => new Response('{"candidates":[{"con')) as typeof fetch });
      await expect(geminiText("k", { model: "m", system: "", messages: [] })).rejects.toThrow(/JSON/);
    } finally {
      vi.useRealTimers();
      setClientOverridesForTests({});
    }
  });
});
