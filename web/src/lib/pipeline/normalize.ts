// 比對用的統一：兩家轉錄同一句話，常常只差繁簡、全形半形、數字寫法、標點或大小寫。
// 比對前先把這些差別抹平，才不會把「一樣的話」當成分歧。
// 這裡的結果只拿來比對，不會寫進字幕；字幕的寫法照原文和斷句風格處理。
// 不 import 會碰瀏覽器的模組，Node 也能直接跑。

export type NormalizeOptions = {
  /**
   * 簡體轉繁體的函式。OpenCC 是非同步載入的（checks.ts 的 loadToTraditional），
   * 由呼叫的人先載好再傳進來；Node 測試可以給一個簡單的對照表版本。沒給就不轉。
   */
  toTraditional?: (s: string) => string;
  /** 用字表（例如 什麽→什麼）和名詞表的「聽錯→正確」，比對前先換成同一種寫法 */
  replacements?: [string, string][];
  /** 比對時拿掉只有語氣作用的字（嗯、啊、哦…），預設 true */
  dropFillers?: boolean;
};

/** 比對時不算的語氣字。不放「對」，因為「對」常常是有意思的回答 */
export const COMPARE_FILLERS = new Set([..."嗯啊哦呃欸誒唔噢喔吖"]);

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2ffff}]/u;
const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const BIG: Record<string, number> = { 萬: 10000, 万: 10000, 億: 100000000, 亿: 100000000 };
const NUM_CHARS = "零〇一二兩两三四五六七八九十百千萬万億亿";
const NUM_RUN = new RegExp(`[${NUM_CHARS}]+(?:點[${NUM_CHARS.replace(/[十百千萬万億亿]/g, "")}]+)?`, "g");

/** 中文數字（不含小數點）轉成數字；看不懂回傳 null */
function parseCjkInt(s: string): number | null {
  if (!s) return null;
  // 全是單個數字（例如 二零二六、一一零）：逐位讀
  if ([...s].every((c) => c in DIGIT)) {
    if (s.length === 1) return DIGIT[s];
    return Number([...s].map((c) => DIGIT[c]).join(""));
  }
  let total = 0;
  let section = 0;
  let num = 0;
  let sawDigit = false;
  for (const c of s) {
    if (c in DIGIT) {
      num = DIGIT[c];
      sawDigit = true;
    } else if (c in UNIT) {
      section += (sawDigit ? num : 1) * UNIT[c];
      num = 0;
      sawDigit = false;
    } else if (c in BIG) {
      section += num;
      total += (section || 1) * BIG[c];
      section = 0;
      num = 0;
      sawDigit = false;
    } else return null;
  }
  return total + section + num;
}

/** 把一串中文數字換成阿拉伯數字，例如 十五→15、一百零五→105、三點五→3.5 */
export function cjkNumber(run: string): string | null {
  const [intPart, frac] = run.split("點");
  const n = parseCjkInt(intPart);
  if (n === null) return null;
  if (frac === undefined) return String(n);
  const f = [...frac].map((c) => DIGIT[c]);
  if (f.some((d) => d === undefined)) return null;
  return `${n}.${f.join("")}`;
}

/** 把一個中文數字串換掉（給 replace 用） */
function replaceCjkNumbers(t: string): string {
  return t.replace(NUM_RUN, (m) => cjkNumber(m) ?? m);
}

/**
 * 金額和百分比：RM 8、8 ringgit、8令吉、8塊錢、8馬幣 都統一成 rm8；百分之五十、50 percent、50 peratus 統一成 50%。
 * 呼叫前數字已經換成阿拉伯數字、英文已經小寫。
 */
function unifyAmounts(t: string): string {
  return t
    .replace(/\brm\s*(\d)/g, "rm$1")
    .replace(/(\d+(?:\.\d+)?)\s*(?:令吉|馬幣|马币|塊錢|块钱|ringgit|蚊)/g, "rm$1")
    .replace(/百分之\s*(\d+(?:\.\d+)?)/g, "$1%")
    .replace(/(\d+(?:\.\d+)?)\s*(?:percent|peratus|巴仙)/g, "$1%");
}

/**
 * 比對用的單位：中文一字一個，一個英文、馬來文單字或一組數字（含小數點、百分比、rm 金額）算一個。
 * 空白和標點不算。
 */
export function compareTokens(text: string): string[] {
  const out: string[] = [];
  let word = "";
  const flush = () => {
    if (word) out.push(word);
    word = "";
  };
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const latinOrDigit = /[0-9]/.test(ch) || /\p{Script=Latin}/u.test(ch);
    const glue = word && (/['’]/.test(ch) || (ch === "." && /\d$/.test(word) && /[0-9]/.test(chars[i + 1] ?? "")) || (ch === "%" && /\d$/.test(word)));
    if (latinOrDigit || glue) {
      word += ch === "’" ? "'" : ch;
      continue;
    }
    flush();
    if (/[\s\p{P}\p{S}]/u.test(ch)) continue;
    out.push(ch);
  }
  flush();
  return out;
}

/** 把單位接回一串文字：中文之間不空格，英文、數字之間空一格（compareTokens 可以再切回同樣的單位） */
export function joinTokens(tokens: string[]): string {
  let s = "";
  for (const t of tokens) {
    const prev = s.slice(-1);
    s += s && /[0-9a-z%']/i.test(prev) && /^[0-9a-z]/i.test(t) ? ` ${t}` : t;
  }
  return s;
}

/**
 * 比對用的統一，回傳統一後的單位。順序：全形轉半形（NFKC）→ 繁簡 → 用字表和名詞表 → 小寫 →
 * 中文數字轉阿拉伯數字 → 金額、百分比 → 切成單位 → 拿掉語氣字。
 */
export function normalizeTokens(text: string, o: NormalizeOptions = {}): string[] {
  let t = text.normalize("NFKC");
  if (o.toTraditional) t = o.toTraditional(t);
  for (const [from, to] of o.replacements ?? []) if (from) t = t.split(from).join(to);
  // 讀音一樣、聽聲音分不出來的字不算分歧，寫哪個由寫字幕的模型看前後文決定
  t = t.replace(/[她它牠祂]/g, "他").replace(/妳/g, "你");
  t = t.toLowerCase();
  // 先拿掉數字中間的千分位逗號（1,000 → 1000），再換中文數字
  t = t.replace(/(\d),(?=\d{3}\b)/g, "$1");
  // 「百分之」的「百」不是數字：先換成記號，數字換完再接回去
  t = t.replace(/百分之/g, "\uE000");
  t = replaceCjkNumbers(t);
  t = t.replace(/\uE000/g, "百分之");
  t = unifyAmounts(t);
  let toks = compareTokens(t);
  if (o.dropFillers !== false) toks = toks.filter((x) => !(x.length === 1 && COMPARE_FILLERS.has(x)));
  return toks;
}

/** 比對用的統一，回傳一串文字（存進 Candidate.norm） */
export function normalizeForCompare(text: string, o: NormalizeOptions = {}): string {
  return joinTokens(normalizeTokens(text, o));
}

/** 編輯距離（以單位計） */
export function tokenEditDistance(a: readonly string[], b: readonly string[]): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 兩串單位差多少：0 一樣，1 完全不同；兩邊都是空的算一樣，只有一邊空的算完全不同 */
export function tokenDiff(a: readonly string[], b: readonly string[]): number {
  const n = Math.max(a.length, b.length);
  return n ? tokenEditDistance(a, b) / n : 0;
}

/** 這段文字有沒有中文字 */
export const hasCjk = (s: string) => CJK.test(s);

/**
 * Node 測試和命令列用的簡單繁簡轉換：只轉幾十個常見字。瀏覽器裡請用 OpenCC（checks.ts 的 loadToTraditional）。
 */
const SIMPLE_S2T: Record<string, string> = Object.fromEntries(
  [..."们這个来时说话吗会对没为么点还里见让给过这东车钱块马币后头发现开关问题学门买卖网电视语认识谁觉听写读请应该样边经济长从两万亿历钟饭园气华欢兴热"].map((c, i) => [
    c,
    [..."們這個來時說話嗎會對沒為麼點還裡見讓給過這東車錢塊馬幣後頭發現開關問題學門買賣網電視語認識誰覺聽寫讀請應該樣邊經濟長從兩萬億歷鐘飯園氣華歡興熱"][i],
  ]),
);
export function simpleToTraditional(s: string): string {
  return [...s].map((c) => SIMPLE_S2T[c] ?? c).join("");
}
