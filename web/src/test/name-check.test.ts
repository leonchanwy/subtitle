// 這集的名字：同一個名字寫法不一致、名單裡沒有的，列出來一次改好；結尾的靜音不送去轉錄
import { describe, expect, it } from "vitest";
import { namesIn, renameLines, renameText, similarName } from "../lib/nameCheck";
import { fixTerms, trimTail } from "../lib/pipeline/run";
import { trimParticles, zhTimes } from "../lib/zhms";
import type { LineRecord } from "../lib/pipeline/types";

const many = (t: string, n: number) => Array.from({ length: n }, () => t);

describe("這集的名字", () => {
  const forms = (t: string[], people: string[] = [], known: string[] = []) => namesIn(t, people, known).map((g) => [g.suggest, g.forms.map((f) => `${f.text} ${f.count}${f.pick ? " 勾" : ""}`).join("、")]);
  it("寫法很像的放在一起；沒有名單可以對時，兩種都常出現的不預設勾（可能是兩個人）", () => {
    const t = [...many("Luqman 你講一下", 9), ...many("欸 Lokman", 6), ...many("喂 Lohman", 3), ...many("OK 這個 RM8 搭 LRT", 5)];
    expect(forms(t)).toEqual([["Luqman", "Luqman 9、Lokman 6、Lohman 3 勾"]]);
    expect(forms(t, ["Luqman"])).toEqual([["Luqman", "Luqman 9、Lokman 6 勾、Lohman 3 勾"]]);
    expect(forms([...many("Kevin 好", 9), ...many("Kelvin 好", 7)])).toEqual([["Kevin", "Kevin 9、Kelvin 7"]]);
  });
  it("和人名名單對；只拿人名來猜，Lina 不會被建議改成品牌 LINE", () => {
    expect(forms(many("Diana 好", 3), ["Dayana"])).toEqual([["Dayana", "Diana 3 勾"]]);
    expect(forms(many("Dayana 好", 3), ["Dayana"])).toEqual([]);
    expect(forms(many("Lina 好", 5), [], ["LINE"])).toEqual([["Lina", "Lina 5"]]);
    expect(forms(many("去 Grab 一下", 5), [], ["Grab"])).toEqual([]);
    expect(forms([...many("Carmen 好", 3), ...many("Carmon 好", 2)], ["Carmen", "Carmon"])).toEqual([]);
  });
  it("常見字、整句英文、's 不算；全名算進單獨的名字", () => {
    expect(forms([...many("Then 我們走", 4), ...many("They 來了", 3), ...many("Actually 還好", 3), ...many("Nasi Lemak 好吃", 3), ...many("This is a very long line", 4)])).toEqual([]);
    expect(forms([...many("Eh 等一下", 2), ...many("Kamu 是誰", 2), ...many("Tunggu 一下", 2), ...many("Abang Rahim 來了", 2)])).toEqual([["Abang Rahim", "Abang Rahim 2"]]);
    expect(forms([...many("Luqman 的", 5), ...many("Luqman's 房間", 2)])).toEqual([["Luqman", "Luqman 7"]]);
    expect(forms(["Kayden 好", "美食專家 Kayden Yong"])).toEqual([["Kayden", "Kayden 2"]]);
    expect(similarName("Zaza", "Fatin")).toBe(false);
  });
  it("換名字：大小寫要一樣、不換到別的字裡、全名不會重複姓、特殊符號不會壞", () => {
    expect(renameText("你 mark 一下，Mark 來了，Marketing", ["Mark"], "Marc")).toBe("你 mark 一下，Marc 來了，Marketing");
    expect(renameText("歡迎 Kaiden Yong 和 Kaiden", ["Kaiden"], "Kayden Yong")).toBe("歡迎 Kayden Yong 和 Kayden Yong");
    for (const to of ["C++哥", "阿凱(", "阿凱*", "$&"]) expect(renameText("找Kai", ["Kai"], to)).toBe(`找${to}`);
    expect(renameText("Luqman's house", ["Luqman"], "Lukman")).toBe("Lukman's house");
  });
  it("換成中文名：只拿掉換掉的地方兩邊的空格，字幕本來的停頓不動", () => {
    expect(renameText("我跟 Kayden 說", ["Kayden"], "阿凱")).toBe("我跟阿凱說");
    expect(renameText("欸 小胖 你講一下", ["Xiaopang"], "小胖")).toBe("欸 小胖 你講一下");
  });
  it("整集一起換；換成中文名時馬來文行不動，名單有馬來文寫法就用它", () => {
    const l = (id: string, x: Partial<LineRecord>): LineRecord => ({ id, start: 0, end: 1, candidates: [], source: "", flags: [], status: "auto", ...x });
    const lines = [l("1", { lang: "ms", source: "Kayden nak makan", zh: { text: "Kayden 要吃" }, ms: { text: "Kayden nak makan" } }), l("2", { source: "找 Kayden", decision: { by: "human", confidence: "high" } }), l("3", { source: "好" })];
    const row = (r: ReturnType<typeof renameLines>) => r.lines.map((x) => [x.source, x.zh?.text, x.ms?.text]);
    expect(renameLines(lines, ["Kayden"], "Caedon")).toMatchObject({ changed: 2 });
    expect(row(renameLines(lines, ["Kayden"], "阿凱"))).toEqual([["Kayden nak makan", "阿凱要吃", "Kayden nak makan"], ["找阿凱", undefined, undefined], ["好", undefined, undefined]]);
    expect(row(renameLines(lines, ["Kayden"], "阿凱", "Kai"))[0]).toEqual(["Kai nak makan", "阿凱要吃", "Kai nak makan"]);
  });
});

describe("記住的名字用在下一集", () => {
  it("英文名換成中文名的規則，不套到馬來文、英文的句子；全小寫的一般字不換", () => {
    const l = (lang: "zh" | "ms", source: string): LineRecord => ({ id: "1", start: 0, end: 1, lang, candidates: [], source, flags: [], status: "auto" });
    const rules: [string, string][] = [["Kayden", "阿凱"], ["Mark", "Marc"]];
    expect(fixTerms([l("ms", "Kayden nak makan"), l("zh", "Kayden 要吃"), l("zh", "你 mark 一下 Mark 來了")], rules, "ccy").map((x) => x.source)).toEqual(["Kayden nak makan", "阿凱 要吃", "你 mark 一下 Marc 來了"]);
  });
});

describe("語助詞", () => {
  it("只拿掉不會改變意思的；有意思的字一個都不能少", () => {
    for (const t of ["你不要吼我", "老師一直吼他", "他是喇嘛", "今晚我們去嘛嘛", "那你媽媽呢", "你在做嘛", "他大吼一聲", "哎唷 好痛", "哎呀 不是啦", "那你朋友的呢", "你要吃什麼的呢", "他痛得哎哎叫", "要是下雨了呢", "假如你輸了呢", "她男朋友的呢", "它裡面放的呢"]) expect(trimParticles(t)).toBe(t);
    expect(["因為我覺得吼 你們都不會準時", "很喜歡半夜去海邊的呢", "全部給完的嘛", "哎 也不錯"].map(trimParticles)).toEqual(["因為我覺得 你們都不會準時", "很喜歡半夜去海邊的", "全部給完的", "欸 也不錯"]);
  });
});

describe("結尾的靜音", () => {
  it("超過 10 秒就切掉，最後有聲音的地方再留 2 秒；全部靜音、尾巴很短的不動", () => {
    const pcm = new Float32Array(100 * 60);
    pcm.fill(0.1, 0, 100 * 20);
    expect(trimTail(pcm, 100).length).toBe(100 * 22);
    expect(trimTail(pcm.subarray(0, 100 * 28), 100).length).toBe(100 * 28);
    expect(trimTail(new Float32Array(100 * 60), 100).length).toBe(100 * 60);
  });
});

describe("CCY 的中文寫法：照定稿", () => {
  it("句尾的啊、哦拿掉；問句、很短的句子、詞裡面的不動", () => {
    expect(["我們馬來人就不介意啊", "每一個禮拜安排一天哦 去廟", "馬來人約會哦"].map(trimParticles)).toEqual(["我們馬來人就不介意", "每一個禮拜安排一天 去廟", "馬來人約會"]);
    for (const t of ["好啊", "是哦", "你要去哪裡啊？", "啊 又有冷氣", "哦 這樣"]) expect(trimParticles(t)).toBe(t);
  });
  it("時間寫中文數字：幾點、幾分、幾分鐘、幾個小時", () => {
    expect(["我會是 3 點半", "提早 我可能 2 點 55 分到", "遲到 15 分鐘", "等 2 個小時", "早上 6 點", "12 點的時候", "20 分鐘", "4 點才出門"].map(zhTimes)).toEqual(["我會是三點半", "提早 我可能兩點五十五分到", "遲到十五分鐘", "等兩個小時", "早上六點", "十二點的時候", "二十分鐘", "四點才出門"]);
  });
  it("不是時間的數字不動", () => {
    for (const t of ["RM8 到 RM10", "100%", "2026 國慶", "3.5 點", "12:30 點名", "56 歲", "150 分鐘", "LRT 2 號線"]) expect(zhTimes(t)).toBe(t);
    expect(zhTimes("我要講的第 2 點")).toBe("我要講的第二點");
    // 價錢、店名後面的「點」是點菜、點心
    for (const t of ["花 RM20 點了一大桌", "RM38 點心吃到飽", "用 RM15 點一份", "去 7-11 點咖啡"]) expect(zhTimes(t)).toBe(t);
    expect(["5 到 6 點", "2 到 3 個小時", "早上 6 點 30 分"].map(zhTimes)).toEqual(["五到六點", "兩到三個小時", "早上六點三十分"]);
  });
});
