// 專有名詞表面板的「匯入名單檔」：選檔、看預覽、按合併或取代
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GlossaryIO } from "../GlossaryIO";
import { type Glossary, defaultGlossary } from "../lib/glossary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let latest: Glossary;

function Harness() {
  const [g, setG] = useState<Glossary>(defaultGlossary("ccy-long"));
  latest = g;
  return <GlossaryIO glossary={g} presetId="ccy-long" onChange={setG} />;
}

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const button = (label: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label);

async function choose(content: string, name: string) {
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [new File([content], name)], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  for (let i = 0; i < 50 && !container.querySelector(".glossary-import"); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
}

// 名單上的人名都是編的
const csv = "\uFEFFgroup,zh,ms,misheard\r\npeople,阿明,Ah Ming,阿名\r\nbrands,西西歪,CCY,\r\n外星,阿珍,,\r\n";

describe("匯入名單檔", () => {
  it("先顯示會新增、更新幾個詞和跳過的行，按合併才寫進表裡", async () => {
    await choose(csv, "名單.csv");
    const text = container.textContent!;
    expect(text).toContain("「名單.csv」裡有 2 個詞");
    expect(text).toContain("第 4 行：不認得的組別「外星」");
    expect(text).toContain("新增 1 個、更新 0 個，其他的不動");
    expect(latest.people).toBe("小胖 | Lim Li");
    await act(async () => button("合併")!.click());
    expect(latest.people).toBe("小胖 | Lim Li\n阿名=阿明 | Ah Ming");
    expect(container.textContent).toContain("匯入好了：新增 1 個詞、更新 0 個");
    expect(container.querySelector(".glossary-import")).toBeNull();
  });

  it("取代會把名單裡有的組別整組換掉", async () => {
    await choose(csv, "名單.csv");
    await act(async () => button("取代")!.click());
    expect(latest.people).toBe("阿名=阿明 | Ah Ming");
    expect(latest.brands).toBe("西西歪 | CCY");
  });

  it("讀不了的檔案只顯示原因，表不變", async () => {
    const before = latest;
    await choose("這不是名單", "亂寫.csv");
    expect(container.textContent).toContain("「亂寫.csv」讀不了");
    expect(button("合併")).toBeUndefined();
    await act(async () => button("關閉")!.click());
    expect(latest).toEqual(before);
  });
});
