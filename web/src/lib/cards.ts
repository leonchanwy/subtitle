// 短影片「字卡」資料格式：小字對白、黃色大字、人物標籤、綜藝花字
// 規格照《短影片字幕標準》（Dec 20, 2026）。像素以 1080×1920 直式專案計算。
// 文件沒寫明、這裡自己補上的數字，常數旁邊都標了「文件未寫明」。
import type { Cue } from "./transcribe";

/** 字卡種類：dialog 小字對白、big 黃色大字、label 人物標籤、variety 綜藝花字 */
export type CardKind = "dialog" | "big" | "label" | "variety";

/** 大字的用法（文件「主風格：兩層字幕」那張表） */
export type BigUse = "title" | "emotion" | "complete" | "summary" | "cta";

/** 花字的類型：反應、旁白吐槽、內心話 */
export type VarietyType = "reaction" | "aside" | "inner";

/** 角色：主持人或主角、第二人、第三人、其他人（超過三人時其他人用白色） */
export type Role = "host" | "second" | "third" | "other";

/** 畫面上的位置，以 1080×1920 的像素計算，x、y 是文字的中心點 */
export type Position = { x: number; y: number };

export type Card = {
  id: string;
  kind: CardKind;
  /** 秒數 */
  start: number;
  end: number;
  text: string;
  /** 小字和人物標籤用：這是誰說的 */
  role?: Role;
  /** 人物標籤用：寫在標籤上的名字或身分就是 text，這裡可以另外記真名方便對照 */
  speaker?: string;
  bigUse?: BigUse;
  varietyType?: VarietyType;
  /** 不用預設顏色時才填，例如開場標題用青綠 */
  color?: string;
  /** 不用預設位置時才填 */
  position?: Position;
  /** 花字傾斜角度（度），正數是順時針 */
  angle?: number;
  /** 大字用：出現時把同一時間的小字收起（開場標題、情緒句預設收起） */
  hideDialog?: boolean;
};

// ---- 規格常數 ----

export const CANVAS = { width: 1080, height: 1920 } as const;

export const COLORS = {
  white: "#FFFFFF",
  yellow: "#F7F30B",
  teal: "#15FDAF",
  coral: "#FF6B5E",
  lightBlue: "#7FE0FF",
  lightPink: "#FFB3D1",
  innerText: "#222222",
  black: "#000000",
} as const;

/** 角色分色：同一個人全片用同一種顏色，最多 3 色 */
export const ROLE_COLORS: Record<Role, string> = {
  host: COLORS.white,
  second: COLORS.lightBlue,
  third: COLORS.lightPink,
  other: COLORS.white,
};

export const ROLE_LABELS: Record<Role, string> = {
  host: "主持人或主角",
  second: "第二人",
  third: "第三人",
  other: "其他人",
};

export const KIND_LABELS: Record<CardKind, string> = {
  dialog: "小字對白",
  big: "黃色大字",
  label: "人物標籤",
  variety: "綜藝花字",
};

/**
 * 字形名稱。文件只寫「思源黑體 Bold／Heavy」，這裡用 Adobe 版思源黑體繁中的家族名和 PostScript 名稱，
 * 機器上裝的是 Google 版（Noto Sans CJK TC）時要在 Premiere 裡換字形。（文件未寫明）
 */
export const FONTS = {
  family: "Source Han Sans TC",
  bold: { style: "Bold", postScript: "SourceHanSansTC-Bold", weight: 700 },
  heavy: { style: "Heavy", postScript: "SourceHanSansTC-Heavy", weight: 900 },
} as const;

export type Range = { min: number; max: number };

export type KindSpec = {
  font: (typeof FONTS)["bold"] | (typeof FONTS)["heavy"];
  /** 單字寬度（像素）。中文字形的字寬約等於字級，所以這個數字可直接當字級用 */
  charWidth: Range;
  /** 預設字級（像素），取範圍中間或文件給的數字 */
  fontSize: number;
  chars: Range;
  color: string;
  /** 文件寫的效果，原文照抄 */
  effect: string;
  angle: Range;
  /** 預設中心位置；label 跟著人移動，這裡只是起始位置 */
  position: Position;
};

export const SPEC: Record<CardKind, KindSpec> = {
  dialog: {
    font: FONTS.bold,
    charWidth: { min: 54, max: 54 },
    fontSize: 54,
    chars: { min: 2, max: 12 },
    color: COLORS.white,
    effect: "輕微陰影，黑色圓角底框 27%",
    angle: { min: 0, max: 0 },
    position: { x: 540, y: 1400 },
  },
  big: {
    font: FONTS.heavy,
    charWidth: { min: 120, max: 170 },
    fontSize: 140, // 文件給 120–170，這裡取 140 當預設（文件未寫明預設值）
    chars: { min: 2, max: 7 },
    color: COLORS.yellow,
    effect: "黑色硬陰影",
    angle: { min: 0, max: 0 },
    // 文件給中心 y 1190–1305；取 1250，字級 140 時下緣約 1320，不低於 1340（文件未寫明預設值）
    position: { x: 540, y: 1250 },
  },
  label: {
    font: FONTS.heavy,
    charWidth: { min: 100, max: 100 },
    fontSize: 100,
    chars: { min: 2, max: 3 },
    color: COLORS.yellow,
    effect: "黑色硬陰影",
    angle: { min: 0, max: 0 },
    // 文件只寫「頭頂上方，跟著人移動」，這裡先放畫面上方三分之一，剪接時要自己對到人（文件未寫明）
    position: { x: 540, y: 640 },
  },
  variety: {
    font: FONTS.heavy,
    charWidth: { min: 120, max: 160 },
    fontSize: 140, // 文件給 120–160，取 140（文件未寫明預設值）
    chars: { min: 1, max: 6 },
    color: COLORS.coral,
    effect: "黑色粗描邊 10px",
    angle: { min: 3, max: 8 },
    // 文件寫「人物旁或小字上方」，這裡先放小字上方，和大字同一區（文件未寫明）
    position: { x: 540, y: 1250 },
  },
};

/** 內心話：白底深字，54px，水平，加括號，放在小字的位置，這時小字收起 */
export const INNER_SPEC = {
  font: FONTS.bold, // 文件沒寫粗細，跟小字一樣用 Bold（文件未寫明）
  fontSize: 54,
  color: COLORS.innerText,
  background: COLORS.white,
  position: { x: 540, y: 1400 },
} as const;

/** 其他數字規則 */
export const RULES = {
  /** 開場標題最多字數 */
  titleMaxChars: 11,
  /** 開場標題出現在前幾秒 */
  titleWithinSeconds: 2,
  /** 一句小字建議字數 */
  dialogIdealChars: { min: 5, max: 10 },
  /** 小字最短停留秒數 */
  dialogMinDuration: 0.6,
  /** 一支片最多幾次花字 */
  varietyMaxCount: 3,
  /** 花字每次停留秒數 */
  varietyDuration: { min: 0.8, max: 1.5 },
  /** 角色分色最多幾色 */
  maxRoleColors: 3,
  /** 同一畫面最多幾種大字顏色 */
  maxBigColorsPerFrame: 2,
  /** 兩層同時出現時，大字或花字下緣不低於這個 y */
  emphasisBottomMaxY: 1340,
  /** 角色分色時底框不透明度由 27% 加深到 50% */
  dialogBoxOpacity: 0.27,
  dialogBoxOpacityWithRoles: 0.5,
  /** 兩人同時說話：先說的放上行，後說的放下行 */
  twoLineUpperY: 1290,
  twoLineLowerY: 1400,
} as const;

// ---- 小工具 ----

/** 計算字數：中文、英文字母、數字都一個算一個，空白不算 */
export function charCount(text: string): number {
  return Array.from(text.replace(/\s+/g, "")).length;
}

export function defaultColor(card: Pick<Card, "kind" | "role" | "varietyType" | "color">): string {
  if (card.color) return card.color;
  if (card.kind === "dialog") return ROLE_COLORS[card.role ?? "host"];
  if (card.kind === "variety" && card.varietyType === "inner") return INNER_SPEC.color;
  return SPEC[card.kind].color;
}

export function defaultPosition(card: Pick<Card, "kind" | "varietyType" | "position">): Position {
  if (card.position) return card.position;
  if (card.kind === "variety" && card.varietyType === "inner") return { ...INNER_SPEC.position };
  return { ...SPEC[card.kind].position };
}

export function defaultFontSize(card: Pick<Card, "kind" | "varietyType">): number {
  if (card.kind === "variety" && card.varietyType === "inner") return INNER_SPEC.fontSize;
  return SPEC[card.kind].fontSize;
}

/** 花字預設傾斜 5 度（文件給 3–8 度，取中間；內心話水平） */
export function defaultAngle(card: Pick<Card, "kind" | "varietyType" | "angle">): number {
  if (card.angle !== undefined) return card.angle;
  if (card.kind === "variety" && card.varietyType !== "inner") return -5;
  return 0;
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** 現有字幕轉成小字對白卡；多行合成一行（中文直接接，英文中間加空格），文字不另外修改 */
export function cuesToDialogCards(cues: Cue[], roleOf?: (cue: Cue, index: number) => Role | undefined): Card[] {
  return cues.map((c, i) => {
    const lines = c.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const text = lines.reduce((acc, l) => (!acc ? l : /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(l) ? `${acc} ${l}` : acc + l), "");
    const card: Card = { id: `d${i + 1}`, kind: "dialog", start: c.start, end: c.end, text };
    const role = roleOf?.(c, i);
    if (role) card.role = role;
    return card;
  });
}

/** 依開始時間排好，id 重複時補上流水號 */
export function sortCards(cards: Card[]): Card[] {
  const seen = new Set<string>();
  return [...cards]
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((c, i) => {
      let id = c.id || `c${i + 1}`;
      while (seen.has(id)) id = `${id}_${i + 1}`;
      seen.add(id);
      return id === c.id ? c : { ...c, id };
    });
}

// ---- 自動檢查 ----

export type Severity = "error" | "warn";

export type Violation = {
  /** 規則代號，給程式用 */
  rule: string;
  severity: Severity;
  /** 給人看的說明 */
  message: string;
  cardIds: string[];
  /** 發生的時間（秒），方便跳過去看 */
  at: number;
};

// 文件「範例片常見錯誤」列出的簡體或異體字；「后」在「皇后」是正確寫法，所以只提醒
const WRONG_CHARS: Record<string, string> = { 爲: "為", 们: "們", 个: "個", 员: "員", 够: "夠", 没: "沒", 盐: "鹽" };
const MAYBE_WRONG_CHARS: Record<string, string> = { 后: "後" };
const FULLWIDTH_PUNCT = /[，。、；：！？「」『』（）【】《》〈〉…—～“”‘’]/;
const ANY_PUNCT = /[\p{P}\p{S}]/u;
const EMPHASIS_PUNCT_ONLY = /^[!?]+$/;

function textChecks(card: Card, out: Violation[], style: CheckStyle) {
  const v = (rule: string, severity: Severity, message: string) => out.push({ rule, severity, message, cardIds: [card.id], at: card.start });
  const t = card.text;
  if (!t.trim()) v("empty", "error", `${KIND_LABELS[card.kind]}沒有文字。`);
  for (const ch of Array.from(t)) {
    if (WRONG_CHARS[ch]) v("simplified", "error", `「${ch}」要寫成「${WRONG_CHARS[ch]}」：${t}`);
    else if (MAYBE_WRONG_CHARS[ch]) v("maybe-simplified", "warn", `「${ch}」如果是「以後、過後」的意思要寫成「${MAYBE_WRONG_CHARS[ch]}」：${t}`);
  }
  if (style === "show") {
    // 節目短片：問號、驚嘆號用全形，中英文之間空一格
    if (/[?!]/.test(t)) v("halfwidth-punct", "warn", `節目短片的問號、驚嘆號用全形：${t}`);
    if (FULLWIDTH_PUNCT.test(t.replace(/[？！]/g, ""))) v("fullwidth-punct", "error", `節目短片只用全形問號（標題可以加驚嘆號）：${t}`);
    if (/[\u3400-\u9fff][A-Za-z]|[A-Za-z][\u3400-\u9fff]/.test(t)) v("cjk-latin-space", "warn", `中英文之間空一個半形空格：${t}`);
    return;
  }
  if (FULLWIDTH_PUNCT.test(t)) v("fullwidth-punct", "error", `標點要用半形：${t}`);
  if (/[\u3400-\u9fff] +[A-Za-z0-9]|[A-Za-z0-9] +[\u3400-\u9fff]/.test(t)) v("cjk-latin-space", "warn", `中英文之間不加空格：${t}`);
}

/** 檢查照哪一種短影片：creative 創作短片（《短影片字幕標準》），show 節目短片（Leon 量的節目短片風格） */
export type CheckStyle = "creative" | "show";
export type CheckOptions = {
  style?: CheckStyle;
  /** 小字固定的位置；沒給就用標準文件的 y 1400 */
  dialogPosition?: Position;
  /** 小字一行最多幾個字、怎麼算（風格自己的上限，和看一遍同一套算法）；沒給就照《短影片字幕標準》的 12 個字元 */
  dialogMax?: { chars: number; count: (text: string) => number };
};

/**
 * 依《短影片字幕標準》檢查字卡，回傳違規清單（error 是一定要改的，warn 是請人看一下）。
 * 只檢查看得出來的規則；字幕有沒有蓋住人臉、大字有沒有提早露出答案，要人自己看。
 */
export function checkCards(input: Card[], opts: CheckOptions = {}): Violation[] {
  const style: CheckStyle = opts.style ?? "creative";
  const show = style === "show";
  const dialogPos = opts.dialogPosition ?? SPEC.dialog.position;
  const cards = sortCards(input);
  const out: Violation[] = [];
  const dialogs = cards.filter((c) => c.kind === "dialog");
  const bigs = cards.filter((c) => c.kind === "big");
  const labels = cards.filter((c) => c.kind === "label");
  const varieties = cards.filter((c) => c.kind === "variety");
  const add = (rule: string, severity: Severity, message: string, list: Card[]) =>
    out.push({ rule, severity, message, cardIds: list.map((c) => c.id), at: Math.min(...list.map((c) => c.start)) });

  for (const c of cards) {
    if (!(c.end > c.start)) add("bad-time", "error", `結束時間要比開始時間晚：${c.text}`, [c]);
    textChecks(c, out, style);
  }

  // 小字對白
  for (const c of dialogs) {
    const n = opts.dialogMax ? Math.ceil(opts.dialogMax.count(c.text)) : charCount(c.text);
    const max = opts.dialogMax?.chars ?? SPEC.dialog.chars.max;
    if (/\n/.test(c.text)) add("dialog-one-line", "error", `小字只能一行：${c.text}`, [c]);
    if (n > max) add("dialog-too-long", "error", `小字 ${n} 字，上限 ${max} 字，請拆成兩句：${c.text}`, [c]);
    else if (!show && n > 0 && n < SPEC.dialog.chars.min) add("dialog-too-short", "warn", `小字只有 ${n} 字：${c.text}`, [c]);
    if (show) {
      if (ANY_PUNCT.test(c.text.replace(/[？?]/g, ""))) add("dialog-punct", "error", `節目短片的字幕只用全形問號，停頓靠換行：${c.text}`, [c]);
    } else if (ANY_PUNCT.test(c.text.replace(/[()]/g, ""))) add("dialog-punct", "error", `小字不用標點：${c.text}`, [c]);
    if (c.end - c.start < RULES.dialogMinDuration)
      add("dialog-too-short-time", show ? "warn" : "error", show ? `這行只停 ${(c.end - c.start).toFixed(2)} 秒，可能看不清楚：${c.text}` : `小字最短要停留 0.6 秒：${c.text}`, [c]);
    if (c.position && (c.position.y !== dialogPos.y || c.position.x !== dialogPos.x)) {
      const twoLine = !show && c.position.y === RULES.twoLineUpperY && dialogs.some((d) => d !== c && overlaps(d, c));
      if (!twoLine) add("dialog-moved", "error", `小字位置全片不動，這句被移開了：${c.text}`, [c]);
    }
  }

  // 節目短片：只有一層對白字幕，加上開場標題和少量重點字
  if (show) {
    for (const c of bigs) {
      if (c.bigUse === "title") {
        const lines = c.text.split(/\n/).filter((l) => l.trim());
        if (lines.length > 2) add("title-lines", "error", `開場標題最多兩行：${c.text}`, [c]);
        const long = lines.find((l) => charCount(l.replace(/[！？!?]/g, "")) > SPEC.dialog.chars.max);
        if (long) add("title-too-long", "warn", `開場標題一行建議不超過 12 字：${long}`, [c]);
        if (c.start > 1) add("title-late", "warn", `開場標題放在影片一開始：${c.text}`, [c]);
      } else {
        const n = charCount(c.text.replace(/[！？!?]/g, ""));
        if (n > SPEC.big.chars.max) add("big-too-long", "warn", `重點字 ${n} 字，建議不超過 7 字：${c.text}`, [c]);
      }
    }
    for (const c of [...labels, ...varieties]) add("show-no-kind", "warn", `節目短片沒有${KIND_LABELS[c.kind]}，要用的話請改成創作短片：${c.text}`, [c]);
    for (const d of dialogs) {
      const atStart = dialogs.filter((x) => x.start <= d.start && d.start < x.end);
      if (atStart.length > 1) add("dialog-too-many-lines", "error", `節目短片一個畫面只放一行字幕：${d.text}`, atStart);
    }
    return out.sort((a, b) => a.at - b.at);
  }

  // 黃色大字
  for (const c of bigs) {
    const n = charCount(c.text.replace(/[!?]/g, ""));
    const max = c.bigUse === "title" ? RULES.titleMaxChars : SPEC.big.chars.max;
    if (n > max) add("big-too-long", "error", `${c.bigUse === "title" ? "開場標題" : "大字"} ${n} 字，上限 ${max} 字：${c.text}`, [c]);
    const punct = Array.from(c.text).filter((ch) => ANY_PUNCT.test(ch)).join("");
    if (punct && !EMPHASIS_PUNCT_ONLY.test(punct)) add("big-punct", "error", `大字只用 ! 或 ?：${c.text}`, [c]);
    if (c.bigUse === "title" && c.start > RULES.titleWithinSeconds) add("title-late", "warn", `開場標題要在前 2 秒出現：${c.text}`, [c]);
    const same = dialogs.find((d) => overlaps(d, c) && d.text.replace(/\s/g, "") === c.text.replace(/[\s!?]/g, ""));
    if (same) add("big-repeats-dialog", "warn", `大字和同時出現的小字一模一樣：${c.text}`, [c, same]);
    if (c.position) {
      const bottom = c.position.y + SPEC.big.fontSize / 2;
      if (bottom > RULES.emphasisBottomMaxY && dialogs.some((d) => overlaps(d, c))) add("big-covers-dialog", "warn", `大字下緣低於 y 1340，會壓到小字：${c.text}`, [c]);
    }
  }

  // 人物標籤
  for (const c of labels) {
    const n = charCount(c.text);
    if (n > SPEC.label.chars.max || n < SPEC.label.chars.min) add("label-length", "warn", `人物標籤建議 2–3 字，現在 ${n} 字：${c.text}`, [c]);
  }

  // 綜藝花字
  if (varieties.length > RULES.varietyMaxCount) add("variety-too-many", "error", `花字一支片最多 3 次，現在 ${varieties.length} 次。`, varieties);
  for (const c of varieties) {
    const d = c.end - c.start;
    if (d < RULES.varietyDuration.min - 1e-9 || d > RULES.varietyDuration.max + 1e-9)
      add("variety-duration", "warn", `花字每次停留 0.8–1.5 秒，這次 ${d.toFixed(2)} 秒：${c.text}`, [c]);
    if (c.varietyType === "inner") {
      if (!/^\(.*\)$/.test(c.text.trim())) add("inner-brackets", "warn", `內心話要加括號：${c.text}`, [c]);
      const hidden = dialogs.filter((x) => overlaps(x, c));
      if (hidden.length) add("inner-with-dialog", "error", `內心話放在小字的位置，這時小字要收起：${c.text}`, [c, ...hidden]);
    } else {
      const n = charCount(c.text.replace(/[!?]/g, ""));
      if (n > SPEC.variety.chars.max) add("variety-too-long", "error", `花字最多 6 字，現在 ${n} 字：${c.text}`, [c]);
      const punct = Array.from(c.text).filter((ch) => ANY_PUNCT.test(ch)).join("");
      if (punct && !EMPHASIS_PUNCT_ONLY.test(punct.replace(/[()]/g, ""))) add("variety-punct", "warn", `花字只在有情緒時用 ! 或 ?：${c.text}`, [c]);
    }
  }

  // 同時只強調一個地方：大字和花字不同時出現
  for (const v of varieties) {
    const clash = bigs.filter((b) => overlaps(b, v));
    if (clash.length) add("big-with-variety", "error", `黃色大字和花字不能同時出現：${v.text}`, [v, ...clash]);
  }
  // 同一畫面最多兩種大字顏色
  for (const b of bigs) {
    const colors = new Set(bigs.filter((x) => overlaps(x, b)).map((x) => defaultColor(x).toUpperCase()));
    if (colors.size > RULES.maxBigColorsPerFrame) add("big-colors", "error", `同一畫面最多兩種大字顏色：${b.text}`, [b]);
  }

  // 小字同時最多兩行，兩行時不放大字（以「同一瞬間」來算）
  for (const d of dialogs) {
    const atStart = dialogs.filter((x) => x.start <= d.start && d.start < x.end);
    if (atStart.length > 2) add("dialog-too-many-lines", "error", `同時出現 ${atStart.length} 句小字，最多兩行：${d.text}`, atStart);
  }
  for (const b of bigs) {
    const ds = dialogs.filter((x) => overlaps(x, b));
    const pair = ds.flatMap((x, i) => ds.slice(i + 1).map((y) => [x, y] as const)).find(([x, y]) => Math.max(x.start, y.start, b.start) < Math.min(x.end, y.end, b.end));
    if (pair) add("two-lines-with-big", "error", `兩人同時說話（兩行小字）時不放大字：${b.text}`, [b, ...pair]);
  }

  // 角色分色
  const roles = [...new Set(dialogs.map((d) => d.role ?? "host"))];
  const roleColors = new Set(dialogs.filter((d) => d.role !== "other").map((d) => defaultColor(d).toUpperCase()));
  if (roleColors.size > RULES.maxRoleColors) add("role-colors", "error", `小字最多 3 種顏色，現在 ${roleColors.size} 種。`, dialogs);
  if (roles.length > 1) {
    for (const r of roles) {
      const first = dialogs.find((d) => (d.role ?? "host") === r);
      if (first && !labels.some((l) => overlaps(l, first) && (l.role === undefined || l.role === r)))
        add("role-needs-label", "warn", `${ROLE_LABELS[r]}第一次說話時要加人物標籤：${first.text}`, [first]);
    }
  }
  // 同一個角色若手動改了顏色，全片要一致
  const colorByRole = new Map<string, Set<string>>();
  for (const d of dialogs) {
    const key = d.role ?? "host";
    if (!colorByRole.has(key)) colorByRole.set(key, new Set());
    colorByRole.get(key)!.add(defaultColor(d).toUpperCase());
  }
  for (const [r, set] of colorByRole) {
    if (set.size > 1 && r !== "other") add("role-color-changed", "error", `${ROLE_LABELS[r as Role]}的小字顏色全片要一樣。`, dialogs.filter((d) => (d.role ?? "host") === r));
  }

  return out.sort((a, b) => a.at - b.at);
}

/** 同一時間最多疊了幾層字卡（給畫面顯示用） */
export function maxConcurrentLayers(cards: Card[]): number {
  const events: [number, number][] = [];
  for (const c of cards) events.push([c.start, 1], [c.end, -1]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of events) {
    cur += d;
    max = Math.max(max, cur);
  }
  return max;
}
