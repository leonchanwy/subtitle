// 第一次來的人、平常做 CCY 的人：打開各頁看到的預設對不對，不會默默用錯設定、多付錢。句子都是編的。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { clearKeys, setKey, setOwn } from "../lib/keys";
import { aiWithKey } from "../lib/llm";
import { settlePreset } from "../lib/presets";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  clearKeys();
  localStorage.clear();
  window.location.hash = "";
});
const nap = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
async function go(hash: string) {
  window.location.hash = hash;
  await act(async () => root.render(<App />));
  await act(async () => void window.dispatchEvent(new HashChangeEvent("hashchange")));
  await nap();
  for (let i = 0; i < 40 && !box.querySelector("input[type=file]"); i++) await nap(50);
}
const pick = async (f: File) => {
  const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [f], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await nap(150);
};
const video = () => new File([new Uint8Array(9)], "第一支.mp4", { type: "video/mp4" });
const ask = () => box.querySelector('[aria-label="這支長片是哪一種"]');
const card = (t: string) => Array.from(ask()!.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent!.includes(t))!;
const select = (label: string) => Array.from(box.querySelectorAll("label")).find((l) => l.textContent!.startsWith(label))!.querySelector("select")!;
const choose = (label: string, v: string) =>
  act(async () => {
    const s = select(label);
    s.value = v;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
const ai = () => box.querySelector('[aria-label="AI 服務"] [aria-checked="true"]')!.textContent!;
const standard = () => Array.from(box.querySelectorAll("label.check")).find((l) => l.textContent!.includes("套用 CCY 長影片標準"))?.querySelector("input")?.checked;

describe("第一次做長片先問一句", () => {
  it("沒選過的人放了影片會問；選 CCY 就換成 CCY 的整組設定並記住，下次不再問", async () => {
    settlePreset(null, false); // 全新的瀏覽器
    setOwn(true); // 用自己的 key 才問：聽錯要整集重做、再付一次錢
    await go("#/transcribe");
    expect(ask()).toBeNull(); // 還沒放影片不問
    await pick(video());
    expect(ask()).not.toBeNull();
    expect(card("一般長片").getAttribute("aria-checked")).toBe("true");
    await act(async () => card("CCY 節目").click());
    expect(card("CCY 節目").getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("atsub.preset.long")).toBe("ccy-long");
    expect(box.querySelector(".setup-line")!.textContent).toContain("CCY");
    act(() => root.unmount());
    root = createRoot(box);
    await go("#/transcribe");
    await pick(video());
    expect(ask()).toBeNull();
  });

  it("選過「一般長片」的、本來就在做 CCY 的，都不問", async () => {
    localStorage.setItem("atsub.preset", "long");
    localStorage.setItem("atsub.preset.long", "long");
    localStorage.setItem("atsub.preset.picked.long", "1");
    await go("#/transcribe");
    await pick(video());
    expect(ask()).toBeNull();
    act(() => root.unmount());
    root = createRoot(box);
    localStorage.clear();
    localStorage.setItem("atsub.preset", "ccy-long");
    localStorage.setItem("atsub.preset.long", "ccy-long");
    await go("#/transcribe");
    await pick(video());
    expect(ask()).toBeNull();
  });

  it("收起來的那一列寫多久拿得到，不是單獨一個「等一下」", async () => {
    setOwn(true);
    await go("#/transcribe");
    expect(box.querySelector(".setup-line")!.textContent).toContain("約 20 分鐘好");
    expect(box.querySelector(".setup-line")!.textContent).not.toContain("等一下");
  });
});

describe("雙語字幕翻譯的預設", () => {
  it("平常做 CCY 的人：整組一起開（馬來語、繁體中文、標準、便宜的 AI），也不會說「已接上剛才的字幕」", async () => {
    localStorage.setItem("atsub.preset.long", "ccy-long");
    setKey("openai", "sk-test");
    setKey("anthropic", "sk-ant-test");
    await go("#/translate");
    expect([select("第一種語言").value, select("第二種語言").value, standard()]).toEqual(["馬來語", "繁體中文", true]);
    expect(ai()).toContain("OpenAI（推薦）");
    expect(select("模型").value).toBe("gpt-6-luna");
    expect(box.textContent).not.toContain("已接上剛才的");
  });

  it("其他人的預設不變；自己湊成馬來語＋繁體中文，標準和寫法一起套上，取消了就不再勾回去", async () => {
    setKey("anthropic", "sk-ant-test");
    await go("#/translate");
    expect([select("第一種語言").value, select("第二種語言").value, standard()]).toEqual(["廣東話口語", "英文", undefined]);
    expect(ai()).toContain("Claude（推薦）");
    await choose("第二種語言", "馬來語");
    expect(standard()).toBe(false);
    await choose("第一種語言", "繁體中文");
    expect(standard()).toBe(true);
    expect(Array.from(box.querySelectorAll("summary")).find((s) => s.textContent!.includes("翻譯風格"))!.textContent).toContain("馬來文照 CCY 的寫法");
    await act(async () => (Array.from(box.querySelectorAll("label.check")).find((l) => l.textContent!.includes("套用 CCY 長影片標準"))!.querySelector("input") as HTMLInputElement).click());
    expect(standard()).toBe(false);
    expect(ai()).toContain("Claude"); // 只有 Claude 的 key，不換成要另一把 key 的
  });

  it("自己選過 AI 就不再替他換", async () => {
    localStorage.setItem("atsub.preset.long", "ccy-long");
    setKey("openai", "sk-test");
    setKey("anthropic", "sk-ant-test");
    await go("#/translate");
    await act(async () => Array.from(box.querySelectorAll<HTMLButtonElement>('[aria-label="AI 服務"] button')).find((b) => b.textContent!.startsWith("Claude"))!.click());
    await choose("第二種語言", "英文");
    await choose("第二種語言", "繁體中文");
    expect(ai()).toContain("Claude");
  });
});

describe("已經填好的 key 先用", () => {
  it("想用的那家沒有 key，就用已經有 key 的那一家；都沒有才照原本的", () => {
    const k = (o: object) => ({ anthropic: "", openai: "", google: "", ...o });
    expect(aiWithKey(k({ anthropic: "a", openai: "o" }), "Claude")).toBe("Claude");
    expect(aiWithKey(k({ openai: "o" }), "Claude")).toBe("OpenAI");
    expect(aiWithKey(k({ google: "g" }), "OpenAI")).toBe("Gemini");
    expect(aiWithKey(k({}), "Claude")).toBe("Claude");
  });

  it("錯字修正：只有 OpenAI 的 key 就不用再弄一把 Claude 的", async () => {
    setKey("openai", "sk-test");
    await go("#/correct");
    expect(ai()).toContain("OpenAI");
    expect(box.textContent).not.toContain("還需要 Claude");
  });
});

describe("按不下去的時候說缺什麼", () => {
  const need = () => box.querySelector(".run-need")?.textContent;
  it("錯字修正：先放檔案，再填 key，都有了就不說", async () => {
    await go("#/correct");
    expect(need()).toBe("先放字幕檔");
    await pick(new File(["1\n00:00:00,000 --> 00:00:01,000\n你好\n"], "a.srt"));
    expect(need()).toBe("先填上面的 API Key");
    await act(async () => ["openai", "google", "anthropic"].forEach((k) => setKey(k as "openai", "x")));
    expect(need()).toBeUndefined();
  });

  it("影音轉字幕：選了用自己的 key、一把都沒有，才說可以用 Premiere 面板", async () => {
    setOwn(true);
    await go("#/transcribe");
    await pick(video());
    expect(box.querySelector(".need-key")!.textContent).toContain("沒有 key？在 Premiere 的 Sweetice 面板");
    await act(async () => setKey("elevenlabs", "x"));
    expect(box.querySelector(".need-key")!.textContent).not.toContain("沒有 key？");
  });

  it("翻譯、錯字修正也一樣：說哪幾家都可以，還有 Premiere 面板；有一把 AI 的 key 就不說", async () => {
    for (const hash of ["#/translate", "#/correct"]) {
      await go(hash);
      const said = box.querySelector(".need-key")!.textContent;
      expect(said).toContain("Claude、OpenAI、Google AI Studio 有一把就能用");
      expect(said).toContain("在 Premiere 的 Sweetice 面板「剪輯 › 上字幕」做，用 Google 登入一次就好");
    }
    expect(box.querySelector(".need-key")!.textContent).not.toContain("馬來文");
    await act(async () => setKey("openai", "x"));
    expect(box.querySelector(".need-key small")).toBeNull();
  });
});
