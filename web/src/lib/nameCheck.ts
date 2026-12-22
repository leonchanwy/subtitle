// 這集的名字：從寫好的字幕找出英文名字，把看起來是同一個人的不同寫法（Luqman、Lokman、Lohman）放在一起，
// 人填一次正確寫法就全部改好。純程式，不呼叫任何服務。
import { replaceTerms } from "./pipeline/glossaryLayer";
import type { LineRecord } from "./pipeline/types";
import { editDistance } from "./score";

export type NameForm = { text: string; count: number };
export type NameGroup = {
  /** 每種寫法出現幾次，多的在前 */
  forms: NameForm[];
  /** 建議的寫法：名詞表或這集人名裡有的，沒有就用最多的 */
  suggest: string;
  /** 建議的寫法是不是名單裡的 */
  known: boolean;
};

const CJK = /[\u3400-\u9fff]/;
/** 大寫開頭、後面是小寫的詞（可以連續幾個）；OK、RM、LRT 這種全大寫的不算 */
const NAME = /(?<![A-Za-z])[A-Z][a-z'’]+(?:[A-Z][a-z]+)*(?: [A-Z][a-z'’]+(?:[A-Z][a-z]+)*)*/g;
const MAX_GROUPS = 8;

/** 兩個寫法像不像同一個名字：開頭一樣、差的字母不超過三分之一 */
export function similarName(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  if (x === y) return true;
  const long = Math.max(x.length, y.length);
  if (Math.min(x.length, y.length) < 4 || x[0] !== y[0]) return false;
  return editDistance([...x], [...y]) <= Math.max(1, Math.floor(long * 0.34));
}

/**
 * texts：每句字幕；known：名詞表和這集人名裡的正確寫法。
 * 回傳要人看一下的名字：同一個名字有兩種以上寫法的在前，再來是名單裡沒有、出現兩次以上的。
 */
export function namesIn(texts: string[], known: string[] = []): NameGroup[] {
  const count = new Map<string, number>();
  for (const t of texts) {
    // 整句英文的字幕，每句開頭都是大寫，分不出是不是名字
    if (!CJK.test(t) && t.trim().split(/\s+/).length > 3) continue;
    for (const m of t.match(NAME) ?? []) count.set(m, (count.get(m) ?? 0) + 1);
  }
  // 「Kayden Yong」和單獨的「Kayden」是同一個人：算進單獨的那個（換的時候一起換到）
  for (const [k, n] of [...count]) {
    const first = k.split(" ")[0];
    if (first !== k && count.has(first)) {
      count.set(first, count.get(first)! + n);
      count.delete(k);
    }
  }
  const right = new Map(known.filter((k) => /[A-Za-z]/.test(k)).map((k) => [k.trim().toLowerCase(), k.trim()]));
  const isKnown = (s: string) => right.has(s.toLowerCase());
  const groups: NameForm[][] = [];
  for (const [text, n] of [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const g = groups.find((x) => x.some((f) => similarName(f.text, text)) && !(isKnown(text) && x.some((f) => isKnown(f.text))));
    if (g) g.push({ text, count: n });
    else groups.push([{ text, count: n }]);
  }
  const total = (g: NameForm[]) => g.reduce((s, f) => s + f.count, 0);
  return groups
    .map((forms): NameGroup => {
      const inList = forms.find((f) => isKnown(f.text))?.text ?? known.find((k) => /^[A-Za-z]/.test(k) && forms.some((f) => similarName(f.text, k)));
      return { forms, suggest: inList ? (right.get(inList.toLowerCase()) ?? inList) : forms[0].text, known: !!inList };
    })
    .filter((g) => g.forms.length > 1 || (total(g.forms) > 1 && g.forms[0].text !== g.suggest) || (total(g.forms) > 1 && !g.known))
    .sort((a, b) => Number(b.forms.length > 1) - Number(a.forms.length > 1) || total(b.forms) - total(a.forms))
    .slice(0, MAX_GROUPS);
}

/** 一句字幕裡的名字換成正確寫法。換成中文名時，拿掉原本英文名字前後的空格 */
export function renameText(text: string, pairs: [string, string][]): string {
  let t = replaceTerms(text, pairs).text;
  for (const [, to] of pairs) if (CJK.test(to)) t = t.replace(new RegExp(`(?<=[\\u3400-\\u9fff]) ${to}`, "g"), to).replace(new RegExp(`${to} (?=[\\u3400-\\u9fff])`, "g"), to);
  return t;
}

/** 整集的名字換成正確寫法：原文、中文行、馬來文行都換；人改過的句子也換（人自己按的） */
export function renameLines(lines: LineRecord[], pairs: [string, string][]): { lines: LineRecord[]; changed: number } {
  let changed = 0;
  const out = lines.map((l) => {
    const source = renameText(l.source, pairs);
    const zh = l.zh && { ...l.zh, text: renameText(l.zh.text, pairs) };
    const ms = l.ms && { ...l.ms, text: renameText(l.ms.text, pairs) };
    if (source === l.source && zh?.text === l.zh?.text && ms?.text === l.ms?.text) return l;
    changed++;
    return { ...l, source, ...(l.zh ? { zh } : {}), ...(l.ms ? { ms } : {}) };
  });
  return { lines: out, changed };
}
