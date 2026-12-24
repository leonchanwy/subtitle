// 照使用者會走的路，整頁從頭走到下載：重放同一支影片、連做兩支、刪了再復原、切過再重寫、重寫失敗、換語言。句子都是編的。
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import App from "../App";
import { CUT_TABLE_VERSION, type CutTable, type ScanState } from "../lib/cutscan";
import { listHistory } from "../lib/history";
import { getClientOverrides, setClientOverridesForTests } from "../lib/llm";
import { loadPendings, sameSetup, savePending } from "../lib/pending";
import { type Preset, basePreset } from "../lib/presets";
import { handOff } from "../lib/srt";
import { clearWork, hydrateWork, keepFile, loadWork, saveWork, workSaved } from "../lib/work";
import { openEntry } from "../pages/History";
import { type Api, LONG, S, type Said, api, box, btn, click, install, key, lastText, names, nap, now, open, output, pickFile, player, playTo, reopen, setVal, step, text, useKeys, vid, wait, wmain } from "./helpers/journeyKit";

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
function begin(o: { preset?: string; keys?: Parameters<typeof useKeys>[0]; said?: Said; clips?: Api["clips"] } = {}) {
  scan.now = {};
  localStorage.setItem("atsub.preset", o.preset ?? "ccy-long");
  localStorage.setItem("atsub.wait", "now");
  const c = api({ said: () => o.said ?? LONG, zh, clips: o.clips });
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

describe("看一遍之前，先請 Claude 找怪怪的句子", () => {
  it("複製指令、貼回答，要看的句數變多；重新打開還在；不要了就拿掉", async () => {
    let board = "";
    const clipboard = { writeText: async (t: string) => void (board = t), readText: async () => board };
    begin();
    vi.stubGlobal("navigator", Object.create(navigator, { userAgent: { value: "Macintosh" }, clipboard: { value: clipboard } }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await open();
    await make();
    const left = () => S.container.querySelector(".watch-left")!.textContent!;
    const before = left();
    await click("先請 Claude 找怪怪的句子");
    await wait(() => board.includes("最該請人回去聽一次"), "複製指令");
    const lines = [...board.matchAll(/^(\d+)　\d+:\d\d　(.+?)(?: ┃|$)/gm)];
    expect(lines.length).toBeGreaterThan(2);
    // 挑一句本來不會停的
    const n = Number(lines.at(-1)![1]);
    board = JSON.stringify({ for: board.match(/"for":"(\w+)"/)![1], look: [{ n, text: "別的意思", why: "講不通" }] });
    await click("貼上 Claude 的回答");
    await wait(() => text().includes("Claude 找了 1 句覺得怪的"), "收下");
    expect(left()).not.toBe(before);
    expect(left()).toMatch(/還有 \d+ 句要看/);
    expect(JSON.parse(localStorage.getItem("atsub.suspects")!)[0].list).toHaveLength(1);
    await click("不要了");
    await wait(() => left() === before, "拿掉");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }, 30000);
});

describe("連續做好幾集（2026-12-23 總彩排）", () => {
  it("第二集不會帶著上一集的來賓名字；再放第一集進來，說做過了，接著那份不用再付錢，改過的字還在", async () => {
    const c = begin();
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await names("小明, Amira");
    await click("開始做字幕");
    await wait(() => !!S.container.querySelector(".watch"), "看一遍", 15000);
    await editAt(1, "A 手改過的字");
    await step("準備");
    await pickFile(".drop input[type=file]", vid("b.mp4"));
    expect(S.container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!.value).toBe("");
    await click("開始做字幕");
    await wait(() => !!S.container.querySelector(".watch"), "第二集", 15000);
    await nap(700);
    await step("準備");
    const paid = Object.values(c).flat().length;
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await wait(() => text().includes("這支影片做過了，要接著那一份嗎"), "認得做過的");
    // 沒看到卡片直接按開始：先問，說不要就不會付錢
    if (btn("開始做字幕")) {
      await click("開始做字幕");
      expect(ask.mock.calls.at(-1)![0]).toContain("這支影片做過了");
    }
    await click("接著那一份，不用再付錢");
    await wait(() => !!S.container.querySelector(".watch"), "接回第一集");
    await nap(700);
    expect(loadWork()!.fileName).toBe("a.mp4");
    expect(loadWork()!.cues[0].text).toBe("A 手改過的字");
    expect(Object.values(c).flat().length).toBe(paid);
    vi.restoreAllMocks();
  }, 60000);
  it("做完一集，先打下一集的來賓名字、再放影片：剛打好的留著", async () => {
    begin();
    await open();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await names("小明");
    await click("開始做字幕");
    await wait(() => !!S.container.querySelector(".watch"), "看一遍", 15000);
    await step("準備");
    await names("下一集的來賓");
    await pickFile(".drop input[type=file]", vid("b.mp4"));
    expect(S.container.querySelector<HTMLInputElement>('input[aria-label="這一集的人名"]')!.value).toBe("下一集的來賓");
  }, 30000);
  it("清單裡把一句刪光：切去別的地方再回來還能打字；去下載時才拿掉，不會冒出最早聽到的原話", async () => {
    localStorage.setItem("atsub.proofView", "list");
    begin();
    await open();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("開始做字幕");
    await wait(() => !!S.container.querySelector(".cue-list"), "清單", 15000);
    await act(async () => [...S.container.querySelectorAll<HTMLButtonElement>(".view-tab")].find((b) => b.textContent!.startsWith("全部"))!.click());
    const rows = () => [...S.container.querySelectorAll<HTMLInputElement>(".cue-text")];
    const n = rows().length;
    await act(async () => rows()[1].focus());
    await setVal(rows()[1], "");
    await act(async () => rows()[1].blur());
    expect(rows()).toHaveLength(n);
    await act(async () => rows()[1].focus());
    await setVal(rows()[1], "回來再打的");
    await act(async () => rows()[1].blur());
    expect(rows()[1].value).toBe("回來再打的");
    await act(async () => rows()[1].focus());
    await setVal(rows()[1], "");
    await act(async () => rows()[1].blur());
    await click(/^寫馬來文$/);
    await wait(() => !!S.container.querySelector('section[aria-label="下載"]'), "下載");
    await nap(700);
    expect(loadWork()!.cues).toHaveLength(n - 1);
    expect(loadWork()!.episode!.lines).toHaveLength(n - 1);
    localStorage.removeItem("atsub.proofView");
  }, 30000);
  it("下載之後又改馬來文：說手上那份舊了，請再下載一次；紀錄裡換下一集之前是新的", async () => {
    begin();
    await open();
    await make();
    await download();
    await wait(() => !!btn(/^下載雙語 SRT$/) && !btn(/^下載雙語 SRT$/)!.disabled, "馬來文寫好", 15000);
    await click(/^下載雙語 SRT$/);
    expect(text()).not.toContain("之後又改過");
    await step("看一遍");
    await editAt(1, "下載後才改");
    await step("下載");
    await wait(() => text().includes("剛才下載的那份之後又改過，請再下載一次"), "說舊了");
  }, 60000);
});

describe("看一遍的自動紀錄", () => {
  it("改了哪句、停下來有沒有改，跟著下載存進紀錄；從紀錄打開再看，接著記，不會重來", async () => {
    begin();
    await open();
    await make();
    await editAt(1, "大家好我是小明");
    await wait(() => (loadWork()?.watched?.lines.length ?? 0) > 0, "存檔裡有");
    const mine = loadWork()!.watched!.lines.find((l) => l.from.length === 0)!;
    expect(mine).toMatchObject({ did: "edit" });
    await download();
    await click(/^下載.*SRT$/);
    // 下載後停一下才記進紀錄
    await nap(1500);
    const e = (await listHistory())[0];
    expect(e.watched!.lines).toContainEqual(mine);
    // 自動存檔換成別的之後，從紀錄打開：帶得回來
    clearWork();
    await openEntry(e);
    expect(loadWork()!.watched!.lines).toContainEqual(mine);
  }, 30000);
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
    expect(S.container.querySelector(".setup-line")!.textContent).toContain("幾分鐘好"); // 選的是「現在就要」
    await act(async () => (S.container.querySelector<HTMLButtonElement>("button.setup-line") ?? btn(/改設定$/)!).click());
    await click("長片");
    expect(S.container.querySelector('[aria-label="什麼時候要"] [aria-checked="true"]')!.textContent).toContain("等一下");
    await click(/^放過夜/);
    await click("短片");
    expect(S.container.querySelector('[aria-label="什麼時候要"] [aria-checked="true"]')!.textContent).toContain("現在就要");
    expect([localStorage.getItem("atsub.wait"), localStorage.getItem("atsub.wait.short")]).toEqual(["8h", null]);
  }, 40000);

  it("聲音檔選過「不是短片」，下次放真的短片還是會問", async () => {
    begin({ preset: "long" });
    const size = { d: 60, w: 0, h: 0 };
    const make = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string, o?: ElementCreationOptions) => {
      const el = make(tag, o);
      if (tag === "audio" || tag === "video") {
        for (const [k, v] of [["duration", "d"], ["videoWidth", "w"], ["videoHeight", "h"]] as const) Object.defineProperty(el, k, { get: () => size[v] });
        setTimeout(() => act(() => void (el as HTMLVideoElement).onloadedmetadata?.(new Event("loadedmetadata"))), 20);
      }
      return el;
    }) as typeof document.createElement);
    await open();
    await pickFile(".drop input[type=file]", new File(["x"], "訪問.mp3", { type: "audio/mpeg", lastModified: 5 }));
    await wait(() => !!card("不是短片"), "聲音檔也問");
    await act(async () => card("不是短片")!.click());
    expect(localStorage.getItem("atsub.shortPicked")).toBeNull();
    await reopen();
    Object.assign(size, { w: 1080, h: 1920 });
    await pickFile(".drop input[type=file]", vid("reel.mp4"));
    await wait(() => !!card("創作短片"), "真的短片還是問");
    expect(card("不是短片")).toBeUndefined();
    await act(async () => card("創作短片")!.click());
    expect(localStorage.getItem("atsub.shortPicked")).toBe("on");
    // 選過了：看得出是直式的不再問；聲音檔、解不開畫面的影片（ProRes）看不出來，還是要問
    await reopen();
    await pickFile(".drop input[type=file]", vid("reel2.mp4"));
    await nap(150);
    expect(card("創作短片")).toBeUndefined();
    Object.assign(size, { w: 0, h: 0 });
    for (const f of [new File(["x"], "訪問2.mp3", { type: "audio/mpeg", lastModified: 6 }), new File(["x"], "剪好的.mov", { type: "video/quicktime", lastModified: 6 })]) {
      await pickFile(".drop input[type=file]", f);
      await wait(() => !!card("不是短片"), f.name);
    }
    // 超過三分鐘的不是短片
    size.d = 200;
    await pickFile(".drop input[type=file]", new File(["x"], "長訪問.mp3", { type: "audio/mpeg", lastModified: 7 }));
    await nap(150);
    expect(card("不是短片")).toBeUndefined();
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

/** 接在假服務前面：先看是不是要攔的 */
function intercept(f: (body: string, next: () => Promise<Response>, init?: RequestInit) => Promise<Response>) {
  const old = getClientOverrides();
  setClientOverridesForTests({ ...old, fetch: (u, i) => f(String(i?.body ?? ""), () => old.fetch!(u, i), i) });
}
const isBreaks = (body: string) => body.includes("只決定在哪裡換行");

describe("不會多付錢", () => {
  it("正在寫馬來文的時候不能跑去加字卡：回來會忘記正在寫，按了會再付一次", async () => {
    begin({ preset: "short-show" });
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    let sent = 0;
    intercept(async (body, next) => {
      if (body.includes("翻譯以下字幕 (JSON)")) {
        sent++;
        await gate;
      }
      return next();
    });
    await open();
    await make();
    await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip")!.click());
    await wait(() => sent > 0, "開始翻");
    expect([btn("加字卡")!.disabled, btn("回去看字幕")!.disabled]).toEqual([true, true]);
    go();
    await wait(() => !!btn("下載雙語 SRT") && !btn("下載雙語 SRT")!.disabled, "翻好");
    expect(btn("加字卡")!.disabled).toBe(false);
    expect(sent).toBe(1);
  }, 40000);

  it("AI 斷句那一步剛好壞掉、送去背景寫：關掉分頁再接回來，不會因為斷句變了又付一次", async () => {
    const c = begin({ preset: "short-creative", said: [["就是我們會找五個同學跟五個老師一起來參加這個活動你們覺得怎麼樣", 0, 8, "speaker_0"], ["我覺得這個地方真的是非常適合帶小朋友來玩", 9, 14, "speaker_0"]] });
    localStorage.setItem("atsub.wait.short", "2h");
    S.ready = false;
    let broken = true;
    intercept(async (body, next) => (broken && isBreaks(body) ? Response.json({ error: { message: "bad", type: "invalid_request_error" } }, { status: 400 }) : next()));
    const st = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => st(f, ms && ms >= 1000 ? 10 : ms)) as typeof setTimeout);
    await open();
    await pickFile(".drop input[type=file]", vid());
    await click("開始做字幕");
    await wait(() => text().includes("已經全部送出去了"), "送出", 15000);
    const saved = (await loadPendings())[0];
    expect(saved.got.main!.breaks).toMatchObject({ off: true });
    act(() => S.root.unmount());
    await nap(200);
    await savePending(saved);
    [broken, S.ready] = [false, true];
    const n = c.compose.length;
    S.root = createRoot(S.container);
    await open();
    await pickFile(".drop input[type=file]", vid());
    await click("接著做");
    await wait(() => !!S.container.querySelector(".watch"), "接回來", 15000);
    expect([c.compose.length - n, c.eleven, c.breaks]).toEqual([0, 1, 0]);
  }, 60000);

  it("AI 斷句時按停止：說「已停止」，不是英文；轉錄好的留著", async () => {
    begin({ preset: "short-creative" });
    let asking = false;
    intercept((body, next, init) =>
      isBreaks(body)
        ? new Promise<Response>((_, no) => {
            asking = true;
            init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
          })
        : next(),
    );
    await open();
    await pickFile(".drop input[type=file]", vid());
    await click("開始做字幕");
    await wait(() => asking, "斷句");
    await click("停止");
    await nap(200);
    expect(text()).toContain("已停止。");
    expect(text()).not.toContain("aborted");
    expect((await loadPendings())[0].got.main).toBeTruthy();
  }, 40000);

  it("換了風格再「只重寫字幕」：句子會切得不一樣，先說第三家可能要再聽一次、最多多少", async () => {
    begin({ preset: "short-creative" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await make();
    await step("準備");
    await output("中文");
    expect(S.container.querySelector(".rewrite-card")!.textContent).toContain("不再付轉錄費");
    await act(async () => (S.container.querySelector<HTMLButtonElement>("button.setup-line") ?? btn(/改設定$/)!).click());
    await click("節目短片");
    expect(S.container.querySelector(".rewrite-card")!.textContent).toMatch(/第三家（GPT Transcribe）可能要再聽一次，最多約 US\$/);
  }, 40000);

  /** 卡片說會不會再聽，和按下去真的有沒有再聽，要一樣 */
  const promise = async (c: ReturnType<typeof begin>, again: boolean) => {
    const card = S.container.querySelector(".rewrite-card")!.textContent!;
    expect(card).toContain(again ? "可能要再聽一次" : "不再付轉錄費");
    const n = c.openai;
    await click("只重寫字幕");
    await wait(() => !!S.container.querySelector(".watch, .cue-list"), "重寫", 15000);
    await nap(700);
    expect(c.openai - n, card).toBe(again ? 1 : 0);
    expect(c.eleven).toBe(1);
  };
  const slider = async (label: string, v: string) => {
    if (S.container.querySelector("button.setup-line")!.getAttribute("aria-expanded") !== "true") await act(async () => S.container.querySelector<HTMLButtonElement>("button.setup-line")!.click());
    await setVal(S.container.querySelector<HTMLInputElement>(`input[aria-label="規則：${label}"]`)!, v);
  };

  for (const [name, said] of [["中文", LONG], ["英文", [["we are going to the night market today", 0, 4, "speaker_0"], ["do you want to come with us", 5, 8, "speaker_0"]]]] as [string, Said][])
    it(`${name}的片，什麼都沒改就重寫：不會亂說要再聽`, async () => {
      const c = begin({ preset: "long", said });
      vi.spyOn(window, "confirm").mockReturnValue(true);
      await open();
      await make();
      await step("準備");
      await promise(c, false);
    }, 40000);

  for (const [label, v] of [["每句最多字數", "8"], ["每句最長秒數", "2"]] as const)
    it(`改過字、再改「${label}」：卡片先說第三家要再聽，人改過的字先問，重寫真的照新的斷`, async () => {
      const c = begin({ preset: "long", said: [["今天我們要去夜市買很多好吃的東西然後再去海邊走一走看看風景", 0, 9, "speaker_0"], ["這個真的很好吃", 11, 13, "speaker_0"]] });
      const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
      await open();
      await make();
      await editAt(12, "這個真的超好吃");
      await step("準備");
      ask.mockClear();
      await slider(label, v);
      await promise(c, true);
      expect(ask.mock.calls[0][0]).toContain("蓋掉你改過的字");
      for (const l of loadWork()!.episode!.lines) {
        if (label === "每句最多字數") expect([...l.candidates[0].text].length).toBeLessThanOrEqual(8);
        else expect(l.end - l.start).toBeLessThanOrEqual(2.5);
      }
    }, 40000);

  it("上次沒請第三家（平衡）、這次要（最準確）：先說要再聽一次", async () => {
    const c = begin({ preset: "long", keys: ["elevenlabs", "openai", "google"] });
    localStorage.setItem("atsub.plan", "saver");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await make();
    expect(c.openai).toBe(0);
    await step("準備");
    if (!S.container.querySelector(".mode-card")) await act(async () => S.container.querySelector<HTMLButtonElement>("button.setup-line")!.click());
    await act(async () => Array.from(S.container.querySelectorAll<HTMLButtonElement>("button.mode-card")).find((b) => b.textContent!.includes("最準確"))!.click());
    await promise(c, true);
  }, 40000);

  it("寫好之後，整份清單的「斷句設定」不再是沒作用的拉桿：帶去改字幕規則，改完重寫真的會照新的斷", async () => {
    const c = begin({ preset: "ccy-long", said: [["今天我們要去夜市買很多好吃的東西然後再去海邊走一走看看風景", 0, 9, "speaker_0"]] });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await make();
    // 看主稿切成幾個字（假的 AI 寫的字和主稿長度不一樣）
    const most = () => Math.max(...loadWork()!.episode!.lines.map((l) => [...l.candidates[0].text].length));
    await nap(700);
    expect(most()).toBeGreaterThan(6);
    await click("整份清單");
    expect(S.container.querySelector('input[aria-label="每句最多字數"]')).toBeNull();
    await click("去改字幕規則");
    await nap(150);
    const rules = S.container.querySelector(".rules-panel")!;
    expect(rules.closest("details")!.open).toBe(true);
    await slider("每句最多字數", "6");
    await promise(c, true);
    expect(most()).toBeLessThanOrEqual(6);
  }, 40000);

  it("「只重寫字幕」送去背景後關掉分頁，回來再按一次：接著拿，不會再送一次", async () => {
    const c = begin({ preset: "short-creative" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await make();
    await nap(700);
    await step("準備");
    localStorage.setItem("atsub.wait.short", "2h");
    await reopen();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("接著上次的字幕");
    await step("準備");
    S.ready = false;
    await names("Amira");
    await click("只重寫字幕");
    await wait(() => text().includes("已經全部送出去了"), "送出", 15000);
    const saved = (await loadPendings()).find((p) => p.key.endsWith("#rewrite"))!;
    act(() => S.root.unmount());
    await nap(200);
    await savePending(saved);
    S.ready = true;
    const n = c.compose.length;
    keepFile(null);
    await hydrateWork();
    S.root = createRoot(S.container);
    await open();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("接著上次的字幕");
    await step("準備");
    await names("Amira");
    await click("只重寫字幕");
    await wait(() => !!S.container.querySelector(".watch"), "接回來", 15000);
    expect(c.compose.length).toBe(n);
  }, 60000);

  it("AI 斷句那次沒問成：之後按「只重寫字幕」會再問一次", async () => {
    const c = begin({ preset: "short-creative" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let broken = true;
    intercept(async (body, next) => (broken && isBreaks(body) ? Response.json({ error: { message: "bad", type: "invalid_request_error" } }, { status: 400 }) : next()));
    const st = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => st(f, ms && ms >= 1000 ? 10 : ms)) as typeof setTimeout);
    await open();
    await make();
    expect(c.breaks).toBe(0);
    await step("準備");
    broken = false;
    expect(S.container.querySelector(".rewrite-card")!.textContent).toContain("可能要再聽一次");
    await click("只重寫字幕");
    await wait(() => !!S.container.querySelector(".watch"), "重寫", 15000);
    expect(c.breaks).toBe(1);
  }, 40000);
});

describe("以前存的", () => {
  it("昨晚送出去的：網站更新後設定裡的欄位先後變了，內容一樣就算同一份", () => {
    const p = basePreset("ccy-long");
    const setup = (preset: Preset) => ({ presetId: "ccy-long", preset, names: "Amira", wait: "2h", budget: 3 }) as unknown as Parameters<typeof sameSetup>[0];
    const other = Object.fromEntries(Object.entries({ ...p, malay: Object.fromEntries(Object.entries(p.malay!).reverse()) }).reverse()) as unknown as Preset;
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(p));
    expect(sameSetup(setup(p), setup(other))).toBe(true);
    expect(sameSetup(setup(p), setup({ ...other, maxChars: 12 }))).toBe(false);
    // 陣列的先後有意義，不能排
    expect(sameSetup(setup(p), setup({ ...other, aiRules: [...p.aiRules].reverse() }))).toBe(false);
  });

  it("以前做的節目短片（那時照原話寫、存檔沒記寫法）：不會把馬來文當成寫好的中文", async () => {
    begin({ preset: "short-show" });
    await open();
    await output("原文");
    await make();
    await nap(700);
    const w = loadWork()!;
    const { zhMain: _, ...episode } = w.episode!;
    const { writing: __, ...settings } = w.runMeta!.settings;
    // 那時還沒有「字幕要什麼語言」
    const { output: ___, ...rest } = w;
    saveWork({ ...rest, episode, runMeta: { ...w.runMeta!, settings } });
    localStorage.removeItem("atsub.output.short-show");
    await reopen();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("接著上次的字幕");
    await wait(() => !!S.container.querySelector(".watch"), "接回來");
    await step("下載");
    // 中文還沒寫好，不能給一份夾著馬來文的「中文 SRT」
    expect(btn("下載中文 SRT")).toBeUndefined();
    await click(/^寫馬來文/);
    await wait(() => !!btn("下載雙語 SRT") && !btn("下載雙語 SRT")!.disabled, "翻好");
    await click("下載雙語 SRT");
    const second = (await lastText()).split("\n\n")[1].split("\n").slice(2);
    expect(second[0]).toMatch(/\p{Script=Han}/u);
    expect(second[1]).toMatch(/kau nak makan apa/i);
  }, 40000);

  it("節目短片帶到翻譯頁：字是白的，不會預設包長片那個深藍色；CCY 長片照舊", async () => {
    for (const [preset, blue] of [["short-show", false], ["ccy-long", true]] as const) {
      begin({ preset, keys: ["anthropic"] });
      handOff("a.srt", "1\n00:00:01,000 --> 00:00:03,000\n今天我們去夜市\n\n2\n00:00:04,000 --> 00:00:06,000\n這個真的很好吃\n", preset);
      window.location.hash = "#/translate";
      act(() => S.root.unmount());
      S.root = createRoot(S.container);
      await act(async () => S.root.render(<App />));
      await click(/^(開始翻譯|翻譯)/);
      await wait(() => !!btn(/^下載/) && !btn(/^下載/)!.disabled, "翻好");
      await click(/^下載/);
      expect((await lastText()).includes("<font"), preset).toBe(blue);
    }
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

describe("挑短片", () => {
  // 四分多鐘的長片：每句隔 50 秒
  const spread: Said = LONG.map(([t, , , sp], i) => [t, i * 50, i * 50 + 3, sp]);
  const CLIPS = [{ parts: [{ from: 3, to: 4 }], title: "夜市買三個帶回家", why: "有共鳴" }, { parts: [{ from: 2, to: 2 }, { from: 0, to: 1 }, { from: 5, to: 5 }], title: "一開口就說馬來文", why: "反差" }];
  const list = () => Array.from(S.container.querySelectorAll(".highlights > ol > li")).map((l) => l.querySelector("strong")!.textContent);
  const done = async (clips: Api["clips"] = () => CLIPS, lang = "中文") => {
    const c = begin({ said: spread, clips });
    await open();
    await output(lang);
    await make();
    await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip")!.click());
    await wait(() => !!S.container.querySelector(".highlights"), "下載頁");
    return c;
  };
  const goHash = (h: string) =>
    act(async () => {
      window.location.hash = h;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  /** 不壓縮的 zip：直接當文字看，找檔名後面那一段 */
  const zipText = async () => new TextDecoder().decode(await S.blobs[S.blobs.length - 1].arrayBuffer());
  const clipSrt = (zip: string, file: string) => zip.split(file)[1].split("PK")[0];
  /** 第一次按就等著，叫 go 才回來 */
  const held = () => {
    const h = { go: (_: unknown[]) => {}, clips: () => new Promise<unknown[]>((r) => (h.go = r)) };
    return h;
  };

  /** 複製到剪貼簿的、和打開別的程式的連結 */
  const spy = (ua = "Macintosh") => {
    const o = { wrote: [] as string[], opened: [] as string[] };
    vi.stubGlobal("navigator", Object.create(navigator, { userAgent: { value: ua }, clipboard: { value: { writeText: async (t: string) => void o.wrote.push(t) } } }));
    const real = HTMLAnchorElement.prototype.click;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      if (this.href.startsWith("claude:")) o.opened.push(this.href);
      else real.call(this);
    });
    return o;
  };
  const play = (title: string) => act(async () => S.container.querySelector<HTMLButtonElement>(`[aria-label="播放「${title}」"]`)!.click());
  const tickBox = (title: string) => act(async () => S.container.querySelector<HTMLInputElement>(`[aria-label="要剪「${title}」"]`)!.click());
  const clip = () => S.container.querySelector<HTMLVideoElement>(".clip-cut video")!;
  /** 一直播到停下來；回傳跳了哪幾次 */
  const watch = async (until = Infinity) => {
    const jumps: number[][] = [];
    for (let i = 0, last = player.t; !player.paused && player.t < until && i < 900; i++, last = player.t) {
      await act(async () => {
        player.t += 0.25;
        clip().dispatchEvent(new Event("timeupdate"));
      });
      if (Math.abs(player.t - last) > 1) jumps.push([last, player.t].map(Math.round));
    }
    return jumps;
  };
  const drag = (t: number) => act(async () => ((player.t = t), void clip().dispatchEvent(new Event("seeked"))));
  const resume = () => act(async () => void clip().play());
  const row = (t: string) => act(async () => Array.from(S.container.querySelectorAll<HTMLLabelElement>(".clip-lines label")).find((l) => l.textContent!.includes(t))!.querySelector("input")!.click());
  const rows = () => Array.from(S.container.querySelectorAll<HTMLLabelElement>(".clip-lines label")).map((l) => `${l.querySelector("input")!.checked ? "" : "-"}${l.textContent}`);

  it("長片做好後按一下，列出片段；照拼好的順序連著播；重開網頁還在，不用再付", async () => {
    const c = await done();
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "列出來");
    expect(list()).toEqual(["夜市買三個帶回家", "一開口就說馬來文"]);
    expect(S.container.querySelector(".highlights")!.textContent).toMatch(/2:30–3:23（53 秒） · 有共鳴/);
    expect(S.container.querySelector(".highlights")!.textContent).toMatch(/0:00–4:13（留 3 段，\d+ 秒） · 反差/);
    // 先播第 3 句（1:40），再跳回開頭，最後跳到 4:10，播完自動停
    await play("一開口就說馬來文");
    await wait(() => !!S.container.querySelector(".clip-cut video"), "播放器");
    await wait(() => player.t > 99 && player.t < 101, "從搬到開頭的那句播");
    expect(player.paused).toBe(false);
    expect(await watch()).toEqual([[103, 0], [53, 250]]);
    expect(player.paused).toBe(true);
    expect(player.t).toBeLessThan(254);
    // 停過之後再按播放：從頭再看一次，一樣會跳
    await resume();
    expect(player.t).toBeGreaterThan(99);
    expect(player.t).toBeLessThan(101);
    expect(await watch()).toEqual([[103, 0], [53, 250]]);
    await reopen();
    await pickFile(".drop input[type=file]", vid("a.mp4"));
    await click("接著上次的字幕");
    await step("下載");
    await wait(() => list().length === 2, "還在");
    expect(S.container.querySelector(".highlights")!.textContent).toContain("留 3 段");
    expect(c.clips).toBe(1);
  }, 40000);

  it("點句子拿掉或加回來：長度跟著變、存起來；字幕包和清單照改過的", async () => {
    await done();
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "列出來");
    await play("一開口就說馬來文");
    await wait(() => rows().length > 0, "列出句子");
    const on = () => rows().filter((r) => !r.startsWith("-"));
    const before = on();
    expect(before).toHaveLength(4);
    const box = () => Array.from(S.container.querySelectorAll<HTMLInputElement>(".clip-lines input")).filter((x) => x.checked);
    await act(async () => box()[0].click());
    expect(on()).toEqual(before.slice(1));
    expect(S.container.querySelector(".highlights")!.textContent).toMatch(/一開口就說馬來文0:00–4:13（留 2 段/);
    await wait(() => loadWork()?.highlights?.[1].parts?.length === 2, "存好");
    const o = spy();
    await click("複製整張清單");
    expect(o.wrote[0].split("\n")).toHaveLength(3);
    expect(o.wrote[0]).toMatch(/^00:00:00:00 – 00:04:13:00（\d+ 秒）一開口就說馬來文｜反差\n {4}照順序留：0:00\.0–0:5\d\.\d、4:\d\d\.\d–4:1\d\.\d\n00:02:29:00 – 00:03:24:00（53 秒）夜市/);
    await click("下載每一支的字幕（.zip）");
    const srt = clipSrt(await zipText(), "01_一開口就說馬來文.srt");
    expect(srt).toMatch(/^1\n00:00:00,/);
    expect(srt.match(/-->/g)).toHaveLength(3);
    expect(srt).not.toContain("這個真的很好吃");
  }, 40000);

  it("看完、拿掉一句、拉回去再看：拿掉的不會又播出來；拉到沒留的地方可以看，回到留著的就接著跳", async () => {
    await done();
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "列出來");
    await play("一開口就說馬來文");
    await wait(() => player.t > 99, "開始播");
    await watch();
    expect(player.paused).toBe(true);
    // 拿掉 0:50 那句（正文只剩 0:00 那句），拉回開頭再播
    await row(rows().filter((r) => !r.startsWith("-"))[2]);
    await drag(1);
    await resume();
    expect(await watch()).toEqual([[3, 250]]);
    expect(player.paused).toBe(true);
    // 拉到沒留的地方：照播，不會被拉走
    await drag(180);
    await resume();
    expect(await watch(190)).toEqual([]);
    await drag(2);
    expect(await watch()).toEqual([[3, 250]]);
    // 正在播的那句拿掉：往後跳到留著的那一段，不是重頭播
    await drag(101);
    await resume();
    await row(rows().filter((r) => !r.startsWith("-"))[0]);
    expect([Math.round(player.t), player.paused]).toEqual([250, false]);
  }, 40000);

  it("重新挑：勾過、改過的會先問；勾選存得住，重開還在；換了新的一批，不會勾到別支", async () => {
    let n = 0;
    const c = await done(() => (n++ ? [CLIPS[1], CLIPS[0]] : CLIPS));
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "列出來");
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await tickBox("夜市買三個帶回家");
    await click("重新挑");
    await click(/用 key 直接挑/);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(c.clips).toBe(1);
    await step("看一遍");
    await step("下載");
    await wait(() => !!btn("交給 Claude 剪 1 支"), "換步驟回來還勾著");
    ask.mockReturnValue(true);
    await play("夜市買三個帶回家");
    await click("重新挑");
    await click(/用 key 直接挑/);
    await wait(() => list()[0] === "一開口就說馬來文", "新的一批");
    expect(btn("先勾要剪的")!.disabled).toBe(true);
    expect(S.container.querySelector(".clip-cut")).toBeNull();
    // 沒勾過、沒改過就不用問
    await click("重新挑");
    await click(/用 key 直接挑/);
    await wait(() => c.clips === 3, "再挑");
    expect(ask).toHaveBeenCalledTimes(2);
  }, 40000);

  it("勾要剪的，交給 Claude：指令有勾的那幾支、照順序的秒數和字幕；先複製好，再打開 Claude，不會問要不要離開", async () => {
    await done();
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "列出來");
    expect(btn("先勾要剪的")!.disabled).toBe(true);
    await tickBox("一開口就說馬來文");
    const o = spy();
    let asked = 0;
    const leave = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leave()).toBe(true); // 字幕還沒下載：平常會問
    const wasOpen = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.href.startsWith("claude:") && leave()) asked++;
      wasOpen.call(this);
    };
    await click("交給 Claude 剪 1 支");
    await wait(() => o.opened.length === 1, "打開 Claude");
    expect(asked).toBe(0);
    expect(o.wrote).toHaveLength(1);
    expect(decodeURIComponent(o.opened[0].split("?q=")[1])).toBe(o.wrote[0]);
    expect(o.wrote[0]).toContain("短片 1 一開口就說馬來文");
    expect(o.wrote[0]).not.toContain("夜市買三個帶回家");
    const cut = JSON.parse(o.wrote[0].match(/ranges：(\[.*\])/)![1]) as { start: number }[];
    expect(cut.map((x) => Math.round(x.start))).toEqual([100, 0, 250]);
    expect(o.wrote[0].match(/-->/g)).toHaveLength(4);
    expect(S.container.querySelector(".highlights .how")!.textContent).toContain("指令已經填好");
    await nap(1100);
    expect(leave()).toBe(true);
  }, 40000);

  it("挑到一半換頁：回來結果在，只付一次；連按兩下也只問一次；出錯可以再按", async () => {
    const h = held();
    let n = 0;
    const c = await done(() => (n++ ? h.clips() : []));
    await click(/用 key 直接挑/);
    await wait(() => !!S.container.querySelector(".highlights [role=alert], .highlights .alert"), "空的");
    expect(text()).toContain("請再按一次");
    await click(/用 key 直接挑/);
    await act(async () => S.container.querySelector<HTMLButtonElement>(".ask-claude > .link-btn")!.click());
    await goHash("#/history");
    await wait(() => !S.container.querySelector(".highlights"), "離開");
    await act(async () => h.go(CLIPS));
    // 人不在這一頁也已經存好：這時關掉網頁，錢不會白付
    await wait(() => loadWork()?.highlights?.length === 2, "存好");
    await goHash("#/transcribe/3");
    await wait(() => list().length === 2, "回來");
    expect(c.clips).toBe(2);
  }, 40000);

  it("下載過、之後才挑：從紀錄再打開也還在", async () => {
    const c = await done();
    await click("下載中文 SRT");
    await wait(() => !!btn("下載中文 SRT"), "下載");
    await nap(900);
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "挑好");
    await nap(700);
    const e = (await listHistory()).find((x) => x.tool === "transcribe")!;
    expect(e.data?.kind === "transcribe" && e.data.highlights?.map((x) => x.title)).toEqual(CLIPS.map((x) => x.title));
    expect(c.clips).toBe(1);
  }, 40000);

  it("馬來文還在寫：片段先列出來，字幕要等寫好才能下載，不會悄悄給只有中文的", async () => {
    await done(() => CLIPS, "翻譯");
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "挑好");
    await tickBox("夜市買三個帶回家");
    const dl = () => btn("下載每一支的字幕（.zip）")!;
    const hand = () => btn("交給 Claude 剪 1 支")!;
    await wait(() => !btn("下載雙語 SRT")!.disabled === !dl().disabled && dl().disabled === hand().disabled, "和主要的下載一起開放");
    await wait(() => !btn("下載雙語 SRT")!.disabled, "寫好");
    await act(async () => dl().click());
    const srt = clipSrt(await zipText(), "02_夜市買三個帶回家.srt");
    expect(srt).toContain("Terjemahan");
    expect(srt).not.toContain("<font");
  }, 40000);

  it("過幾天從紀錄打開：雙語還在，交給 Claude 的字幕一樣有馬來文；舊紀錄只存了中文，會先說", async () => {
    await done(() => CLIPS, "翻譯");
    await wait(() => !btn("下載雙語 SRT")!.disabled, "寫好");
    await click(/用 key 直接挑/);
    await wait(() => list().length === 2, "挑好");
    await click("下載雙語 SRT");
    await nap(900);
    const e = (await listHistory()).find((x) => x.tool === "transcribe")!;
    const again = async (entry: typeof e) => {
      await goHash("#/history");
      await nap(700);
      clearWork();
      await openEntry(entry);
      await reopen();
      await pickFile(".drop input[type=file]", vid("a.mp4"));
      await click("接著上次的字幕");
      await step("下載");
      await wait(() => list().length === 2, "短片還在");
      if (!btn("交給 Claude 剪 1 支")) await tickBox("夜市買三個帶回家");
      const o = spy();
      await click("交給 Claude 剪 1 支");
      await wait(() => o.wrote.length === 1, "交出去");
      vi.unstubAllGlobals();
      return o.wrote[0];
    };
    expect(await again(e)).toContain("Terjemahan");
    if (e.data?.kind !== "transcribe") throw new Error("不是影音轉字幕");
    const { episode, runMeta: _, output: __, ...old } = e.data;
    expect(episode!.lines.every((l) => !l.candidates.length)).toBe(true);
    expect(await again({ ...e, data: old })).not.toContain("Terjemahan");
    expect(S.container.querySelector(".highlights")!.textContent).toContain("只存了中文");
  }, 40000);

  it("挑到一半又重新做同一支：舊字幕挑的不會貼到新的上面", async () => {
    const h = held();
    await done(h.clips);
    await click(/用 key 直接挑/);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await step("準備");
    await click(/開始做字幕|重新做/);
    await wait(() => !!S.container.querySelector(".watch-skip"), "重新做好", 15000);
    await act(async () => h.go(CLIPS));
    await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip")!.click());
    await wait(() => !!btn(/用 key 直接挑/), "還沒挑");
    await nap(100);
    expect(list()).toEqual([]);
  }, 40000);

  it("短片、四分鐘以內的長片不出現；做新的一支不會留著上一支的", async () => {
    begin({ clips: () => CLIPS });
    await open();
    await output("中文");
    await make();
    await act(async () => S.container.querySelector<HTMLButtonElement>(".watch-skip")!.click());
    await wait(() => !!btn("下載中文 SRT"), "下載頁");
    expect(S.container.querySelector(".highlights")).toBeNull();
  }, 40000);
});
