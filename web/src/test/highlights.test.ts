import { describe, expect, it } from "vitest";
import { claudeLink, clipsPrompt } from "../lib/claudeClips";
import { speechTimes } from "../lib/pipeline/speechTimes";
import { asPicked, claudeAsk, cutRows, cutsOf, findHighlights, highlightCount, highlighterFor, highlightsInput, highlightsPrompt, highlightsText, lengthOf, linesIn, parseHighlights, readClaude, settle, timecode, toggleRow } from "../lib/pipeline/highlights";

/** 每句 3 秒的假字幕 */
const cues = Array.from({ length: 200 }, (_, i) => ({ start: i * 3, end: i * 3 + 3, text: `第${i}句` }));
const reply = (clips: unknown) => JSON.stringify({ clips });
/** 一整段連著的 */
const one = (from: unknown, to: unknown, title: string, why?: string) => ({ parts: [{ from, to }], title, ...(why ? { why } : {}) });

describe("從長片挑短片", () => {
  it("幾段看片長：平均兩分半鐘一段，最少 4 段、最多 24 段", () => {
    expect([60, 600, 1500, 9000].map(highlightCount)).toEqual([4, 4, 10, 24]);
    expect(highlightsPrompt(10, true)).toContain("給 10 支");
    expect(highlightsPrompt(10, true)).toContain("種族");
    expect(highlightsPrompt(10, false)).not.toContain("種族");
  });

  it("送出去的字幕：一行一句，每五句寫一次時間；雙語句子不會斷成兩行", () => {
    const s = highlightsInput([...cues.slice(0, 5), { start: 15, end: 18, text: "中文\nMelayu" }]).split("\n");
    expect(s[0]).toBe("0|0:00|第0句");
    expect(s[1]).toBe("1|第1句");
    expect(s[5]).toBe("5|0:15|中文 Melayu");
    expect(s).toHaveLength(6);
  });

  it("用訂閱的 Claude：指令整集都在；回答對得上這一份才收，中間改過字照請它挑的那一份對", () => {
    const ask = claudeAsk(cues, true);
    expect(ask).toContain(highlightsPrompt(highlightCount(600), true));
    expect(ask).toContain("199|第199句");
    expect(ask).toContain("score");
    // 其他節目沒考過，不猜分數
    expect(claudeAsk(cues, false)).not.toContain("score");
    const code = /"for":"(\w+)"/.exec(ask)![1];
    const answer = `\`\`\`json\n{"for": "${code}", "clips": [{"parts":[{"from":10,"to":19}],"title":"甲","why":"","score":"88"},{"parts":[{"from":30,"to":39}],"title":"乙","why":"","score":-5}]}\n\`\`\``;
    const got = readClaude(answer, cues);
    expect(got.map((h) => [h.start, h.title, h.guess?.score])).toEqual([[30, "甲", 88], [90, "乙", undefined]]);
    const edited = cues.filter((_, i) => i !== 3);
    expect(() => readClaude(answer, edited)).toThrow("另一份字幕");
    expect(readClaude(answer, edited, cues)[0].start).toBe(30);
    expect(() => readClaude(ask, cues)).toThrow("不是它的回答");
    expect(() => readClaude(" ", cues)).toThrow("還沒有複製到東西");
    expect(() => readClaude("我看完了，這集很精彩", cues)).toThrow("看不懂");
    expect(() => readClaude(answer.slice(0, 90), cues)).toThrow("看不懂");
    // 只複製到程式碼、沒有代號的也收
    expect(readClaude('{"clips":[{"parts":[{"from":10,"to":19}],"title":"甲"}]}', cues)).toHaveLength(1);
  });

  it("照編號換成時間；編號不存在、頭尾顛倒、太短、太長、沒標題的丟掉", () => {
    const r = parseHighlights(
      reply([
        one(10, 19, " 他爸爸  不准他嫁 ", "家庭衝突"),
        one(500, 510, "編號不存在"),
        one(40, 30, "頭尾顛倒"),
        one(50, 51, "只有六秒"),
        one(60, 150, "四分半鐘"),
        one(160, 170, ""),
        null,
        one("180", "189", "編號是文字也可以"),
      ]),
      cues,
    );
    expect(r).toEqual([
      { start: 30, end: 60, title: "他爸爸 不准他嫁", why: "家庭衝突" },
      { start: 540, end: 570, title: "編號是文字也可以", why: "" },
    ]);
  });

  it("和前面的重疊太多就不要（前面的比較有把握）；只碰到一點邊的留著", () => {
    const r = parseHighlights(reply([one(10, 19, "甲"), one(12, 21, "乙"), one(19, 30, "丙")]), cues);
    expect(r.map((x) => x.title)).toEqual(["甲", "丙"]);
  });

  it("模型亂回：說清楚，不當作沒有片段", async () => {
    for (const text of ["", "不好意思", "{}", reply([]), '{"clips":[{"parts":', reply([{ title: "沒有 parts" }, { parts: "0-9", title: "看不懂" }, { parts: [null], title: "空的" }])]) {
      expect(parseHighlights(text, cues)).toEqual([]);
      await expect(findHighlights(cues, { ask: async () => ({ text }), sleep: async () => {} })).rejects.toThrow("請再按一次");
    }
    expect(parseHighlights("```json\n" + reply([one(0, 9, "包在程式碼框裡")]) + "\n```", cues)).toHaveLength(1);
  });

  it("空白的句子不送，編號照送出去的算", async () => {
    let sent = "";
    const r = await findHighlights([{ start: 0, end: 3, text: "  " }, ...cues.map((c) => ({ ...c, start: c.start + 3, end: c.end + 3 }))], {
      ask: async ({ user }) => {
        sent = user;
        return { text: reply([one(0, 9, "開頭")]) };
      },
    });
    expect(sent.split("\n")[0]).toBe("0|0:03|第0句");
    expect(r[0]).toMatchObject({ start: 2.85, end: 33 });
    expect(await findHighlights([], { ask: async () => ({ text: "" }) })).toEqual([]);
  });

  it("時間碼貼得進 Premiere：開頭往前取整秒、結尾往後取，不切到字；字幕從同一個整秒算起", () => {
    expect([0, 79.34, 3725.99, 59.9999].map(timecode)).toEqual(["00:00:00:00", "00:01:19:00", "01:02:05:00", "00:01:00:00"]);
    expect(highlightsText([{ start: 79.34, end: 114.2, title: "甲", why: "" }])).toBe("00:01:19:00 – 00:01:55:00（35 秒）甲");
    const [first] = linesIn([{ start: 79.34, end: 81 }], { start: 79.34, end: 114.2 });
    expect(first.start).toBeCloseTo(0.34, 3);
    expect(first.end).toBeCloseTo(2, 3);
  });

  it("拿這一段的字幕：時間從 0 開始；大半在外面的不要", () => {
    const lines = [{ start: 28, end: 31.5, t: "大半在前面" }, { start: 31, end: 33, t: "甲" }, { start: 33, end: 40, t: "乙" }, { start: 39, end: 44, t: "大半在後面" }];
    expect(linesIn(lines, { start: 31, end: 40 })).toEqual([{ start: 0, end: 2, t: "甲" }, { start: 2, end: 9, t: "乙" }]);
  });

  it("挑完之後字幕貼齊鏡頭、頭尾差零點幾秒：頭一句和最後一句還在", () => {
    const moved = [{ start: 30.6, end: 33, t: "頭" }, { start: 33, end: 37, t: "中" }, { start: 37, end: 40.4, t: "尾" }];
    expect(linesIn(moved, { start: 31, end: 40 })).toEqual([{ start: 0, end: 2, t: "頭" }, { start: 2, end: 6, t: "中" }, { start: 6, end: 9, t: "尾" }]);
  });

  it("清單照時間排；沒有 key 就不能挑", () => {
    expect(highlightsText([{ start: 90, end: 135, title: "後面的", why: "好笑" }, { start: 5, end: 30, title: "前面的", why: "" }])).toBe("00:00:05:00 – 00:00:30:00（25 秒）前面的\n00:01:30:00 – 00:02:15:00（45 秒）後面的｜好笑");
    expect(highlighterFor({})).toBeNull();
    expect(highlighterFor({ google: "g", openai: "o" })!.model).toMatch(/^gpt/);
    // 25 分鐘一集約兩分美金
    const ep = Array.from({ length: 800 }, (_, i) => ({ start: i * 1.9, end: i * 1.9 + 1.9, text: "字" }));
    expect(highlighterFor({ openai: "o" })!.estimate(ep)).toBeGreaterThan(0.01);
    expect(highlighterFor({ openai: "o" })!.estimate(ep)).toBeLessThan(0.04);
  });
});

describe("短片怎麼拼", () => {
  const parse = (parts: [number, number][], from = cues) => parseHighlights(reply([{ parts: parts.map(([a, b]) => ({ from: a, to: b })), title: "甲" }]), from)[0];
  const on = (h: ReturnType<typeof parse>) => cutRows(cues, h).filter((r) => r.on).map((r) => r.i);

  it("留兩段、後面一句搬到開頭：順序照 AI 給的，長度只算留下來的", () => {
    const h = parse([[20, 20], [10, 13], [16, 19]]);
    expect(cutsOf(h)).toEqual([{ start: 60, end: 63 }, { start: 30, end: 42 }, { start: 48, end: 60 }]);
    expect(h).toMatchObject({ start: 30, end: 63 });
    expect(lengthOf(h)).toBe(27);
    expect(on(h)).toEqual([20, 10, 11, 12, 13, 16, 17, 18, 19]);
  });

  it("接得起來的併成一段；同一句不會出現兩次；頭尾顛倒、編號不存在的那一段不要，其他照留", () => {
    expect(parse([[10, 12], [13, 16]]).parts).toBeUndefined();
    expect(on(parse([[10, 14], [12, 17]]))).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    expect(on(parse([[10, 14], [30, 20], [900, 901], [17, 18]]))).toEqual([10, 11, 12, 13, 14, 17, 18]);
  });

  it("每一刀前後多留一點點，不會吃到隔壁那句", () => {
    const gaps = Array.from({ length: 20 }, (_, i) => ({ start: i * 4, end: i * 4 + 3, text: `第${i}句` }));
    gaps[9].end = 39.95; // 和第 10 句只隔 0.05 秒
    expect(cutsOf(parse([[2, 5], [10, 12]], gaps))).toEqual([{ start: 7.85, end: 23.25 }, { start: 39.95, end: 51.25 }]);
  });

  it("列出留的和沒留的：中間全部，頭尾各多兩句；搬到開頭的和正文分開，每一句只列一次", () => {
    const rows = cutRows(cues, parse([[20, 20], [10, 13], [16, 18]]));
    expect(rows.map((r) => (r.on ? r.i : -r.i))).toEqual([20, -8, -9, 10, 11, 12, 13, -14, -15, 16, 17, 18, -19]);
    expect(rows.filter((r) => r.back).map((r) => r.i)).toEqual([8]);
  });

  it("點一句拿掉、再點加回來，和原本一樣；頭尾可以加長；最後一句拿不掉", () => {
    const h = parse([[10, 16]]);
    const at = (x: typeof h, i: number) => cutRows(cues, x).findIndex((r) => r.i === i);
    const less = toggleRow(cues, h, at(h, 12));
    expect(cutsOf(less)).toEqual([{ start: 30, end: 36 }, { start: 39, end: 51 }]);
    expect(toggleRow(cues, less, at(less, 12))).toEqual(h);
    expect(on(toggleRow(cues, h, at(h, 17)))).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    const last = { start: 30, end: 33, title: "甲", why: "" };
    expect(toggleRow(cues, last, at(last, 10))).toBe(last);
    // 搬到開頭的那句拿掉：還列在開頭，點回來就回到開頭
    const hook = parse([[20, 20], [10, 13], [16, 21]]);
    const back = toggleRow(cues, hook, at(hook, 20));
    expect(on(back)).toEqual([10, 11, 12, 13, 16, 17, 18, 19, 21]);
    expect(at(back, 20)).toBe(0);
    expect(toggleRow(cues, back, 0)).toEqual(hook);
  });

  it("AI 選的整段都點掉：還列在原位，加得回來；也可以一次回到 AI 拼的", () => {
    let h = { ...parse([[10, 13], [30, 32]]), picked: true as const } as ReturnType<typeof parse>;
    const ai = h;
    const flip = (i: number) => (h = toggleRow(cues, h, cutRows(cues, h).findIndex((r) => r.i === i)));
    const before = cutRows(cues, h).map((r) => r.i);
    [30, 31, 32].forEach(flip);
    expect(cutsOf(h)).toEqual([{ start: 30, end: 42 }]);
    expect(cutRows(cues, h).map((r) => r.i)).toEqual(before);
    expect(asPicked(h)).toEqual(ai);
    [31, 30, 32].forEach(flip);
    expect(h).toEqual(ai);
    // 往外加長：多列兩句，原本列的不變
    flip(34);
    expect(cutRows(cues, h).map((r) => r.i)).toEqual([...before, 35, 36]);
    expect(on(h)).toEqual([10, 11, 12, 13, 30, 31, 32, 34]);
  });

  it("隨便點一百下：每次只有那一句變，再點一次就回去；清單、秒數、字幕都是同一批句子", () => {
    let seed = 5;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (const parts of [[[20, 21], [10, 13], [16, 18]], [[40, 45]], [[30, 32], [35, 36], [50, 52]], [[5, 6], [1, 2], [8, 9], [3, 3]]] as [number, number][][]) {
      let h = parse(parts, cues) ?? { start: 15, end: 21, title: "甲", why: "", parts: parts.map(([a, b]) => ({ start: a * 3, end: b * 3 + 3 })) };
      for (let n = 0; n < 100; n++) {
        const rows = cutRows(cues, h);
        expect(new Set(rows.map((r) => r.i)).size).toBe(rows.length);
        const k = rnd(rows.length);
        const next = toggleRow(cues, h, k);
        const state = (x: typeof h) => new Map(cutRows(cues, x).map((r) => [r.i, r.on]));
        const [a, b] = [state(h), state(next)];
        const kept = on(next);
        if (next !== h) {
          for (const [i, v] of a) if (i !== rows[k].i) expect(b.get(i) ?? false).toBe(v);
          expect(b.get(rows[k].i) ?? false).toBe(!rows[k].on);
          expect(on(toggleRow(cues, next, cutRows(cues, next).findIndex((r) => r.i === rows[k].i)))).toEqual(on(h));
        }
        expect(linesIn(cues, next, false).map((l) => l.text)).toEqual(kept.map((i) => `第${i}句`));
        expect(Math.round(lengthOf(next))).toBe(kept.length * 3);
        expect(settle(cues, next)).toEqual(next);
        h = next;
      }
    }
  });

  it("字幕照拼好的順序接起來：時間從 0 開始、不重疊", () => {
    const h = parse([[20, 20], [10, 13], [16, 18]]);
    const l = linesIn(cues, h, false);
    expect(l.map((x) => x.text)).toEqual(["第20句", "第10句", "第11句", "第12句", "第13句", "第16句", "第17句", "第18句"]);
    expect(l.map((x) => x.start)).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    expect(l[7].end).toBe(24);
  });

  it("清單和字幕包：最前最後取整秒，中間的接點精確到 0.1 秒。取整秒的話，拿掉一秒多的句子等於沒拿掉", () => {
    const quick = Array.from({ length: 40 }, (_, i) => ({ start: i * 1.2, end: i * 1.2 + 1.2, text: `第${i}句` }));
    const h = parse([[24, 28], [30, 35]], quick); // 拿掉 34.8–36.0 那句
    expect(cutsOf(h, true)).toEqual([{ start: 28, end: 34.8 }, { start: 36, end: 44 }]);
    expect(highlightsText([h])).toContain("照順序留：0:28.8–0:34.8、0:36.0–0:43.2");
    const l = linesIn(quick, h);
    expect(l[0].start).toBeCloseTo(0.8, 5);
    expect(l[5]).toMatchObject({ text: "第30句" });
    expect(l[5].start).toBeCloseTo(6.8, 5);
  });

  it("挑完之後字幕又合併、刪掉：照現在的句子重新對，清單和秒數不會各說各話", () => {
    const h = { ...parse([[20, 20], [10, 13]]), picked: true as const };
    expect(settle(cues, h)).toEqual(h);
    const show = (now: typeof cues, x = settle(now, h)) => ({ rows: cutRows(now, x).filter((r) => r.on).map((r) => r.text), srt: linesIn(now, x, false).map((l) => l.text), cuts: cutsOf(x) });
    // 搬到開頭的那句被合併進後面的長句：整句都算
    const merged = [...cues.slice(0, 20), { start: 60, end: 69, text: "合併的" }, ...cues.slice(23)];
    expect(show(merged)).toEqual({ rows: ["合併的", "第10句", "第11句", "第12句", "第13句"], srt: ["合併的", "第10句", "第11句", "第12句", "第13句"], cuts: [{ start: 60, end: 69 }, { start: 30, end: 42 }] });
    // 那句刪掉了：就沒有那一段
    const gone = cues.filter((_, i) => i !== 20);
    expect(show(gone)).toEqual({ rows: ["第10句", "第11句", "第12句", "第13句"], srt: ["第10句", "第11句", "第12句", "第13句"], cuts: [{ start: 30, end: 42 }] });
    // 兩句各一半合起來：不會出現兩次
    const both = [...cues.slice(0, 13), { start: 39, end: 45, text: "一半一半" }, ...cues.slice(15)];
    const two = settle(both, parse([[10, 13], [14, 16]]));
    expect(linesIn(both, two, false).filter((l) => l.text === "一半一半")).toHaveLength(1);
    expect(settle([], h)).toBe(h);
  });

  it("最後一句後面不多留，不會超出影片", () => {
    expect(parse([[190, 199]]).end).toBe(600);
  });

  it("清單多一行寫留哪幾段，照播放順序", () => {
    expect(highlightsText([parse([[20, 20], [10, 13]])])).toBe("00:00:30:00 – 00:01:03:00（15 秒）甲\n    照順序留：1:00.0–1:03.0、0:30.0–0:42.0");
  });
});

describe("交給 Claude 剪", () => {
  const h = { start: 30, end: 51, title: "他/她的「爸爸」", why: "", parts: [{ start: 30, end: 36 }, { start: 39, end: 51 }] };
  const at = new Date(2026, 11, 22, 9, 5, 7);
  const srt = "\uFEFF1\r\n00:00:00,000 --> 00:00:03,000\r\n第10句\r\n";

  it("指令有長片全長、每支的名稱、照順序的秒數和字幕；序列名稱不會有斜線", () => {
    const p = clipsPrompt([{ h, srt }], { name: "full.mp4", seconds: 1234.52 }, at);
    expect(p).toContain("長片：full.mp4，全長 1234.5 秒");
    expect(p).toContain("name：短片 1 他 她的「爸爸」 1222-090507\n");
    expect(p).toContain('ranges：[{"start":30,"end":36},{"start":39,"end":51}]');
    expect(p).toContain("```\n1\n00:00:00,000 --> 00:00:03,000\n第10句\n```");
    expect(p).toContain("看畫面：3、12 秒");
    expect(p).not.toContain("第 1 支做完先停下來");
    expect(clipsPrompt([{ h, srt }, { h, srt }], { name: "full.mp4", seconds: null })).toMatch(/第 1 支做完先停下來[\s\S]*短片 2 他/);
    expect(clipsPrompt([{ h, srt }], { name: "full.mp4", seconds: null })).not.toContain("全長");
  });

  it("指令太長、或 Windows 的連結太長：只開新對話，不會填到一半", () => {
    expect(claudeLink("剪一支")).toEqual({ href: `claude://claude.ai/new?q=${encodeURIComponent("剪一支")}`, filled: true });
    expect(claudeLink("字".repeat(12001))).toEqual({ href: "claude://claude.ai/new", filled: false });
    expect(claudeLink("字".repeat(500))).toMatchObject({ filled: true });
    expect(claudeLink("字".repeat(500), true)).toMatchObject({ filled: false });
  });
});

describe("真正講話的時間", () => {
  /** 一個字 0.2 秒；每句中間停 gap 秒 */
  const talk = (lines: string[], gap = 0) => {
    let t = 1;
    const words: { text: string; start: number; end: number }[] = [];
    const said = lines.map((l) => {
      const start = t;
      for (const c of l) words.push({ text: c, start: t, end: (t += 0.2) });
      const end = t;
      t += gap;
      return { start, end, text: l };
    });
    return { words, said };
  };
  const close = (got: { start: number; end: number }[], want: { start: number; end: number }[]) => got.forEach((g, i) => (expect(g.start).toBeCloseTo(want[i].start, 3), expect(g.end).toBeCloseTo(want[i].end, 3)));

  it("字幕貼齊鏡頭往後移了 0.4 秒：找回真正開口的時間", () => {
    const { words, said } = talk(["今天我們去夜市", "這個真的很好吃", "我想買三個回家"]);
    const cues = said.map((l) => ({ ...l }));
    cues[0].end = cues[1].start = said[1].start + 0.4;
    close(speechTimes(cues, words), said);
  });

  it("改過一兩個字、少了語助詞也對得回去；翻譯過的對不上就照字幕的時間", () => {
    const { words, said } = talk(["今天我們去夜市啊", "這個真的很好吃", "我想買三個回家"], 0.3);
    const cues = [{ ...said[0], end: said[0].end + 0.5, text: "今天我們去夜市" }, { ...said[1], start: said[1].start + 0.3, text: "這個真的恨好吃" }, said[2]];
    expect(speechTimes(cues, words)[1].start).toBeCloseTo(said[1].start, 3);
    const other = said.map((l) => ({ ...l, start: l.start + 0.1, text: "Kita pergi pasar malam" }));
    close(speechTimes(other, words), other);
    close(speechTimes(cues, []), cues);
  });

  it("重複的字挑最近的；兩句不會重疊", () => {
    const { words, said } = talk(["對對對對對", "對對對對", "好"]);
    const got = speechTimes(said, words);
    got.forEach((g, i) => i && expect(g.start).toBeGreaterThanOrEqual(got[i - 1].end - 0.001));
    close(got, said);
  });

  it("短片字幕用真正講話的時間判斷在不在裡面，出來的不重疊、不超出", () => {
    const lines = [{ start: 10.4, end: 11.2, id: 1 }, { start: 11.2, end: 13, id: 2 }];
    const said = [{ start: 10, end: 11 }, { start: 11, end: 13 }];
    const h = { start: 10, end: 13 };
    expect(linesIn(lines, { start: 10, end: 10.95 }, false, (l) => said[l.id - 1]).map((l) => l.id)).toEqual([1]);
    const got = linesIn(lines, h, false, (l) => said[l.id - 1]);
    expect(got.map((l) => [+l.start.toFixed(2), +l.end.toFixed(2)])).toEqual([[0.4, 1.2], [1.2, 3]]);
  });
});
