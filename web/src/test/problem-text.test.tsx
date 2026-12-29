// 出錯畫面的「複製問題內容」「問 Claude」：帶走什麼、不帶走什麼
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ErrorScreen } from "../ErrorScreen";
import { problemText } from "../lib/problemText";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const show = async (message: string) => {
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () => root!.render(<ErrorScreen error={new Error(message)} onRetry={() => {}} />));
  const find = (text: string) => [...el.querySelectorAll<HTMLElement>("button, a")].find((b) => b.textContent === text);
  return { el, find };
};
afterEach(() => act(() => root?.unmount()));

it("有哪一頁、錯誤、版本、瀏覽器；沒有引號裡的內容、檔名和網址後面的參數", () => {
  const t = problemText(new TypeError(`Unexpected token in "大家好我是" at 小明訪談.srt`), "#/edit?name=小明", "Chrome");
  expect(t).toMatch(/哪一頁：edit\n錯誤訊息：TypeError：/);
  expect(t).toMatch(/網站版本：.+\n瀏覽器：Chrome$/);
  expect(t).not.toMatch(/大家好|小明/);
});

it("按「複製問題內容」：剪貼簿拿到的和畫面上看得到的一樣", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { el, find } = await show("boom");
  await act(async () => find("複製問題內容")!.click());
  expect(el.textContent).toContain("複製好了");
  expect(writeText.mock.calls[0][0]).toBe(el.querySelector("pre")?.textContent);
  expect(find("問 Claude")!.getAttribute("href")).toMatch(/^claude:\/\/claude\.ai\/new\?q=/);
});

it("網站剛更新、正在載入新版時不出現", async () => {
  const { find } = await show("Failed to fetch dynamically imported module");
  expect(find("複製問題內容")).toBeUndefined();
});
