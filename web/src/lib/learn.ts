// 從定稿學：拿 AI 寫的字幕和剪輯改完的定稿比，找出一直重複改的詞，讓人挑進這個風格的名詞表，下一集就不會再錯。
// 純程式，不呼叫任何服務，不花錢。
import { compareTokens, joinTokens } from "./pipeline/normalize";
import { type ScoreCue, alignByTime, alignTokens } from "./score";

/** 一集：AI 寫的和定稿 */
export type LearnPair = { name: string; ai: ScoreCue[]; final: ScoreCue[] };

export type LearnExample = { episode: string; start: number; ai: string; final: string };

export type Learned = {
  /** AI 寫的 */
  from: string;
  /** 定稿寫的 */
  to: string;
  /** 改了幾次、在幾集裡 */
  count: number;
  episodes: number;
  /** 定稿裡照樣留著 from 的次數：大於 0 表示 from 有時候是對的，不能一律換掉 */
  kept: number;
  examples: LearnExample[];
};

export type LearnReport = { episodes: { name: string; groups: number; changed: number }[]; learned: Learned[] };

/** 一段裡改掉太多就是定稿換了說法，不是聽錯或用字，不拿來學 */
const REWRITE = 0.5;
const MAX_LEN = 8;
const MAX_EXAMPLES = 3;

const key = (from: string, to: string) => `${from}\n${to}`;
const len = (t: string[]) => [...t.join("")].length;
/** 有數字的不學：價錢、時間、集數每次都不一樣，記成規則會把下一集的 RM80 改成 RM180 */
const NUMBER = /\d|^rm$|[〇零一二兩三四五六七八九十百千萬億]/i;
/** 用哪個字要看在講誰、講什麼，不能記成一律替換 */
const BY_CONTEXT = new Set([..."他她它牠祂你妳的得地在再那哪這"]);

const pronouns = (t: string[]) => t.join("").match(/[他她它牠祂]/g)?.join("") ?? "";

type Chunk = { from: string[]; to: string[]; before?: string; /** 再前面一個字 */ before2?: string; after?: string };

/** 兩串字的不同處：連在一起的替換、刪、加合成一塊；a 是 AI、b 是定稿，附前後各一個相同的字 */
export function changedChunks(a: string[], b: string[]): Chunk[] {
  const { ops } = alignTokens(b, a);
  if (!ops.length) return [];
  // 用最長共同子序列找相同的字，剩下的就是改掉的
  const n = a.length;
  const m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out: Chunk[] = [];
  let cur: Chunk | null = null;
  let last: string | undefined;
  let last2: string | undefined;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (cur) out.push({ ...cur, after: a[i] });
      cur = null;
      last2 = last;
      last = a[i];
      i++;
      j++;
      continue;
    }
    cur ??= { from: [], to: [], before: last, before2: last2 };
    if (j >= m || (i < n && t[i + 1][j] >= t[i][j + 1])) cur.from.push(a[i++]);
    else cur.to.push(b[j++]);
  }
  if (cur) out.push(cur);
  return out;
}

/** 這個改法是不是把已有的規則改回去（什麽=什麼，定稿卻寫什麽）：那是定稿的錯字，不要學 */
function reverses(k: string, x: { from: string; to: string }): boolean {
  const [a, b] = k.split("\n");
  return !!a && !!b && x.to.includes(a) && x.to.split(a).join(b) === x.from;
}

/** 預設勾選：只有英文人名、品牌，而且定稿從來沒留著舊寫法。中文的改法常常只適合那一句（兩集都把「不好意思」改成「抱歉」，但不能全部換掉），讓人自己決定 */
export const isSafe = (x: Learned) => x.kept === 0 && (/^[A-Za-z][A-Za-z' .-]*$/.test(x.from) && /^[A-Z][A-Za-z' .-]*$/.test(x.to));

/** 專有名詞（拉丁字母大寫開頭）放「人名」，其他放「其他」；放錯組不影響替換，人可以自己搬 */
export const learnedGroup = (x: Pick<Learned, "to">) => (/^[A-Z]/.test(x.to) ? ("people" as const) : ("other" as const));

const occurrences = (text: string, part: string) => (part ? text.split(part).length - 1 : 0);

/**
 * 只收兩邊都有字的替換（單純多寫、少寫是定稿刪潤，學不了）。
 * 只差一個字時帶上旁邊的字（「帶」→「戴」記成「帶頭」→「戴頭」），免得整份字幕亂換。
 */
export function learnFrom(pairs: LearnPair[], o: { min?: number; /** 這個風格已經有的規則 [錯, 對]：學過的、和它相反的都不再列 */ known?: [string, string][]; /** 名詞表裡的正確寫法：本來就對的詞不能學成錯的 */ terms?: string[] } = {}): LearnReport {
  const found = new Map<string, Learned & { eps: Set<string>; lefts: (string | undefined)[]; at: number[] }>();
  let nth = 0;
  const right = new Set((o.terms ?? []).map((t) => t.trim().toLowerCase()));
  const known = new Set((o.known ?? []).flatMap(([a, b]) => [key(a, b), key(b, a)]));
  const finals: string[] = [];
  const episodes = pairs.map((p) => {
    const groups = alignByTime(p.final, p.ai).filter((g) => g.ref.length && g.hyp.length);
    let changed = 0;
    for (const g of groups) {
      const finalText = g.ref.map((i) => p.final[i].text).join(" ");
      const aiText = g.hyp.map((i) => p.ai[i].text).join(" ");
      const b = compareTokens(finalText);
      const a = compareTokens(aiText);
      finals.push(joinTokens(b));
      const chunks = changedChunks(a, b);
      if (!chunks.length) continue;
      changed++;
      if (alignTokens(b, a).distance > Math.max(a.length, b.length) * REWRITE) continue;
      for (const c of chunks) {
        if (!c.from.length || !c.to.length || len(c.from) > MAX_LEN || len(c.to) > MAX_LEN) continue;
        if ([...c.from, ...c.to].some((x) => NUMBER.test(x))) continue;
        if (c.from.every((x) => BY_CONTEXT.has(x)) && c.to.every((x) => BY_CONTEXT.has(x))) continue;
        // 「她們→他」「它很→他們很」：指的是誰變了，學起來會把別集的「她們」全改掉
        if (pronouns(c.from) !== pronouns(c.to)) continue;
        const forms: [string[], string[]][] =
          len(c.from) > 1
            ? [[c.from, c.to]]
            : [
                ...(c.after ? [[[...c.from, c.after], [...c.to, c.after]] as [string[], string[]]] : []),
                ...(c.before ? [[[c.before, ...c.from], [c.before, ...c.to]] as [string[], string[]]] : []),
              ];
        for (const [f, t] of forms) {
          const from = joinTokens(f);
          const to = joinTokens(t);
          if ([...from].length < 2) continue;
          const k = key(from, to);
          const x = found.get(k) ?? { from, to, count: 0, episodes: 0, kept: 0, examples: [], eps: new Set<string>(), lefts: [], at: [] };
          x.count++;
          x.at.push(nth);
          // 只差一個字、已經帶了前一個字的，才再往前看一個字
          x.lefts.push(len(c.from) === 1 && c.before && f[0] === c.before ? c.before2 : undefined);
          x.eps.add(p.name);
          if (x.examples.length < MAX_EXAMPLES) x.examples.push({ episode: p.name, start: p.ai[g.hyp[0]].start, ai: aiText, final: finalText });
          found.set(k, x);
        }
        nth++;
      }
    }
    return { name: p.name, groups: groups.length, changed };
  });
  // 同一處改動帶左邊或右邊的字會記成兩種寫法：留次數多的（一樣多就留帶左邊的），改動已經都算過的不再列
  const covered = new Set<number>();
  const unique = [...found.values()]
    .filter((x) => x.count >= (o.min ?? 2))
    .sort((x, y) => y.count - x.count || Number(y.lefts.some(Boolean)) - Number(x.lefts.some(Boolean)))
    .filter((x) => {
      const fresh = x.at.some((i) => !covered.has(i));
      if (fresh) x.at.forEach((i) => covered.add(i));
      return fresh;
    });
  const learned = unique
    // 每次前面都是同一個中文字，就把它帶進來：啡館→啡廳 變成 咖啡館→咖啡廳
    .map((x) => {
      const left = x.lefts[0];
      return left && /[\u3400-\u9fff]/.test(left) && /^[\u3400-\u9fff]/.test(x.from) && x.lefts.every((l) => l === left) ? { ...x, from: left + x.from, to: left + x.to } : x;
    })
    .filter((x) => !right.has(x.from.toLowerCase()))
    .filter((x) => !known.has(key(x.from, x.to)) && ![...known].some((k) => reverses(k, x)))
    .map(({ eps, lefts: _l, at: _a, ...x }) => ({ ...x, episodes: eps.size, kept: finals.reduce((s, f) => s + occurrences(f, x.from), 0) }))
    // 定稿留著舊寫法的次數比改掉的還多：那是看上下文改的，不是固定的改法
    .filter((x) => x.kept <= x.count)
    .sort((x, y) => Number(x.kept > 0) - Number(y.kept > 0) || y.episodes - x.episodes || y.count - x.count || x.from.localeCompare(y.from));
  return { episodes, learned };
}
