// 影音轉字幕的新流程（Claude 模式）：主稿、對照、第三家、Opus 判斷一次跑完；只跑一段的測試模式和結果檔；
// 校對改字寫回每句一筆資料；指定說話者；自動存檔還原；三種下載。全部用假的 API，句子和名字都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { clearWork, keepFile, loadWork, workSaved } from "../lib/work";
import { validateRunResult } from "../lib/pipeline/runResult";
import type { RunResult } from "../lib/pipeline/types";

// jsdom 沒有 Web Audio：解碼改成直接給 12 秒的靜音
vi.mock("../lib/audio", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/audio")>();
  return { ...real, decodeToMono16k: async () => new Float32Array(16000 * 12) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

let container: HTMLDivElement;
let root: Root;
const realFetch = globalThis.fetch;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
let blobs: Blob[] = [];

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  blobs = [];
  URL.createObjectURL = ((b: Blob) => {
    blobs.push(b);
    return "blob:test";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  localStorage.removeItem("atsub.preset");
  localStorage.removeItem("atsub.transcribeProvider");
  localStorage.removeItem("atsub.thirdListen");
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  window.location.hash = "";
  clearWork();
  keepFile(null);
  vi.restoreAllMocks();
});

const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 400));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
};
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
const clickText = async (label: string) => {
  await wait(() => !!button(label) && !button(label)!.disabled);
  await act(async () => button(label)!.click());
};
const cueTexts = () => Array.from(container.querySelectorAll<HTMLInputElement>(".cue-text")).map((i) => i.value);
async function setValue(el: HTMLInputElement | HTMLTextAreaElement, v: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** ElevenLabs 的逐字結果（時間從這段聲音的開頭算） */
function eleven(parts: [string, number, number, string][]) {
  return parts.flatMap(([text, start, end, sp]) => {
    const toks = text.match(/[A-Za-z']+|\S/g)!;
    const per = (end - start) / toks.length;
    return toks.map((t, i) => ({ text: t, start: start + i * per, end: start + (i + 1) * per, type: "word", speaker_id: sp }));
  });
}
function gemini(parts: [string, number, number][]) {
  return parts.flatMap(([text, start, end]) => {
    const toks = text.match(/[A-Za-z']+|\S/g)!;
    const per = (end - start) / toks.length;
    return toks.map((t, i) => ({ type: "word_info", text: t, start_offset: start + i * per, end_offset: start + (i + 1) * per }));
  });
}

type Calls = { eleven: FormData[]; gemini: number; openai: FormData[]; judge: { system: string; user: string }[] };

/** 攔截三家轉錄和 Claude：第二句主稿寫馬來文、對照寫諧音中文（分歧），第三家聽到馬來文，Opus 選 C */
function mockApis(): Calls {
  const calls: Calls = { eleven: [], gemini: 0, openai: [] , judge: [] };
  const elWords = eleven([
    ["大家好我是Amira", 0, 1.5, "speaker_0"],
    ["kau nak makan apa", 2.5, 4, "speaker_1"],
    ["今天我们去夜市", 5, 6.5, "speaker_0"],
  ]);
  const gWords = gemini([
    ["大家好我是Amira", 0, 1.5],
    ["高那嗎看阿爸", 2.5, 4],
    ["今天我们去夜市", 5, 6.5],
  ]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("elevenlabs")) {
      calls.eleven.push(init!.body as FormData);
      return json({ text: "", words: elWords });
    }
    if (url.includes("googleapis")) {
      calls.gemini++;
      return json({ outputs: [{ type: "transcription", content: gWords }] });
    }
    if (url.includes("api.openai.com")) {
      calls.openai.push(init!.body as FormData);
      return json({ text: "kau nak makan apa", usage: { type: "duration", seconds: 6 } });
    }
    throw new Error(`沒有攔截到的網址：${url}`);
  }) as typeof fetch;
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.judge.push({ system: (body.system ?? []).map((b: { text: string }) => b.text).join("\n"), user: String(body.messages?.[0]?.content ?? "") });
      const ids: string[] = body.output_config.format.schema.properties.lines.items.properties.id.enum;
      const lines = ids.map((id) => (id === "l0002" ? { id, pick: "C", text: "", lang: "ms", confidence: "high", reason: "A 和 C 都是馬來文" } : { id, pick: "A", text: "", lang: "zh", confidence: "high", reason: "A 通順" }));
      return new Response(
        JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ lines }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  return calls;
}

const KEYS = { elevenlabs: "el-secret-111", google: "AIza-secret-222", openai: "sk-proj-secret-333", anthropic: "sk-ant-secret-444" } as const;

/** 上傳 → 風格 → 第 3 步，填人名和「只跑這幾段」 */
async function toStep3(o: { ranges?: string; third?: boolean } = {}) {
  setKey("elevenlabs", KEYS.elevenlabs);
  setKey("google", KEYS.google);
  setKey("openai", KEYS.openai);
  setKey("anthropic", KEYS.anthropic);
  window.location.hash = "#/transcribe";
  await act(async () => root.render(<App />));
  await wait(() => !!container.querySelector("input[type=file]"));
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 })], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(() => container.textContent!.includes("這是什麼影片？"));
  await clickText("下一步");
  await wait(() => container.textContent!.includes("用哪一家轉錄？"));
  await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, "Amira, Kenji");
  if (o.third === false) await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="有分歧的片段請第三家再聽一次"]')!.click());
  if (o.ranges) await setValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="只跑這幾段的時間範圍"]')!, o.ranges);
}

async function lastBlobText(): Promise<string> {
  return blobs[blobs.length - 1].text();
}

describe("影音轉字幕：新流程（Claude 模式）", () => {
  it("只跑一段：按一次就跑完主稿、對照、第三家和 Opus，到校對；下載的測試結果檔內容完整、不含任何 key", async () => {
    const calls = mockApis();
    await toStep3({ ranges: "0:01–0:08" });
    expect(container.textContent).toContain("這是測試模式");
    await clickText("開始測試這幾段");
    await wait(() => container.textContent!.includes("在影片上校對"), 15000);

    // 只送 1–8 秒（7 秒的 16kHz WAV），各家只送一次
    expect(calls.eleven).toHaveLength(1);
    expect((calls.eleven[0].get("file") as Blob).size).toBe(7 * 16000 * 2 + 44);
    expect(calls.gemini).toBe(1);
    // 第三家只重聽分歧的片段，提示帶這集人名
    expect(calls.openai).toHaveLength(1);
    expect(String(calls.openai[0].get("prompt"))).toContain("Amira");
    expect(calls.openai[0].getAll("keywords[]").map(String)).toContain("Amira");
    // Opus 看到三家的版本，從裡面選
    expect(calls.judge).toHaveLength(1);
    expect(calls.judge[0].user).toContain("C：kau nak makan apa");
    expect(calls.judge[0].user).toContain("B：高那嗎看阿爸");
    expect(cueTexts()).toEqual(["大家好我是 Amira", "kau nak makan apa", "今天我們去夜市"]); // CCY 風格：英文前後空格
    expect(container.textContent).toContain("Claude 判斷過");
    expect(container.textContent).toContain("只跑了 0:01–0:08");

    await clickText("下載測試結果檔");
    const raw = await lastBlobText();
    const r = JSON.parse(raw) as RunResult;
    expect(validateRunResult(r).ok).toBe(true);
    for (const k of Object.values(KEYS)) expect(raw).not.toContain(k);
    expect(r.episode.ranges).toEqual([{ start: 1, end: 8 }]);
    expect(r.appVersion).toMatch(/\S/);
    expect(r.episode.terms.slice(0, 2)).toEqual(["Amira", "Kenji"]);
    const l2 = r.episode.lines[1];
    expect(l2.candidates.map((c) => c.source)).toEqual(["main", "second", "third"]);
    expect(l2.flags).toContain("diverge");
    expect(l2.decision).toMatchObject({ by: "opus", picked: "third", reason: "A 和 C 都是馬來文" });
    expect(r.usage.map((u) => u.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "judge"]);
    expect(r.usage.every((u) => typeof u.costUsd === "number")).toBe(true);
    const s = r.settings as Record<string, unknown>;
    expect((s.thirdClips as { targetIds: string[]; text: string }[])[0]).toMatchObject({ targetIds: ["l0002"], text: "kau nak makan apa" });
    expect((s.services as { main: { provider: string } }).main.provider).toBe("elevenlabs");
    expect((s.estimate as { totalUsd: number }).totalUsd).toBeGreaterThan(0);
    expect(s.rangesText).toBe("0:01–0:08");
    expect((s.transcripts as { second: { words: unknown[] } }).second.words.length).toBeGreaterThan(0);

    // 範圍和每句一筆資料存進自動存檔
    await wait(() => !!loadWork()?.episode);
    await workSaved();
    expect(loadWork()!.rangesText).toBe("0:01–0:08");
    expect(loadWork()!.episode!.lines[1].decision?.picked).toBe("third");
  }, 30000);

  it("第三家關掉就不呼叫；校對改字寫回每句一筆資料；指定說話者是誰同編號一起套用；自動存檔可以還原", async () => {
    const calls = mockApis();
    await toStep3({ third: false });
    expect(container.querySelector('[aria-label="這次的分工"]')!.textContent).not.toContain("第三家");
    await clickText("開始轉字幕");
    await wait(() => container.textContent!.includes("在影片上校對"), 15000);
    expect(calls.openai).toHaveLength(0);
    // 沒有第三家，Opus 不能選 C：照「選了沒有的候選」處理，標成要確認
    expect(container.textContent).toContain("要確認");

    // 改第三句的字：寫回 LineRecord，記成人改的
    const third = container.querySelectorAll<HTMLInputElement>(".cue-text")[2];
    await act(async () => third.focus());
    await setValue(third, "今天我們去夜市吧");
    await wait(() => loadWork()?.episode?.lines[2].source === "今天我們去夜市吧", 3000);
    expect(loadWork()!.episode!.lines[2]).toMatchObject({ decision: { by: "human" }, status: "reviewed", before: "今天我們去夜市" });

    // 說話者：第一句和第三句是同一個人（說話者 1），指定成 Amira
    const tag = container.querySelector<HTMLButtonElement>("button.speaker-tag")!;
    expect(tag.textContent).toBe("說話者 1");
    await act(async () => tag.click());
    const pick = container.querySelector<HTMLSelectElement>('select[aria-label="說話者 1是誰"]')!;
    expect(Array.from(pick.options).map((o) => o.value)).toEqual(expect.arrayContaining(["Amira", "Kenji"]));
    await act(async () => {
      pick.value = "Amira";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const tags = Array.from(container.querySelectorAll(".speaker-tag")).map((t) => t.textContent);
    expect(tags).toEqual(["Amira", "說話者 2", "Amira"]);
    await wait(() => loadWork()?.episode?.lines[0].speakerName === "Amira", 3000);
    expect(loadWork()!.episode!.lines.map((l) => l.speakerName)).toEqual(["Amira", undefined, "Amira"]);

    // 重新打開（影片要重新選）：接著上次的工作，改過的字和說話者都在，結果檔也還能下載
    await workSaved();
    act(() => root.unmount());
    keepFile(null);
    root = createRoot(container);
    window.location.hash = "#/transcribe";
    await act(async () => root.render(<App />));
    await wait(() => container.textContent!.includes("要接著上次的工作嗎？"));
    const again = container.querySelector<HTMLInputElement>(".resume-card input[type=file]")!;
    await act(async () => {
      Object.defineProperty(again, "files", { value: [new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 })], configurable: true });
      again.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => container.textContent!.includes("在影片上校對"));
    expect(cueTexts()[2]).toBe("今天我們去夜市吧");
    expect(Array.from(container.querySelectorAll(".speaker-tag")).map((t) => t.textContent)).toEqual(["Amira", "說話者 2", "Amira"]);
    await clickText("下一步：下載");
    await wait(() => container.textContent!.includes("下載字幕"));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button.link-btn")).find((b) => b.textContent!.startsWith("下載結果檔"))!.click());
    const r = JSON.parse(await lastBlobText()) as RunResult;
    expect(r.episode.lines[2].source).toBe("今天我們去夜市吧");
    expect(r.episode.lines[0].speakerName).toBe("Amira");
    expect((r.settings.services as { third: unknown }).third).toBeNull();
  }, 30000);

  it("下載：原話版（預設）、全中文版（外語句還沒翻譯時寫待翻譯）、雙語版要先翻譯；交給翻譯帶鎖定的每句一筆資料", async () => {
    mockApis();
    await toStep3();
    await clickText("開始轉字幕");
    await wait(() => container.textContent!.includes("在影片上校對"), 15000);
    await clickText("下一步：下載");
    await wait(() => container.textContent!.includes("下載字幕"));

    await clickText("下載 SRT");
    const source = await lastBlobText();
    expect(source.split("\n\n")[1]).toContain("kau nak makan apa");
    expect(source).not.toContain("speaker");
    expect(source).not.toContain("〔待翻譯〕");

    expect(container.textContent).toContain("有 1 句講馬來文或英文，還沒有中文意思");
    await clickText("下載全中文 SRT");
    const zh = await lastBlobText();
    expect(zh).toContain("〔待翻譯〕kau nak makan apa");
    expect(zh).toContain("大家好我是 Amira");

    expect(button("下載雙語 SRT")!.disabled).toBe(true);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).find((a) => a.textContent === "做全中文／雙語 →")!;
    expect(link.getAttribute("href")).toBe("#/translate");
    await act(async () => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    const handoff = setItem.mock.calls.find(([k]) => k === "atsub.handoff");
    expect(handoff).toBeTruthy();
    const data = JSON.parse(handoff![1]) as { content: string; episode: { lines: { locked?: boolean; lang?: string; ms?: { text: string } }[] }; langs: string[] };
    expect(data.episode.lines.every((l) => l.locked)).toBe(true);
    // 講馬來文的句子，馬來文行直接等於原文
    expect(data.episode.lines[1].ms?.text).toBe("kau nak makan apa");
    expect(data.langs).toEqual(["zh", "ms", "zh"]);
    expect(data.content).toContain("kau nak makan apa");
  }, 30000);
});
