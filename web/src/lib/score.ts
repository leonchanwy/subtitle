// 字幕品質評分：把 Audit 網頁版跑出來的字幕和人工定稿比對，算出幾個指標和一個綜合分數。
// 這個檔案不 import 其他檔案，讓 Node 可以直接執行（web/scripts/score-srt.mjs 用它），測試也用同一份程式。
// 分數只用來比較改動前後，不代表絕對品質。

/** 綜合分數的權重，加起來是 100。某一項算不出來時（例如沒有給人名），會從分母拿掉，其他項目照比例放大。 */
export const SCORE_WEIGHTS = {
  /** 中文字差異率（去掉語助詞後），差異率 0 得滿分，達到 TEXT_ZERO_AT 得 0 分 */
  text: 40,
  /** 人名正確率：定稿裡出現的人名，產出同一時段寫對的比例 */
  names: 20,
  /** 中文行夾英文或馬來文的句數比例，比定稿多出越多分數越低 */
  latin: 10,
  /** 格式：太短、太長、只有語助詞、時間重疊的句子比例 */
  format: 15,
  /** 時間：對得上的句子開始時間差，加上定稿有字、產出整段沒字的比例 */
  timing: 10,
  /** 片頭預告和正片的字幕是否一致 */
  trailer: 5,
} as const;

/** 差異率達到這個值時，文字分數為 0 */
export const TEXT_ZERO_AT = 0.4;
/** 中文行含拉丁字母的比例比定稿多出這麼多時，這一項為 0 分 */
export const LATIN_ZERO_AT = 0.2;
/** 格式問題的加權比例達到這個值時，格式分數為 0 */
export const FORMAT_ZERO_AT = 0.5;
/** 格式問題的加權：每種問題一句算幾句 */
export const FORMAT_PENALTY = { under08: 1, under01: 3, over14: 1, fillerOnly: 1, overlap: 3 } as const;
/** 時間：開始時間差的中位數、第 90 百分位達到這些秒數時，各自扣滿一半的時間分數 */
export const TIMING_MEDIAN_ZERO_AT = 0.5;
export const TIMING_P90_ZERO_AT = 1.5;

/** 語助詞：計算「去掉語助詞」的差異率和「只有語助詞的句子」都用這一組 */
export const FILLERS = "啊哦嗯對欸咧啦耶";
/** 中文每句最多幾個字（一個英文單字或一組數字算一個字） */
export const MAX_ZH_CHARS = 14;
/** 片頭預告：前幾秒的句子拿去後面找相同內容 */
export const TRAILER_SECONDS = 60;

export type ScoreCue = {
  /** SRT 裡的句號 */
  index: number;
  start: number;
  end: number;
  /** 這句的中文行（雙語字幕只取有中文的那一行） */
  text: string;
  /** 原本有幾行字 */
  lines: number;
};

// ---------------- 讀 SRT ----------------

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2ffff}]/u;

function parseTime(t: string): number {
  const m = t.trim().match(/(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000;
}

/** 雙語字幕通常中文在上；上下顛倒時也取有中文的那一行 */
export function chineseLine(lines: string[]): string {
  const clean = lines.map((l) => l.trim()).filter((l) => l !== "");
  return clean.find((l) => CJK.test(l)) ?? clean[0] ?? "";
}

/** 讀 SRT，每句只留中文行；去掉 <font> 之類的標籤 */
export function parseCues(raw: string): ScoreCue[] {
  const content = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cues: ScoreCue[] = [];
  for (const block of content.split(/\n\s*\n/)) {
    const rows = block.split("\n").filter((r) => r.trim() !== "");
    const timeRow = rows.findIndex((r) => r.includes("-->"));
    if (timeRow < 0) continue;
    const [a, b] = rows[timeRow].split("-->");
    const start = parseTime(a);
    const end = parseTime(b);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const idx = timeRow > 0 ? Number(rows[timeRow - 1].trim()) : cues.length + 1;
    const lines = rows.slice(timeRow + 1).map((l) => l.replace(/<[^>]+>/g, "").replace(/\{\\an\d\}/g, ""));
    cues.push({ index: Number.isFinite(idx) ? idx : cues.length + 1, start, end, text: chineseLine(lines), lines: lines.filter((l) => l.trim()).length });
  }
  return cues;
}

// ---------------- 斷字與差異率 ----------------

/**
 * 把字幕切成比較用的單位：中文一字一個，一個英文單字或一組數字算一個，
 * 空白和標點不算，英文不分大小寫。
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let word = "";
  for (const ch of text.toLowerCase()) {
    if (/[0-9]/.test(ch) || /\p{Script=Latin}/u.test(ch) || (word && /['’]/.test(ch))) {
      word += ch;
      continue;
    }
    if (word) {
      out.push(word);
      word = "";
    }
    if (/[\s\p{P}\p{S}]/u.test(ch)) continue;
    out.push(ch);
  }
  if (word) out.push(word);
  return out;
}

export function removeFillers(tokens: string[]): string[] {
  return tokens.filter((t) => !(t.length === 1 && FILLERS.includes(t)));
}

/** 字數：一個英文單字或一組數字算一個字，空白和標點不算（長影片字幕標準） */
export function zhLength(text: string): number {
  return tokenize(text).length;
}

/** 編輯距離（替換、多字、漏字各算一次），只要數字時用這個，記憶體用量小 */
export function editDistance(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const ids = new Map<string, number>();
  const id = (t: string) => {
    let v = ids.get(t);
    if (v === undefined) ids.set(t, (v = ids.size));
    return v;
  };
  const A = Int32Array.from(a, id);
  const B = Int32Array.from(b, id);
  let prev = new Int32Array(B.length + 1);
  let cur = new Int32Array(B.length + 1);
  for (let j = 0; j <= B.length; j++) prev[j] = j;
  for (let i = 1; i <= A.length; i++) {
    cur[0] = i;
    const ai = A[i - 1];
    for (let j = 1; j <= B.length; j++) {
      const sub = prev[j - 1] + (ai === B[j - 1] ? 0 : 1);
      const del = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : del < ins ? del : ins;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[B.length];
}

export type EditOp = { kind: "sub"; ref: string; hyp: string } | { kind: "del"; ref: string } | { kind: "ins"; hyp: string };

/** 編輯距離加上逐字的差異（用在一段一段的比較，長度不大） */
export function alignTokens(ref: readonly string[], hyp: readonly string[]): { distance: number; ops: EditOp[] } {
  const n = ref.length;
  const m = hyp.length;
  const d: Int32Array[] = [];
  for (let i = 0; i <= n; i++) {
    const row = new Int32Array(m + 1);
    row[0] = i;
    d.push(row);
  }
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      d[i][j] = Math.min(d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1), d[i - 1][j] + 1, d[i][j - 1] + 1);
    }
  }
  const ops: EditOp[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      if (ref[i - 1] !== hyp[j - 1]) ops.push({ kind: "sub", ref: ref[i - 1], hyp: hyp[j - 1] });
      i--;
      j--;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      ops.push({ kind: "del", ref: ref[i - 1] });
      i--;
    } else {
      ops.push({ kind: "ins", hyp: hyp[j - 1] });
      j--;
    }
  }
  ops.reverse();
  return { distance: d[n][m], ops };
}

/** 字差異率 = 編輯距離 ÷ 定稿字數 */
export function cer(ref: readonly string[], hyp: readonly string[]): number {
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  return editDistance(ref, hyp) / ref.length;
}

// ---------------- 依時間對齊 ----------------

export type AlignedGroup = {
  /** 定稿句子的位置（陣列索引，不是句號） */
  ref: number[];
  hyp: number[];
  start: number;
  end: number;
  refText: string;
  hypText: string;
  refTokens: number;
  distance: number;
  ops: EditOp[];
};

/** 兩句重疊的時間要佔較短那句的這個比例以上，才算同一段 */
export const OVERLAP_RATIO = 0.3;

/**
 * 依時間把兩份字幕分成一段一段：時間重疊夠多的句子連在一起，
 * 所以定稿兩句對產出一句、或定稿一句對產出三句都會放在同一段。
 * 只有定稿的段落代表產出漏掉；只有產出的段落代表多出來。
 */
export function alignByTime(ref: ScoreCue[], hyp: ScoreCue[]): AlignedGroup[] {
  const parent = Array.from({ length: ref.length + hyp.length }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const hypOrder = hyp.map((_, j) => j).sort((a, b) => hyp[a].start - hyp[b].start);
  let lo = 0;
  const refOrder = ref.map((_, i) => i).sort((a, b) => ref[a].start - ref[b].start);
  for (const i of refOrder) {
    const r = ref[i];
    while (lo < hypOrder.length && hyp[hypOrder[lo]].end <= r.start - 30) lo++;
    for (let k = lo; k < hypOrder.length; k++) {
      const h = hyp[hypOrder[k]];
      if (h.start >= r.end) break;
      const overlap = Math.min(r.end, h.end) - Math.max(r.start, h.start);
      if (overlap <= 0) continue;
      const shorter = Math.max(0.05, Math.min(r.end - r.start, h.end - h.start));
      if (overlap >= OVERLAP_RATIO * shorter) union(i, ref.length + hypOrder[k]);
    }
  }
  const buckets = new Map<number, { ref: number[]; hyp: number[] }>();
  for (let x = 0; x < parent.length; x++) {
    const root = find(x);
    let b = buckets.get(root);
    if (!b) buckets.set(root, (b = { ref: [], hyp: [] }));
    if (x < ref.length) b.ref.push(x);
    else b.hyp.push(x - ref.length);
  }
  const groups: AlignedGroup[] = [];
  for (const b of buckets.values()) {
    b.ref.sort((x, y) => ref[x].start - ref[y].start);
    b.hyp.sort((x, y) => hyp[x].start - hyp[y].start);
    const all = [...b.ref.map((i) => ref[i]), ...b.hyp.map((j) => hyp[j])];
    const refText = b.ref.map((i) => ref[i].text).join(" ");
    const hypText = b.hyp.map((j) => hyp[j].text).join(" ");
    const rt = tokenize(refText);
    const { distance, ops } = alignTokens(rt, tokenize(hypText));
    groups.push({
      ref: b.ref,
      hyp: b.hyp,
      start: Math.min(...all.map((c) => c.start)),
      end: Math.max(...all.map((c) => c.end)),
      refText,
      hypText,
      refTokens: rt.length,
      distance,
      ops,
    });
  }
  return groups.sort((a, b) => a.start - b.start);
}

// ---------------- 人名 ----------------

export type NameEntry = {
  /** 這個名字可以接受的寫法（例如中文名和英文名），第一個是代表 */
  forms: string[];
};

const LATIN_NAME = /^[A-Za-z0-9 .'’&\-]+$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 文字裡有沒有這個名字；英文名要整個單字對上，不分大小寫 */
export function hasName(text: string, form: string): boolean {
  if (LATIN_NAME.test(form)) {
    return new RegExp(`(?<![A-Za-z0-9])${escapeRe(form)}(?![A-Za-z0-9])`, "i").test(text);
  }
  return text.includes(form);
}

/** 太短或只有數字的名字容易誤判，不拿來算 */
export function usableForm(form: string): boolean {
  const f = form.trim();
  if (!f || /^\d+$/.test(f)) return false;
  if (LATIN_NAME.test(f)) return f.replace(/[^A-Za-z]/g, "").length >= 3;
  return Array.from(f).length >= 2;
}

/** 從產出那段文字裡找最像這個名字的寫法，用來顯示「寫成什麼」 */
export function guessMiswrite(text: string, form: string): string {
  const t = text.trim();
  if (!t) return "（這段沒有字幕）";
  const target = form.toLowerCase();
  const cands = new Set<string>();
  const words = t.match(/[A-Za-z0-9'’\-]+/g) ?? [];
  words.forEach((w, i) => {
    cands.add(w);
    if (words[i + 1]) cands.add(`${w} ${words[i + 1]}`);
  });
  const latinTarget = LATIN_NAME.test(form);
  if (!latinTarget || cands.size === 0) {
    const chars = Array.from(t.replace(/[\s\p{P}\p{S}A-Za-z0-9]/gu, ""));
    const len = latinTarget ? 2 : Array.from(form).length;
    for (let L = Math.max(1, len - 1); L <= len + 1; L++) {
      for (let k = 0; k + L <= chars.length; k++) cands.add(chars.slice(k, k + L).join(""));
    }
  }
  const score = (c: string) => editDistance(Array.from(c.toLowerCase()), Array.from(target)) / Math.max(c.length, target.length);
  // 英文名先看大寫開頭的字（比較可能是人名），找不到夠像的再看其他寫法
  const pools: [string[], number][] = latinTarget
    ? [
        [[...cands].filter((c) => /^[A-Z]/.test(c)), 0.7],
        [[...cands], 0.6],
      ]
    : [[[...cands], 0.6]];
  for (const [pool, limit] of pools) {
    let best = "";
    let bestScore = Infinity;
    for (const c of pool) {
      const s = score(c);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    if (bestScore <= limit) return best;
  }
  // 差太多時就不猜，只顯示整段
  return `（整段：${t}）`;
}

export type NameMiss = { name: string; time: number; refText: string; hypText: string; wroteAs: string };
export type NameResult = { checked: number; correct: number; rate: number | null; perName: Record<string, { checked: number; correct: number }>; misses: NameMiss[] };

/** 定稿裡出現人名的句子，產出在同一時段（前後各放寬 pad 秒）有沒有寫對 */
export function checkNames(ref: ScoreCue[], hyp: ScoreCue[], names: NameEntry[], pad = 0.5): NameResult {
  const entries = names.map((n) => ({ forms: n.forms.map((f) => f.trim()).filter(usableForm) })).filter((n) => n.forms.length > 0);
  const result: NameResult = { checked: 0, correct: 0, rate: null, perName: {}, misses: [] };
  for (const r of ref) {
    for (const e of entries) {
      const form = e.forms.find((f) => hasName(r.text, f));
      if (!form) continue;
      const window = hyp.filter((h) => h.end > r.start - pad && h.start < r.end + pad);
      const hypText = window.map((h) => h.text).join(" ");
      const ok = hasName(hypText, form);
      const stat = (result.perName[form] ??= { checked: 0, correct: 0 });
      stat.checked++;
      result.checked++;
      if (ok) {
        stat.correct++;
        result.correct++;
      } else {
        result.misses.push({ name: form, time: r.start, refText: r.text, hypText, wroteAs: guessMiswrite(hypText, form) });
      }
    }
  }
  result.rate = result.checked ? result.correct / result.checked : null;
  return result;
}

/** 名單：每列用逗號分開。CSV 有「中文」「馬來文或英文」欄時取這兩欄，否則取第一欄 */
export function parseNameList(input: string): NameEntry[] {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.includes("\n")) {
    return text.split(/[,，]/).map((s) => s.trim()).filter(Boolean).map((s) => ({ forms: [s] }));
  }
  const rows = parseCsv(text);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  const zh = header.indexOf("中文");
  const other = header.findIndex((h) => h.startsWith("馬來文") || h === "英文");
  if (zh < 0 && other < 0) return rows.map((r) => ({ forms: [r[0] ?? ""] })).filter((e) => e.forms[0].trim());
  const seen = new Set<string>();
  const out: NameEntry[] = [];
  for (const r of rows.slice(1)) {
    const forms = [r[zh] ?? "", r[other] ?? ""].map((s) => s.trim()).filter(Boolean);
    const key = forms.join("|");
    if (forms.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push({ forms });
  }
  return out;
}

/** 簡單的 CSV 解析（支援雙引號包住的欄位和裡面的逗號、換行） */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// ---------------- 格式 ----------------

export type FormatResult = {
  cues: number;
  latin: number;
  under08: number;
  under01: number;
  over14: number;
  fillerOnly: number;
  overlap: number;
  empty: number;
  avgChars: number;
  examples: { over14: number[]; under01: number[]; fillerOnly: number[]; overlap: number[] };
};

export function isFillerOnly(text: string): boolean {
  const t = tokenize(text);
  return t.length > 0 && t.every((x) => x.length === 1 && FILLERS.includes(x));
}

export function checkFormat(cues: ScoreCue[]): FormatResult {
  const r: FormatResult = { cues: cues.length, latin: 0, under08: 0, under01: 0, over14: 0, fillerOnly: 0, overlap: 0, empty: 0, avgChars: 0, examples: { over14: [], under01: [], fillerOnly: [], overlap: [] } };
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  let chars = 0;
  sorted.forEach((c, k) => {
    const d = c.end - c.start;
    const n = zhLength(c.text);
    chars += n;
    if (/[A-Za-z]/.test(c.text)) r.latin++;
    if (d < 0.8) r.under08++;
    if (d < 0.1) {
      r.under01++;
      r.examples.under01.push(c.index);
    }
    if (n > MAX_ZH_CHARS) {
      r.over14++;
      r.examples.over14.push(c.index);
    }
    if (n === 0) r.empty++;
    if (isFillerOnly(c.text)) {
      r.fillerOnly++;
      r.examples.fillerOnly.push(c.index);
    }
    if (k > 0 && c.start < sorted[k - 1].end - 0.001) {
      r.overlap++;
      r.examples.overlap.push(c.index);
    }
  });
  r.avgChars = cues.length ? chars / cues.length : 0;
  return r;
}

// ---------------- 時間 ----------------

export function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export type TimingResult = { matched: number; medianShift: number | null; medianAbs: number | null; p90Abs: number | null };

/** 段落文字差異率不超過這個值，才拿來量時間偏移 */
export const TIMING_MAX_CER = 0.34;

export function checkTiming(groups: AlignedGroup[], ref: ScoreCue[], hyp: ScoreCue[]): TimingResult {
  const shifts: number[] = [];
  for (const g of groups) {
    if (!g.ref.length || !g.hyp.length || g.refTokens === 0) continue;
    if (g.distance / g.refTokens > TIMING_MAX_CER) continue;
    shifts.push(hyp[g.hyp[0]].start - ref[g.ref[0]].start);
  }
  const abs = shifts.map(Math.abs);
  return { matched: shifts.length, medianShift: quantile(shifts, 0.5), medianAbs: quantile(abs, 0.5), p90Abs: quantile(abs, 0.9) };
}

// ---------------- 片頭預告 ----------------

export type TrailerPair = { trailerIndex: number; trailerText: string; bodyIndex: number; bodyText: string; similarity: number; same: boolean };
export type TrailerResult = { pairs: number; same: number; rate: number | null; details: TrailerPair[] };

/**
 * 片頭預告：前 seconds 秒的句子，在後面（連續一到三句）找最像的內容。
 * 夠像（相似度 ≥ 0.6、至少 4 個字）才算預告重播的句子，再看兩處是否一字不差。
 */
export function checkTrailer(cues: ScoreCue[], seconds = TRAILER_SECONDS): TrailerResult {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const head = sorted.filter((c) => c.start < seconds);
  const body = sorted.filter((c) => c.start >= seconds);
  const bodyTokens = body.map((c) => tokenize(c.text));
  const details: TrailerPair[] = [];
  for (const h of head) {
    const ht = tokenize(h.text);
    if (ht.length < 4) continue;
    let best: TrailerPair | null = null;
    for (let k = 0; k < body.length; k++) {
      let joined: string[] = [];
      for (let w = 0; w < 3 && k + w < body.length; w++) {
        joined = joined.concat(bodyTokens[k + w]);
        if (Math.abs(joined.length - ht.length) > ht.length) {
          if (joined.length > ht.length) break;
          continue;
        }
        const sim = 1 - editDistance(ht, joined) / Math.max(ht.length, joined.length);
        if (!best || sim > best.similarity) {
          best = {
            trailerIndex: h.index,
            trailerText: h.text,
            bodyIndex: body[k].index,
            bodyText: body.slice(k, k + w + 1).map((c) => c.text).join(" / "),
            similarity: sim,
            same: sim === 1,
          };
        }
      }
    }
    if (best && best.similarity >= 0.6) details.push(best);
  }
  const same = details.filter((d) => d.same).length;
  return { pairs: details.length, same, rate: details.length ? same / details.length : null, details };
}

// ---------------- 總結 ----------------

export type CountedOp = { text: string; count: number };

export type ScoreReport = {
  hyp: { cues: number };
  ref: { cues: number };
  text: {
    refTokens: number;
    hypTokens: number;
    cer: number;
    cerNoFillers: number;
    /** 依時間分段後逐段比較的差異率（會比整份比對略高，因為斷句時間不同的字會算兩次） */
    groupedCer: number;
    missingRefCues: number;
    extraHypCues: number;
    substitutions: number;
    deletions: number;
    insertions: number;
    topSubstitutions: CountedOp[];
    topInsertions: CountedOp[];
    topDeletions: CountedOp[];
  };
  names: NameResult;
  format: { hyp: FormatResult; ref: FormatResult };
  timing: TimingResult;
  trailer: { hyp: TrailerResult; ref: TrailerResult };
  components: Record<keyof typeof SCORE_WEIGHTS, number | null>;
  score: number;
  worstGroups: { start: number; refText: string; hypText: string; distance: number; refTokens: number }[];
};

function topCounts(items: string[], n: number): CountedOp[] {
  const m = new Map<string, number>();
  for (const x of items) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([text, count]) => ({ text, count }));
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function formatPenaltyRate(f: FormatResult): number {
  if (f.cues === 0) return 0;
  const p = FORMAT_PENALTY;
  return (f.under08 * p.under08 + f.under01 * p.under01 + f.over14 * p.over14 + f.fillerOnly * p.fillerOnly + f.overlap * p.overlap) / f.cues;
}

export type ScoreOptions = { names?: NameEntry[]; worst?: number };

/** 比對產出（hyp）和定稿（ref），算出全部指標和綜合分數 */
export function scoreSubtitles(hyp: ScoreCue[], ref: ScoreCue[], opts: ScoreOptions = {}): ScoreReport {
  const refAll = ref.flatMap((c) => tokenize(c.text));
  const hypAll = hyp.flatMap((c) => tokenize(c.text));
  const refNoF = removeFillers(refAll);
  const hypNoF = removeFillers(hypAll);
  const groups = alignByTime(ref, hyp);
  const ops = groups.flatMap((g) => g.ops);
  const groupedEdits = groups.reduce((s, g) => s + g.distance, 0);
  const subs = ops.filter((o): o is Extract<EditOp, { kind: "sub" }> => o.kind === "sub");
  const dels = ops.filter((o): o is Extract<EditOp, { kind: "del" }> => o.kind === "del");
  const inss = ops.filter((o): o is Extract<EditOp, { kind: "ins" }> => o.kind === "ins");

  const text = {
    refTokens: refAll.length,
    hypTokens: hypAll.length,
    cer: refAll.length ? editDistance(refAll, hypAll) / refAll.length : 0,
    cerNoFillers: refNoF.length ? editDistance(refNoF, hypNoF) / refNoF.length : 0,
    groupedCer: refAll.length ? groupedEdits / refAll.length : 0,
    missingRefCues: groups.filter((g) => g.hyp.length === 0).reduce((s, g) => s + g.ref.length, 0),
    extraHypCues: groups.filter((g) => g.ref.length === 0).reduce((s, g) => s + g.hyp.length, 0),
    substitutions: subs.length,
    deletions: dels.length,
    insertions: inss.length,
    topSubstitutions: topCounts(subs.map((o) => `${o.ref}→${o.hyp}`), 20),
    topInsertions: topCounts(inss.map((o) => o.hyp), 20),
    topDeletions: topCounts(dels.map((o) => o.ref), 20),
  };
  const names = checkNames(ref, hyp, opts.names ?? []);
  const format = { hyp: checkFormat(hyp), ref: checkFormat(ref) };
  const timing = checkTiming(groups, ref, hyp);
  const trailer = { hyp: checkTrailer(hyp), ref: checkTrailer(ref) };

  const refTokensInMissing = groups.filter((g) => g.hyp.length === 0).reduce((s, g) => s + g.refTokens, 0);
  const coverage = refAll.length ? 1 - refTokensInMissing / refAll.length : 1;
  const latinExcess = (format.hyp.cues ? format.hyp.latin / format.hyp.cues : 0) - (format.ref.cues ? format.ref.latin / format.ref.cues : 0);
  const components: ScoreReport["components"] = {
    text: clamp01(1 - text.cerNoFillers / TEXT_ZERO_AT),
    names: names.rate,
    latin: clamp01(1 - Math.max(0, latinExcess) / LATIN_ZERO_AT),
    format: clamp01(1 - formatPenaltyRate(format.hyp) / FORMAT_ZERO_AT),
    timing:
      timing.medianAbs === null || timing.p90Abs === null
        ? null
        : clamp01(1 - 0.5 * Math.min(1, timing.medianAbs / TIMING_MEDIAN_ZERO_AT) - 0.5 * Math.min(1, timing.p90Abs / TIMING_P90_ZERO_AT)) * coverage,
    trailer: trailer.hyp.rate,
  };
  let total = 0;
  let weight = 0;
  for (const key of Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]) {
    const v = components[key];
    if (v === null) continue;
    total += v * SCORE_WEIGHTS[key];
    weight += SCORE_WEIGHTS[key];
  }
  const worstGroups = [...groups]
    .filter((g) => g.distance > 0)
    .sort((a, b) => b.distance - a.distance)
    .slice(0, opts.worst ?? 30)
    .map((g) => ({ start: g.start, refText: g.refText, hypText: g.hypText, distance: g.distance, refTokens: g.refTokens }));
  return {
    hyp: { cues: hyp.length },
    ref: { cues: ref.length },
    text,
    names,
    format,
    timing,
    trailer,
    components,
    score: weight ? Math.round((total / weight) * 1000) / 10 : 0,
    worstGroups,
  };
}

/** 秒數寫成 分:秒 */
export function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ---------------- 雙語：馬來文行和中文行有沒有被改 ----------------

/** 雙語字幕的一句：中文行、馬來文行 */
export type BiCue = { index: number; start: number; end: number; zh: string; ms: string };

/** 讀雙語 SRT：有中文的那行當中文行，另一行當馬來文行；只有一行時馬來文是空的 */
export function parseBilingual(raw: string): BiCue[] {
  const content = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const out: BiCue[] = [];
  for (const block of content.split(/\n\s*\n/)) {
    const rows = block.split("\n").filter((r) => r.trim() !== "");
    const timeRow = rows.findIndex((r) => r.includes("-->"));
    if (timeRow < 0) continue;
    const [a, b] = rows[timeRow].split("-->");
    const start = parseTime(a);
    const end = parseTime(b);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const idx = timeRow > 0 ? Number(rows[timeRow - 1].trim()) : out.length + 1;
    const lines = rows
      .slice(timeRow + 1)
      .map((l) => l.replace(/<[^>]+>/g, "").replace(/\{\\an\d\}/g, "").trim())
      .filter((l) => l !== "");
    let zi = lines.findIndex((l) => CJK.test(l));
    if (zi < 0) zi = 0;
    const msLine = lines.length > 1 ? (lines.find((l, k) => k !== zi && !CJK.test(l)) ?? lines.find((_, k) => k !== zi) ?? "") : "";
    out.push({ index: Number.isFinite(idx) ? idx : out.length + 1, start, end, zh: lines[zi] ?? "", ms: msLine });
  }
  return out;
}

/** 很口語的馬來文人稱和用詞（長影片字幕標準建議用 saya、awak、kamu semua） */
export const COLLOQUIAL_MS = ["aku", "kau", "korang", "kitorang", "diorang", "dorang", "gila"] as const;
/** 馬來文最多幾個字元、每秒最多幾個字元（長影片字幕標準） */
export const MS_MAX_CHARS = 42;
export const MS_CPS_MAX = 20;

/** 照停留時間算的上限：每秒 20 個字元，最少 10 個、最多 42 個 */
export function msBudget(sec: number, maxChars = MS_MAX_CHARS, cpsMax = MS_CPS_MAX): number {
  return Math.min(maxChars, Math.max(10, Math.floor(sec * cpsMax)));
}

/** 句子中間有逗號、分號、冒號，或句號後面還有字（小數點、千分位不算） */
export function hasMidPunct(ms: string): boolean {
  const t = ms.trim().replace(/[.?!]+$/, "");
  return /[,，;；]|(?<!\d)[,:]|:(?!\d)|\.\s+\S/.test(t.replace(/(\d)[,.:](\d)/g, "$1$2"));
}

export type MalayLineStats = {
  lines: number;
  avgChars: number;
  overMax: number;
  overBudget: number;
  midPunct: number;
  endPeriod: number;
  colloquialLines: number;
  colloquial: Record<string, number>;
};

export function malayLineStats(cues: BiCue[], maxChars = MS_MAX_CHARS, cpsMax = MS_CPS_MAX): MalayLineStats {
  const r: MalayLineStats = { lines: 0, avgChars: 0, overMax: 0, overBudget: 0, midPunct: 0, endPeriod: 0, colloquialLines: 0, colloquial: {} };
  let chars = 0;
  for (const c of cues) {
    const ms = c.ms.trim();
    if (!ms) continue;
    r.lines++;
    const n = Array.from(ms).length;
    chars += n;
    if (n > maxChars) r.overMax++;
    if (n > msBudget(c.end - c.start, maxChars, cpsMax)) r.overBudget++;
    if (hasMidPunct(ms)) r.midPunct++;
    if (/[^.]\.$/.test(ms)) r.endPeriod++;
    let hit = false;
    for (const w of COLLOQUIAL_MS) {
      const k = (ms.match(new RegExp(`(?<![A-Za-z])${w}(?![A-Za-z])`, "gi")) ?? []).length;
      if (k) {
        r.colloquial[w] = (r.colloquial[w] ?? 0) + k;
        hit = true;
      }
    }
    if (hit) r.colloquialLines++;
  }
  r.avgChars = r.lines ? chars / r.lines : 0;
  return r;
}

/** 中馬對照表：每列「中文=馬來文」用逗號分開，或 CSV 的「中文」和「馬來文…」兩欄（兩邊一樣的不算） */
export function parsePairList(input: string): [string, string][] {
  const text = input.replace(/^\uFEFF/, "");
  const out: [string, string][] = [];
  const push = (zh: string, ms: string) => {
    const a = zh.trim();
    const b = ms.trim();
    if (a && b && a !== b && !out.some(([x]) => x === a)) out.push([a, b]);
  };
  if (!text.includes("\n")) {
    for (const part of text.split(/[,，]/)) {
      const [a, b] = part.split(/=|→|\|/);
      if (b !== undefined) push(a, b);
    }
    return out;
  }
  const rows = parseCsv(text);
  if (!rows.length) return out;
  const header = rows[0].map((h) => h.trim());
  const zh = header.indexOf("中文");
  const ms = header.findIndex((h) => h.startsWith("馬來文"));
  if (zh < 0 || ms < 0) return out;
  for (const r of rows.slice(1)) push(r[zh] ?? "", r[ms] ?? "");
  return out;
}

export type GlossaryHit = { checked: number; hit: number; rate: number | null; misses: { index: number; term: string; want: string; ms: string }[] };

/** 中文行有對照表的詞時，馬來文行有沒有用指定寫法（英文字要整個字對上，不分大小寫） */
export function glossaryHits(cues: BiCue[], pairs: [string, string][]): GlossaryHit {
  const r: GlossaryHit = { checked: 0, hit: 0, rate: null, misses: [] };
  for (const c of cues) {
    if (!c.ms.trim()) continue;
    for (const [zh, ms] of pairs) {
      if (!c.zh.includes(zh)) continue;
      r.checked++;
      if (hasName(c.ms, ms)) r.hit++;
      else r.misses.push({ index: c.index, term: zh, want: ms, ms: c.ms });
    }
  }
  r.rate = r.checked ? r.hit / r.checked : null;
  return r;
}

export type MalayReport = {
  hyp: MalayLineStats;
  ref: MalayLineStats;
  /** 整份馬來文接起來比的詞差異率 */
  wer: number;
  /** 依時間分段後逐段比的詞差異率、字元差異率（空格不算，不分大小寫） */
  groupedWer: number;
  groupedCer: number;
  glossary: { hyp: GlossaryHit; ref: GlossaryHit };
};

const msWords = (t: string) => t.toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) ?? [];
const msChars = (t: string) => Array.from(t.toLowerCase().replace(/[^a-z0-9]/g, ""));

/** 馬來文行和定稿比：差異率、長度、標點、口語人稱、對照表 */
export function scoreMalay(hyp: BiCue[], ref: BiCue[], opts: { pairs?: [string, string][]; maxChars?: number; cpsMax?: number } = {}): MalayReport {
  const toScore = (cs: BiCue[]): ScoreCue[] => cs.map((c) => ({ index: c.index, start: c.start, end: c.end, text: c.ms, lines: 1 }));
  const refWords = ref.flatMap((c) => msWords(c.ms));
  const hypWords = hyp.flatMap((c) => msWords(c.ms));
  const groups = alignByTime(toScore(ref), toScore(hyp));
  let wd = 0;
  let cd = 0;
  let refChars = 0;
  for (const g of groups) {
    const rt = g.ref.map((i) => ref[i].ms).join(" ");
    const ht = g.hyp.map((j) => hyp[j].ms).join(" ");
    wd += editDistance(msWords(rt), msWords(ht));
    const rc = msChars(rt);
    refChars += rc.length;
    cd += editDistance(rc, msChars(ht));
  }
  const pairs = opts.pairs ?? [];
  return {
    hyp: malayLineStats(hyp, opts.maxChars, opts.cpsMax),
    ref: malayLineStats(ref, opts.maxChars, opts.cpsMax),
    wer: refWords.length ? editDistance(refWords, hypWords) / refWords.length : 0,
    groupedWer: refWords.length ? wd / refWords.length : 0,
    groupedCer: refChars ? cd / refChars : 0,
    glossary: { hyp: glossaryHits(hyp, pairs), ref: glossaryHits(ref, pairs) },
  };
}

export type ZhChangeReport = {
  compared: number;
  changed: number;
  /** 加了逗號、句號、冒號、驚嘆號、頓號 */
  punctAdded: number;
  /** 開頭的英文從小寫改成大寫 */
  caseChanged: number;
  /** 拿掉標點、空格、大小寫之後還是不一樣（改了用字） */
  wording: number;
  /** 只差空格 */
  spaceOnly: number;
  examples: { index: number; input: string; output: string }[];
};

const ADDED_PUNCT = /[，。：、；！,.:;!]/;
const bareZh = (t: string) => t.replace(/[，。：、；！？,.:;!?\s]/g, "").toLowerCase();

/**
 * 翻譯的輸入（校對好的中文）和雙語產出的中文行比：有幾句被改了、改了什麼。
 * 兩份句數一樣、時間也一樣時一句對一句；不然用開始時間找最接近的那句（差 0.3 秒以內）。
 */
export function compareZhLines(input: ScoreCue[], output: BiCue[], examples = 20): ZhChangeReport {
  const r: ZhChangeReport = { compared: 0, changed: 0, punctAdded: 0, caseChanged: 0, wording: 0, spaceOnly: 0, examples: [] };
  const same = input.length === output.length && input.every((c, i) => Math.abs(c.start - output[i].start) < 0.05);
  const sorted = [...output].sort((a, b) => a.start - b.start);
  const find = (c: ScoreCue, i: number): BiCue | undefined => {
    if (same) return output[i];
    let best: BiCue | undefined;
    for (const o of sorted) {
      if (Math.abs(o.start - c.start) <= 0.3 && (!best || Math.abs(o.start - c.start) < Math.abs(best.start - c.start))) best = o;
      if (o.start > c.start + 0.3) break;
    }
    return best;
  };
  input.forEach((c, i) => {
    const o = find(c, i);
    if (!o) return;
    r.compared++;
    const a = c.text.trim();
    const b = o.zh.trim();
    if (a === b) return;
    r.changed++;
    if (ADDED_PUNCT.test(b) && !ADDED_PUNCT.test(a)) r.punctAdded++;
    if (/^[a-z]/.test(a) && /^[A-Z]/.test(b)) r.caseChanged++;
    if (bareZh(a) !== bareZh(b)) r.wording++;
    else if (a.replace(/\s/g, "") === b.replace(/\s/g, "")) r.spaceOnly++;
    if (r.examples.length < examples) r.examples.push({ index: c.index, input: a, output: b });
  });
  return r;
}
