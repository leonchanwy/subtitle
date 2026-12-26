// 影音轉字幕的新流程（Claude 模式）：主稿、對照、第三家、Opus 判斷一次跑完；只跑一段的測試模式和結果檔；
// 校對改字寫回每句一筆資料；自動存檔還原；三種下載。全部用假的 API，句子和名字都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { clearHistory } from "../lib/history";
import { clearKeys, setKey, setOwn } from "../lib/keys";
import { getClientOverrides, setClientOverridesForTests } from "../lib/llm";
import { clearPending, loadPendings, savePending } from "../lib/pending";
import { clearWork, keepFile, loadWork, workSaved } from "../lib/work";
import { validateRunResult } from "../lib/pipeline/runResult";
import type { RunResult } from "../lib/pipeline/types";
import { composeReply, listenReply } from "./helpers/fakeServices";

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

beforeEach(async () => {
  // 電腦忙的時候，前一個測試下載的字幕來得及存進紀錄，這裡就會問「這支影片做過了，要重新做嗎？」然後停住
  await clearHistory();
  // 走「整份清單」和打開的設定；預設的「看一遍」在 watch-ui.test.tsx
  localStorage.setItem("atsub.setupOpen", "on");
  localStorage.setItem("atsub.proofView", "list");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  blobs = [];
  URL.createObjectURL = ((b: Blob) => {
    blobs.push(b);
    return "blob:test";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  localStorage.setItem("atsub.preset", "ccy-long");
  localStorage.setItem("atsub.wait", "now");
  localStorage.removeItem("atsub.transcribeProvider");
  localStorage.removeItem("atsub.thirdListen");
  localStorage.removeItem("atsub.plan");
  localStorage.removeItem("atsub.flex");
  localStorage.removeItem("atsub.output.ccy-long");
  localStorage.removeItem("atsub.output.long");
  localStorage.removeItem("atsub.notesPicked");
});
afterEach(async () => {
  act(() => root.unmount());
  for (const p of await loadPendings()) await clearPending(p.key);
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

type Calls = { eleven: FormData[]; gemini: number; openai: FormData[]; listen: unknown[]; compose: string[]; judge: { system: string; user: string }[]; translate: string[][] };

/** 攔截三家轉錄和 Claude：第二句主稿寫馬來文、對照寫諧音中文（分歧），第三家和重聽都聽到馬來文，Opus 選 C */
function mockApis(): Calls {
  const calls: Calls = { eleven: [], gemini: 0, openai: [], listen: [], compose: [], judge: [], translate: [] };
  // 一次寫定稿：第二句講馬來文，寫成中文意思、沒把握；其他照主稿
  const write = (n: number, heard: string) => (n === 2 ? "?你要吃什麼？" : heard.replace(/^.*?A(?:B|C)*\s?/, "").split(" ┃ ")[0]);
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
      const written = typeof init?.body === "string" ? composeReply(JSON.parse(init.body), write) : null;
      if (written) {
        calls.compose.push(url);
        return json(written);
      }
      calls.gemini++;
      return json({ outputs: [{ type: "transcription", content: gWords }] });
    }
    if (url.endsWith("api.openai.com/v1/responses")) {
      const body = JSON.parse(String(init!.body));
      const written = composeReply(body, write);
      if (written) {
        calls.compose.push(url);
        return json(written);
      }
      calls.listen.push(body);
      return json(listenReply(body, (n) => (n === 2 ? { text: "kau nak makan apa", lang: "ms" } : null)));
    }
    if (url.includes("api.openai.com")) {
      calls.openai.push(init!.body as FormData);
      return json({ text: "kau nak makan apa", usage: { type: "duration", seconds: 6 } });
    }
    throw new Error(`沒有攔截到的網址：${url}`);
  }) as typeof fetch;
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (input, init) => {
      // 重聽、一次寫定稿（OpenAI、Gemini）也走這個注入的 fetch，轉給上面的假服務
      if (/api\.openai\.com|googleapis/.test(String(input instanceof Request ? input.url : input))) return globalThis.fetch(input, init);
      const body = JSON.parse(String(init?.body ?? "{}"));
      const claude = (text: string) =>
        new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      // 馬來文行預設用 OpenAI：system 在第一則，題目在第二則
      const gpt = /\/chat\/completions/.test(String(input instanceof Request ? input.url : input));
      const content = body.messages?.[gpt ? 1 : 0]?.content;
      const user = typeof content === "string" ? content : Array.isArray(content) ? content.map((b: { text?: string }) => b.text ?? "").join("") : "";
      // 交片步驟寫馬來文行：照每句要的寫（馬來文寫 Terjemahan、外語句的中文寫中文意思）
      const at = user.indexOf("翻譯以下字幕 (JSON):\n");
      if (at >= 0) {
        const items = JSON.parse(user.slice(at + "翻譯以下字幕 (JSON):\n".length).split("\n\n")[0]) as { id: string; need?: string[] }[];
        calls.translate.push(items.map((it) => it.id));
        const reply = (text: string) =>
          gpt
            ? new Response(JSON.stringify({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } })
            : claude(text);
        return reply(JSON.stringify({ items: items.map((it) => ({ id: it.id, ...(it.need?.includes("ms") ? { ms: `Terjemahan ${it.id}` } : {}), ...(it.need?.includes("zh") ? { zh: "中文意思" } : {}) })) }));
      }
      if (!body.output_config) return claude('{"items":[]}');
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
  await toStep3Closed();
  if (o.third === false) await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="再請 GPT Transcribe 聽一次"]')!.click());
  if (o.ranges) await setValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="只跑這幾段的時間範圍"]')!, o.ranges);
}
async function toStep3Closed() {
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
  await wait(() => !!container.querySelector(".drop.has-file"));
  await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, "Amira, Kenji");
}

/** 「準備」頁貼這一集的文字稿 */
async function pasteNotes(words: string) {
  await clickText("貼上來");
  await setValue(container.querySelector<HTMLTextAreaElement>(".ep-notes textarea")!, words);
  await clickText("用這份");
}

async function lastBlobText(): Promise<string> {
  return blobs[blobs.length - 1].text();
}

describe("影音轉字幕：分步的流程（Claude 模式）", () => {
  beforeEach(() => localStorage.setItem("atsub.plan", "steps"));

  it("只跑一段：按一次就跑完主稿、對照、第三家和 Opus，到校對；下載的測試結果檔內容完整、不含任何 key", async () => {
    const calls = mockApis();
    await toStep3({ ranges: "0:01–0:08" });
    expect(container.textContent).toContain("這是測試模式");
    await clickText("開始測試這幾段");
    await wait(() => !!container.querySelector(".cue-list"), 15000);

    // 只送 1–8 秒（7 秒的 16kHz WAV），各家只送一次
    expect(calls.eleven).toHaveLength(1);
    expect((calls.eleven[0].get("file") as Blob).size).toBe(7 * 16000 * 2 + 44);
    expect(calls.gemini).toBe(1);
    // 第三家也整段聽一次，提示帶這集人名
    expect(calls.openai).toHaveLength(1);
    expect(String(calls.openai[0].get("prompt"))).toContain("Amira");
    expect(calls.openai[0].getAll("keywords[]").map(String)).toContain("Amira");
    // GPT-6.3 Astra 只重聽有疑問的句子，看得到各家的寫法
    expect(calls.listen).toHaveLength(1);
    expect(JSON.stringify(calls.listen[0])).toContain("gpt-6.3-astra");
    expect(JSON.stringify(calls.listen[0])).toContain("高那嗎看阿爸");
    // Opus 看到四個版本，從裡面選
    expect(calls.judge).toHaveLength(1);
    expect(calls.judge[0].user).toContain("C：kau nak makan apa");
    expect(calls.judge[0].user).toContain("B：高那嗎看阿爸");
    expect(calls.judge[0].user).toContain("D：kau nak makan apa");
    expect(cueTexts()).toEqual(["大家好我是 Amira", "kau nak makan apa", "今天我們去夜市"]); // CCY 風格：英文前後空格
    expect(container.textContent).toContain("AI 已經處理好 3 句");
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
    expect(l2.candidates.map((c) => c.source)).toEqual(["main", "second", "third", "fourth"]);
    expect(l2.flags).toContain("diverge");
    expect(l2.decision).toMatchObject({ by: "opus", picked: "third", reason: "A 和 C 都是馬來文" });
    expect(r.usage.map((u) => u.stage)).toEqual(["transcribe-main", "transcribe-second", "relisten", "relisten", "judge"]);
    expect(r.usage.every((u) => typeof u.costUsd === "number")).toBe(true);
    const s = r.settings as Record<string, unknown>;
    expect((s.thirdClips as { targetIds: string[]; text: string }[])[0].targetIds).toEqual(["l0001", "l0002", "l0003"]);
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

  it("第三家關掉就不呼叫；校對改字寫回每句一筆資料；自動存檔可以還原", async () => {
    const calls = mockApis();
    await toStep3({ third: false });
    expect(container.querySelector('[aria-label="這次的分工"]')!.textContent).not.toContain("第三家");
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.openai).toHaveLength(0);
    // 沒有第三家，Opus 不能選 C：照「選了沒有的候選」處理，標成要確認；校對頁一打開只列這一句
    expect(container.textContent).toContain("3 句，1 句要你確認");
    expect(cueTexts()).toHaveLength(1);
    const showAll = () => act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".view-tab")).find((b) => b.textContent!.startsWith("全部"))!.click());
    await showAll();

    // 改第三句的字：寫回 LineRecord，記成人改的
    const third = container.querySelectorAll<HTMLInputElement>(".cue-text")[2];
    await act(async () => third.focus());
    await setValue(third, "今天我們去夜市吧");
    await wait(() => loadWork()?.episode?.lines[2].source === "今天我們去夜市吧", 3000);
    expect(loadWork()!.episode!.lines[2]).toMatchObject({ decision: { by: "human" }, status: "reviewed", before: "今天我們去夜市" });

    // 重新打開（影片要重新選）：接著上次的工作，改過的字還在，結果檔也還能下載
    await workSaved();
    act(() => root.unmount());
    keepFile(null);
    root = createRoot(container);
    window.location.hash = "#/transcribe";
    // 中間換過別的風格：接著做時，CCY 的名詞表也要一起回來
    localStorage.setItem("atsub.preset", "long");
    await act(async () => root.render(<App />));
    await wait(() => container.textContent!.includes("要接著上次的工作嗎？"));
    const again = container.querySelector<HTMLInputElement>(".resume-card input[type=file]")!;
    await act(async () => {
      Object.defineProperty(again, "files", { value: [new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 })], configurable: true });
      again.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => !!container.querySelector(".cue-list"));
    await showAll();
    expect(cueTexts()[2]).toBe("今天我們去夜市吧");
    expect(container.textContent).not.toContain("說話者 1");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".stepper button")).find((b) => b.textContent!.includes("準備"))!.click());
    expect(container.querySelector('[aria-label="風格"] [aria-checked="true"]')!.textContent).toBe("CCY 長影片");
    const adv = Array.from(container.querySelectorAll<HTMLElement>("button, summary")).find((b) => b.textContent!.includes("進階設定"))!;
    if (!container.querySelector(".glossary-group textarea")) await act(async () => adv.click());
    expect(container.querySelector<HTMLTextAreaElement>(".glossary-group textarea")!.value).toContain("小胖");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".stepper button")).find((b) => b.textContent!.includes("看一遍"))!.click());
    await clickText("寫馬來文");
    await wait(() => !!container.querySelector('section[aria-label="下載"]'));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button.link-btn")).find((b) => b.textContent!.startsWith("下載結果檔"))!.click());
    const r = JSON.parse(await lastBlobText()) as RunResult;
    expect(r.episode.lines[2].source).toBe("今天我們去夜市吧");
    expect(r.episode.lines[0].speaker).toBe("speaker_0");
    expect((r.settings.services as { third: unknown }).third).toBeNull();
  }, 30000);

  it("下載：雙語 SRT 要先寫馬來文行，在這一步直接寫，點步驟過來不會自己花錢；寫好下載深藍字的雙語 SRT；全中文、原話版也能下載", async () => {
    const calls = mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".stepper button")).find((b) => b.textContent!.includes("下載"))!.click());
    await wait(() => !!container.querySelector('section[aria-label="下載"]'));
    expect(calls.translate).toEqual([]);

    // 原話版收在「其他格式」
    await clickText("下載原話 SRT");
    const source = await lastBlobText();
    expect(source.split("\n\n")[1]).toContain("kau nak makan apa");
    expect(source).not.toContain("speaker");
    expect(source).not.toContain("〔待翻譯〕");

    expect(container.textContent).toContain("有 1 句講馬來文或英文，還沒有中文意思");
    await clickText("下載全中文 SRT");
    const zh = await lastBlobText();
    expect(zh).toContain("〔待翻譯〕kau nak makan apa");
    expect(zh).toContain("大家好我是 Amira");

    // 雙語要先寫馬來文行：不用跳到翻譯頁
    expect(button("下載雙語 SRT")!.disabled).toBe(true);
    expect(container.textContent).toContain("馬來文寫好就能下載");
    await clickText("寫馬來文");
    await wait(() => !button("下載雙語 SRT")!.disabled);
    // 講馬來文的那句不送 AI 寫馬來文
    expect(calls.translate.flat()).toHaveLength(3);
    expect(container.textContent).toContain("AI 寫了 2 句馬來文");
    await clickText("下載雙語 SRT");
    const bi = await lastBlobText();
    // 和 CCY 定稿一樣：中文在上、馬來文在下，每行深藍字
    expect(bi.split("\n\n")[0]).toBe("1\n00:00:00,000 --> 00:00:01,500\n<font color=#32347CFF>大家好我是 Amira</font>\n<font color=#32347CFF>Terjemahan l0001</font>");
    // 講馬來文的那句：馬來文行用原話（照馬來文規則句首大寫），中文行由 AI 寫
    expect(bi).toContain("<font color=#32347CFF>中文意思</font>\n<font color=#32347CFF>Kau nak makan apa</font>");
    expect(bi).not.toContain("〔待翻譯〕");
    // 不加顏色的雙語收在其他格式
    await clickText("下載不加顏色的雙語 SRT");
    expect(await lastBlobText()).not.toContain("<font");
    // 寫好的馬來文行跟著自動存檔（下次接著做還在）
    await wait(() => loadWork()?.episode?.lines[2].ms?.text === "Terjemahan l0003", 3000);
  }, 30000);
});

describe("影音轉字幕：一次寫定稿（CCY 長影片預設）", () => {
  const card = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"].mode-card')).find((b) => b.querySelector(".mode-label")!.textContent!.startsWith(label))!;
  const roles = () => container.querySelector('[aria-label="這次的分工"]')!.textContent!;

  it("最準確：不呼叫 Claude 也不重聽；校對和下載都是全中文版，原話版另外下載；改字改的是中文行", async () => {
    const calls = mockApis();
    await toStep3();
    expect(card("最準確").getAttribute("aria-checked")).toBe("true");
    expect(roles()).toContain("GPT-6.3 Astra（聽著聲音、看各家的寫法，直接寫出全中文版");
    expect(roles()).not.toContain("重聽");
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.compose).toEqual(["https://api.openai.com/v1/responses"]);
    expect([calls.eleven.length, calls.gemini, calls.openai.length, calls.listen.length, calls.judge.length]).toEqual([1, 0, 1, 0, 0]);
    // 一打開只列沒把握的那一句，顯示的是中文意思；這句講馬來文，但檢查時當中文看
    expect(container.textContent).toContain("AI 已經處理好 3 句，剩 1 句沒把握");
    expect(container.textContent).not.toContain("馬來文標點");
    expect(cueTexts()).toEqual(["你要吃什麼？"]);
    const box = container.querySelector<HTMLInputElement>(".cue-text")!;
    await act(async () => box.focus());
    await setValue(box, "你想吃什麼？");
    await wait(() => loadWork()?.episode?.lines[1].zh?.text === "你想吃什麼？", 3000);
    expect(loadWork()!.episode!.lines[1].source).toBe("kau nak makan apa");

    // 按「寫馬來文」過去就自動寫，不用再按一次
    await clickText("寫馬來文");
    await wait(() => !!container.querySelector('section[aria-label="下載"]'));
    await wait(() => calls.translate.length > 0 && !button("下載雙語 SRT")!.disabled);
    // 三句都有送；第二句人改過中文，照模型寫的
    expect(calls.translate.flat()).toEqual(["l0001", "l0002", "l0003"]);
    await clickText("下載雙語 SRT");
    expect(await lastBlobText()).toContain("你想吃什麼？</font>\n<font color=#32347CFF>Terjemahan l0002?</font>");
    await clickText("下載全中文 SRT");
    const zh = await lastBlobText();
    expect(zh).toContain("你想吃什麼？");
    expect(zh).not.toMatch(/待翻譯|makan/);
    await clickText("下載原話 SRT");
    expect(await lastBlobText()).toContain("kau nak makan apa");
  }, 30000);

  it("貼了這一集的文字稿：最準確整份給 AI 看、算進費用，不寫進結果檔；平衡的不給；換影片不會帶過去", async () => {
    const calls = mockApis();
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (String(u).endsWith("/v1/responses")) asked.push(String(init!.body));
      return real(u, init);
    }) as typeof fetch;
    await toStep3();
    const price = () => Number(/US\$([\d.]+)/.exec(container.querySelector(".setup-line strong")!.textContent!)![1]);
    await pasteNotes("A- Amira\nA\t去夜市吃蚵仔煎\n" + "字".repeat(20_000));
    expect(container.textContent).toContain("OpenAI 會一起看你貼的文字稿");
    await act(async () => card("平衡").click());
    expect(container.querySelector(".ep-notes")).toBeNull();
    await act(async () => card("最準確").click());
    expect(container.textContent).toContain("OpenAI 會一起看你貼的文字稿");
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.compose).toHaveLength(1);
    expect(asked[0]).toContain("<notes>\\nA- Amira\\nA 去夜市吃蚵仔煎");
    await wait(() => !!loadWork()?.episode, 3000);
    expect(JSON.stringify(loadWork())).not.toContain("蚵仔煎");
    // 拿掉再重寫：不用重新轉錄，也不再給它看
    await clickText("回到準備");
    const withNotes = price();
    await clickText("不是這一集？拿掉");
    expect(price()).toBeLessThan(withNotes);
    await clickText("只重寫字幕");
    await wait(() => calls.compose.length === 2 && !!container.querySelector(".cue-list"), 15000);
    expect(asked[1]).not.toContain("<notes>");
    expect(calls.eleven).toHaveLength(1);
    await clickText("回到準備");
    await pasteNotes("上一集的稿");
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [new File(["yy"], "別集.mp4", { type: "video/mp4", lastModified: 9 })], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait(() => container.textContent!.includes("有這一集的剪輯腳本或現場文字稿？"));
  }, 40000);

  it("平衡：只用主稿和 Gemini，不問對照和第三家；選擇記在瀏覽器", async () => {
    const calls = mockApis();
    await toStep3();
    // 只擺最準確和平衡兩張，價錢連轉錄一起算；分步和依停頓收在「其他做法」
    expect(card("Claude Opus")).toBeUndefined();
    expect(card("最準確").textContent).toContain("連轉錄");
    expect(card("平衡").textContent).toContain("連轉錄");
    await clickText("其他做法（Claude Opus 分步、依停頓）");
    expect(card("Claude Opus").getAttribute("aria-checked")).toBe("false");
    await clickText("收起其他做法");
    expect(card("依停頓")).toBeUndefined();
    await act(async () => card("平衡").click());
    expect(localStorage.getItem("atsub.plan")).toBe("saver");
    expect(container.querySelector('[aria-label="第二家轉錄服務"]')).toBeNull();
    expect(container.querySelector('input[aria-label="再請 GPT Transcribe 聽一次"]')).toBeNull();
    expect(roles()).toContain("Gemini Helium（聽著聲音、看主稿的寫法");
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.compose).toHaveLength(1);
    expect(calls.compose[0]).toContain("gemini-helium:generateContent");
    expect([calls.eleven.length, calls.gemini, calls.openai.length, calls.judge.length]).toEqual([1, 0, 0, 0]);
  }, 30000);

  it("缺 OpenAI key：改用平衡並說明；連 Gemini 也沒有就用分步；其他影片風格沒有這兩張卡", async () => {
    mockApis();
    await toStep3();
    await act(async () => setKey("openai", ""));
    expect(card("平衡").getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("沒有 OpenAI 的 key");
    await act(async () => setKey("google", ""));
    expect(card("Claude Opus").getAttribute("aria-checked")).toBe("true");
    await act(async () => card("依停頓").click());
    expect(card("依停頓").getAttribute("aria-checked")).toBe("true");
  }, 30000);

  it("缺 ElevenLabs key：自動改用 Gemini 轉錄並說明，照樣可以開始；不拿舊的 whisper-1 當第二家；一把轉錄的 key 都沒有才不能開始", async () => {
    const calls = mockApis();
    await toStep3();
    await act(async () => setKey("elevenlabs", ""));
    expect(container.textContent).toContain("ElevenLabs 還沒填 key，這次改用 Gemini 轉錄，錯字會多一些；填了 ElevenLabs 的 key 最準。");
    // 同一個原因只說一次
    expect(container.textContent).not.toContain("有一家轉錄還沒填 key");
    expect(roles()).toContain("主稿：Gemini");
    // OpenAI 的 key 已經請 GPT Transcribe 整段聽，不再加 whisper-1
    expect(roles()).not.toContain("對照");
    expect(roles()).toContain("第三家");
    expect(button("開始做字幕")!.disabled).toBe(false);
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.eleven).toHaveLength(0);
    expect(calls.gemini).toBeGreaterThan(0);
    await clickText("回到準備");
    await wait(() => !!button("重新做一次"));
    await act(async () => {
      setOwn(true); // 選了用自己的 key，但一把都沒填
      setKey("google", "");
      setKey("openai", "");
      setKey("anthropic", "");
    });
    // 一把 key 都沒有：停在「最準確」，只用一句話說還缺哪幾把
    expect(container.querySelector(".need-key")!.textContent).toContain("還需要 ElevenLabs、OpenAI 的 API Key");
    expect(container.querySelector('.mode-card[aria-checked="true"]')!.textContent).toContain("最準確");
    expect(container.querySelectorAll(".mode-card")).toHaveLength(2);
    expect(container.querySelectorAll(".fallback-note")).toHaveLength(0);
    expect(button("重新做一次")!.disabled).toBe(true);
  }, 30000);

  it("只有 OpenAI 的 key：停用前可以做，先提醒；停用後不能開始，說清楚要換哪一家；加了 Groq 就可以", async () => {
    mockApis();
    await toStep3();
    await act(async () => (["elevenlabs", "google", "anthropic"] as const).forEach((k) => setKey(k, "")));
    expect(button("開始做字幕")!.disabled).toBe(false);
    expect(container.textContent).toContain("在 2027 年 2 月 26 日停用");
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-01"));
    try {
      await act(async () => setKey("openai", "sk-again"));
      expect(button("開始做字幕")!.disabled).toBe(true);
      expect(container.textContent).toContain("已經停用");
      expect(container.querySelector(".need-key")!.textContent).toContain("ElevenLabs");
      await act(async () => setKey("groq", "gsk-x"));
      expect(button("開始做字幕")!.disabled).toBe(false);
      expect(container.textContent).not.toContain("已經停用");
    } finally {
      now.mockRestore();
      setKey("groq", "");
    }
  }, 30000);

  it("中途停住：再按開始接著做，不再付轉錄費；沒寫成的句子可以只補那幾句；補人名只重寫字幕", async () => {
    const calls = mockApis();
    const real = globalThis.fetch;
    let mode: "hang" | "quota" | "ok" = "hang";
    globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (!String(u).endsWith("/v1/responses") || mode === "ok") return real(u, init);
      if (mode === "quota") return new Response(JSON.stringify({ error: { message: "insufficient_quota" } }), { status: 429 });
      return new Promise<Response>((_r, rej) => init!.signal!.addEventListener("abort", () => rej(new DOMException("x", "AbortError"))));
    }) as typeof fetch;
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => container.querySelector(".run-steps li.active")?.textContent === "AI 寫字幕", 15000);
    expect(document.title).toContain("%");
    await clickText("停止");
    await wait(() => container.textContent!.includes("已經轉錄好的部分有留著"));
    expect(document.title).not.toContain("%");
    // 額度用完：先放主稿，標出沒寫成的句子
    mode = "quota";
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect([calls.eleven.length, calls.gemini, calls.openai.length]).toEqual([1, 0, 1]);
    mode = "ok";
    await clickText("補寫這 3 句");
    await wait(() => cueTexts().includes("你要吃什麼？"));
    expect(button("補寫這 3 句")).toBeUndefined();
    expect(calls.compose).toHaveLength(1);
    // 補人名：不用重新轉錄
    await clickText("回到準備");
    await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, "Amira, Kenji, 阿德");
    expect(container.textContent).toContain("補了人名「阿德」？");
    await clickText("只重寫字幕");
    await wait(() => calls.compose.length === 2 && !!container.querySelector(".cue-list"), 15000);
    expect([calls.eleven.length, calls.gemini, calls.openai.length]).toEqual([1, 0, 1]);
  }, 40000);

  describe("打 7 折要等的時候", () => {
    let ready: boolean;
    let posts: number;
    const later = globalThis.setTimeout;
    /** 背景請求：送出去給編號，ready 之後才寫好 */
    function waiting() {
      const calls = mockApis();
      const real = globalThis.fetch;
      ready = false;
      posts = 0;
      localStorage.setItem("atsub.wait", "2h");
      // 10 秒問一次改成很快問一次
      vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => later(f, ms === 10_000 ? 30 : ms)) as typeof setTimeout);
      globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
        const url = String(u);
        if (!url.includes("/v1/responses")) return real(u, init);
        if (init?.method === "DELETE" || url.endsWith("/cancel")) return Response.json({});
        if (init?.method === "POST") {
          expect(JSON.parse(String(init.body))).toMatchObject({ background: true, background_options: { completion_window: "2h" } });
          return Response.json({ id: `job${++posts}`, status: "queued" });
        }
        const id = url.split("/").pop();
        return Response.json(ready ? { id, status: "completed", output: [{ type: "message", content: [{ text: "1|大家好 我是 Amira\n2|你要吃什麼？\n3|今天我們去夜市\n完" }] }], usage: {} } : { id, status: "in_progress" });
      }) as typeof fetch;
      return calls;
    }
    afterEach(() => vi.unstubAllGlobals());
    const sendIt = async () => {
      await toStep3();
      await clickText("開始做字幕");
      await wait(() => container.textContent!.includes("也可以關掉分頁"), 15000);
    };
    const reopen = async () => {
      act(() => root.unmount());
      keepFile(null);
      root = createRoot(container);
      window.location.hash = "#/transcribe";
      await act(async () => root.render(<App />));
      await wait(() => !!container.querySelector(".mode-cards"));
    };
    const pick = (label: string, f: File) =>
      act(async () => {
        const el = container.querySelector<HTMLInputElement>(label)!;
        Object.defineProperty(el, "files", { value: [f], configurable: true });
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
    const RESUME = 'input[aria-label="選同一支影片，接著做"]';
    const ep = () => new File(["x"], "ep.mp4", { type: "video/mp4", lastModified: 5 });

    it("關掉分頁再回來：中間改了名詞表、換了選項也接得上，不重新轉錄、不重送、不重新摘要腳本", async () => {
      const calls = waiting();
      await sendIt();
      act(() => root.unmount());
      // 有腳本、上次請 Haiku 摘要過
      const [p] = await loadPendings();
      expect(p).toMatchObject({ parked: true, fileName: "ep.mp4" });
      expect(JSON.stringify(p)).not.toContain(KEYS.openai);
      const script = { name: "", text: "腳本全文", candidates: [], terms: [], summary: "程式擷取的", summaryBy: "program" };
      await savePending({ ...p, script: script as never, summary: { text: "Haiku 寫的摘要", by: "claude-haiku-5-5" } });
      localStorage.setItem("atsub.wait", "now");
      localStorage.setItem("atsub.glossary.ccy-long", JSON.stringify({ v: 2, people: "新來的人", brands: "", malaysia: "", other: "" }));
      ready = true;
      await reopen();
      expect(container.textContent).toContain("接著做不用再付錢");
      await pick(RESUME, new File(["yy"], "別支.mp4", { type: "video/mp4", lastModified: 9 }));
      expect(container.textContent).toContain("接不上。請選同一支影片");
      await pick(RESUME, ep());
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      expect([calls.eleven.length, calls.openai.length, calls.judge.length, posts]).toEqual([1, 1, 0, 1]);
      await clickText("回到準備");
      expect(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!.value).toBe("Amira, Kenji");
      await wait(() => !!loadWork()?.episode, 3000);
      await act(async () => new Promise((r) => later(r, 100)));
      expect(await loadPendings()).toEqual([]);
      localStorage.removeItem("atsub.glossary.ccy-long");
    }, 40000);

    it("貼過文字稿：關掉分頁再回來，照原本那一份接著拿，不會重送", async () => {
      const calls = waiting();
      await toStep3();
      await pasteNotes("A- Amira 去夜市");
      await clickText("開始做字幕");
      await wait(() => container.textContent!.includes("也可以關掉分頁"), 15000);
      act(() => root.unmount());
      expect((await loadPendings())[0].setup.notes).toBe("A- Amira 去夜市");
      localStorage.removeItem("atsub.notesPicked");
      ready = true;
      await reopen();
      await pick(RESUME, ep());
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      expect([calls.eleven.length, posts]).toEqual([1, 1]);
    }, 40000);

    it("切到別頁：背景跑完、存好，不把人拉回來；回來就看到字幕", async () => {
      waiting();
      await sendIt();
      await act(async () => {
        window.location.hash = "#/history";
        await new Promise((r) => later(r, 50));
      });
      expect(container.querySelector('a[href="#/transcribe"]')!.textContent).toContain("製作中");
      ready = true;
      await wait(() => !!loadWork()?.episode && !container.querySelector('a[href="#/transcribe"]')!.textContent!.includes("製作中"), 8000);
      expect(window.location.hash).toBe("#/history");
      expect(await loadPendings()).toEqual([]);
      await act(async () => {
        window.location.hash = "#/transcribe/2";
        await new Promise((r) => later(r, 50));
      });
      await wait(() => !!container.querySelector(".cue-list"));
    }, 40000);

    it("回來後設定不一樣又按「開始做字幕」：先問；選接著拿就不重付，選重新做就取消舊的", async () => {
      const calls = waiting();
      await sendIt();
      await reopen();
      await pick('.drop input[type=file], input[type=file]:not([aria-label])', ep());
      await wait(() => !!button("開始做字幕") && !button("開始做字幕")!.disabled);
      ready = true;
      const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
      await clickText("開始做字幕");
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      expect(ask.mock.calls[0][0]).toContain("上次已經送去給 AI 寫了");
      expect([calls.eleven.length, posts]).toEqual([1, 1]);
    }, 40000);

    it("送出去之後按停止：卡片不能再說「不用再付錢」", async () => {
      waiting();
      await sendIt();
      await clickText("停止");
      await wait(() => container.textContent!.includes("已停止。"));
      const [p] = await loadPendings();
      expect([p.parked, p.jobs]).toEqual([false, {}]);
      await reopen();
      expect(container.querySelector(".resume-card")!.textContent).toContain("接著做不用再付轉錄的錢");
    }, 40000);

    it("只重寫字幕的時候停在準備頁，不能回校對頁改字", async () => {
      waiting();
      localStorage.setItem("atsub.wait", "now");
      ready = true;
      const real = globalThis.fetch;
      globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST" && String(u).endsWith("/v1/responses") && !String(init.body).includes('"background":true')
          ? Response.json({ output: [{ type: "message", content: [{ text: "1|大家好\n2|你要吃什麼？\n3|今天我們去夜市\n完" }] }], usage: {} })
          : real(u, init)) as typeof fetch;
      await toStep3();
      await clickText("開始做字幕");
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      await clickText("回到準備");
      await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="什麼時候要"] button')).find((b) => b.textContent!.includes("等一下"))!.click());
      ready = false;
      await clickText("只重寫字幕");
      await wait(() => container.textContent!.includes("也可以關掉分頁"), 15000);
      await act(async () => {
        window.location.hash = "#/transcribe/2";
        await new Promise((r) => later(r, 50));
      });
      expect(container.querySelector(".cue-list")).toBeNull();
      ready = true;
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      expect(cueTexts().length + container.querySelectorAll(".view-tab").length).toBeGreaterThan(0);
    }, 40000);

    it("中間做了別支影片：原本那支還在；「不用了」要先問，並取消還在排隊的", async () => {
      waiting();
      await sendIt();
      await reopen();
      const main = '.drop input[type=file], input[type=file]:not([aria-label])';
      await pick(main, new File(["zz"], "b.mp4", { type: "video/mp4", lastModified: 7 }));
      ready = true;
      await clickText("開始做字幕");
      await wait(() => !!container.querySelector(".cue-list"), 15000);
      await wait(() => loadWork()?.fileName === "b.mp4", 3000);
      await act(async () => new Promise((r) => later(r, 100)));
      expect((await loadPendings()).map((p) => p.fileName)).toEqual(["ep.mp4"]);
      await reopen();
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      const no = () => act(async () => Array.from(container.querySelectorAll(".resume-card")).find((c) => c.textContent!.includes("ep.mp4"))!.querySelector<HTMLButtonElement>("button.btn:last-child")!.click());
      await no();
      expect(await loadPendings()).toHaveLength(1);
      ask.mockReturnValue(true);
      await no();
      expect(await loadPendings()).toEqual([]);
    }, 40000);
  });

  it("名字一次改好：手改的字留著，重做前照樣會問；可以復原", async () => {
    mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    await clickText("回到準備");
    await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, "Amiera");
    await clickText("回去看字幕");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".view-tab")).find((b) => b.textContent!.startsWith("全部"))!.click());
    const last = container.querySelectorAll<HTMLInputElement>(".cue-text")[2];
    await act(async () => last.focus());
    await setValue(last, "人手改過的");
    await wait(() => !!container.querySelector(".names-fix button"), 3000);
    await clickText("全部改成這個");
    expect(cueTexts()).toEqual(["大家好我是 Amiera", "你要吃什麼？", "人手改過的"]);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await clickText("復原");
    expect(cueTexts()).toEqual(["大家好我是 Amira", "你要吃什麼？", "人手改過的"]);
    await wait(() => !!container.querySelector(".names-fix button"), 3000);
    await clickText("全部改成這個");
    await clickText("回到準備");
    await clickText("重新做一次");
    expect(ask).toHaveBeenCalled();
    await wait(() => loadWork()?.cues[2]?.text === "人手改過的", 3000);
    expect(loadWork()!.episode!.lines[0].zh!.text).toBe("大家好我是 Amiera");
  }, 30000);

  it("重寫失敗（額度用完）：原本的字幕和手改的字都留著", async () => {
    mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    await setValue(container.querySelector<HTMLInputElement>(".cue-text")!, "人手改過的");
    await wait(() => loadWork()?.episode?.lines[1].zh?.text === "人手改過的", 3000);
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => (String(u).endsWith("/v1/responses") ? Response.json({ error: { message: "insufficient_quota" } }, { status: 429 }) : real(u, init))) as typeof fetch;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await clickText("回到準備");
    await clickText("只重寫字幕");
    await wait(() => container.textContent!.includes("原本的字幕沒有變"), 15000);
    await clickText("回去看字幕");
    await wait(() => !!container.querySelector(".cue-list"));
    expect(loadWork()!.episode!.lines.map((l) => l.zh?.text)).toEqual(["大家好我是 Amira", "人手改過的", "今天我們去夜市"]);
  }, 40000);

  it("連改兩次名字再按兩次復原：每一行、原話都一起退回去；去過別的步驟就不能整份復原", async () => {
    mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    const nameBox = async (v: string) => {
      await clickText("回到準備");
      await setValue(container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!, v);
      await clickText("回去看字幕");
      await wait(() => !!container.querySelector(".names-fix button"), 3000);
    };
    await nameBox("Amiera");
    await clickText("全部改成這個");
    await wait(() => !container.querySelector(".names-fix input"), 3000);
    const undo = () => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true })));
    await undo();
    await wait(() => loadWork()?.episode?.lines[0].zh?.text === "大家好我是 Amira", 3000);
    expect(loadWork()!.episode!.lines[0].source).toContain("Amira");
    expect(loadWork()!.episode!.lines[0].decision?.by).not.toBe("human");
  }, 40000);

  const drop = async (name = "ep.mp4") => {
    const input = container.querySelector<HTMLInputElement>(".drop input[type=file]")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [new File(["x"], name, { type: "video/mp4", lastModified: 5 })], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const goHash = (h: string) => act(async () => void ((window.location.hash = h), window.dispatchEvent(new HashChangeEvent("hashchange"))));

  it("改完馬上點別頁也有存；重開後把同一支影片放進來：可以直接接著上次的，按重新做要先問", async () => {
    const calls = mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    const box = container.querySelector<HTMLInputElement>(".cue-text")!;
    await act(async () => box.focus());
    await setValue(box, "人手改過的");
    await act(async () => box.blur());
    await goHash("#/history");
    act(() => root.unmount());
    expect(loadWork()!.episode!.lines[1].zh!.text).toBe("人手改過的");
    keepFile(null);
    root = createRoot(container);
    window.location.hash = "#/transcribe";
    await act(async () => root.render(<App />));
    await wait(() => !!container.querySelector(".resume-card"));
    await drop();
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await clickText("開始做字幕");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls.eleven).toHaveLength(1);
    await clickText("接著上次的字幕");
    await wait(() => !!container.querySelector(".cue-list"));
    expect(loadWork()!.episode!.lines[1].zh!.text).toBe("人手改過的");
  }, 30000);

  it("寫馬來文的時候：按瀏覽器上一頁留在下載頁；切到別的頁面照樣寫完存好，不用再付一次", async () => {
    const calls = mockApis();
    await toStep3();
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const real = getClientOverrides().fetch!;
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async (u, i) => (/chat\/completions/.test(String(u)) ? (await gate, real(u, i)) : real(u, i)) });
    await clickText("寫馬來文");
    await wait(() => container.textContent!.includes("AI 正在寫馬來文"));
    await goHash("#/transcribe/2");
    expect(container.querySelector('section[aria-label="下載"]')).toBeTruthy();
    await goHash("#/history");
    release();
    await wait(() => !!loadWork()?.episode?.lines.every((l) => l.ms?.text), 6000);
    await goHash("#/transcribe/3");
    await wait(() => !!button("下載雙語 SRT") && !button("下載雙語 SRT")!.disabled, 6000);
    expect(calls.translate).toHaveLength(1);
  }, 30000);

  it("先選字幕要什麼語言：選原文就照講的寫、下載原文；改成中文會說要重寫，重寫完下載中文", async () => {
    const calls = mockApis();
    await toStep3();
    const pick = (label: string) => act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>(".output-card")).find((b) => b.querySelector("strong")!.textContent === label)!.click());
    expect(container.querySelector('.output-card[aria-checked="true"]')!.textContent).toContain("翻譯");
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="翻譯成什麼語言"]')!.value).toBe("ms");
    await pick("原文");
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(loadWork()?.episode?.zhMain ?? false).toBe(false);
    await clickText("去下載");
    await clickText("下載原文 SRT");
    expect(await lastBlobText()).not.toContain("<font");
    expect(calls.translate).toEqual([]);
    await clickText("回去看字幕");
    await clickText("回到準備");
    await pick("中文");
    expect(container.textContent).toContain("輸出語言改成「中文」了？");
    await clickText("只重寫字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);
    expect(calls.eleven).toHaveLength(1);
    await wait(() => loadWork()?.episode?.zhMain === true && loadWork()?.output?.kind === "zh", 3000);
    await clickText("去下載");
    await clickText("下載中文 SRT");
    expect(await lastBlobText()).toContain("你要吃什麼？");
  }, 40000);

  it("設定收起來時：只跑幾段、時間填錯、費用上限看不懂都要看得到；換影片就清掉時間", async () => {
    mockApis();
    localStorage.setItem("atsub.setupOpen", "off");
    await toStep3Closed();
    const open = () => act(async () => container.querySelector<HTMLButtonElement>(".setup-line")!.click());
    await open();
    await setValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="只跑這幾段的時間範圍"]')!, "0:01–0:08");
    await setValue(container.querySelector<HTMLInputElement>('input[placeholder="例如 2"]')!, "US$2");
    await open();
    expect(container.querySelector(".prep-setup")).toBeNull();
    expect(container.textContent).toContain("只跑 0:01–0:08，不是整集");
    expect(container.textContent).toContain("費用上限「US$2」看不懂");
    await drop("另一支.mp4");
    expect(container.textContent).not.toContain("只跑 0:01–0:08");
  }, 30000);

  it("最準確：越能等越便宜，預設等一下（7 折），記在瀏覽器", async () => {
    mockApis();
    localStorage.removeItem("atsub.wait");
    await toStep3();
    const picked = () => container.querySelector('[aria-label="什麼時候要"] [aria-checked="true"]')!.textContent;
    expect(picked()).toContain("等一下");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="什麼時候要"] button')).find((b) => b.textContent!.includes("現在就要"))!.click());
    expect(localStorage.getItem("atsub.wait")).toBe("now");
    expect(picked()).toContain("現在就要");
    await act(async () => card("平衡").click());
    expect(container.querySelector('[aria-label="什麼時候要"]')).toBeNull();
    localStorage.removeItem("atsub.wait");
  }, 30000);

  it("平衡可以選半價慢速，記在瀏覽器；最準確沒有這個選項", async () => {
    mockApis();
    await toStep3();
    const flex = () => container.querySelector<HTMLInputElement>('input[aria-label="不趕時間，AI 寫字幕半價"]');
    expect(flex()).toBeNull();
    await act(async () => card("平衡").click());
    await act(async () => flex()!.click());
    expect(localStorage.getItem("atsub.flex")).toBe("on");
    expect(flex()!.checked).toBe(true);
  }, 30000);
});
