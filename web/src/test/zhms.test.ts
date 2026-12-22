// CCY 長影片標準的中文 → 馬來文：字幕都是編的句子
import { afterEach, describe, expect, it } from "vitest";
import { setClientOverridesForTests } from "../lib/llm";
import type { Subtitle } from "../lib/srt";
import { SubtitleTranslator } from "../lib/translator";
import {
  type ZhMsCue,
  type ZhMsRaw,
  type ZhMsSetup,
  UNCLEAR_MARKER,
  applyFixes,
  batchRanges,
  cleanMalayPunct,
  enforceGlossary,
  finishLines,
  finishZhMeaning,
  faithful,
  fixItems,
  markGroups,
  parseZhMs,
  zhmsSystemPrompt,
} from "../lib/zhms";

const setup = (o: Partial<ZhMsSetup> = {}): ZhMsSetup => ({
  rules: ["句尾不加句號。"],
  register: "formal",
  contLower: true,
  pairs: [["阿明", "Amin"]],
  misheard: [["阿民", "阿明"]],
  budgets: {},
  ...o,
});

const cue = (id: string, text: string, o: Partial<ZhMsCue> = {}): ZhMsCue => ({ id, text, sec: 2, max: 40, lang: "zh", ...o });
const raw = (ms: string, o: Partial<ZhMsRaw> = {}): ZhMsRaw => ({ ms, zh: "", cont: false, unclear: "", ...o });
const noGap = () => 0;

describe("提示詞：人稱語體和回傳格式", () => {
  it("正式語體寫 saya／awak／kamu semua，並說不要用 aku、kau", () => {
    const s = zhmsSystemPrompt(setup());
    expect(s).toContain("saya");
    expect(s).toContain("kamu semua");
    expect(s).toContain("不要用 aku、kau");
    expect(s).toContain("你只寫 ms（馬來文），zh 留空字串");
  });
  it("口語語體寫 aku／kau／korang", () => {
    const s = zhmsSystemPrompt(setup({ register: "casual" }));
    expect(s).toContain("「我」寫 aku");
    expect(s).toContain("korang");
    expect(s).not.toContain("不要用 aku");
  });
});

describe("讀模型的回覆", () => {
  it("省略的欄位當作空字串或 false", () => {
    const m = parseZhMs('{"items":[{"id":"1","ms":"Jom"},{"id":"2","ms":"pergi","cont":true},{"id":"3","ms":"","zh":"剛才下雨","unclear":"聽不懂"}]}');
    expect(m.get("1")).toEqual({ ms: "Jom", zh: "", cont: false, unclear: "" });
    expect(m.get("2")!.cont).toBe(true);
    expect(m.get("3")).toEqual({ ms: "", zh: "剛才下雨", cont: false, unclear: "聽不懂" });
  });
});

describe("分組：一句話被切成好幾句字幕", () => {
  const c = (text: string, start: number, end: number, lang: "zh" | "en" = "zh") => ({ text, start, end, lang });
  it("前一句話沒講完（結尾是「因為」這類詞）、時間連著，就是同一組；問句和停頓久的不算", () => {
    const g = markGroups([c("我們今天想去海邊 因為", 0, 1), c("那邊比較涼", 1, 2), c("你要來嗎？", 2, 3), c("好啊", 3, 4), c("我先回家換衣服", 6, 7)]);
    expect(g[0]).toBeDefined();
    expect(g[1]).toBe(g[0]);
    expect(g[2]).toBeUndefined();
    expect(g[3]).toBeUndefined();
    expect(g[4]).toBeUndefined();
    // 「聚會」結尾的「會」不算沒講完
    expect(markGroups([c("今天要聚會", 0, 1), c("我四點才起來", 1, 2)])).toEqual([undefined, undefined]);
  });
  it("英文句子：上一句沒有句尾、下一句小寫開頭就接上", () => {
    const g = markGroups([c("what are we", 0, 1, "en"), c("eating tonight？", 1, 2, "en")]);
    expect(g[0]).toBeDefined();
    expect(g[1]).toBe(g[0]);
  });
  it("切批次時不把同一組拆開", () => {
    const cues = [cue("1", "a"), cue("2", "b", { group: 1 }), cue("3", "c", { group: 1 }), cue("4", "d")];
    expect(batchRanges(cues, 2)).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 4 },
    ]);
  });
});

describe("馬來文標點和大小寫", () => {
  it("句中逗號、句號換成空格，句尾句號拿掉；小數點和千分位不動", () => {
    expect(cleanMalayPunct("Betul, lagi pun panas.")).toBe("Betul lagi pun panas");
    expect(cleanMalayPunct("Tak apa. Jom balik")).toBe("Tak apa jom balik");
    expect(cleanMalayPunct("Harga dia RM14.99, murah")).toBe("Harga dia RM14.99 murah");
    expect(cleanMalayPunct("Ada 1,000 orang！")).toBe("Ada 1,000 orang");
    expect(cleanMalayPunct("Awak nak pergi ？")).toBe("Awak nak pergi?");
  });

  it("同一組的後半句開頭小寫、前半句不留句尾標點；專有名詞保留大寫", () => {
    const cues = [cue("1", "我們今天要去", { group: 1 }), cue("2", "海邊玩水", { group: 1 }), cue("3", "跟", { group: 2 }), cue("4", "Amin 一起", { group: 2 })];
    const lines = finishLines(cues, [raw("Hari ini kami nak pergi,"), raw("Main air di pantai.", { cont: true }), raw("Dengan"), raw("Amin sekali", { cont: true })], setup(), noGap);
    expect(lines.map((l) => l.ms)).toEqual(["Hari ini kami nak pergi", "main air di pantai", "Dengan", "Amin sekali"]);
    expect(lines.map((l) => l.cont)).toEqual([false, true, false, true]);
  });

  it("關掉後半句小寫時，每句都大寫開頭", () => {
    const cues = [cue("1", "我們今天要去", { group: 1 }), cue("2", "海邊玩水", { group: 1 })];
    const lines = finishLines(cues, [raw("hari ini kami nak pergi"), raw("main air di pantai", { cont: true })], setup({ contLower: false }), noGap);
    expect(lines.map((l) => l.ms)).toEqual(["Hari ini kami nak pergi", "Main air di pantai"]);
  });

  it("模型說接著上一句，但上一句是問句或隔太久，就不算", () => {
    const cues = [cue("1", "你要去嗎？"), cue("2", "海邊很熱")];
    const a = finishLines(cues, [raw("Awak nak pergi?"), raw("pantai panas", { cont: true })], setup(), noGap);
    expect(a[1].ms).toBe("Pantai panas");
    const b = finishLines([cue("1", "我們去"), cue("2", "海邊")], [raw("Kita pergi"), raw("pantai", { cont: true })], setup(), () => 3);
    expect(b[1].ms).toBe("Pantai");
  });

  it("中文是問句，馬來文沒有問號就補上", () => {
    const [l] = finishLines([cue("1", "你要去嗎？")], [raw("Awak nak pergi")], setup(), noGap);
    expect(l.ms).toBe("Awak nak pergi?");
  });
});

describe("中文行保留原樣，外語句才用中文意思", () => {
  it("講華文的句子：模型就算改了中文也不用", () => {
    const [l] = finishLines([cue("1", "對 而且很熱")], [raw("Ya panas", { zh: "對，而且很熱。" })], setup(), noGap);
    expect(l.zh).toBe("對 而且很熱");
  });

  it("講英文的句子：中文意思套中文規則（只留全形問號、停頓用空格），英文照原話大小寫", () => {
    const [l] = finishLines([cue("1", "we go to the mall then eat at club house?", { lang: "en" })], [raw("Kita pergi mall", { zh: "我們去購物中心，然後在 Club House 吃飯?" })], setup(), noGap);
    expect(l.zh).toBe("我們去購物中心 然後在 club house 吃飯？");
    expect(finishZhMeaning("什麽：OK。", "ok", [["什麽", "什麼"]])).toBe("什麼 ok");
  });

  it("講馬來文的句子：馬來文行用原話（只整理標點和大小寫，不換字），中文行用中文意思", () => {
    const [l] = finishLines([cue("1", "tadi hujan lebat, sorry.", { lang: "ms" })], [raw("Tadi hujan", { zh: "剛才下大雨 抱歉" })], setup(), noGap);
    expect(l).toMatchObject({ zh: "剛才下大雨 抱歉", ms: "Tadi hujan lebat sorry" });
  });

  it("外語句沒有中文意思時，中文行先放原話並標出來", () => {
    const [l] = finishLines([cue("1", "so tired", { lang: "en" })], [raw("Penat")], setup(), noGap);
    expect(l.zh).toBe("so tired");
    expect(l.flags.map((f) => f.kind)).toEqual(["zhMissing"]);
  });
});

describe("專有名詞對照和可疑句", () => {
  it("馬來文裡留了中文名字就直接換成對照寫法", () => {
    expect(enforceGlossary("阿明來了", "阿明 sudah sampai", [["阿明", "Amin"]]).ms).toBe("Amin sudah sampai");
  });
  it("馬來文用了名單上的錯寫法，就換成正確寫法", () => {
    expect(enforceGlossary("阿蓮來了", "Eileen sudah sampai", [["阿蓮", "Aileen"]], [["Eileen", "阿蓮"]]).ms).toBe("Aileen sudah sampai");
    // 英文字要整個字對上：Meimei 不算出現在 Mei 裡
    expect(enforceGlossary("小美來了", "Xiao Mei sudah sampai", [["小美", "Meimei"]], [["Xiaomei", "小美"]]).missing).toEqual([["小美", "Meimei"]]);
  });
  it("沒照對照表寫就標出來，並送修正", () => {
    const cues = [cue("1", "阿明來了")];
    const lines = finishLines(cues, [raw("Ming sudah sampai")], setup(), noGap);
    expect(lines[0].flags.map((f) => f.msg)).toEqual(["「阿明」的馬來文要寫「Amin」"]);
    expect(fixItems(cues, lines)[0].fix).toEqual(["「阿明」的馬來文要寫「Amin」"]);
  });
  it("中文行有名單上聽錯的寫法，標出來但不改中文行", () => {
    const [l] = finishLines([cue("1", "阿民你好")], [raw("Hai Amin")], setup(), noGap);
    expect(l.zh).toBe("阿民你好");
    expect(l.flags.map((f) => f.kind)).toContain("name");
  });
  it("模型說語意不通：標成要確認，馬來文留空時寫上標記", () => {
    const [l] = finishLines([cue("1", "香蕉飛去開會")], [raw("", { unclear: "香蕉不會開會" })], setup(), noGap);
    expect(l.ms).toBe(UNCLEAR_MARKER);
    expect(l.flags).toEqual([{ i: 0, kind: "unclear", msg: "可能是轉錄錯：香蕉不會開會" }]);
  });
});

describe("太長的句子：送一次縮短，還是太長就標出來", () => {
  it("只送超過上限的句子；縮短後還是太長就標成要確認", () => {
    const cues = [cue("1", "我覺得今天很熱", { max: 20, sec: 1 }), cue("2", "對", { max: 20, sec: 1 }), cue("3", "我們去海邊吧", { max: 15, sec: 0.8 })];
    const lines = finishLines(cues, [raw("Saya rasa hari ini sangat panas sekali"), raw("Ya"), raw("Jom kita pergi ke pantai sekarang")], setup(), noGap);
    const todo = fixItems(cues, lines);
    expect(todo.map((t) => t.id)).toEqual(["1", "3"]);
    expect(todo[0].fix[0]).toContain("要在 20 個以內");
    const done = applyFixes(cues, lines, new Map([["1", "Hari ini panas."], ["3", "Jom pergi ke pantai sekarang juga"]]), setup(), noGap);
    expect(done.map((l) => l.ms)).toEqual(["Hari ini panas", "Ya", "Jom pergi ke pantai sekarang juga"]);
    expect(done[0].flags).toEqual([]);
    expect(done[2].flags.map((f) => f.kind)).toEqual(["long"]);
    expect(done[2].flags[0].msg).toContain("最多 15 個");
  });
});

// ---------------- 整個流程（假的 Claude 和 OpenAI） ----------------

const subs: Subtitle[] = [
  { id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "我們今天要去" },
  { id: "2", timestamp: "00:00:01,000 --> 00:00:02,000", text: "海邊玩水" },
  { id: "3", timestamp: "00:00:02,000 --> 00:00:03,000", text: "see you there" },
  { id: "4", timestamp: "00:00:03,000 --> 00:00:04,000", text: "阿明要來嗎？" },
];

function fake(provider: "Claude" | "OpenAI") {
  const calls: { system: string; user: string; body: Record<string, any> }[] = [];
  const reply = (user: string) => {
    if (user.startsWith("修正以下字幕")) return { items: [{ id: "4", ms: "Amin datang tak?" }] };
    return {
      items: [
        { id: "1", ms: "Hari ini kami nak pergi,", zh: "我們今天，要去", cont: false, unclear: "" },
        { id: "2", ms: "Main air di pantai.", zh: "", cont: true, unclear: "" },
        { id: "3", ms: "Jumpa di sana", zh: "那邊見。", cont: false, unclear: "" },
        { id: "4", ms: "Ming nak datang?", zh: "", cont: false, unclear: "" },
      ],
    };
  };
  setClientOverridesForTests({
    baseURL: "https://fake.test",
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = JSON.parse(String(init!.body));
      const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/chat/completions")) {
        const system = body.messages[0].content;
        const user = body.messages.at(-1).content;
        calls.push({ system, user, body });
        return json({ id: "c", object: "chat.completion", created: 0, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(reply(user)) } }] });
      }
      const user = body.messages.at(-1).content;
      calls.push({ system: body.system, user, body });
      return json({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(reply(user)) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
    },
  });
  void provider;
  return calls;
}

afterEach(() => setClientOverridesForTests({}));

describe.each(["Claude", "OpenAI"] as const)("%s：只翻馬來文的整個流程", (provider) => {
  it("中文行不被改、外語句補中文意思、組內大小寫、專有名詞修正、每句帶秒數和上限", async () => {
    const calls = fake(provider);
    const t = new SubtitleTranslator({
      apiKey: "k",
      provider,
      model: provider === "Claude" ? "claude-opus-5-5" : "gpt-5.4",
      lang1: "馬來語",
      lang2: "繁體中文",
      prompt1: "",
      prompt2: "",
      continuous: true,
      sleep: async () => {},
      zhms: setup({ budgets: { "1": 30, "2": 20, "3": 20, "4": 20 }, people: ["阿明 → Amin"] }),
    });
    const { results, flags, cont, fatalError } = await t.translateAll(subs);
    expect(fatalError).toBeNull();
    expect(results.map((r) => r["繁體中文"])).toEqual(["我們今天要去", "海邊玩水", "那邊見", "阿明要來嗎？"]);
    expect(results.map((r) => r["馬來語"])).toEqual(["Hari ini kami nak pergi", "main air di pantai", "Jumpa di sana", "Amin datang tak?"]);
    expect(cont).toEqual([false, true, false, false]);
    expect(flags).toEqual([]);
    // 第一次翻譯、第二次只修第 4 句
    expect(calls).toHaveLength(2);
    const sent = JSON.parse(calls[0].user.split("(JSON):\n")[1].split("\n\n請直接")[0]);
    expect(sent[0]).toMatchObject({ id: "1", sec: 1, max: 30, lang: "zh" });
    expect(sent[0].g).toBe(sent[1].g);
    expect(sent[2].lang).toBe("en");
    expect(calls[0].user).toContain("這集出現的人（中文 → 馬來文）：阿明 → Amin");
    expect(calls[0].user).toContain("阿明 → Amin");
    expect(JSON.parse(calls[1].user.split("(JSON):\n")[1].split("\n\n請直接")[0]).map((x: { id: string }) => x.id)).toEqual(["4"]);
    if (provider === "OpenAI") {
      expect(calls[0].body.response_format.json_schema.name).toBe("zhms_response");
      expect(calls[1].body.response_format.json_schema.name).toBe("zhms_fix");
    }
  });
});

describe("馬來文行不能有中文字", () => {
  const c = cue("1", "你知道絕了的意思嗎？");
  it("還有中文字就再送一次修正，改好就不標", () => {
    const l = finishLines([c], [raw("Awak tahu maksud “絕了”?")], setup(), noGap);
    expect(fixItems([c], l)[0].fix).toEqual(["馬來文行不能有中文字：把「絕了」換成馬來文的意思"]);
    const ok = applyFixes([c], l, new Map([["1", "Awak tahu maksud memang terbaik?"]]), setup(), noGap);
    expect(ok[0].flags).toEqual([]);
  });
  it("改不掉就標成要人看；講馬來文的原話不檢查", () => {
    const l = finishLines([c], [raw("Awak tahu maksud “絕了”?")], setup(), noGap);
    expect(applyFixes([c], l, new Map(), setup(), noGap)[0].flags.map((f) => f.msg)).toEqual(["馬來文行還有中文字「絕了」"]);
    const m = cue("2", "saya nak 絕了", { lang: "ms" });
    expect(fixItems([m], finishLines([m], [null], setup(), noGap))).toEqual([]);
  });
});

describe("程式改得準的不用問人", () => {
  const fin = (zh: string, ms: string, o: Partial<ZhMsCue> = {}) => finishLines([cue("1", zh, o)], [raw(ms)], setup(), noGap)[0].ms;
  it("中文行不是問句就拿掉 ?；sahaja 寫 saja；金額不加逗號", () => {
    expect(fin("誰不能", "Siapa tak boleh?")).toBe("Siapa tak boleh");
    expect(fin("誰不能？", "Siapa tak boleh")).toBe("Siapa tak boleh?");
    expect(fin("誰不能?", "Siapa tak boleh?")).toBe("Siapa tak boleh?"); // 半形問號也是問句
    expect(fin("只有一個", "Satu sahaja")).toBe("Satu saja");
    expect(fin("我要十萬", "Saya nak RM100,000")).toBe("Saya nak RM100000");
  });
  it("縮短過還是多一點點不問人；超過兩成五才問", () => {
    const c = cue("1", "我問一下你們", { max: 24 });
    const flags = (ms: string) => applyFixes([c], finishLines([c], [raw(ms)], setup(), noGap), new Map(), setup(), noGap)[0].flags.map((f) => f.kind);
    expect(flags("Saya nak tanya kamu semua")).toEqual([]);
    expect(flags("Saya nak tanya kamu semua sekarang")).toEqual(["long"]);
  });
});

it("本來就講馬來文的句子忠實照寫：太長也不送去縮短、不標太長", () => {
  const said = "Saya memang suka makan nasi lemak dekat kedai mamak setiap hari dengan kawan";
  const c = cue("1", "我真的很喜歡每天跟朋友在嘛嘛檔吃椰漿飯", { max: 30, heard: said, verbatim: true });
  const l = finishLines([c], [raw(said)], setup(), noGap);
  expect(fixItems([c], l)).toEqual([]);
  expect(applyFixes([c], l, new Map(), setup(), noGap)[0]).toMatchObject({ ms: said, flags: [] });
});

describe("本來就講馬來文：模型換了說法就用原話", () => {
  it("只改聽錯的字就照模型的；換說法、換人稱就用原話，人名照中文行改對", () => {
    expect(faithful("sebab kena beratur lama nasik lemak dia", "Sebab kena beratur lama nasi lemak dia", "因為他的椰漿飯要排很久")).toBe("Sebab kena beratur lama nasi lemak dia");
    expect(faithful("korang semua dah makan ke belum", "Kamu semua dah makan belum?", "你們全部吃飽了沒？")).toBe("korang semua dah makan ke belum");
    expect(faithful("hafis tu selalu lambat", "Dia sentiasa datang lewat", "Hafiz 每次都遲到")).toBe("Hafiz tu selalu lambat");
  });
  it("AI 改對聽錯的字不要又換回去；marah 不是 Sarah；一兩個字的不硬換", () => {
    expect(faithful("sara marah sangat", "Sarah marah sangat", "Sarah 很生氣")).toBe("Sarah marah sangat");
    expect(faithful("kami pergi panti", "Kami pergi pantai", "我們去海邊")).toBe("Kami pergi pantai");
    expect(faithful("nama saya hafis", "Nama saya Hafiz", "我叫哈菲茲")).toBe("Nama saya Hafiz");
    expect(faithful("Make sure", "Mixue", "蜜雪冰城")).toBe("Mixue");
    expect(faithful("sara marah sangat dengan aku", "Dia begitu berang terhadap saya Sarah marah", "Sarah 對我很生氣")).toContain("marah");
  });
  it("短的常見字不會被當成人名改掉", () => {
    expect(faithful("aku nak ikan je", "Saya mahu ikan sahaja", "我要 Ian 的魚")).toBe("aku nak ikan je");
  });
});
