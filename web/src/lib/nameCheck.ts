// 這集的名字：從寫好的字幕找出英文名字，把寫法很像的（Luqman、Lokman、Lohman）放在一起，
// 人勾選要改的、填一次正確寫法就全部改好。純程式，不呼叫任何服務。
import { COMMON_CAPITALIZED } from "./pipeline/flags";
import type { LineRecord } from "./pipeline/types";
import { editDistance } from "./score";

export type NameForm = { text: string; count: number; /** 預設要不要改 */ pick: boolean };
export type NameGroup = {
  /** 每種寫法出現幾次，多的在前 */
  forms: NameForm[];
  /** 建議的寫法：人名名單裡有的，沒有就用最多的 */
  suggest: string;
};

const CJK = /[\u3400-\u9fff]/;
/** 大寫開頭、後面是小寫的詞（可以連續幾個）；OK、RM、LRT 這種全大寫的不算 */
const NAME = /(?<![A-Za-z])[A-Z][a-z]+(?:['’](?!s\b)[A-Za-z]+)*(?:[A-Z][a-z]+)*(?: [A-Z][a-z]+(?:['’](?!s\b)[A-Za-z]+)*(?:[A-Z][a-z]+)*)*/g;
/** 常在句首大寫、不是名字的字。只加確定不是人名的：定稿裡不少真人名只在句首出現過，不能用「只在句首大寫」來判斷 */
const NOT_NAMES = new Set(
  "then they them their there these those this that actually because bro sis also maybe now here come go going let lets let's right well hey nice good great best new old first second third next last one two three four five six seven eight nine ten for from with about after before if or in on at to of by as be been have has had will would could should only even still again always never every some any all more most much many very too as no not yes please welcome today tomorrow yesterday morning night happy birthday love my your his her our whoa oops haha guys girl boy man woman mr mrs ms dr sir madam cake pizza coffee tea nasi lemak ayam roti kopi teh sambal ikan daging pun pula lagi sangat tapi kalau sebab untuk dengan yang sini sana mana siapa bila kenapa macam banyak semua orang makan minum pergi datang eh oi kamu kau aku tunggu pintu suka cuba tengok lihat cakap tanya jawab bagi ambil beli jual buat kerja rumah kedai sekolah jalan kereta bas keretapi payung baju air bagus cantik besar kecil mahal murah baru lama habis cukup jangan tidak belum masih juga hanya memang mesti rasa sedap manis pedas masak merah hijau putih hitam babi burung hantu restoran sarong satu dua tiga empat lima enam tujuh lapan sembilan sepuluh abang kakak adik makcik pakcik encik cik tuan puan bismillah alhamdulillah continue against compared alright departure fish boom eat drink ready top grand opening promo code during turmeric sulphur".split(
    " ",
  ),
);
const MAX_GROUPS = 8;
export const isChineseName = (s: string) => CJK.test(s);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const common = (w: string) => COMMON_CAPITALIZED.has(w.toLowerCase()) || NOT_NAMES.has(w.toLowerCase());

/** 兩個寫法像不像同一個名字：開頭一樣、差的字母不超過三分之一 */
export function similarName(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  if (x === y) return true;
  const long = Math.max(x.length, y.length);
  if (Math.min(x.length, y.length) < 4 || x[0] !== y[0]) return false;
  return editDistance([...x], [...y]) <= Math.max(1, Math.floor(long * 0.34));
}

/**
 * texts：每句字幕；people：這集人名和名詞表的人名（只拿人名來猜，品牌不算，免得 Lina 被改成 LINE）；
 * known：名詞表其他的正確寫法，寫得一模一樣的不用列。
 * 回傳要人看一下的名字：有兩種以上寫法、或和人名名單不一樣的在前，再來是名單裡沒有、出現兩次以上的。
 */
export function namesIn(texts: string[], people: string[] = [], known: string[] = []): NameGroup[] {
  const count = new Map<string, number>();
  for (const t of texts) {
    // 整句英文的字幕，分不出哪個是名字
    if (!CJK.test(t) && t.trim().split(/\s+/).length > 3) continue;
    for (const m of t.match(NAME) ?? []) if (!m.split(" ").every(common)) count.set(m, (count.get(m) ?? 0) + 1);
  }
  // 「Kayden Yong」和單獨的「Kayden」是同一個人：算進單獨的那個
  for (const [k, n] of [...count]) {
    const first = k.split(" ")[0];
    if (first !== k && count.has(first)) {
      count.set(first, count.get(first)! + n);
      count.delete(k);
    }
  }
  const right = new Set([...people, ...known].map((k) => k.trim()));
  const names = people.map((p) => p.trim()).filter((p) => /^[A-Za-z]/.test(p));
  const groups: { text: string; count: number }[][] = [];
  for (const [text, n] of [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    // 名單裡兩個很像的人（Carmen、Carmon）不放在一起
    const g = groups.find((x) => x.some((f) => similarName(f.text, text)) && !(right.has(text) && x.some((f) => right.has(f.text))));
    if (g) g.push({ text, count: n });
    else groups.push([{ text, count: n }]);
  }
  const total = (g: { count: number }[]) => g.reduce((s, f) => s + f.count, 0);
  return groups
    .map((g) => {
      const sure = g.find((f) => right.has(f.text))?.text ?? names.find((k) => g.some((f) => similarName(f.text, k)));
      const suggest = sure ?? g[0].text;
      // 沒有名單可以對的時候，兩種寫法都很常出現，可能真的是兩個人（Kevin、Kelvin）：不預設勾
      const forms = g.map((f) => ({ ...f, pick: f.text !== suggest && !right.has(f.text) && (!!sure || f.count * 2 < g[0].count) }));
      return { forms, suggest, sure: !!sure };
    })
    .filter((g) => g.forms.length > 1 || g.forms[0].text !== g.suggest || (total(g.forms) > 1 && !g.sure))
    .sort((a, b) => Number(b.forms.length > 1 || b.sure) - Number(a.forms.length > 1 || a.sure) || total(b.forms) - total(a.forms))
    .slice(0, MAX_GROUPS)
    .map(({ forms, suggest }) => ({ forms, suggest }));
}

/** 一句字幕裡的名字換成正確寫法。大小寫要一樣才換（名字 Mark 不會換到「mark 一下」） */
export function renameText(text: string, from: string[], to: string): string {
  const zh = CJK.test(to);
  const surname = to.split(" ").slice(1).join(" ");
  // 長的先換；全名（Kaiden Yong → Kayden Yong）整個換，不會變成 Kayden Yong Yong
  const forms = [...from].sort((a, b) => b.length - a.length).flatMap((f) => (surname && !f.includes(" ") ? [`${f} ${surname}`, f] : [f]));
  if (!forms.length) return text;
  // 換成中文名時，原本英文名字和中文之間的空格一起拿掉；字幕裡本來的停頓不動
  const re = new RegExp(`${zh ? "(?:(?<=[\\u3400-\\u9fff]) )?" : ""}(?<![A-Za-z])(?:${forms.map(esc).join("|")})(?![A-Za-z])${zh ? "(?: (?=[\\u3400-\\u9fff]))?" : ""}`, "g");
  return text.replace(re, () => to);
}

/** 整集的名字換成正確寫法。換成中文名時，馬來文、英文的句子和馬來文行不動（ms 有給就用它） */
export function renameLines(lines: LineRecord[], from: string[], to: string, ms?: string): { lines: LineRecord[]; changed: number } {
  const zh = CJK.test(to);
  const latin = zh ? ms : to;
  let changed = 0;
  const out = lines.map((l) => {
    const spoken = (l.lang ?? "zh") === "zh" ? to : latin;
    const source = spoken ? renameText(l.source, from, spoken) : l.source;
    const z = l.zh && { ...l.zh, text: renameText(l.zh.text, from, to) };
    const m = l.ms && latin ? { ...l.ms, text: renameText(l.ms.text, from, latin) } : l.ms;
    if (source === l.source && z?.text === l.zh?.text && m?.text === l.ms?.text) return l;
    changed++;
    return { ...l, source, ...(l.zh ? { zh: z } : {}), ...(l.ms ? { ms: m } : {}) };
  });
  return { lines: out, changed };
}
