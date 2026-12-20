// 短影片的兩種畫面風格：「創作短片」（小字加黃色大字兩層）和「節目短片」（只有一層對白字幕）。
// 這裡算出每張字卡在 1080×1920 畫面上的大小、位置、字形、底框和陰影，
// 校對和字卡步驟的預覽、匯出給 Premiere 都用同一套數字。
//
// 創作短片的數字照《短影片字幕標準》（cards.ts 的 SPEC）。
// 節目短片的數字是 Leon 從最近 10 支節目短片（種族奇事 mamak 系列）截圖量的，會有幾 px 誤差；
// 開場標題和重點字的字級、位置沒有量，是先抓的數字。全部都可以在第 2 步的斷句規則裡改。
import type { CSSProperties } from "react";
import { CANVAS, COLORS, INNER_SPEC, RULES, SPEC, type Card, defaultAngle, defaultColor } from "./cards";

export type ShortStyleId = "creative" | "show";

/** 使用者可以改的畫面數字，都以 1080×1920 的像素計算（y 是文字中心點） */
export type ShortLook = {
  style: ShortStyleId;
  /** 小字對白的字級（中文字寬約等於字級） */
  dialogSize: number;
  /** 小字中心的 y */
  dialogY: number;
  /** 小字後面黑色底框的不透明度（0–1） */
  boxOpacity: number;
  /** 黃色大字（創作短片）或重點字（節目短片）的字級和中心 y */
  bigSize: number;
  bigY: number;
  /** 開場標題的字級和中心 y */
  titleSize: number;
  titleY: number;
  /** 人物標籤、綜藝花字（只有創作短片用） */
  labelSize: number;
  labelY: number;
  varietySize: number;
  varietyY: number;
};

/** 創作短片：照《短影片字幕標準》 */
export const CREATIVE_LOOK: ShortLook = {
  style: "creative",
  dialogSize: SPEC.dialog.fontSize,
  dialogY: SPEC.dialog.position.y,
  boxOpacity: RULES.dialogBoxOpacity,
  bigSize: SPEC.big.fontSize,
  bigY: SPEC.big.position.y,
  // 文件沒有另外寫開場標題的大小位置，跟黃色大字一樣
  titleSize: SPEC.big.fontSize,
  titleY: SPEC.big.position.y,
  labelSize: SPEC.label.fontSize,
  labelY: SPEC.label.position.y,
  varietySize: SPEC.variety.fontSize,
  varietyY: SPEC.variety.position.y,
};

/** 節目短片：量自最近 10 支節目短片的截圖（量測值，會有幾 px 誤差） */
export const SHOW_LOOK: ShortLook = {
  style: "show",
  // 每個字約佔畫面寬 4.3%：1080 × 4.3% ≈ 46 px
  dialogSize: 46,
  // 垂直中心在由上往下約 64%：1920 × 64% ≈ 1229
  dialogY: 1229,
  // 圓角半透明黑底，不透明度約 25%
  boxOpacity: 0.25,
  // 重點字：沒有量，先抓比小字大一倍、放在小字上方（未量測）
  bigSize: 92,
  bigY: 1060,
  // 開場標題在由上往下 10% 到 20%，取中間 15%：1920 × 15% = 288；字級沒有量（未量測）
  titleSize: 76,
  titleY: 288,
  // 節目短片沒有人物標籤和花字，數字跟創作短片一樣，只是讓資料完整
  labelSize: SPEC.label.fontSize,
  labelY: SPEC.label.position.y,
  varietySize: SPEC.variety.fontSize,
  varietyY: SPEC.variety.position.y,
};

export const baseLook = (style: ShortStyleId): ShortLook => (style === "show" ? SHOW_LOOK : CREATIVE_LOOK);

/** 節目短片其他固定的量測值 */
export const SHOW_SPEC = {
  /** 小字底框高度約畫面高 4%（1920 × 4% ≈ 77 px），用字級的倍數表示，字級改了底框跟著變 */
  boxHeightRatio: 77 / 46,
  /** 開場標題的底框寬約畫面 80% */
  titleBoxWidth: 864,
  /** 開場標題的深色底：文件只寫半透明，這裡先用 55%（推測） */
  titleBoxOpacity: 0.55,
  /** 開場標題字距拉開（推測 0.15 em） */
  titleLetterSpacing: 0.15,
  /** 重點字的黑邊寬度（推測） */
  bigStroke: 8,
  /** 開場標題大約停 3 秒 */
  titleSeconds: 3,
} as const;

/** 預覽用的字形清單：先找思源黑體／宋體，沒有就用系統的中文字形 */
export const FONT_STACK = {
  sans: '"Noto Sans TC", "Source Han Sans TC", "Noto Sans CJK TC", "PingFang TC", "Microsoft JhengHei", sans-serif',
  serif: '"Noto Serif TC", "Source Han Serif TC", "Noto Serif CJK TC", "Songti TC", "PMingLiU", serif',
} as const;

/** 一張卡算好的樣子，數字都是 1080×1920 的像素 */
export type CardLook = {
  x: number;
  y: number;
  fontSize: number;
  font: "sans" | "serif";
  fontWeight: number;
  color: string;
  angle: number;
  /** 字距（em） */
  letterSpacing: number;
  shadow: "soft" | "hard" | null;
  /** 描邊寬度（像素），0 = 沒有 */
  stroke: number;
  box: { color: string; opacity: number; padX: number; padY: number; radius: number; width?: number } | null;
};

const isInner = (c: Pick<Card, "kind" | "varietyType">) => c.kind === "variety" && c.varietyType === "inner";

/** 一張卡在這個風格下的樣子。roles：這支片用了角色分色（創作短片的底框加深到 50%） */
export function cardLook(card: Card, look: ShortLook, opts: { roles?: boolean } = {}): CardLook {
  const pos = (y: number) => ({ x: card.position?.x ?? CANVAS.width / 2, y: card.position?.y ?? y });
  const base = { angle: 0, letterSpacing: 0, shadow: null, stroke: 0, box: null } as const;
  if (card.kind === "dialog") {
    const size = look.dialogSize;
    if (look.style === "show") {
      const padY = Math.max(0, (size * SHOW_SPEC.boxHeightRatio - size * 1.25) / 2);
      return {
        ...base,
        ...pos(look.dialogY),
        fontSize: size,
        font: "sans",
        fontWeight: 900,
        color: card.color ?? COLORS.white,
        shadow: "soft",
        box: { color: COLORS.black, opacity: look.boxOpacity, padX: size * 0.4, padY, radius: size * 0.3 },
      };
    }
    const opacity = opts.roles ? Math.max(look.boxOpacity, RULES.dialogBoxOpacityWithRoles) : look.boxOpacity;
    return {
      ...base,
      ...pos(look.dialogY),
      fontSize: size,
      font: "sans",
      fontWeight: SPEC.dialog.font.weight,
      color: defaultColor(card),
      shadow: "soft",
      box: { color: COLORS.black, opacity, padX: size * 0.35, padY: size * 0.12, radius: size * 0.2 },
    };
  }
  if (isInner(card)) {
    return {
      ...base,
      ...pos(look.dialogY),
      fontSize: look.dialogSize,
      font: "sans",
      fontWeight: INNER_SPEC.font.weight,
      color: card.color ?? INNER_SPEC.color,
      box: { color: INNER_SPEC.background, opacity: 1, padX: look.dialogSize * 0.35, padY: look.dialogSize * 0.12, radius: 0 },
    };
  }
  if (card.kind === "big" && card.bigUse === "title") {
    if (look.style === "show")
      return {
        ...base,
        ...pos(look.titleY),
        fontSize: look.titleSize,
        font: "serif",
        fontWeight: 900,
        color: card.color ?? COLORS.white,
        letterSpacing: SHOW_SPEC.titleLetterSpacing,
        box: { color: COLORS.black, opacity: SHOW_SPEC.titleBoxOpacity, padX: look.titleSize * 0.3, padY: look.titleSize * 0.3, radius: 0, width: SHOW_SPEC.titleBoxWidth },
      };
    return { ...base, ...pos(look.titleY), fontSize: look.titleSize, font: "sans", fontWeight: 900, color: defaultColor(card), shadow: "hard" };
  }
  if (card.kind === "big") {
    if (look.style === "show")
      return { ...base, ...pos(look.bigY), fontSize: look.bigSize, font: "sans", fontWeight: 900, color: card.color ?? COLORS.white, stroke: SHOW_SPEC.bigStroke };
    return { ...base, ...pos(look.bigY), fontSize: look.bigSize, font: "sans", fontWeight: 900, color: defaultColor(card), shadow: "hard" };
  }
  if (card.kind === "label") return { ...base, ...pos(look.labelY), fontSize: look.labelSize, font: "sans", fontWeight: 900, color: defaultColor(card), shadow: "hard" };
  return { ...base, ...pos(look.varietyY), fontSize: look.varietySize, font: "sans", fontWeight: 900, color: defaultColor(card), angle: defaultAngle(card), stroke: 10 };
}

const pct = (v: number, of: number) => `${Math.round((v / of) * 10000) / 100}%`;
const cqw = (px: number) => `${Math.round((px / CANVAS.width) * 10000) / 100}cqw`;

function rgba(hex: string, a: number): string {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
}

/**
 * 換成預覽用的 CSS。外層要是 9:16、設了 container-type 的框，字級用 cqw（框寬的百分比），
 * 位置用百分比，所以預覽框多大都一樣比例。
 */
export function lookCss(l: CardLook): CSSProperties {
  const em = (px: number) => `${Math.round((px / l.fontSize) * 1000) / 1000}em`;
  const css: CSSProperties = {
    position: "absolute",
    left: pct(l.x, CANVAS.width),
    top: pct(l.y, CANVAS.height),
    transform: `translate(-50%, -50%)${l.angle ? ` rotate(${l.angle}deg)` : ""}`,
    fontSize: cqw(l.fontSize),
    fontFamily: FONT_STACK[l.font],
    fontWeight: l.fontWeight,
    color: l.color,
    lineHeight: 1.25,
    whiteSpace: "pre",
    textAlign: "center",
  };
  if (l.letterSpacing) css.letterSpacing = `${l.letterSpacing}em`;
  if (l.shadow === "soft") css.textShadow = "0 0.04em 0.22em rgba(0, 0, 0, 0.75)";
  if (l.shadow === "hard") css.textShadow = "0.05em 0.06em 0 #000";
  if (l.stroke) {
    css.WebkitTextStroke = `${em(l.stroke * 2)} #000`;
    css.paintOrder = "stroke fill";
  }
  if (l.box) {
    css.background = rgba(l.box.color, l.box.opacity);
    css.padding = `${em(l.box.padY)} ${em(l.box.padX)}`;
    css.borderRadius = l.box.radius ? em(l.box.radius) : 0;
    if (l.box.width) {
      css.width = cqw(l.box.width);
      css.boxSizing = "border-box";
      css.whiteSpace = "pre-wrap";
    }
  }
  return css;
}

/** 這個時間點畫面上有哪些卡（依層的順序：小字在下、花字在上） */
const ORDER: Record<string, number> = { dialog: 0, inner: 1, big: 2, label: 3, variety: 4 };
export function cardsAt(cards: Card[], t: number): Card[] {
  return cards
    .filter((c) => c.start <= t && t < c.end)
    .sort((a, b) => (ORDER[isInner(a) ? "inner" : a.kind] ?? 0) - (ORDER[isInner(b) ? "inner" : b.kind] ?? 0) || a.start - b.start);
}
