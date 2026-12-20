// 短影片的字卡步驟用的資料：字幕本身就是小字對白，另外加的黃色大字、人物標籤、花字放在 extras。
// 字幕在校對步驟改了，小字跟著變；大字這些另外存在瀏覽器，重新整理也不會不見。
import { type BigUse, type Card, type CardKind, type Role, type VarietyType, RULES, cuesToDialogCards, sortCards } from "./cards";
import type { ReviewedCue } from "./review";
import type { ShortStyleId } from "./shortStyle";
import { SHOW_SPEC } from "./shortStyle";

/** 短影片的字幕句可以多記一個角色（角色分色用） */
export type ShortCue = ReviewedCue & { role?: Role };

/** 大字出現時小字要不要收起：開場標題和情緒句收起，其他保留（《短影片字幕標準》） */
export function hidesDialogByDefault(use: BigUse | undefined, style: ShortStyleId): boolean {
  if (style === "show") return false;
  return use === "title" || use === "emotion";
}

/** 這張卡出現時要不要把同一時間的小字收起 */
export function hidesDialog(card: Card): boolean {
  if (card.kind === "variety" && card.varietyType === "inner") return true;
  return card.kind === "big" && !!card.hideDialog;
}

/**
 * 把字幕和另外加的字卡合成完整的字卡清單：
 * 字幕變成小字對白卡；大字要收起小字、或內心話出現的時候，同一時間的小字剪掉
 * （剪剩不到 0.6 秒的那一段就不留）。
 */
export function resolveCards(cues: ShortCue[], extras: Card[]): Card[] {
  const dialogs = cuesToDialogCards(cues, (c) => (c as ShortCue).role);
  const hiders = extras.filter(hidesDialog);
  const out: Card[] = [];
  for (const d of dialogs) {
    let pieces: { start: number; end: number }[] = [{ start: d.start, end: d.end }];
    for (const h of hiders) {
      pieces = pieces.flatMap((p) => {
        if (h.end <= p.start || h.start >= p.end) return [p];
        const left = { start: p.start, end: Math.min(p.end, h.start) };
        const right = { start: Math.max(p.start, h.end), end: p.end };
        return [left, right].filter((x) => x.end - x.start >= RULES.dialogMinDuration - 1e-9);
      });
    }
    // 沒被剪的照原樣；被剪的保留原本的時間比例
    pieces.forEach((p, i) => out.push({ ...d, id: pieces.length > 1 ? `${d.id}_${i + 1}` : d.id, start: p.start, end: p.end }));
  }
  return sortCards([...out, ...extras]);
}

let seq = 0;
export function newCardId(): string {
  seq = (seq + 1) % 1e6;
  return `k${Date.now().toString(36)}${seq.toString(36)}`;
}

/** 這個風格能加哪些字卡 */
export function kindsFor(style: ShortStyleId): { value: string; label: string }[] {
  if (style === "show")
    return [
      { value: "title", label: "開場標題" },
      { value: "emphasis", label: "重點字" },
    ];
  return [
    { value: "big", label: "黃色大字" },
    { value: "title", label: "開場標題（大字）" },
    { value: "label", label: "人物標籤" },
    { value: "variety", label: "綜藝花字" },
    { value: "inner", label: "內心話" },
  ];
}

/** 卡片對應到上面的選項 */
export function kindValue(c: Card): string {
  if (c.kind === "big") return c.bigUse === "title" ? "title" : c.bigUse ? "big" : "emphasis";
  if (c.kind === "variety" && c.varietyType === "inner") return "inner";
  return c.kind;
}

/** 依選項建立一張新卡；時間從 at 開始 */
export function makeCard(value: string, at: number, style: ShortStyleId, text = ""): Card {
  const id = newCardId();
  const t = Math.max(0, Math.round(at * 100) / 100);
  if (value === "title") {
    const dur = style === "show" ? SHOW_SPEC.titleSeconds : 2;
    return { id, kind: "big", bigUse: "title", start: t, end: t + dur, text: text || "開場標題", hideDialog: hidesDialogByDefault("title", style) };
  }
  if (value === "emphasis") return { id, kind: "big", start: t, end: t + 1.5, text: text || "重點" };
  if (value === "big") return { id, kind: "big", bigUse: "summary", start: t, end: t + 1.5, text: text || "重點", hideDialog: false };
  if (value === "label") return { id, kind: "label", role: "host", start: t, end: t + 2, text: text || "名字" };
  if (value === "inner") return { id, kind: "variety", varietyType: "inner", start: t, end: t + 1.2, text: text || "(內心話)" };
  return { id, kind: "variety", varietyType: "reaction", start: t, end: t + 1.2, text: text || "蛤?!" };
}

/** 換種類：保留文字和時間 */
export function changeKind(c: Card, value: string, style: ShortStyleId): Card {
  const fresh = makeCard(value, c.start, style, c.text);
  return { ...fresh, id: c.id, start: c.start, end: c.end };
}

export const BIG_USE_LABELS: Record<BigUse, string> = {
  title: "開場標題",
  emotion: "情緒句",
  complete: "補完句子",
  summary: "濃縮重點",
  cta: "行動呼籲",
};

export const VARIETY_LABELS: Record<VarietyType, string> = { reaction: "反應", aside: "旁白吐槽", inner: "內心話" };

export const KIND_SHORT: Record<CardKind, string> = { dialog: "小字", big: "大字", label: "標籤", variety: "花字" };

// ---- 存在瀏覽器 ----

const STORE_KEY = "atsub.shortCards";

export type StoredCards = { fileName: string; fileSize: number; extras: Card[]; savedAt: number };

export function saveExtras(file: { name: string; size: number }, extras: Card[]) {
  try {
    if (!extras.length) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, JSON.stringify({ fileName: file.name, fileSize: file.size, extras, savedAt: Date.now() } satisfies StoredCards));
  } catch {
    // 存不了就算了
  }
}

const isCard = (c: unknown): c is Card => {
  const x = c as Card;
  return !!x && typeof x === "object" && typeof x.id === "string" && typeof x.text === "string" && Number.isFinite(x.start) && Number.isFinite(x.end) && ["big", "label", "variety"].includes(x.kind);
};

/** 同一支影片（檔名和大小一樣）才拿回上次的字卡 */
export function loadExtras(file: { name: string; size: number }): Card[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as StoredCards | null;
    if (v && v.fileName === file.name && v.fileSize === file.size && Array.isArray(v.extras)) return v.extras.filter(isCard);
  } catch {
    // 沒有存檔
  }
  return [];
}
