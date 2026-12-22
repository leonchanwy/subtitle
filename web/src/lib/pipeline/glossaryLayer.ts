// 名詞表的規則層：名詞表寫了「聽錯=正確」的詞，原文裡出現聽錯的寫法就換成正確寫法。
// 純程式、很快，改了名詞表只要重跑這一層（加上受影響句子的判斷），不用整集重跑。
// replacements 用 glossary.ts 的 glossaryRules(g).replacements（[聽錯, 正確] 的清單）。
import type { LineRecord } from "./types";
import { addFlag } from "./types";
import { containsTerm } from "./flags";

const CJK = /[\u3400-\u9fff]/;
/** 馬來文、英文的句子：英文名字換成中文名的規則不套，不然馬來文裡會冒出中文名 */
export const rulesFor = (lang: string | undefined, rules: [string, string][]) => ((lang ?? "zh") === "zh" ? rules : rules.filter(([from, to]) => CJK.test(from) || !CJK.test(to)));

/** 把一段文字照名詞表換掉；英文要整個字對上（不會把 Ali 換進 Alibaba 裡），中文直接換 */
export function replaceTerms(text: string, replacements: [string, string][]): { text: string; used: [string, string][] } {
  let t = text;
  const used: [string, string][] = [];
  for (const [from, to] of replacements) {
    if (!from || from === to || !containsTerm(t, from)) continue;
    const latin = /^[A-Za-z]/.test(from);
    // 大寫開頭的單字是名字（Mark）：全小寫的（你 mark 一下）是一般的字，不換
    const name = /^[A-Z][a-z]+$/.test(from);
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 數字結尾的詞後面不能再接數字（RM8 不能換到 RM80、RM8.50）
    const end = /\d$/.test(from) ? "(?![A-Za-z0-9]|\\.\\d)" : "(?=$|[^A-Za-z])";
    const swap = (s: string) => (latin ? s.replace(new RegExp(`(^|[^A-Za-z])${esc(from)}${end}`, "gi"), (m: string, pre: string) => (name && m.slice(pre.length) === from.toLowerCase() ? m : pre + to)) : s.split(from).join(to));
    // 正確寫法本身就包含聽錯的寫法（種族奇=種族奇事）：已經寫對的地方不動，不然會變成「種族奇事事」
    const inside = latin ? to.toLowerCase().includes(from.toLowerCase()) && to.length > from.length : to.includes(from);
    const next = inside ? t.split(new RegExp(`(${esc(to)})`, latin ? "gi" : "g")).map((part, i) => (i % 2 ? part : swap(part))).join("") : swap(t);
    if (next === t) continue;
    t = next;
    used.push([from, to]);
  }
  return { text: t, used };
}

/**
 * 套用名詞表。每句：
 * - 原文（source）裡有聽錯的寫法，就換成正確寫法，加 glossary 旗標，flagNotes 寫換了什麼；
 * - 每一家的候選都聽成同一個錯寫（沒有一家寫對），而且這句原本是主稿定案，就記成 decision by glossary、confidence high；
 *   有一家寫對、或各家不一致時，原文照樣換，但交給 Opus 判斷（judge.ts 會把這句送出去），不記成 glossary 定案。
 * o.toTraditional：比對候選前先轉繁體（對照常常是簡體）。人改過的句子（decision by human）不動。可以重跑：已經是正確寫法的句子不會再改。
 */
export function applyGlossary(lines: LineRecord[], replacements: [string, string][], o: { toTraditional?: (s: string) => string } = {}): LineRecord[] {
  const rules = replacements.filter(([a, b]) => a.trim() && b.trim() && a !== b);
  return lines.map((l) => {
    if (l.decision?.by === "human" || !rules.length) return l;
    const r = replaceTerms(l.source, rulesFor(l.lang, rules));
    if (!r.used.length) return l;
    let out: LineRecord = addFlag({ ...l, source: r.text }, "glossary");
    out.flagNotes = { ...out.flagNotes, glossary: r.used.map(([a, b]) => `${a}→${b}`).join("、") };
    // 候選先轉繁體再比（對照常常是簡體）
    const conv = o.toTraditional ?? ((x: string) => x);
    const voices = l.candidates.filter((c) => c.text.trim()).map((c) => ({ ...c, text: conv(c.text) }));
    const allMisheard = voices.length > 0 && r.used.every(([from, to]) => voices.every((c) => containsTerm(c.text, from) && !containsTerm(c.text, to)));
    if (allMisheard && (!l.decision || l.decision.by === "main" || l.decision.by === "glossary")) {
      out = { ...out, decision: { by: "glossary", picked: l.decision?.picked ?? "main", confidence: "high", reason: `各家都寫成名詞表裡的錯寫：${out.flagNotes!.glossary}` } };
    }
    return out;
  });
}

/**
 * 改了名詞表之後，哪些句子要重新判斷：任一家候選或原文裡出現「新增或改過」的規則的聽錯寫法或正確寫法。
 * 其他句子的判斷結果照用。回傳句子 id。
 */
export function linesAffectedByGlossary(lines: LineRecord[], before: [string, string][], after: [string, string][], termsBefore: string[] = [], termsAfter: string[] = []): string[] {
  const key = (p: [string, string]) => `${p[0]}\u0000${p[1]}`;
  const old = new Set(before.map(key));
  const now = new Set(after.map(key));
  const changed = [...after.filter((p) => !old.has(key(p))), ...before.filter((p) => !now.has(key(p)))];
  const words = new Set(changed.flat().filter(Boolean));
  const oldTerms = new Set(termsBefore);
  const newTerms = new Set(termsAfter);
  for (const t of termsAfter) if (!oldTerms.has(t)) words.add(t);
  for (const t of termsBefore) if (!newTerms.has(t)) words.add(t);
  if (!words.size) return [];
  return lines.filter((l) => [l.source, ...l.candidates.map((c) => c.text)].some((t) => [...words].some((w) => containsTerm(t, w)))).map((l) => l.id);
}
