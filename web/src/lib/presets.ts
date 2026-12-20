// 字幕斷句風格（preset）和依停頓、語意切句的規則斷句。
// CCY 長影片照 Leon 的「長影片字幕標準」（2026-12-20，整理自《種族奇事》國慶特輯 1,233 句）。
import type { Cue, Word } from "./transcribe";
import { isMostlyCjk } from "./transcribe";

export type VideoKind = "long" | "short";
export type PresetId = "ccy-long" | "long" | "short";
export type PunctMode = "ccy" | "basic" | "keep";

export type Preset = {
  id: PresetId;
  kind: VideoKind;
  label: string;
  desc: string;
  /** 中文每句最多字數（英文等拼音文字會自動乘上倍數） */
  maxChars: number;
  /** 每句理想字數，切句時往這個長度靠 */
  idealChars: number;
  maxDuration: number;
  minDuration: number;
  /** 停頓超過這麼久一定斷句（秒） */
  hardGap: number;
  /** 下一句在這麼短的時間內開始，就把上一句延長到下一句開始（秒），0 = 不延長 */
  fillGap: number;
  punct: PunctMode;
  /** 給 AI 斷句的風格說明 */
  aiRules: string[];
  aiExample: { input: string; output: string[] };
  aiStyle: "youtube" | "tiktok";
  rules: string[];
  /** 雙語字幕的馬來文規則（CCY 長影片） */
  malay?: MalayRules;
  /** 用字表：一行一組「錯的寫法=對的寫法」，例如 什麽=什麼 */
  variants?: string;
  /** 只有這些語助詞的短句會在交片前檢查裡列出來（沒有反應作用就刪掉） */
  fillers?: string[];
};

export type MalayRules = {
  /** 最多幾個字元（含空格） */
  maxChars: number;
  /** 每秒字元數：目標和上限 */
  cpsTarget: number;
  cpsMax: number;
  /** 給翻譯模型的馬來文規則，一行一條 */
  rules: string[];
};

export const CCY_MALAY_RULES: string[] = [
  "寫意思，不逐字翻譯；用馬來西亞人平常講話的自然說法。",
  "每句開頭大寫，句尾不加句號，也不留空格。",
  "中文是問句，馬來文也用半形問號 ?，兩行要一致。",
  "引用別人的話用 “ ”，例如 “Tak apa”。",
  "對一個人說用 awak，對一群人說用 kamu semua。",
  "統一用 saja，不用 sahaja 或 saje。",
  "金額寫 RM8（RM 和數字之間不加空格），範圍寫 RM5 hingga RM8；時間「四點」寫 pukul empat。",
  "太長時依序縮短：先刪不影響意思的字（Saya rasa、Lepas itu、juga），再換成較短的說法。",
];

export const PRESETS: Preset[] = [
  {
    id: "ccy-long",
    kind: "long",
    label: "CCY 長影片",
    desc: "中文在上、馬來文在下；中文最多 14 字、停頓用空格、問句用全形？",
    maxChars: 14,
    idealChars: 7,
    maxDuration: 3.5,
    minDuration: 0.8,
    hardGap: 0.6,
    fillGap: 0.6,
    punct: "ccy",
    aiStyle: "youtube",
    aiRules: [
      "每句一行，中文 5 到 10 字為主，最多 14 個字；一個英文單字或一組數字算一個字。",
      "跟著說話的停頓切，一句只講一個意思；不要把一個詞、人名或金額拆開。",
      "換人說話就換一句，不把兩個人的話放在同一句。",
      "照說話的方式寫，保留口語和語助詞，例如「啦、耶、叻、咩、咯」。",
      "停頓用一個半形空格，例如「對 而且很熱」；問句一律用全形？，陳述句不加標點。",
      "中文和英文、數字之間加一個空格，例如「搭 LRT 可以嗎？」；金額寫 RM8，RM 和數字之間不加空格，範圍寫「RM5 到 RM8」。",
      "用繁體字，寫「什麼」「那麼」「禮券」，不寫「什麽」「那麽」「禮劵」。",
      "只有「嗯、哦、對」的句子，沒有笑點或反應作用就刪掉（delete）；有反應作用的（例如「蛤？」）保留。",
      "同一個詞或短語連講兩三次（例如「好吃 好吃」「快點快點快點」「對對對」），只寫一次。",
      "中文的行裡夾的英文或馬來文一般詞語，寫成中文意思（例如 weekend 寫「週末」、parking 寫「停車場」）；人名、品牌、節目名、LRT、OK 和 RM 金額照原文。",
    ],
    aiExample: {
      input: "對而且好熱我們馬來人就不介意曬黑又怎樣你最喜歡哪一站我們一起搭LRT過去好不好",
      output: ["對 而且好熱", "我們馬來人就不介意", "曬黑又怎樣", "你最喜歡哪一站？", "我們一起搭 LRT 過去", "好不好？"],
    },
    rules: ["中文 5–10 字為主，最多 14 字", "每句最短 0.8 秒", "停頓用空格，問句用全形？", "中英數之間空一格，RM8 不空格", "馬來文最多 42 字元、每秒 17（上限 20）"],
    malay: { maxChars: 42, cpsTarget: 17, cpsMax: 20, rules: CCY_MALAY_RULES },
    variants: ["什麽=什麼", "那麽=那麼", "禮劵=禮券", "无聊=無聊", "甚麼=什麼"].join("\n"),
    fillers: ["嗯", "哦", "對", "喔", "噢"],
  },
  {
    id: "long",
    kind: "long",
    label: "一般長影片",
    desc: "YouTube、課程：句子完整、保留標點",
    maxChars: 16,
    idealChars: 11,
    maxDuration: 6,
    minDuration: 0.6,
    hardGap: 0.8,
    fillGap: 0.3,
    punct: "keep",
    aiStyle: "youtube",
    aiRules: ["每行字幕不超過 16 個中文字。", "請依照語氣和語意進行換行。"],
    aiExample: {
      input: "今天我想跟大家聊一下關於人工智慧的發展其實最近這幾年AI的進步真的非常快從語音辨識到圖像生成每一個領域都有突破性的變化",
      output: ["今天我想跟大家聊一下", "關於人工智慧的發展", "其實最近這幾年", "AI的進步真的非常快", "從語音辨識到圖像生成", "每一個領域都有突破性的變化"],
    },
    rules: ["每句最多 16 個字", "每句最長 6 秒", "保留標點"],
  },
  {
    id: "short",
    kind: "short",
    label: "短影片",
    desc: "Reels、Shorts、TikTok。每句很短、節奏快，適合放大字。",
    maxChars: 8,
    idealChars: 5,
    maxDuration: 2,
    minDuration: 0.25,
    hardGap: 0.4,
    fillGap: 0.6,
    punct: "ccy",
    aiStyle: "tiktok",
    aiRules: ["每行字幕要短，通常 3-8 個字，不超過 8 個字。", "節奏要快，一個詞組一行。"],
    aiExample: {
      input: "今天我想跟大家聊一下關於人工智慧的發展其實最近這幾年AI的進步真的非常快",
      output: ["今天我想跟大家", "聊一下", "關於人工智慧", "的發展", "其實最近這幾年", "AI的進步", "真的非常快"],
    },
    rules: ["每句最多 8 個字", "每句最長 2 秒", "不加標點"],
  },
];

/** 內建的預設值（沒有使用者的修改） */
export function basePreset(id: PresetId): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0];
}

/** 使用者可以在網頁上改的斷句規則 */
export type PresetEdits = Partial<Pick<Preset, "maxChars" | "maxDuration" | "minDuration" | "hardGap" | "fillGap" | "punct" | "aiRules" | "variants" | "fillers">> & {
  malay?: Partial<MalayRules>;
};

const editKey = (id: PresetId) => `atsub.presetEdits.${id}`;

export function loadPresetEdits(id: PresetId): PresetEdits {
  try {
    const v = JSON.parse(localStorage.getItem(editKey(id)) ?? "null") as PresetEdits | null;
    if (v && typeof v === "object") return v;
  } catch {
    // 用預設值
  }
  return {};
}

export function savePresetEdits(id: PresetId, e: PresetEdits | null) {
  try {
    if (e && Object.keys(e).length) localStorage.setItem(editKey(id), JSON.stringify(e));
    else localStorage.removeItem(editKey(id));
  } catch {
    // 存不了就算了
  }
}

/** 斷句風格：內建的預設值加上使用者的修改 */
export function getPreset(id: PresetId): Preset {
  const base = basePreset(id);
  const e = loadPresetEdits(id);
  if (!Object.keys(e).length) return base;
  const maxChars = e.maxChars ?? base.maxChars;
  const malay = base.malay && { ...base.malay, ...e.malay };
  if (malay) malay.rules = e.malay?.rules?.some((r) => r.trim()) ? e.malay.rules.map((r) => r.trim()).filter(Boolean) : base.malay!.rules;
  const p: Preset = {
    ...base,
    ...e,
    malay,
    aiRules: e.aiRules?.some((r) => r.trim()) ? e.aiRules.map((r) => r.trim()).filter(Boolean) : base.aiRules,
    idealChars: e.maxChars ? Math.max(3, Math.round(maxChars * (base.idealChars / base.maxChars))) : base.idealChars,
  };
  p.rules = [
    `每句最多 ${p.maxChars} 字`,
    `每句 ${p.minDuration}–${p.maxDuration} 秒`,
    p.punct === "keep" ? "保留標點" : "停頓用空格，問句用全形？",
    p.fillGap > 0 ? `停頓不到 ${p.fillGap} 秒就一句接一句` : "句子之間保留停頓",
    ...(p.malay ? [`馬來文最多 ${p.malay.maxChars} 字元、每秒 ${p.malay.cpsTarget}（上限 ${p.malay.cpsMax}）`] : []),
  ];
  return p;
}

export const presetsFor = (kind: VideoKind) => PRESETS.filter((p) => p.kind === kind);

/** 使用者可以在預覽時調的斷句參數 */
export type SegmentOptions = {
  maxChars: number;
  idealChars: number;
  maxDuration: number;
  minDuration: number;
  hardGap: number;
  fillGap: number;
  punct: PunctMode;
};

export function optionsFromPreset(p: Preset, sampleText = ""): SegmentOptions {
  const scale = sampleText && !isMostlyCjk(sampleText) ? 2.6 : 1;
  return {
    maxChars: Math.round(p.maxChars * scale),
    idealChars: Math.round(p.idealChars * scale),
    maxDuration: p.maxDuration,
    minDuration: p.minDuration,
    hardGap: p.hardGap,
    fillGap: p.fillGap,
    punct: p.punct,
  };
}

// ---------- 文字 ----------

const CJK_CLASS = "[\\u3400-\\u9fff\\uf900-\\ufaff]";

const LATIN_END = /[A-Za-z0-9'’]$/;
const LATIN_START = /^[A-Za-z0-9]/;

export function joinWords(a: string, b: string): string {
  if (!a) return b;
  if (LATIN_END.test(a) && LATIN_START.test(b)) return `${a} ${b}`;
  if (/[,.!?;:]$/.test(a) && LATIN_START.test(b)) return `${a} ${b}`;
  return a + b;
}

/** 字幕長度：中文一字算 1，英文等拼音文字約 2.6 個字母算 1，在中文字幕裡比較接近看起來的寬度 */
export function displayLength(s: string): number {
  const t = s.trim();
  // 中文字幕：一個英文單字或一組數字算一個字（長影片字幕標準）
  if (new RegExp(CJK_CLASS, "u").test(t)) {
    let n = 0;
    let inWord = false;
    for (const ch of t) {
      if (/[A-Za-z0-9'’.\-]/.test(ch)) {
        if (!inWord) n++;
        inWord = true;
        continue;
      }
      inWord = false;
      if (/[\s\p{P}\p{S}]/u.test(ch)) continue;
      n++;
    }
    return n;
  }
  // 純拼音文字的字幕：約 2.6 個字母算一個中文字的寬度
  let latin = 0;
  for (const ch of t) if (!/[\s\p{P}]/u.test(ch)) latin++;
  return Math.ceil(latin / 2.6);
}

/** 用字表：「錯=對」一行一組 */
export function variantPairs(text = ""): [string, string][] {
  return text
    .split("\n")
    .map((l) => l.split("="))
    .filter((p) => p.length === 2 && p[0].trim() && p[1].trim())
    .map((p) => [p[0].trim(), p[1].trim()] as [string, string]);
}

export function applyVariants(text: string, pairs: [string, string][]): string {
  let t = text;
  for (const [from, to] of pairs) t = t.split(from).join(to);
  return t;
}

/** 依 preset 清理標點 */
export function cleanText(text: string, mode: PunctMode): string {
  let t = text.replace(/\s+/g, " ").trim();
  if (mode === "keep") return t;
  // 英文引號換成中文引號
  t = t.replace(/"([^"]*)"/g, "“$1”").replace(/「([^」]*)」/g, "“$1”");
  if (mode === "basic") {
    t = t.replace(/^[—–-]+\s*/, "").replace(/[，。,.、；;]+$/, "");
    return t.trim();
  }
  // ccy：逗號、頓號換成空格，句號、驚嘆號、刪節號拿掉，問號統一成全形「？」，英文詞和中文之間空一格
  t = t
    .replace(/[，、；：,;:]+/g, " ")
    .replace(/[。！!…～~]+/g, " ")
    .replace(/(\D)\.(?=\s|$|[^\d])/g, "$1 ")
    .replace(/\s*[？?]+/g, "？")
    .replace(/？(?=\s*\S)/g, "？ ")
    .replace(/^[—–\-]+\s*/, "")
    .replace(/[（）()【】《》]/g, "")
    .replace(new RegExp(`(${CJK_CLASS})([A-Za-z])`, "gu"), "$1 $2")
    .replace(new RegExp(`([A-Za-z][A-Za-z0-9.]*)(${CJK_CLASS})`, "gu"), "$1 $2")
    // 金額：RM 和數字之間不加空格
    .replace(/\bRM\s+(?=\d)/g, "RM")
    // 數字和中文之間空一格
    .replace(new RegExp(`(${CJK_CLASS})(\\d)`, "gu"), "$1 $2")
    .replace(new RegExp(`(\\d)(${CJK_CLASS})`, "gu"), "$1 $2");
  return t.replace(/\s+/g, " ").trim();
}

// ---------- 規則斷句 ----------

const SENTENCE_END = /[。！？!?…]$/;
const COMMA_END = /[，、；：,;:]$/;
const PARTICLE_END = /[了嗎吧啊嘛呢啦喔哦呀耶唷]$/;
// 沒有停頓時的小提示：介系詞前面、「覺得」「知道」後面比較適合斷
const BEFORE_WORDS = /^(在|跟|和|從|把|被|給|讓|像|來到)/;
const AFTER_WORDS = ["覺得", "知道", "以為", "發現", "認為", "希望", "就是說"];
const STARTERS = ["然後", "所以", "因為", "可是", "但是", "就是", "其實", "如果", "而且", "那", "還是", "不過", "像是", "結果", "後來"];

type Tok = { text: string; start: number; end: number };

function tokText(toks: Tok[]): string {
  return toks.reduce((s, t) => joinWords(s, t.text), "");
}

/** 句子裡有明顯停頓（沒有標點）時補一個空格，和 CCY 用空格代替逗號的習慣一樣 */
function spokenText(toks: Tok[]): string {
  let out = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (i > 0 && t.start - toks[i - 1].end >= 0.3 && !/[\s\p{P}]$/u.test(out) && !/^[\p{P}]/u.test(t.text)) out += " ";
    out = out.endsWith(" ") ? out + t.text : joinWords(out, t.text);
  }
  return out;
}

/** 斷在 i（toks[i-1] 和 toks[i] 之間）的分數，越高越適合斷 */
function boundaryScore(toks: Tok[], i: number): number {
  const prev = toks[i - 1];
  const next = toks[i];
  const gap = Math.max(0, next.start - prev.end);
  let s = Math.min(gap, 1) * 12;
  if (SENTENCE_END.test(prev.text)) s += 6;
  else if (COMMA_END.test(prev.text)) s += 4;
  if (PARTICLE_END.test(prev.text.replace(/[\p{P}\s]+$/u, ""))) s += 1.5;
  const rest = toks[i].text + (toks[i + 1]?.text ?? "");
  if (STARTERS.some((w) => rest.startsWith(w))) s += 2;
  else if (BEFORE_WORDS.test(rest)) s += 0.6;
  const before = (toks[i - 2]?.text ?? "") + prev.text;
  if (AFTER_WORDS.some((w) => before.endsWith(w))) s += 0.6;
  // 英文詞和中文的交界是自然的斷點（「Amy｜你最喜歡哪一家」）
  if ((LATIN_END.test(prev.text) && !LATIN_START.test(next.text)) || (!LATIN_END.test(prev.text) && LATIN_START.test(next.text))) s += 1;
  // 不要把英文單字或數字切開
  if (LATIN_END.test(prev.text) && LATIN_START.test(next.text) && gap < 0.15) s -= 3;
  if (/\d$/.test(prev.text) && /^\d/.test(next.text)) s -= 5;
  return s;
}

/** 兩個拉丁字母單字之間停頓不到這麼久，算同一個英文或馬來文片語，不在中間斷 */
const LATIN_PHRASE_GAP = 1;

/**
 * 每個斷點不該斷的程度（扣分）：兩個英文或馬來文單字之間（例如 "where should we" ／ "go for dinner"）、
 * 或專有名詞（人名、站名、節目名）的中間。0 是可以斷。
 */
export function lockedBoundaries(toks: { text: string; start: number; end: number }[], protect: string[] = []): number[] {
  const lock = toks.map(() => 0);
  lock.push(0);
  for (let i = 1; i < toks.length; i++) {
    const gap = toks[i].start - toks[i - 1].end;
    if (LATIN_END.test(toks[i - 1].text) && LATIN_START.test(toks[i].text) && gap < LATIN_PHRASE_GAP) lock[i] = 8;
  }
  const norm = (t: string) => t.replace(/\s+/g, "").toLowerCase();
  const offs: number[] = [];
  let joined = "";
  for (const t of toks) {
    offs.push(joined.length);
    joined += norm(t.text);
  }
  for (const term of new Set(protect.map(norm).filter((t) => t.length >= 2))) {
    for (let at = joined.indexOf(term); at !== -1; at = joined.indexOf(term, at + 1)) {
      for (let i = 1; i < toks.length; i++) if (offs[i] > at && offs[i] < at + term.length) lock[i] = Math.max(lock[i], 10);
    }
  }
  return lock;
}

/** 找一個兩邊都至少 3 個字、而且有停頓或標點的斷點；沒有就回傳 -1 */
function softBreak(toks: Tok[], a: number, pre: number[], lock: number[]): number {
  const n = toks.length;
  let best = -1;
  let bestScore = 2.5;
  for (let i = a + 1; i < n; i++) {
    if (pre[i] - pre[a] < 3 || pre[n] - pre[i] < 3 || lock[i] > 0) continue;
    const score = boundaryScore(toks, i) - (STARTERS.some((w) => (toks[i].text + (toks[i + 1]?.text ?? "")).startsWith(w)) ? 2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * 在一個段落裡從左到右切句：每次在「不超過上限」的範圍內，找分數最高的斷點。
 * 分數看停頓、標點、虛詞、連接詞，也看長度是否接近理想字數、剩下的會不會太短。
 */
function splitSpan(toks: Tok[], o: SegmentOptions, out: Tok[][], lock: number[] = lockedBoundaries(toks)) {
  const n = toks.length;
  const pre = [0];
  for (const t of toks) pre.push(pre[pre.length - 1] + displayLength(t.text));
  let a = 0;
  while (a < n) {
    const total = pre[n] - pre[a];
    const dur = toks[n - 1].end - toks[a].start;
    if (total <= o.maxChars && dur <= o.maxDuration) {
      // 放得下，但偏長、中間又有明顯的停頓或逗號，就照停頓再切一次（CCY 字幕大多 4–11 字）
      const soft = total >= o.idealChars * 1.7 ? softBreak(toks, a, pre, lock) : -1;
      if (soft === -1) {
        out.push(toks.slice(a));
        return;
      }
      out.push(toks.slice(a, soft));
      a = soft;
      continue;
    }
    let best = -1;
    let bestScore = -Infinity;
    for (let i = a + 1; i < n; i++) {
      const left = pre[i] - pre[a];
      const leftDur = toks[i - 1].end - toks[a].start;
      if ((left > o.maxChars || leftDur > o.maxDuration) && best !== -1) break;
      const right = pre[n] - pre[i];
      let score = boundaryScore(toks, i) - lock[i];
      if (left < 2) score -= 6;
      if (right < 2) score -= 6;
      else if (right < o.idealChars * 0.5) score -= 3;
      score -= Math.abs(left - o.idealChars) * 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best === -1) best = a + 1;
    out.push(toks.slice(a, best));
    a = best;
  }
}

/**
 * 把逐字時間切成字幕句：先在長停頓和句號切成段落，再在段落裡找最好的斷點。
 * protect：不要從中間切開的詞（專有名詞表、這集人名）。
 */
export function segmentWords(words: Word[], o: SegmentOptions, protect: string[] = []): Cue[] {
  const toks: Tok[] = words.map((w) => ({ text: w.text.trim(), start: w.start, end: Math.max(w.end, w.start) })).filter((w) => w.text);
  const lock = lockedBoundaries(toks, protect);
  const phrases: { toks: Tok[]; lock: number[] }[] = [];
  let cur: Tok[] = [];
  let curLock: number[] = [0];
  toks.forEach((t, k) => {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const gap = t.start - prev.end;
      // 英文片語、專有名詞中間的小停頓不算段落；停很久（一秒以上）還是要斷
      const hard = gap >= o.hardGap && (lock[k] === 0 || gap >= LATIN_PHRASE_GAP);
      if (hard || SENTENCE_END.test(prev.text)) {
        phrases.push({ toks: cur, lock: [...curLock, 0] });
        cur = [];
        curLock = [0];
      }
    }
    if (cur.length) curLock.push(lock[k]);
    cur.push(t);
  });
  if (cur.length) phrases.push({ toks: cur, lock: [...curLock, 0] });

  const spans: Tok[][] = [];
  for (const p of phrases) splitSpan(p.toks, o, spans, p.lock);
  const cues: Cue[] = spans
    .map((s) => ({ start: s[0].start, end: s[s.length - 1].end, text: cleanText(o.punct === "ccy" ? spokenText(s) : tokText(s), o.punct) }))
    .filter((c) => c.text);
  return finishTimes(cues, o);
}

/** 整句時間（沒有逐字時間的服務）：只清理文字和時間 */
export function segmentSegments(segs: { text: string; start: number; end: number }[], o: SegmentOptions): Cue[] {
  return finishTimes(
    segs.map((s) => ({ start: s.start, end: s.end, text: cleanText(s.text, o.punct) })).filter((c) => c.text),
    o,
  );
}

/** 最短時間、補空檔、不重疊 */
export function finishTimes(cues: Cue[], o: Pick<SegmentOptions, "minDuration" | "fillGap"> & { maxDuration?: number }): Cue[] {
  const out = [...cues].sort((a, b) => a.start - b.start).map((c) => ({ ...c }));
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const next = out[i + 1];
    let end = Math.max(c.end, c.start + o.minDuration);
    if (next) {
      if (o.fillGap > 0 && next.start - end <= o.fillGap) end = Math.max(end, Math.min(next.start, c.start + (o.maxDuration ?? Infinity)));
      end = Math.min(end, next.start);
    }
    if (end <= c.start) end = c.start + 0.05;
    c.end = Math.round(end * 1000) / 1000;
    c.start = Math.round(c.start * 1000) / 1000;
  }
  return out;
}

// ---------- 給 AI 斷句的提示詞 ----------

export function presetAiPrompt(p: Preset, maxChars: number, extra: string): string {
  const rules = [...p.aiRules.map((r) => r.replace(/最多 \d+ 個字|不超過 \d+ 個(中文)?字/, (m) => m.replace(/\d+/, String(maxChars))))];
  let s =
    "你是一個專業的字幕編輯員。你的任務是將輸入的逐字稿重新斷句，使其符合字幕閱讀習慣。\n" +
    "規則：\n" +
    rules.map((r, i) => `${i + 1}. ${r}`).join("\n") +
    "\n" +
    `${rules.length + 1}. 重要：請嚴格保持輸入文本的原始字元（包括繁簡體），不要進行繁簡轉換，僅進行斷句。絕對不要改寫文字內容，不要刪減字，不要增加字（除了標點符號）。\n` +
    `${rules.length + 2}. 如果遇到語氣詞（如：啦、喔、耶），請保留。\n` +
    "5. 請以 JSON 格式輸出，將每行字幕放入 lines 陣列中。\n".replace(/^5/, String(rules.length + 3)) +
    "\n--- 範例 ---\n" +
    `輸入：${p.aiExample.input}\n` +
    `輸出：${JSON.stringify({ lines: p.aiExample.output }).replace(/,/g, ", ").replace(/:/g, ": ")}\n` +
    "--- 範例結束 ---";
  if (extra.trim()) s += `\n額外指令: ${extra.trim()}`;
  return s;
}

// ---------- 把轉錄結果變成字幕句 ----------

/** 只有整句時間時，把每句的字平均分到時間上，讓同一套斷句規則也能用 */
export function wordsFromSegments(segs: { text: string; start: number; end: number }[]): Word[] {
  const out: Word[] = [];
  for (const s of segs) {
    const toks = s.text.match(/[A-Za-z0-9'’.\-]+|\S/gu) ?? [];
    if (!toks.length) continue;
    const per = Math.max(0, s.end - s.start) / toks.length;
    toks.forEach((t, i) => out.push({ text: t, start: s.start + i * per, end: s.start + (i + 1) * per }));
  }
  return out;
}

export function buildPresetCues(result: { words: Word[]; segments: { text: string; start: number; end: number }[] }, o: SegmentOptions, protect: string[] = []): Cue[] {
  const words = result.words.length ? result.words : wordsFromSegments(result.segments);
  return segmentWords(words, o, protect);
}

export function parseSrtTime(t: string): number {
  const m = t.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0").slice(0, 3) / 1000;
}

/** 把 AI 斷好的句子（SrtItem）套上 preset 的標點和時間規則 */
export function finishAlignedCues(items: { start: string; end: string; text: string }[], o: SegmentOptions): Cue[] {
  return finishTimes(
    items.map((i) => ({ start: parseSrtTime(i.start), end: parseSrtTime(i.end), text: cleanText(i.text, o.punct) })).filter((c) => c.text),
    o,
  );
}

/** 把轉錄結果轉成 ExactSub 對齊用的格式 */
export function toAlignRaw(result: { words: Word[]; segments: { text: string; start: number; end: number }[]; text: string }): Record<string, unknown> {
  const words = result.words.length ? result.words : wordsFromSegments(result.segments);
  const last = words[words.length - 1];
  return { text: result.text || words.map((w) => w.text).join(""), words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), audio_duration: last ? last.end : null };
}

/** 合併兩句 */
export function mergeCues(a: Cue, b: Cue): Cue {
  const m: Cue = { start: a.start, end: Math.max(a.end, b.end), text: joinWords(a.text, b.text) };
  // 華馬混講：語言一樣就沿用；不一樣就跟比較長的那句，並標成要確認
  if (a.lang || b.lang) {
    if (a.lang === b.lang) Object.assign(m, { lang: a.lang, langUnsure: !!(a.langUnsure || b.langUnsure) });
    else Object.assign(m, { lang: a.text.length >= b.text.length ? (a.lang ?? b.lang) : (b.lang ?? a.lang), langUnsure: true });
  }
  return m;
}

/** 在第 at 個字的位置把一句拆成兩句，時間依字數比例分 */
export function splitCue(c: Cue, at: number): [Cue, Cue] | null {
  const ch = [...c.text];
  if (at <= 0 || at >= ch.length) return null;
  const left = ch.slice(0, at).join("").trim();
  const right = ch.slice(at).join("").trim();
  if (!left || !right) return null;
  const t = c.start + (c.end - c.start) * (displayLength(left) / Math.max(1, displayLength(left) + displayLength(right)));
  const mid = Math.round(t * 1000) / 1000;
  const lang = c.lang ? { lang: c.lang, langUnsure: c.langUnsure } : {};
  return [
    { start: c.start, end: mid, text: left, ...lang },
    { start: mid, end: c.end, text: right, ...lang },
  ];
}
