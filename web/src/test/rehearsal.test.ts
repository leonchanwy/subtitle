// 2026-12-23 總彩排找到的：改好的字不能不見、不能被舊的蓋掉；貼錯格要說對；價錢、額度說清楚。句子都是編的。
import { beforeEach, describe, expect, it } from "vitest";
import { getEntry, listHistory, recordTranscribe } from "../lib/history";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { claudeAsk, readClaude } from "../lib/pipeline/highlights";
import { readSuspects, suspectAsk } from "../lib/pipeline/suspect";
import { readTeaser, teaserAsk } from "../lib/pipeline/teaser";
import { suggestGlossary } from "../lib/proofread";
import { madeBefore, openEntry } from "../lib/reopen";
import { type Backend, kvGet, kvSet, memoryBackend, setBackend } from "../lib/store";
import { WORK_KEY, type SavedWork, archiveWork, clearWork, hydrateWork, keepMine, loadWork, savedSrt, saveWork, workSaved, workState } from "../lib/work";

const line = (i: number, zh: string, ms = ""): LineRecord => ({ id: `l000${i}`, start: i, end: i + 1, source: zh, lang: "zh", candidates: [], flags: [], status: "reviewed", locked: true, zh: { text: zh }, ...(ms ? { ms: { text: ms } } : {}) });
const ep = (...lines: LineRecord[]): Episode => ({ v: 1, ranges: null, zhMain: true, terms: [], lines });
const work = (o: Partial<SavedWork> = {}): Omit<SavedWork, "v" | "savedAt"> => {
  const e = o.episode ?? ep(line(1, "大家好"), line(2, "吃飯"));
  return { fileName: "ep1.mp4", fileSize: 10, fileModified: 1, step: 3, presetId: "ccy-long", language: "mixed", mode: "opus", cues: e.lines.map((l) => ({ id: l.id, start: l.start, end: l.end, text: l.zh!.text })), result: null, second: null, downloaded: false, episode: e, output: { kind: "to", lang: "ms", withZh: true }, ...o };
};
const video = (name: string, size: number, at = 1) => {
  const f = new File(["x"], name, { lastModified: at });
  Object.defineProperty(f, "size", { value: size });
  return f;
};
const srtOf = async () => (await listHistory()).map((e) => e.files[0].content);
let store: Backend;
beforeEach(async () => {
  localStorage.clear();
  setBackend((store = memoryBackend()));
  clearWork();
  await workSaved();
});

describe("舊的分頁不會蓋掉改好的", () => {
  it("另一個分頁已經看完、下載了這一集：這一頁拿去做下一集，紀錄裡還是改好的那份", async () => {
    saveWork(work());
    await workSaved();
    const id = loadWork()!.id!;
    // 另一個分頁：改好、寫了馬來文、下載
    const done = ep(line(1, "大家好呀", "Hai semua"), line(2, "吃飯了", "Dah makan"));
    const other = { ...work({ episode: done, downloaded: true }), id, v: 1, savedAt: Date.now() + 5000 } as SavedWork;
    await kvSet(WORK_KEY, other);
    await recordTranscribe(other, { srt: "雙語的那份", service: "ElevenLabs" });
    saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await workSaved();
    const e = (await getEntry(`transcribe-${id}`))!;
    expect(e.files[0].content).toBe("雙語的那份");
    expect(e.data).toMatchObject({ kind: "transcribe", episode: { lines: [{ zh: { text: "大家好呀" } }, { ms: { text: "Dah makan" } }] } });
  });
  it("同一集開兩個分頁：另一頁改過就先不存，說出來；選用這一頁的，另一頁那份放進紀錄", async () => {
    saveWork(work());
    await workSaved();
    const id = loadWork()!.id!;
    await kvSet(WORK_KEY, { ...work({ episode: ep(line(1, "另一頁改的"), line(2, "吃飯")) }), id, v: 1, savedAt: Date.now() + 5000 });
    saveWork({ ...loadWork()!, seen: 30 });
    await workSaved();
    expect(workState().newer).toBe(true);
    expect((await kvGet<SavedWork>(WORK_KEY))!.episode!.lines[0].zh!.text).toBe("另一頁改的");
    await keepMine();
    expect(workState().newer).toBe(false);
    expect((await kvGet<SavedWork>(WORK_KEY))!.seen).toBe(30);
    expect((await srtOf()).join()).toContain("另一頁改的");
  });
  it("在舊分頁按「不用了」：另一個分頁正在做的下一集還在", async () => {
    saveWork(work());
    await workSaved();
    await kvSet(WORK_KEY, { ...work({ fileName: "ep2.mp4", fileSize: 20 }), id: "b", v: 1, savedAt: Date.now() + 5000 });
    clearWork();
    await workSaved();
    expect((await kvGet<SavedWork>(WORK_KEY))!.fileName).toBe("ep2.mp4");
    await hydrateWork();
    clearWork();
    await workSaved();
    expect(await kvGet(WORK_KEY)).toBeUndefined();
  });
  it("另一個分頁只是打開看過（沒改字）：不要亂跳警告", async () => {
    saveWork(work());
    await workSaved();
    await kvSet(WORK_KEY, { ...loadWork()!, seen: 12, savedAt: Date.now() + 5000 });
    saveWork(work({ episode: ep(line(1, "這一頁改的"), line(2, "吃飯")) }));
    await workSaved();
    expect(workState().newer).toBe(false);
    expect((await kvGet<SavedWork>(WORK_KEY))!.cues[0].text).toBe("這一頁改的");
  });
  it("自己連續存很多次、重新整理之後再存：不會誤會是別的分頁", async () => {
    for (let i = 0; i < 5; i++) saveWork(work({ seen: i }));
    await workSaved();
    await hydrateWork();
    saveWork({ ...loadWork()!, seen: 99 });
    await workSaved();
    expect(workState().newer).toBe(false);
    expect((await kvGet<SavedWork>(WORK_KEY))!.seen).toBe(99);
  });
});

describe("存不進去要說", () => {
  it("空間滿了：說出來；清出空間之後再改就存進去", async () => {
    const put = store.put;
    store.put = async () => {
      throw new DOMException("滿了", "QuotaExceededError");
    };
    saveWork(work());
    await workSaved();
    expect(workState().failed).toBe(true);
    store.put = put;
    saveWork(work({ seen: 3 }));
    await workSaved();
    expect(workState().failed).toBe(false);
    expect((await kvGet<SavedWork>(WORK_KEY))!.seen).toBe(3);
  });
});

describe("從紀錄打開", () => {
  const both = ep(line(1, "大家好", "Hai semua"), line(2, "吃飯", "Makan"));
  it("看到哪裡、說過沒問題的都還在；還沒下載過的留著轉錄結果，可以只重寫字幕", async () => {
    saveWork(work({ seen: 940, okCues: ["1.00|大家好"], cutAligned: true, result: { text: "x", words: [], segments: [] } }));
    await workSaved();
    saveWork(work({ fileName: "ep2.mp4", fileSize: 20 }));
    await workSaved();
    const e = (await madeBefore(video("ep1.mp4", 10)))!;
    expect(e.sourceName).toBe("ep1.mp4");
    expect(await madeBefore(video("ep1.mp4", 11))).toBeNull();
    await openEntry(e);
    expect(loadWork()).toMatchObject({ fileName: "ep1.mp4", seen: 940, okCues: ["1.00|大家好"], cutAligned: true, downloaded: false, result: { text: "x" } });
    // 正在做的第二集有放進紀錄
    expect((await listHistory()).map((h) => h.sourceName).sort()).toEqual(["ep1.mp4", "ep2.mp4"]);
  });
  it("字幕沒變：下載過的那個檔案和用的服務原樣留著；變了就照選的語言重出，馬來文寫好的是雙語", async () => {
    const w = { ...work({ episode: both, downloaded: true }), id: "a", v: 1, savedAt: 1 } as SavedWork;
    await recordTranscribe(w, { srt: "下載的那份", service: "ElevenLabs" });
    const same = await recordTranscribe({ ...w, seen: 5 });
    expect([same.files[0].content, same.service]).toEqual(["下載的那份", "ElevenLabs"]);
    const next = await recordTranscribe({ ...w, ...work({ episode: ep(line(1, "大家早", "Selamat pagi"), line(2, "吃飯", "Makan")) }), id: "a" });
    expect(next.files[0].content).toContain("大家早");
    expect(next.files[0].content).toContain("Selamat pagi");
    expect(next.files[0].content).toContain("<font color=#32347CFF>");
  });
  it("自動存的字幕：馬來文寫好就給雙語，寫到一半只給中文，不要夾著沒翻的", () => {
    expect(savedSrt(work({ episode: both }))).toContain("Hai semua");
    const half = savedSrt(work({ episode: ep(line(1, "大家好", "Hai semua"), line(2, "吃飯")) }));
    expect(half).toContain("大家好");
    expect(half).not.toContain("Hai");
    expect(savedSrt(work({ episode: both, output: { kind: "zh" } }))).not.toContain("Hai");
  });
  it("清單裡刪光的那句：自動存的字幕不會冒出最早聽到的原話", () => {
    const e = ep(line(1, "大家好", "Hai semua"), { ...line(2, "", "Makan"), source: "最早聽到的" });
    const w = work({ episode: e, cues: [{ id: "l0001", start: 1, end: 2, text: "大家好" }, { id: "l0002", start: 2, end: 3, text: "" }] });
    expect(savedSrt(w)).toContain("Hai semua");
    expect(savedSrt(w)).not.toContain("最早聽到的");
    expect(savedSrt({ ...w, output: { kind: "zh" } })).not.toContain("\n2\n");
  });
  it("匯出之後再從紀錄打開正在做的那集：用自動存檔的那份，轉錄結果還在", async () => {
    saveWork(work({ downloaded: true, result: { text: "x", words: [], segments: [] } }));
    await workSaved();
    await recordTranscribe({ ...loadWork()!, savedAt: 1 }, { srt: "一" });
    const e = { ...(await listHistory())[0], updatedAt: Date.now() + 60_000 };
    await openEntry(e);
    expect(loadWork()!.result).toMatchObject({ text: "x" });
  });
  it("匯出之前把正在改的記進去：下載過、後來又改的也算；沒有比較新就不動", async () => {
    const w = { ...work({ downloaded: true }), id: "a", v: 1, savedAt: Date.now() - 1000 } as SavedWork;
    const first = await recordTranscribe(w, { srt: "一" });
    await archiveWork(w, { all: true });
    expect((await getEntry(first.id))!.updatedAt).toBe(first.updatedAt);
    await archiveWork({ ...w, ...work({ episode: ep(line(1, "後來改的"), line(2, "吃飯")) }), id: "a", downloaded: true, savedAt: Date.now() + 1000 } as SavedWork, { all: true });
    expect((await srtOf())[0]).toContain("後來改的");
  });
});

describe("貼回 Claude 的回答", () => {
  const cues = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, start: i * 5, end: i * 5 + 4, text: `第 ${i} 句在講話` }));
  const box = { clips: (t: string) => readClaude(t, cues), teaser: (t: string) => readTeaser(t, cues), look: (t: string) => readSuspects(t, cues) };
  it("貼錯格：說是哪一格的，不叫人重問", () => {
    const answer = { clips: '{"for":"x","clips":[]}', teaser: '{"for":"x","teaser":[]}', look: '{"for":"x","look":[]}' };
    const name = { clips: "挑短片", teaser: "片頭預告", look: "看一遍" };
    for (const mine of ["clips", "teaser", "look"] as const) for (const its of ["clips", "teaser", "look"] as const) if (mine !== its) expect(() => box[mine](answer[its])).toThrow(name[its]);
  });
  it("貼到指令：三種的指令在哪一格都認得", () => {
    for (const ask of [claudeAsk(cues, true), teaserAsk(cues, true), suspectAsk(cues, [])]) for (const f of Object.values(box)) expect(() => f(ask)).toThrow("不是它的回答");
  });
});

it("一次改了兩個地方：不要建議把整段話當人名加進名詞表", () => {
  expect(suggestGlossary("我和Amera去Mamak吃飯了", "我和Amira去Kopitiam喝茶了")).toBeNull();
  expect(suggestGlossary("我和Amera去吃飯了", "我和Amira去喝茶了")).toMatchObject({ wrong: "Amera", right: "Amira" });
  expect(suggestGlossary("我和Amera去吃飯", "我和Amira去吃飯")).toMatchObject({ wrong: "Amera", right: "Amira" });
});
