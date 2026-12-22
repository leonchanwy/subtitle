// 逐字結果的整理（斷句和對齊之前）：拆開黏在一起的字、看整段上下文轉繁體、拿掉重複的字。純程式，不碰瀏覽器。
import type { Word } from "../transcribe";

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
/** 一個中文字｜一串英文或數字（中間可以有 ' - 和數字的 . , %）｜其他（標點） */
const PIECE = /[\u3400-\u9fff\uf900-\ufaff]|(?:\p{Script=Latin}*\d+(?:[.,]\d+)+|[\p{Script=Latin}\d]+)(?:['’\-](?:\d+(?:[.,]\d+)+|[\p{Script=Latin}\d]+))*%?|[^\s]/gu;
const isWordy = (s: string) => CJK.test(s) || /[\p{Script=Latin}\d]/u.test(s);

/**
 * 拆開黏在一起的字。ElevenLabs 有時把標點和英文併成一個字（「。But」「jem，terbangun」「Jawa。Jawa」），
 * Gemini 有時把幾個中文字併成一個；不拆開的話，斷句切不到標點、對照也對不準。
 * 標點跟著前一個字；開頭的標點還給上一個字。時間照字的長度分（英文三個字母算一個中文字）。
 */
export function tidyWords(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    const raw = w.text.trim();
    if (!raw) continue;
    const pieces: { text: string; weight: number }[] = [];
    let lead = "";
    for (const p of raw.match(PIECE) ?? [raw]) {
      if (isWordy(p)) pieces.push({ text: p, weight: CJK.test(p) ? 1 : Math.max(1, p.length / 3) });
      else if (pieces.length) pieces[pieces.length - 1].text += p;
      else lead += p;
    }
    const prev = out[out.length - 1];
    if (!pieces.length) {
      // 整個字都是標點：還給上一個字（它的時間是停頓，不算進任何一個字）；換人講話時就拿掉，免得下一句用標點開頭
      if (prev) {
        if (!prev.speaker || !w.speaker || prev.speaker === w.speaker) prev.text += raw;
      } else if (/[「『“"‘（(《〈【[]$/u.test(raw)) out.push({ ...w, text: raw });
      continue;
    }
    // 開頭的括號、引號留給後面的字，其他標點還給上一個字
    const open = lead.match(/[「『“"‘（(《〈【[]+$/u)?.[0] ?? "";
    const close = lead.slice(0, lead.length - open.length);
    if (close && prev) prev.text += close;
    pieces[0].text = (prev ? "" : close) + open + pieces[0].text;
    if (pieces.length === 1) {
      out.push({ ...w, text: pieces[0].text });
      continue;
    }
    const total = pieces.reduce((s, p) => s + p.weight, 0);
    const dur = Math.max(0, w.end - w.start);
    let at = w.start;
    const { lineStart, ...rest } = w;
    for (const p of pieces) {
      const end = at + (dur * p.weight) / total;
      out.push({ ...rest, text: p.text, start: at, end, ...(lineStart && p === pieces[0] ? { lineStart } : {}) });
      at = end;
    }
  }
  return out;
}

/** 一段連續的話（停頓不到一秒）接起來一起轉繁體，再照字數放回每個字；字數對不上時退回一個字一個字轉 */
export function convertWords<T extends { text: string; start: number; end: number }>(words: T[], conv: (s: string) => string): T[] {
  const out: T[] = [];
  for (let i = 0; i < words.length; ) {
    let j = i + 1;
    while (j < words.length && words[j].start - words[j - 1].end < 1 && j - i < 400) j++;
    const run = words.slice(i, j);
    const joined = run.map((w) => w.text).join("");
    const t = [...conv(joined)];
    if (t.length === [...joined].length) {
      let k = 0;
      for (const w of run) {
        const n = [...w.text].length;
        out.push({ ...w, text: t.slice(k, k + n).join("") });
        k += n;
      }
    } else out.push(...run.map((w) => ({ ...w, text: conv(w.text) })));
    i = j;
  }
  return out;
}

// ---------- 重複的字 ----------

/**
 * 講話打結時常連講的單字；其他疊字（媽媽、剛剛、好好）是正常的詞，不動。
 * 「會、在、要、來、就」不放：常常是前一個詞的結尾接下一個詞（約會會、現在在、最主要要）。
 */
const STUTTER = new Set([..."對是我你他她它有那這沒不"]);
/** 笑聲、狀聲詞連在一起是正常寫法 */
const SOUND = new Set([..."哈嘻嘿呵咚噹砰啪喵汪嗶"]);
const DIGITS = /^[零〇一二兩三四五六七八九\d]+$/;

type Unit = { raw: string; key: string; gap: boolean };

/**
 * 找出重複的字：回傳每個要留的單位，和它從第幾個單位開始算（前面被拿掉的重複也算進來）。
 * 重複時留最後一次（後面接著講下去的那次）。規則見 collapseRepeats。
 */
function keepOnce(input: Unit[]): { at: number; from: number }[] {
  const units = input.map((u, i) => ({ ...u, at: i, from: i }));
  const same = (i: number, j: number, n: number) => {
    for (let k = 0; k < n; k++) if (units[i + k].key !== units[j + k].key) return false;
    return true;
  };
  const punctInside = (i: number, n: number) => units.slice(i, i + n).some((u) => /[？?]/.test(u.raw));
  for (let n = Math.min(10, Math.floor(units.length / 2)); n >= 1; n--) {
    for (let i = 0; i + 2 * n <= units.length; ) {
      if (!same(i, i + n, n) || punctInside(i, n)) {
        i++;
        continue;
      }
      const keys = units.slice(i, i + n).map((u) => u.key);
      let times = 2;
      while (i + (times + 1) * n <= units.length && same(i, i + times * n, n)) times++;
      let ok: boolean;
      if (n === 1) {
        const k = keys[0];
        if (SOUND.has(k) || DIGITS.test(k)) ok = false;
        else if (CJK.test(k)) ok = times >= 3 || STUTTER.has(k) || units[i + 1].gap;
        else ok = times >= 3 || /^[A-Z]/.test(units[i].raw) || ["i", "but", "so", "ok", "the", "and", "oh"].includes(k);
      } else {
        const joined = keys.join("");
        ok = !DIGITS.test(joined) && !(n === 2 && keys[0] === "一") && !keys.every((k) => SOUND.has(k));
      }
      if (!ok) {
        i += n === 1 ? times : 1;
        continue;
      }
      const first = units[i];
      units.splice(i, n * (times - 1));
      units[i] = { ...units[i], gap: first.gap, from: first.from };
      i++;
    }
  }
  return units.map(({ at, from }) => ({ at, from }));
}

/**
 * 同一個詞或短語連講兩三次，只留一次（CCY 長影片字幕標準）：「對對對」→「對」、「你等住 你等住」→「你等住」、
 * 「我 我不奢望」→「我不奢望」。疊字詞（媽媽、剛剛）、「一個一個」、數字（二零二零）、笑聲不動。
 */
export function collapseRepeats(text: string): string {
  const units: Unit[] = [];
  let gap = false;
  for (const m of text.matchAll(/(\s+)|([\u3400-\u9fff\uf900-\ufaff]|[\p{Script=Latin}\d][\p{Script=Latin}\d'’.\-%]*|[^\s])/gu)) {
    if (m[1]) {
      gap = true;
      continue;
    }
    if (!isWordy(m[2]) && units.length) {
      // 標點算在前一個字後面，比較時不看
      units[units.length - 1].raw += (gap ? " " : "") + m[2];
      gap = false;
      continue;
    }
    units.push({ raw: m[2], key: m[2].toLowerCase(), gap });
    gap = false;
  }
  return keepOnce(units)
    .map(({ at, from }, i) => (i && units[from].gap ? " " : "") + units[at].raw)
    .join("");
}

/**
 * 逐字結果的版本，斷句之前用：重複的地方常常剛好被切在兩句之間（「…如果｜如果現在…」），斷完句再收就收不到。
 * 只收同一個人講、停頓不到 0.8 秒的；留下的那次從第一次開始的時間算起，字幕照樣蓋住整段話。
 */
export function collapseWords<T extends { text: string; start: number; end: number; speaker?: string; lineStart?: true }>(words: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < words.length; ) {
    let j = i + 1;
    while (j < words.length && words[j].speaker === words[j - 1].speaker && words[j].start - words[j - 1].end < 0.8 && j - i < 400) j++;
    const run = words.slice(i, j);
    const units = run.map((w, k) => ({ raw: w.text, key: w.text.replace(/[\p{P}\s]/gu, "").toLowerCase(), gap: k > 0 && w.start - run[k - 1].end >= 0.3 }));
    for (const { at, from } of keepOnce(units)) out.push(at === from ? run[at] : { ...run[at], start: run[from].start, lineStart: run[from].lineStart });
    i = j;
  }
  return out;
}
