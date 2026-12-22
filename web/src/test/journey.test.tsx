// 照使用者會走的路，整頁從頭走到下載：重放同一支影片、連做兩支、刪了再復原、切過再重寫、重寫失敗、換語言。句子都是編的。
import { act, useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { CUT_TABLE_VERSION, type CutTable, type ScanState } from "../lib/cutscan";
import { listHistory } from "../lib/history";
import { loadWork, workSaved } from "../lib/work";
import { LONG, S, type Said, api, box, btn, click, install, key, lastText, names, nap, now, open, output, pickFile, player, playTo, reopen, setVal, step, text, useKeys, vid, wait, wmain } from "./helpers/journeyKit";

vi.mock("../lib/audio", async (io) => ({ ...(await io<typeof import("../lib/audio")>()), decodeToMono16k: async () => new Float32Array(16000 * 20) }));
const scan: { now: Partial<ScanState>; tell: Set<() => void> } = { now: {}, tell: new Set() };
vi.mock("../lib/useCutScan", () => ({
  useCutScan: () => {
    const [, bump] = useState(0);
    useEffect(() => {
      const f = () => bump((n) => n + 1);
      scan.tell.add(f);
      return () => void scan.tell.delete(f);
    }, []);
    return { status: "failed", progress: 0, etaSec: 0, table: null, pause: () => {}, resume: () => {}, ...scan.now };
  },
}));
install();

const zh = { 1: "大家好我是Amira", 2: "?你要吃什麼？" };
function begin(o: { preset?: string; keys?: Parameters<typeof useKeys>[0]; said?: Said } = {}) {
  scan.now = {};
  localStorage.setItem("atsub.preset", o.preset ?? "ccy-long");
  localStorage.setItem("atsub.wait", "now");
  const c = api({ said: () => o.said ?? LONG, zh });
  useKeys(o.keys ?? ["elevenlabs", "openai"]);
  return c;
}
const make = async (n = "a.mp4") => {
  await pickFile(".drop input[type=file]", vid(n));
  await click("開始做字幕");
  await wait(() => !!S.container.querySelector(".watch"), "看一遍", 15000);
};
/** 播到 t，把那句改成 v（空的就是刪掉） */
const editAt = async (t: number, v: string) => {
  if (btn("回去看上一句")) await click("回去看上一句");
  else if (btn(/(開始看|接著看)$/)) await wmain();
  // 先暫停再跳，不然會停在中間沒把握的那句
  if (!player.paused) await key(" ");
  await act(async () => {
    player.t = t;
    S.container.querySelector("video")!.dispatchEvent(new Event("timeupdate"));
  });
  await key("Enter");
  await setVal(box(), v);
  await key("Enter", box());
  await nap(700);
};
const download = async () => {
  await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip, .watch-body.done ~ .btn")!.click());
  await wait(() => !!S.container.querySelector('section[aria-label="下載"]'), "下載");
};

describe("做過的影片", () => {
  it("同一次打開裡又放一次同一支：有「接著上次的字幕」可以按，按重新做要先問，不會悄悄重付", async () => {
    const c = begin();
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    await make();
    await editAt(1, "人手改過的字");
    await step("準備");
    await pickFile(".drop input[type=file]", vid("放錯的.mp4"));
    await nap(100);
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("開始做字幕");
    await nap(200);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(c.eleven).toBe(1);
    await click("接著上次的字幕");
    await nap(700);
    expect(loadWork()!.cues[0].text).toBe("人手改過的字");
  }, 40000);

  it("上次的 A 還在卡片上、又做好 B：按卡片的「不用了」不會把 B 清掉", async () => {
    begin();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await make("a.mp4");
    await editAt(1, "A 的字");
    await reopen();
    await make("b.mp4");
    await editAt(1, "B 人手改過的字");
    await step("準備");
    await click("不用了");
    await workSaved();
    expect(loadWork()!.cues[0].text).toBe("B 人手改過的字");
    expect(S.container.querySelector(".resume-card")).toBeNull();
    // A 沒有不見：還沒下載的自動放進紀錄
    expect((await listHistory()).map((h) => h.sourceName)).toContain("a.mp4");
  }, 40000);
});

describe("看一遍改過之後", () => {
  it("刪掉一句再復原：原話、翻譯都回來；之後改別句，它的翻譯也不會掉", async () => {
    const c = begin();
    await open();
    await make();
    await nap(700);
    const before = loadWork()!.episode!.lines[1];
    await editAt(3, "");
    expect(loadWork()!.cues.map((x) => x.text)).not.toContain("你要吃什麼？");
    await key("z", window, { code: "KeyZ", ctrlKey: true });
    await nap(700);
    const back = loadWork()!.episode!.lines[1];
    expect(back).toMatchObject({ id: "l0002", source: "kau nak makan apa", zh: { text: "你要吃什麼？" } });
    expect(back.candidates).toEqual(before.candidates);
    await download();
    await wait(() => !!btn("下載雙語 SRT") && !btn("下載雙語 SRT")!.disabled, "翻好");
    const n = c.translate.length;
    // 換頁回來是新的播放器，一開始是停著的
    Object.assign(player, { t: 0, paused: true });
    await click("回去看字幕");
    await editAt(9, "這個真的超好吃");
    const lines = loadWork()!.episode!.lines;
    expect(lines.map((l) => l.id)).toEqual(["l0001", "l0002", "l0003", "l0004", "l0005", "l0006"]);
    expect(lines[1].ms?.text).toBeTruthy();
    expect(lines.filter((l) => l.ms?.stale).map((l) => l.id)).toEqual(["l0004"]);
    expect(c.translate).toHaveLength(n);
  }, 40000);

  for (const how of ["刪一句", "切一句"])
    it(`${how}之後換成中文「只重寫字幕」：真的不用再付轉錄費`, async () => {
      const c = begin({ preset: "long" });
      vi.spyOn(window, "confirm").mockReturnValue(true);
      await open();
      await output("原文");
      await make();
      if (how === "刪一句") await editAt(9, "");
      else {
        await wmain();
        await playTo(9);
        await key("Enter");
        box().setSelectionRange(4, 4);
        await act(async () => S.container.querySelector<HTMLButtonElement>('[aria-label="從游標切成兩句"]')!.click());
        await nap(700);
      }
      const heard = c.openai;
      await step("準備");
      await output("中文");
      await click("只重寫字幕");
      await wait(() => !!S.container.querySelector(".watch"), "重寫", 15000);
      expect([c.eleven, c.openai]).toEqual([1, heard]);
      expect(text()).not.toContain("斷句和上次不一樣");
    }, 40000);

  it("貼齊過鏡頭再重寫，有一批失敗：沒寫成的句子真的留著人改過的字", async () => {
    const T = ["今天我們去夜市", "這個真的很好吃", "我想買三個帶回家", "下次再一起來吧", "你有沒有看過海", "風很大要小心喔"];
    begin({ said: T.map((t, i) => [t, i * 100 + 1, i * 100 + 3, "speaker_0"]) });
    scan.now = { status: "scanning", progress: 0.3 };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await output("中文");
    await make();
    const table: CutTable = { fileKey: "k", duration: 620, cuts: [100.8, 200.8, 300.8, 400.8, 500.8], scanned: [[0, 620]], scannedUntil: 620, version: CUT_TABLE_VERSION };
    await act(async () => {
      scan.now = { status: "done", progress: 1, table };
      scan.tell.forEach((f) => f());
    });
    await nap(300);
    await editAt(501.5, "風很大你要戴好帽子");
    expect(loadWork()!.episode!.lines[5].start).toBe(500.8);
    await step("準備");
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) =>
      String(u).endsWith("/v1/responses") && /\d\] (?:\S+ )?A風很大/.test(String(i?.body)) ? Response.json({ error: { message: "server error" } }, { status: 500 }) : real(u, i)) as typeof fetch;
    const st = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => st(f, ms && ms >= 1000 ? 10 : ms)) as typeof setTimeout);
    await click("只重寫字幕");
    await wait(() => !!S.container.querySelector(".watch"), "重寫", 20000);
    await nap(700);
    expect(text()).toContain("先留著重寫前的字");
    expect(loadWork()!.episode!.lines[5].zh!.text).toBe("風很大你要戴好帽子");
  }, 60000);
});

describe("短片", () => {
  const card = (label: string) => Array.from(S.container.querySelectorAll<HTMLButtonElement>('[aria-label="這支短片是哪一種"] button')).find((b) => b.textContent!.includes(label));

  it("短片預設現在就要、一次寫好；長片記自己的，兩個不會互相改", async () => {
    begin({ preset: "short-creative" });
    localStorage.removeItem("atsub.wait");
    await open();
    await pickFile(".drop input[type=file]", vid());
    expect(S.container.querySelector(".setup-line")!.textContent).toContain("現在就要");
    await act(async () => (S.container.querySelector<HTMLButtonElement>("button.setup-line") ?? btn(/改設定$/)!).click());
    await click("長片");
    expect(S.container.querySelector('[aria-label="什麼時候要"] [aria-checked="true"]')!.textContent).toContain("等一下");
    await click(/^放過夜/);
    await click("短片");
    expect(S.container.querySelector('[aria-label="什麼時候要"] [aria-checked="true"]')!.textContent).toContain("現在就要");
    expect([localStorage.getItem("atsub.wait"), localStorage.getItem("atsub.wait.short")]).toEqual(["8h", null]);
  }, 40000);

  it("第一次做短片會問是節目剪出來的還是原創的，選過就記住、不再問", async () => {
    begin({ preset: "short-show" });
    await open();
    expect(card("節目短片")).toBeUndefined();
    await pickFile(".drop input[type=file]", vid());
    await wait(() => !!card("節目短片"), "短片卡片");
    expect(card("節目短片")!.getAttribute("aria-checked")).toBe("true");
    expect(card("不是短片")).toBeUndefined();
    await act(async () => card("創作短片")!.click());
    expect(card("創作短片")!.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("atsub.preset")).toBe("short-creative");
    // 原創短片預設照原話寫
    expect(S.container.querySelector('.output-card.selected[role="radio"][aria-checked="true"]')).toBeTruthy();
    await reopen();
    await pickFile(".drop input[type=file]", vid());
    await nap(100);
    expect(card("創作短片")).toBeUndefined();
    expect(S.container.querySelector(".setup-line")!.textContent).toContain("創作短片");
  }, 40000);
});

describe("輸出語言", () => {
  it("只有 Claude 和 ElevenLabs、選中文：準備頁先說清楚；下載頁帶去能只補外語句的那一頁", async () => {
    begin({ preset: "long", keys: ["elevenlabs", "anthropic"] });
    await open();
    await output("中文");
    expect(text()).toContain("外語句的中文要到下載頁再翻一次");
    await make();
    await download();
    expect(text()).toContain("這份還是原文，沒有寫成中文");
    const a = Array.from(S.container.querySelectorAll("a")).find((x) => x.textContent!.includes("把外語句寫成中文"))!;
    await act(async () => a.click());
    await act(async () => void (window.location.hash = "#/translate"));
    await wait(() => text().includes("已接上剛才校對好的 6 句"), "翻譯頁");
    expect(text()).toContain("全中文版");
  }, 40000);

  it("節目短片：和長片一樣三步，看完自動寫馬來文；雙語、只要中文兩種都直接有按鈕，字卡包也拿得到", async () => {
    begin({ preset: "short-show" });
    await open();
    await make();
    expect(Array.from(S.container.querySelectorAll(".stepper li")).map((l) => l.textContent)).toEqual(["準備", "看一遍", "下載"]);
    await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip")!.click());
    await wait(() => !!btn("下載雙語 SRT") && !btn("下載雙語 SRT")!.disabled, "翻好");
    expect(btn("下載 Premiere 字卡包（.zip）")).toBeTruthy();
    await click("下載雙語 SRT");
    // 短片的字是白的，不帶長片那個深藍色
    expect(await lastText()).toMatch(/你要吃什麼？\nkau nak makan apa/i);
    expect(await lastText()).toContain("Terjemahan l0004");
    expect(await lastText()).not.toContain("<font");
    await click("下載中文 SRT");
    expect(await lastText()).toContain("你要吃什麼？");
    expect(await lastText()).not.toContain("Terjemahan");
  }, 40000);

  it("兩把 key、什麼都不改：放影片、填名字、開始、看完、下載，一路都有下一步", async () => {
    const c = begin();
    await open();
    await names("Amira");
    await make();
    await wmain();
    await playTo(30);
    expect(now()).toBe("你要吃什麼？");
    await key(" ");
    await playTo(30);
    expect(text()).toContain("看完了，字幕好了");
    await wmain();
    await wait(() => !!btn("下載雙語 SRT") && !btn("下載雙語 SRT")!.disabled, "翻好");
    await click("下載雙語 SRT");
    const srt = await lastText();
    expect(srt.trim().split("\n\n")).toHaveLength(6);
    expect(srt).not.toContain("待翻譯");
    expect([c.eleven, c.openai, c.compose.length, c.translate.length]).toEqual([1, 1, 1, 1]);
  }, 40000);
});
