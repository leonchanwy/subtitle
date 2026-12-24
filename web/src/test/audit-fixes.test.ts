// 2026-12-24 健檢找到的錯：每一條都是修之前真的會發生的
import { afterEach, describe, expect, it } from "vitest";
import { correctAll, parseCues, validateSrt } from "../lib/corrector";
import { isAuthError, setClientOverridesForTests } from "../lib/llm";
import { parseSrt } from "../lib/srt";
import { syncSubtitles } from "../lib/timesync";
import { srtToTtml } from "../lib/ttml";

afterEach(() => setClientOverridesForTests({}));

const xml = (...clips: [number, number][]) =>
  `<xmeml><sequence><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate><media><video><track>${clips.map(([a, b]) => `<clipitem><start>${a}</start><end>${b}</end></clipitem>`).join("")}</track></video></media></sequence></xmeml>`;
const timesOf = (srt: string) => srt.split("\n").filter((l) => l.includes("-->"));

describe("時間軸同步", () => {
  it("有轉場的片段寫 -1，不會把開頭的字幕貼到負的時間", () => {
    const r = syncSubtitles(xml([-1, 100]), "1\n00:00:00,200 --> 00:00:01,500\n好\n", 0.5);
    expect(timesOf(r.srt)).toEqual(["00:00:00,200 --> 00:00:01,500"]);
    expect(r.adjusted).toBe(0);
  });
  it("很短的一句中間有剪接點，不會變成 0 秒", () => {
    const r = syncSubtitles(xml([50, 200]), "1\n00:00:01,700 --> 00:00:02,300\n好\n", 0.5);
    expect(timesOf(r.srt)).toEqual(["00:00:02,000 --> 00:00:02,300"]);
  });
  it("剪接點在短句後面：只貼結尾，前一句不會蓋過來", () => {
    const r = syncSubtitles(xml([55, 200]), "1\n00:00:00,900 --> 00:00:01,800\n一\n\n2\n00:00:01,800 --> 00:00:02,100\n二\n", 0.5);
    expect(timesOf(r.srt)).toEqual(["00:00:00,900 --> 00:00:01,800", "00:00:01,800 --> 00:00:02,200"]);
  });
  it("毫秒用句點的 SRT 也讀得到", () => {
    expect(timesOf(syncSubtitles(xml([50, 200]), "1\n00:00:02.100 --> 00:00:04.000\n好\n", 0.5).srt)).toEqual(["00:00:02,000 --> 00:00:04,000"]);
  });
});

describe("雙語字幕大小", () => {
  it("CCY 雙語的字色標籤不會變成畫面上的字", () => {
    const out = srtToTtml("1\n00:00:01,000 --> 00:00:02,000\n<font color=#32347CFF>中文</font>\n<font color=#32347CFF>Melayu</font>\n", 71, 45);
    expect(out).toContain('style="style1">中文</p>');
    expect(out).toContain('style="style2">Melayu</p>');
    expect(out).not.toContain("font color");
  });
  it("讀不到字幕要說，不要給一個空的檔案", () => {
    expect(() => srtToTtml("不是字幕", 71, 45)).toThrow("找不到字幕");
  });
});

describe("讀 SRT", () => {
  it("沒有字的一句不會吃掉下一句", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\n\n2\n00:00:03,000 --> 00:00:04,000\n二\n第二行\n\n3\n00:00:05,000 --> 00:00:06,000\n三";
    expect(parseCues(srt).map((c) => [c.index, c.content])).toEqual([["1", ""], ["2", "二\n第二行"], ["3", "三"]]);
    expect(validateSrt(srt)).toEqual({ ok: false, message: "第 1 條沒有內容" });
  });
  it("兩個檔接在一起、編號重複：重新編號，不會拿到別句的翻譯", () => {
    const one = "1\n00:00:01,000 --> 00:00:02,000\n甲\n";
    const two = "1\n00:00:03,000 --> 00:00:04,000\n乙\n";
    expect(parseSrt(`${one}\n${two}`).map((s) => s.id)).toEqual(["1", "2"]);
    expect(parseCues(`${one}\n${two}`).map((s) => s.index)).toEqual(["1", "2"]);
    // 沒有重複的照原本的編號
    expect(parseSrt(two.replace("1", "7")).map((s) => s.id)).toEqual(["7"]);
  });
});

describe("錯字修正遇到錯誤", () => {
  const srt = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n00:00:00,000 --> 00:00:01,000\n好\n`).join("\n");
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const ok = () => reply(200, { candidates: [{ content: { parts: [{ text: "無" }] }, finishReason: "STOP" }] });
  const busy = () => reply(503, { error: { message: "overloaded" } });

  it("一時太忙會再試，前面付過錢的不會白費", async () => {
    let n = 0;
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => (n++ === 0 ? busy() : ok()) });
    const r = await correctAll("Gemini", "k", "m", srt(3), [], undefined, undefined, async () => {});
    expect(n).toBe(2);
    expect(r.cues).toHaveLength(3);
  });
  it("一批確定做不成，剩下的不再送", async () => {
    let n = 0;
    setClientOverridesForTests({ baseURL: "https://fake.test", fetch: async () => (n++, reply(401, { error: { message: "bad key" } })) });
    // 20 批，同時五批
    await expect(correctAll("Gemini", "k", "m", srt(800), [], undefined, undefined, async () => {})).rejects.toThrow("bad key");
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(5);
  });
});

it("錯誤訊息裡剛好有 401 這三個數字，不說成 key 無效", () => {
  expect(isAuthError(new Error("maximum context length is 14010 tokens"))).toBe(false);
  expect(isAuthError(new Error("401 Unauthorized"))).toBe(true);
});
