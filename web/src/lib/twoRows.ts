// 雙語字幕：一句兩行。上面那行（text）決定時間；下面那行（sub）跟著走，切開、合併的時候一起分、一起接。
// 只有時間軸上本來就是兩行的字幕才有 sub；沒有第二行的字幕，這裡的函式都照原樣還回去。
type Rows = { text: string; sub?: string };

const HAN = /\p{Script=Han}/u;

/** 這份字幕是不是兩行的。只要有一句是，每一句都有第二格可以填 */
export const hasRows = (cues: Rows[]): boolean => cues.some((c) => c.sub !== undefined);
/** 兩行都刪光了：這句不要了 */
export const isBlank = (c: Rows): boolean => !c.text.trim() && !c.sub?.trim();
/** 一句字幕中間的空行拿掉：SRT 用空行分句，留著的話，別的軟體讀到空行就斷，後面的字不見 */
export const noBlankRows = (s: string): string => s.split(/\r\n?|\n/).filter((r) => r.trim()).join("\n");
/** 寫進 SRT 的字：空的那行不寫，不然空行會把後面切掉 */
export const rowsText = (c: Rows): string => (c.sub === undefined ? noBlankRows(c.text) : [c.text, c.sub].map((r) => r.trim()).filter(Boolean).join("\n"));

/** 一段字裡換行的 → 上下兩格。有一句兩行，整份就都當兩行的 */
export function toRows<T extends Rows>(cues: T[]): T[] {
  if (!cues.some((c) => c.text.includes("\n"))) return cues;
  return cues.map((c) => {
    const [top, ...rest] = c.text.split("\n").map((r) => r.trim()).filter(Boolean);
    return { ...c, text: top ?? "", sub: rest.join(" ") };
  });
}

const FIRST = /^["“'‘(]*(\p{L}+(?:['’-]\p{L}+)*)/u;
const upFirst = (s: string) => s.replace(/^["“'‘(]*\p{Ll}/u, (m) => m.toUpperCase());
/** 行裡面一律大寫的字：只出現過一次也不能改成小寫 */
const PROPER = new Set("malaysia melayu cina india islam hindu buddha kristian tamil inggeris mandarin singapura indonesia thailand taiwan jepun korea kuala lumpur putrajaya penang pinang ipoh melaka johor klang selangor perak kedah perlis kelantan terengganu pahang sabah sarawak labuan genting langkawi cameron isnin selasa rabu khamis jumaat sabtu ahad januari februari mac april mei jun julai ogos september oktober november disember ramadan raya deepavali krismas".split(" "));

/** 句子裡很少在這些字後面斷、常在前面斷 */
const JOINS = new Set("yang dan atau tapi tetapi sebab kerana kalau jika bila apabila untuk dengan di ke dari pada jadi supaya ketika selepas sebelum macam seperti sampai and or but because if when to with in on at from so that".split(" "));

/**
 * 上面那行在 part（0–1）的地方切開，下面那行跟著切在哪個字中間：照長度，附近有標點、連接詞就切在那裡。
 * 兩集定稿量過（2,300 處）：六成多和人切的一樣，九成三以上差一個字以內；不對的人再用 Enter、倒退鍵調。
 */
export function splitSub(sub: string, part: number): [string, string] {
  const s = sub.trim();
  // 中文為主的才照字切；馬來文行裡夾幾個中文字（店名），還是照單字切
  if ((s.match(/\p{Script=Han}/gu)?.length ?? 0) * 3 > (s.match(/[A-Za-z]/g)?.length ?? 0)) {
    const ch = [...s];
    const inWord = (k: number) => /[A-Za-z0-9]/.test(ch[k - 1]) && /[A-Za-z0-9]/.test(ch[k]);
    const at = Array.from({ length: ch.length - 1 }, (_, i) => i + 1).filter((k) => !inWord(k));
    if (!at.length) return [s, ""];
    const want = ch.length * part;
    // 中文字幕用空格代替標點：附近有就切在那裡
    const best = at.reduce((a, k) => (Math.abs(k - want) - (ch[k] === " " ? 3 : 0) < Math.abs(a - want) - (ch[a] === " " ? 3 : 0) ? k : a));
    return [ch.slice(0, best).join("").trim(), ch.slice(best).join("").trim()];
  }
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length < 2) return [s, ""];
  const total = words.join(" ").length;
  let [best, cost, seen] = [1, Infinity, 0];
  for (let k = 1; k < words.length; k++) {
    seen += words[k - 1].length + 1;
    const c = Math.abs((seen - 0.5) / total - part) - (/[,.?!;:…]["”']?$/.test(words[k - 1]) ? 0.25 : 0) - (JOINS.has(words[k].toLowerCase()) ? 0.08 : 0);
    if (c < cost) [best, cost] = [k, c];
  }
  return [words.slice(0, best).join(" "), headLike(s, words.slice(best).join(" "))];
}
/** 搬到行首之前，這個字在行中間是大寫還是小寫：收回去的時候要還原，名字才不會變小寫 */
const middle = new Map<string, "upper" | "lower">();
/** 定稿的馬來文行 97% 以上是大寫開頭：原本那行是，切出來的後半也是 */
function headLike(row: string, right: string): string {
  const w = FIRST.exec(right)?.[1];
  if (w) middle.set(w.toLowerCase(), /^\p{Lu}/u.test(w) ? "upper" : "lower");
  return /^["“'‘(]*\p{Lu}/u.test(row) ? upFirst(right) : right;
}

/**
 * 行首的大寫是不是只因為它在行首：接到別行後面就要改回小寫。整份字幕裡，放在一行中間也寫大寫的是名字，不動。
 * 只在行首出現過的當普通字：兩集定稿裡這種字約 95% 是普通字，人名幾乎都會在中間出現。
 */
function onlyHead(word: string, all: Rows[]): boolean {
  const low = word.toLowerCase();
  if (PROPER.has(low)) return false;
  if (middle.has(low)) return middle.get(low) === "lower";
  let [lower, upper] = [0, 0];
  for (const c of all) for (const w of (c.sub ?? "").match(/[\p{L}'’-]+/gu)?.slice(1) ?? []) w === low ? lower++ : w === word && upper++;
  return !upper || lower > upper * 5;
}

/** 第二行接起來。all 是整份字幕：看得出後面那行開頭的大寫是不是只因為它在行首 */
export function joinSub(a: string, b: string, all: Rows[] = []): string {
  const [x, y] = [a.trim(), b.trim()];
  if (!x || !y) return x || y;
  if (HAN.test([...x].at(-1)!) && HAN.test([...y][0])) return x + y;
  const word = FIRST.exec(y)?.[1] ?? "";
  // 只有「第一個字母大寫、其他小寫」的才可能是因為在行首；TikTok、KFC、China-Malaysia 不動
  const plain = /^\p{Lu}[\p{Ll}'’]*(-[\p{Ll}'’]+)*$/u.test(word);
  const lower = plain && (middle.get(word.toLowerCase()) === "lower" || (word.length > 1 && !/[.?!…]["”']?$/.test(x) && onlyHead(word, all)));
  return `${x} ${lower ? y.replace(word, word[0].toLowerCase() + word.slice(1)) : y}`;
}

/** 游標在第二行：第二行照游標切，上面那行照長度跟著切。回傳上面那行切在第幾個字、第二行的兩半；切不開就 null */
export function splitFromSub(c: Rows, pos: number): { at: number; sub: [string, string] } | null {
  const ch = [...(c.sub ?? "")];
  const [left, right] = [ch.slice(0, pos).join("").trim(), ch.slice(pos).join("").trim()];
  if (!left || !right) return null;
  const [top, rest] = splitSub(c.text, left.length / (left.length + right.length));
  return top && rest ? { at: [...c.text].length - [...c.text.trimStart()].length + [...top].length, sub: [left, headLike(c.sub!.trim(), right)] } : null;
}

/** 第二行從游標（第 pos 個字）後面的，推到下一句的第二行最前面。沒有東西可以推就 null */
export function pushSub<T extends Rows>(cues: T[], i: number, pos: number): T[] | null {
  const [c, next] = [cues[i], cues[i + 1]];
  const ch = [...(c?.sub ?? "")];
  const right = ch.slice(pos).join("").trim();
  if (!next || !right) return null;
  const out = cues.slice();
  out[i] = { ...c, sub: ch.slice(0, pos).join("").trim() };
  out[i + 1] = { ...next, sub: joinSub(headLike(c.sub!.trim(), right), next.sub ?? "", cues) };
  return out;
}

/** 第 i 句的第二行整行收回上一句。at 是接縫在第幾個字，游標停在那裡 */
export function pullSub<T extends Rows>(cues: T[], i: number): { cues: T[]; at: number } | null {
  const [prev, c] = [cues[i - 1], cues[i]];
  if (!prev || !c?.sub?.trim()) return null;
  const out = cues.slice();
  const sub = joinSub(prev.sub ?? "", c.sub, cues);
  out[i - 1] = { ...prev, sub };
  out[i] = { ...c, sub: "" };
  return { cues: out, at: [...sub].length - [...c.sub.trim()].length };
}
