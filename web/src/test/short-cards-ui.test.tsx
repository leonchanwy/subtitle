// 短影片從介面走一次：選創作短片 → 轉錄 → 校對預覽照風格 → 字卡步驟（新增、編輯、刪除、Claude 建議）→ 匯出給 Premiere
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { clearKeys, setKey } from "../lib/keys";
import { setClientOverridesForTests } from "../lib/llm";
import { downloadZip } from "../lib/zip";

vi.mock("../lib/audio", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/audio")>();
  return { ...real, decodeToMono16k: async () => new Float32Array(16000 * 7) };
});
// 下載 zip 改成記下內容，測試再打開來看
vi.mock("../lib/zip", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/zip")>();
  return { ...real, downloadZip: vi.fn() };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

let container: HTMLDivElement;
let root: Root;
let realFetch: typeof fetch;

beforeEach(() => {
  localStorage.clear();
  // 走「整份清單」和打開的設定；預設的「看一遍」在 watch-ui.test.tsx
  localStorage.setItem("atsub.setupOpen", "on");
  localStorage.setItem("atsub.proofView", "list");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  realFetch = globalThis.fetch;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearKeys();
  setClientOverridesForTests({});
  globalThis.fetch = realFetch;
  window.location.hash = "";
  vi.mocked(downloadZip).mockClear();
});

const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("等太久：" + container.textContent?.slice(0, 300));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
};
const buttons = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
const button = (label: string) => buttons().find((b) => b.textContent === label);
const clickText = async (label: string) => {
  await wait(() => !!button(label) && !button(label)!.disabled);
  await act(async () => button(label)!.click());
};
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => container.querySelector<T>(`[aria-label="${label}"]`)!;
async function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

function words(text: string, gapAfter: number[]) {
  let t = 0;
  return Array.from(text).map((c, i) => {
    const w = { text: c, start: t, end: t + 0.25, type: "word" };
    t += 0.25 + (gapAfter.includes(i) ? 0.8 : 0);
    return w;
  });
}

async function open() {
  window.location.hash = "#/transcribe";
  await act(async () => root.render(<App />));
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await new Promise((r) => setTimeout(r, 50));
  });
  await wait(() => !!container.querySelector("input[type=file]"));
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File(["x"], "clip.mp4", { type: "video/mp4" })], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(() => !!container.querySelector(".drop.has-file"));
  // 先選短片，再選風格：創作短片
  const kind = Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="片種"] button')).find((b) => b.textContent === "短片")!;
  await act(async () => kind.click());
  const short = Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="風格"] button')).find((b) => b.textContent === "創作短片")!;
  await act(async () => short.click());
}

function readZipNames(bytes: Uint8Array): { name: string; text: string }[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: { name: string; text: string }[] = [];
  let p = 0;
  const dec = new TextDecoder();
  while (p + 30 <= bytes.length && v.getUint32(p, true) === 0x04034b50) {
    const size = v.getUint32(p + 18, true);
    const nameLen = v.getUint16(p + 26, true);
    const extra = v.getUint16(p + 28, true);
    const name = dec.decode(bytes.subarray(p + 30, p + 30 + nameLen));
    const data = bytes.subarray(p + 30 + nameLen + extra, p + 30 + nameLen + extra + size);
    out.push({ name, text: dec.decode(data) });
    p += 30 + nameLen + extra + size;
  }
  return out;
}

describe("短影片的兩個風格", () => {
  it("準備這一步可以選創作短片或節目短片，節目短片的畫面數字可以改、可以恢復預設", async () => {
    const { getPreset, basePreset } = await import("../lib/presets");
    await open();
    expect(container.textContent).toContain("創作短片");
    expect(container.textContent).toContain("節目短片");
    await clickText("節目短片");
    expect(container.textContent).toContain("寫法、斷句、馬來文都照 CCY 長影片");
    expect(localStorage.getItem("atsub.preset")).toBe("short-show");
    expect(container.textContent).toContain("量自最近 10 支節目短片");
    expect(field("規則：小字字級").value).toBe("46");
    expect(field("規則：小字位置").value).toBe("1229");
    await setValue(field("規則：小字字級"), "50");
    expect(getPreset("short-show").look?.dialogSize).toBe(50);
    expect(getPreset("short-creative").look?.dialogSize).toBe(54);
    await clickText("恢復 節目短片 的預設規則");
    expect(getPreset("short-show")).toEqual(basePreset("short-show"));
  });

  it("創作短片：校對預覽照風格畫，字卡步驟可以新增、編輯、刪除，Claude 建議可以接受，最後匯出 Premiere 的 zip", async () => {
    const text = "為什麼你們不愛喝氣泡水它喝起來就有一點海鹽的味道";
    globalThis.fetch = (async () => new Response(JSON.stringify({ text, words: words(text, [10, 18]) }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    let sent: Record<string, unknown> | null = null;
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async (_input, init) => {
        sent = JSON.parse(String(init?.body));
        const base = { bigUse: "none", dialog: "none", anchor: "", role: "none", varietyType: "none", reason: "", sure: true };
        const suggestions = [
          { ...base, type: "big", from: 1, to: 1, text: "為什麼不愛喝", bigUse: "title", dialog: "hide", reason: "開場問題" },
          { ...base, type: "big", from: 3, to: 3, text: "海鹽", bigUse: "complete", dialog: "keep", anchor: "海鹽", reason: "補完句子" },
          { ...base, type: "variety", from: 2, to: 2, text: "蛤?!", varietyType: "reaction", sure: false, reason: "不確定是笑點" },
        ];
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ suggestions }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    setKey("elevenlabs", "el-test");
    setKey("anthropic", "sk-ant-test");
    await open();
    // 預設是創作短片
    expect(container.querySelector('[aria-label="風格"] [aria-checked="true"]')!.textContent).toBe("創作短片");
    const pause = Array.from(container.querySelectorAll<HTMLButtonElement>("button.mode-card")).find((b) => b.textContent!.includes("依停頓"))!;
    await act(async () => pause.click());
    await clickText("開始做字幕");
    await wait(() => !!container.querySelector(".cue-list"), 15000);

    // 和長片一樣三步；字卡要用才從下載頁打開
    const steps = () => Array.from(container.querySelectorAll(".stepper li")).map((li) => li.textContent);
    expect(steps()).toEqual(["準備", "看一遍", "下載"]);
    const cues = Array.from(container.querySelectorAll<HTMLInputElement>(".cue-text")).map((i) => i.value);
    expect(cues).toEqual(["為什麼你們不愛喝氣泡水", "它喝起來就有一點", "海鹽的味道"]);
    // 預覽照創作短片畫：小字 54 px（畫面寬 5%）、中心在 73%
    await act(async () => container.querySelectorAll<HTMLElement>(".cue-row")[0].click());
    const dialog = container.querySelector<HTMLElement>('[data-testid="short-overlay"] [data-kind="dialog"]')!;
    expect(dialog.textContent).toBe("為什麼你們不愛喝氣泡水");
    expect(dialog.style.fontSize).toBe("5cqw");
    expect(dialog.style.top).toBe("72.92%");
    expect(container.querySelector('[data-testid="sub-overlay"]')).toBeNull();

    await clickText("去下載");
    await wait(() => container.textContent!.includes("字卡（Beta）"));
    await clickText("加字卡");
    // 字卡還是試用版：打開時步驟列才出現，標 Beta
    expect(steps()).toEqual(["準備", "看一遍", "字卡Beta", "下載"]);
    expect(container.textContent).toContain("還沒有字卡");

    // 自己加一張，改字、改種類，再刪掉
    const addBtn = buttons().find((b) => b.textContent!.startsWith("新增字卡"))!;
    await act(async () => addBtn.click());
    expect(container.querySelectorAll('[data-testid="card-row"]')).toHaveLength(1);
    await setValue(field("字卡文字"), "清爽又解渴喝了還想喝");
    await wait(() => container.textContent!.includes("上限 7 字"));
    await setValue(field<HTMLSelectElement>("字卡種類"), "label");
    expect(field<HTMLSelectElement>("標籤的角色").value).toBe("host");
    await act(async () => buttons().find((b) => b.getAttribute("aria-label") === "刪除字卡 清爽又解渴喝了還想喝")!.click());
    expect(container.querySelectorAll('[data-testid="card-row"]')).toHaveLength(0);

    // 請 Claude 建議：顯示費用，送整支片一次
    expect(container.textContent).toMatch(/(約 US\$[\d.]+|不到 US\$0\.01)・約 3 句/);
    await clickText("請 Claude Opus 建議字卡");
    await wait(() => container.textContent!.includes("Claude 的建議（3 條）"));
    expect(sent!.model).toBe("claude-opus-5-5");
    expect(container.textContent).toContain("沒把握");
    await clickText("接受有把握的");
    expect(container.querySelectorAll('[data-testid="card-row"]')).toHaveLength(2);
    expect(container.textContent).toContain("Claude 的建議（1 條）");
    await clickText("刪掉");
    expect(container.textContent).toContain("Claude 的建議（0 條）");
    // 開場標題收起小字：0 秒時預覽上只有大字
    const overlay = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="short-overlay"] .short-card')).map((e) => `${e.dataset.kind}:${e.textContent}`);
    expect(overlay()).toEqual(["big:為什麼不愛喝"]);
    // 字卡存在瀏覽器
    expect(JSON.parse(localStorage.getItem("atsub.shortCards")!).extras).toHaveLength(2);

    await clickText("回到下載");
    await wait(() => !!container.querySelector('section[aria-label="下載"]'));
    expect(steps()).toEqual(["準備", "看一遍", "下載"]);
    expect(container.textContent).toContain("已加 2 張");
    expect(container.textContent).not.toContain("premiere-export.md"); // 同事打不開的文件不要叫人去看
    await setValue(field<HTMLSelectElement>("影格率"), "25");
    await clickText("下載 Premiere 字卡包（.zip）");
    expect(vi.mocked(downloadZip)).toHaveBeenCalledTimes(1);
    const [bytes, fileName] = vi.mocked(downloadZip).mock.calls[0];
    expect(fileName).toBe("clip_premiere.zip");
    const files = readZipNames(bytes);
    expect(files.map((f) => f.name)).toEqual(["clip_01-dialog.srt", "clip_02-big.srt", "clip_cards.xml", "clip_cards.json", "README.txt"]);
    const doc = JSON.parse(files.find((f) => f.name === "clip_cards.json")!.text);
    expect(doc.frameRate.fps).toBe(25);
    expect(doc.cards.map((c: { kind: string; text: string }) => `${c.kind}:${c.text}`)).toEqual(["big:為什麼不愛喝", "dialog:它喝起來就有一點", "dialog:海鹽的味道", "big:海鹽"]);
  }, 30000);
});
