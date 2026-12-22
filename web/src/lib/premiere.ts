// 把字卡匯出成能在 Adobe Premiere Pro 繼續剪的格式：
// 1. 每一層一份 SRT（一定能匯入，樣式在 Premiere 裡用字幕軌樣式一次套）
// 2. FCP7 XML（xmeml）：每張卡是一個文字產生器片段，各層放在不同視訊軌，帶字形、字級、顏色、位置、角度
// 3. 給 sweetice-premiere 面板讀的 JSON：面板可以用 Motion Graphics 範本建立可編輯的圖形
// 研究和取捨寫在 web/docs/premiere-export.md。
import {
  CANVAS,
  COLORS,
  FONTS,
  INNER_SPEC,
  KIND_LABELS,
  ROLE_LABELS,
  RULES,
  SPEC,
  type CheckOptions, checkCards,
  defaultAngle,
  defaultColor,
  defaultFontSize,
  defaultPosition,
  sortCards,
  type BigUse,
  type Card,
  type CardKind,
  type Position,
  type Role,
  type VarietyType,
  type Violation,
} from "./cards";
import { type ShortLook, cardLook } from "./shortStyle";
import { type FrameRate, type RateInfo, framesToTimecode, rateInfo, secondsToFrames } from "./timecode";
import { cuesToSrt } from "./transcribe";
import { type ZipEntry, makeZip } from "./zip";

export type OutputFile = { name: string; content: string };

// ---- 分層 ----

/** 字卡分在哪一層。小字依角色分層時會是 dialog-host 這種 */
export type LayerKey = "dialog" | `dialog-${Role}` | "inner" | "big" | "label" | "variety";

export type Layer = {
  key: LayerKey;
  /** 給人看的名字，也用在 Premiere 的軌道名稱 */
  label: string;
  /** 檔名用的英文代號 */
  slug: string;
  /** 同一層裡時間重疊的卡會分到不同的子軌，每個子軌裡的卡都不重疊 */
  tracks: Card[][];
};

const ROLE_ORDER: Role[] = ["host", "second", "third", "other"];

export function layerKeyOf(card: Card, splitRoles: boolean): LayerKey {
  if (card.kind === "dialog") return splitRoles ? `dialog-${card.role ?? "host"}` : "dialog";
  if (card.kind === "variety" && card.varietyType === "inner") return "inner";
  return card.kind;
}

/** 有兩個以上角色時才依角色分層 */
export function hasMultipleRoles(cards: Card[]): boolean {
  return new Set(cards.filter((c) => c.kind === "dialog").map((c) => c.role ?? "host")).size > 1;
}

/** 把時間重疊的卡分到不同子軌（先放得下的就放，最少子軌數） */
export function packTracks(cards: Card[]): Card[][] {
  const tracks: Card[][] = [];
  for (const c of sortCards(cards)) {
    const t = tracks.find((tr) => tr[tr.length - 1].end <= c.start + 1e-9);
    if (t) t.push(c);
    else tracks.push([c]);
  }
  return tracks;
}

/** 依由下到上的軌道順序分層：小字（依角色）、內心話、大字、人物標籤、花字 */
export function buildLayers(cards: Card[], splitRoles = hasMultipleRoles(cards)): Layer[] {
  const order: { key: LayerKey; label: string; slug: string }[] = [
    ...(splitRoles
      ? ROLE_ORDER.map((r) => ({ key: `dialog-${r}` as LayerKey, label: `${KIND_LABELS.dialog}（${ROLE_LABELS[r]}）`, slug: `dialog-${r}` }))
      : [{ key: "dialog" as LayerKey, label: KIND_LABELS.dialog, slug: "dialog" }]),
    { key: "inner", label: "內心話", slug: "inner" },
    { key: "big", label: KIND_LABELS.big, slug: "big" },
    { key: "label", label: KIND_LABELS.label, slug: "label" },
    { key: "variety", label: KIND_LABELS.variety, slug: "variety" },
  ];
  const groups = new Map<LayerKey, Card[]>();
  for (const c of cards) {
    const k = layerKeyOf(c, splitRoles);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(c);
  }
  return order.filter((o) => groups.get(o.key)?.length).map((o) => ({ ...o, tracks: packTracks(groups.get(o.key)!) }));
}

// ---- 1. 每一層一份 SRT ----

export type SrtExportOptions = {
  /** 檔名前面加的字，例如影片名稱 */
  baseName?: string;
  /** 小字是否依角色各一份；不填時有兩個以上角色才分 */
  splitRoles?: boolean;
};

function safeBase(name: string | undefined): string {
  const b = (name ?? "").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").trim();
  return b ? `${b}_` : "";
}

/**
 * 每一層各匯出一份 SRT。同一層裡時間重疊的卡（例如兩人同時說話）會分到 -2、-3 的檔案，
 * 因為 Premiere 一條字幕軌上的字幕不能疊在一起。
 */
export function exportLayerSrts(cards: Card[], opt: SrtExportOptions = {}): OutputFile[] {
  const base = safeBase(opt.baseName);
  const files: OutputFile[] = [];
  buildLayers(cards, opt.splitRoles ?? hasMultipleRoles(cards)).forEach((layer, li) => {
    layer.tracks.forEach((track, ti) => {
      const n = String(li + 1).padStart(2, "0");
      files.push({ name: `${base}${n}-${layer.slug}${ti ? `-${ti + 1}` : ""}.srt`, content: cuesToSrt(track) });
    });
  });
  return files;
}

// ---- 樣式（XML 和 JSON 共用） ----

export type CardStyle = {
  /** 建議的 Motion Graphics 範本代號，面板用它找對應的 .mogrt */
  template: string;
  fontFamily: string;
  fontStyle: string;
  postScriptName: string;
  fontWeight: number;
  /** 像素，以 1080×1920 計 */
  fontSize: number;
  color: string;
  /** 文件寫的效果，原文 */
  effect: string;
  shadow?: { kind: "soft" | "hard"; color: string };
  stroke?: { color: string; width: number };
  box?: { color: string; opacity: number; rounded: boolean };
  angle: number;
  position: Position;
};

export function styleKeyOf(card: Card): string {
  if (card.kind === "dialog") return `dialog-${card.role ?? "host"}`;
  if (card.kind === "big") return card.bigUse === "title" ? "big-title" : "big";
  if (card.kind === "variety") return card.varietyType === "inner" ? "inner" : "variety";
  return card.kind;
}

const SHOW_FONTS = {
  sans: { family: "Noto Sans TC", style: "Black", postScript: "NotoSansTC-Black" },
  serif: { family: "Noto Serif TC", style: "Black", postScript: "NotoSerifTC-Black" },
} as const;

/**
 * 依 Audit 網頁版的短影片風格（shortStyle.ts）算樣式：使用者在第 2 步改過的字級、位置都會帶過來。
 * 節目短片用思源黑體／宋體的 Google 版名稱（Noto Sans TC、Noto Serif TC），是看畫面推測的。
 */
function styleFromLook(card: Card, roles: boolean, look: ShortLook): CardStyle {
  const l = cardLook(card, look, { roles });
  const show = look.style === "show";
  const font = show ? SHOW_FONTS[l.font] : { family: FONTS.family, style: l.fontWeight >= 900 ? FONTS.heavy.style : FONTS.bold.style, postScript: l.fontWeight >= 900 ? FONTS.heavy.postScript : FONTS.bold.postScript };
  const key = styleKeyOf(card).replace(/-(host|second|third|other)$/, "");
  const effects: string[] = [];
  if (l.shadow === "soft") effects.push("深色柔邊陰影");
  if (l.shadow === "hard") effects.push("黑色硬陰影");
  if (l.stroke) effects.push(`黑色描邊 ${l.stroke}px`);
  if (l.box) effects.push(`${l.box.color.toUpperCase() === COLORS.white ? "白" : "黑"}色${l.box.radius ? "圓角" : ""}底框 ${Math.round(l.box.opacity * 100)}%`);
  if (l.letterSpacing) effects.push("字距拉開");
  const st: CardStyle = {
    template: `${show ? "subtitle-show" : "subtitle"}-${key}`,
    fontFamily: font.family,
    fontStyle: font.style,
    postScriptName: font.postScript,
    fontWeight: l.fontWeight,
    fontSize: Math.round(l.fontSize),
    color: l.color,
    effect: effects.join("，") || "無",
    angle: l.angle,
    position: { x: l.x, y: l.y },
  };
  if (l.shadow) st.shadow = { kind: l.shadow, color: COLORS.black };
  if (l.stroke) st.stroke = { color: COLORS.black, width: l.stroke };
  if (l.box) st.box = { color: l.box.color, opacity: l.box.opacity, rounded: l.box.radius > 0 };
  return st;
}

/** 依文件規格算出一張卡的樣式；roles 表示這支片用了角色分色（底框加深到 50%）。給了 look 就照 Audit 網頁版的短影片風格 */
export function styleOf(card: Card, roles = false, look?: ShortLook): CardStyle {
  if (look) return styleFromLook(card, roles, look);
  const isInner = card.kind === "variety" && card.varietyType === "inner";
  const font = isInner ? INNER_SPEC.font : SPEC[card.kind].font;
  const base = {
    template: `subtitle-${styleKeyOf(card).replace(/-(host|second|third|other)$/, "")}`,
    fontFamily: FONTS.family,
    fontStyle: font.style,
    postScriptName: font.postScript,
    fontWeight: font.weight,
    fontSize: defaultFontSize(card),
    color: defaultColor(card),
    angle: defaultAngle(card),
    position: defaultPosition(card),
  };
  if (isInner) return { ...base, effect: "白底深字，水平，加括號", box: { color: INNER_SPEC.background, opacity: 1, rounded: false } };
  if (card.kind === "dialog")
    return {
      ...base,
      effect: roles ? "輕微陰影，黑色圓角底框 50%（角色分色時加深）" : SPEC.dialog.effect,
      shadow: { kind: "soft", color: COLORS.black },
      box: { color: COLORS.black, opacity: roles ? RULES.dialogBoxOpacityWithRoles : RULES.dialogBoxOpacity, rounded: true },
    };
  if (card.kind === "variety") return { ...base, effect: SPEC.variety.effect, stroke: { color: COLORS.black, width: 10 } };
  return { ...base, effect: SPEC[card.kind].effect, shadow: { kind: "hard", color: COLORS.black } };
}

/** 兩人同時說話時：先說的放上行（y 1290），後說的放下行（y 1400）。回傳每張小字卡的位置 */
export function dialogPositions(cards: Card[]): Map<string, Position> {
  const out = new Map<string, Position>();
  const dialogs = sortCards(cards.filter((c) => c.kind === "dialog"));
  dialogs.forEach((d, i) => {
    if (d.position) return;
    // 和後面某一句重疊，而且自己比較早開始：放上行；比較晚的那句留在原本的小字位置（下行）
    if (dialogs.slice(i + 1).some((x) => x.start < d.end && d.start < x.end)) out.set(d.id, { x: SPEC.dialog.position.x, y: RULES.twoLineUpperY });
  });
  return out;
}

// ---- 2. FCP7 XML ----

export type XmlExportOptions = {
  frameRate: FrameRate;
  /** 短影片風格（字級、位置、底框）；不給就照《短影片字幕標準》 */
  look?: ShortLook;
  sequenceName?: string;
  width?: number;
  height?: number;
  splitRoles?: boolean;
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return { r: 255, g: 255, b: 255 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const rateXml = (r: RateInfo, indent: string) => `${indent}<rate>\n${indent}  <timebase>${r.timebase}</timebase>\n${indent}  <ntsc>${r.ntsc ? "TRUE" : "FALSE"}</ntsc>\n${indent}</rate>`;

const param = (id: string, name: string, value: string, extra = "") =>
  `<parameter><parameterid>${id}</parameterid><name>${name}</name>${extra}<value>${value}</value></parameter>`;

/**
 * 匯出 FCP7 XML（xmeml 第 4 版）。每張卡是一個「Text」文字產生器片段，各層各占一條（或幾條）視訊軌。
 * 帶過去的：文字、時間、字形、字級、粗細、顏色、置中、位置（origin）、花字的旋轉角度。
 * 帶不過去的：陰影、描邊、底框（FCP7 的 Text 產生器本來就沒有這些欄位），要在 Premiere 裡補。
 * 位置換算方式（以畫面中心為 0、寬高為 1）沒有在真的 Premiere 裡驗證過，見說明文件。
 */
export function exportFcpXml(input: Card[], opt: XmlExportOptions): string {
  const r = rateInfo(opt.frameRate);
  const W = opt.width ?? CANVAS.width;
  const H = opt.height ?? CANVAS.height;
  const sx = W / CANVAS.width;
  const sy = H / CANVAS.height;
  const cards = sortCards(input);
  const roles = hasMultipleRoles(cards);
  const twoLine = opt.look?.style === "show" ? new Map<string, Position>() : dialogPositions(cards);
  const layers = buildLayers(cards, opt.splitRoles ?? roles);
  const toF = (s: number) => secondsToFrames(s, opt.frameRate);
  const seqEnd = Math.max(0, ...cards.map((c) => toF(c.end)));
  const name = opt.sequenceName?.trim() || "Audit 網頁版字卡";

  let clipNo = 0;
  const trackXml: string[] = [];
  for (const layer of layers) {
    layer.tracks.forEach((track, ti) => {
      const items = track.map((c) => {
        clipNo++;
        const st = styleOf(c, roles, opt.look);
        const pos = c.position ?? twoLine.get(c.id) ?? st.position;
        const start = toF(c.start);
        const end = Math.max(start + 1, toF(c.end));
        const len = end - start;
        const { r: red, g, b } = hexToRgb(st.color);
        // origin：以畫面中心為 (0,0)，往右往下為正，單位是畫面寬高（假設，未在 Premiere 驗證）
        const ox = ((pos.x * sx - W / 2) / W).toFixed(4);
        const oy = ((pos.y * sy - H / 2) / H).toFixed(4);
        const bold = st.fontWeight >= 700;
        const params = [
          param("str", "Text", esc(c.text)),
          param("fontname", "Font", esc(st.fontFamily)),
          param("fontsize", "Size", String(Math.round(st.fontSize * sy)), "<valuemin>0</valuemin><valuemax>1000</valuemax>"),
          param(
            "fontstyle",
            "Style",
            bold ? "2" : "1",
            "<valuemin>1</valuemin><valuemax>4</valuemax><valuelist><valueentry><name>Plain</name><value>1</value></valueentry><valueentry><name>Bold</name><value>2</value></valueentry><valueentry><name>Italic</name><value>3</value></valueentry><valueentry><name>Bold/Italic</name><value>4</value></valueentry></valuelist>",
          ),
          param("fontalign", "Alignment", "2", "<valuemin>1</valuemin><valuemax>3</valuemax><valuelist><valueentry><name>Left</name><value>1</value></valueentry><valueentry><name>Center</name><value>2</value></valueentry><valueentry><name>Right</name><value>3</value></valueentry></valuelist>"),
          `<parameter><parameterid>fontcolor</parameterid><name>Font Color</name><value><alpha>255</alpha><red>${red}</red><green>${g}</green><blue>${b}</blue></value></parameter>`,
          `<parameter><parameterid>origin</parameterid><name>Origin</name><value><horiz>${ox}</horiz><vert>${oy}</vert></value></parameter>`,
        ];
        const motion = st.angle
          ? `
            <filter>
              <effect>
                <name>Basic Motion</name>
                <effectid>basic</effectid>
                <effectcategory>motion</effectcategory>
                <effecttype>motion</effecttype>
                <mediatype>video</mediatype>
                ${param("rotation", "Rotation", String(st.angle), "<valuemin>-8640</valuemin><valuemax>8640</valuemax>")}
              </effect>
            </filter>`
          : "";
        return `          <generatoritem id="card-${clipNo}">
            <name>${esc(c.text)}</name>
            <enabled>TRUE</enabled>
            <duration>${len}</duration>
${rateXml(r, "            ")}
            <start>${start}</start>
            <end>${end}</end>
            <in>0</in>
            <out>${len}</out>
            <effect>
              <name>Text</name>
              <effectid>Text</effectid>
              <effectcategory>Text</effectcategory>
              <effecttype>generator</effecttype>
              <mediatype>video</mediatype>
              ${params.join("\n              ")}
            </effect>${motion}
            <comments><mastercomment1>${esc(`${layer.label}｜${c.id}`)}</mastercomment1></comments>
          </generatoritem>`;
      });
      trackXml.push(`        <track>
          <name>${esc(layer.label + (ti ? ` ${ti + 1}` : ""))}</name>
          <enabled>TRUE</enabled>
          <locked>FALSE</locked>
${items.join("\n")}
        </track>`);
    });
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="sequence-1">
    <name>${esc(name)}</name>
    <duration>${seqEnd}</duration>
${rateXml(r, "    ")}
    <timecode>
${rateXml(r, "      ")}
      <string>${framesToTimecode(0, opt.frameRate)}</string>
      <frame>0</frame>
      <displayformat>${r.dropFrame ? "DF" : "NDF"}</displayformat>
    </timecode>
    <media>
      <video>
        <format>
          <samplecharacteristics>
${rateXml(r, "            ")}
            <width>${W}</width>
            <height>${H}</height>
            <pixelaspectratio>square</pixelaspectratio>
            <fielddominance>none</fielddominance>
          </samplecharacteristics>
        </format>
${trackXml.join("\n")}
      </video>
      <audio></audio>
    </media>
  </sequence>
</xmeml>
`;
}

// ---- 3. 給 sweetice-premiere 面板的 JSON ----

export const PANEL_FORMAT = "subtitle-cards";
export const PANEL_VERSION = 1;

export type PanelCard = {
  id: string;
  kind: CardKind;
  text: string;
  /** 秒數（原始值，未對齊影格） */
  start: number;
  end: number;
  /** 對齊影格後的格數，從 0 開始；end 是第一個不顯示的格 */
  startFrame: number;
  endFrame: number;
  startTimecode: string;
  endTimecode: string;
  /** 由下往上數第幾條軌（0 起算），對應 tracks 陣列 */
  track: number;
  /** 對應 styles 的鍵 */
  style: string;
  role?: Role;
  speaker?: string;
  bigUse?: BigUse;
  varietyType?: VarietyType;
  /** 這張卡實際要用的值（已套上預設與手動調整） */
  color: string;
  fontSize: number;
  angle: number;
  position: Position;
  /** 位置除以畫布寬高，0–1 */
  positionNormalized: Position;
};

export type PanelDoc = {
  format: typeof PANEL_FORMAT;
  version: typeof PANEL_VERSION;
  generator: string;
  canvas: { width: number; height: number };
  frameRate: { fps: number; timebase: number; ntsc: boolean; dropFrame: boolean; num: number; den: number };
  usesRoleColors: boolean;
  tracks: { index: number; layer: LayerKey; name: string }[];
  styles: Record<string, CardStyle>;
  cards: PanelCard[];
  checks: Violation[];
};

export type PanelExportOptions = { frameRate: FrameRate; splitRoles?: boolean; look?: ShortLook; dialogMax?: CheckOptions["dialogMax"] };

export function exportPanelJson(input: Card[], opt: PanelExportOptions): PanelDoc {
  const r = rateInfo(opt.frameRate);
  const cards = sortCards(input);
  const roles = hasMultipleRoles(cards);
  const look = opt.look;
  const twoLine = look?.style === "show" ? new Map<string, Position>() : dialogPositions(cards);
  const layers = buildLayers(cards, opt.splitRoles ?? roles);
  const tracks: PanelDoc["tracks"] = [];
  const trackOf = new Map<string, number>();
  for (const layer of layers) {
    layer.tracks.forEach((t, ti) => {
      const index = tracks.length;
      tracks.push({ index, layer: layer.key, name: layer.label + (ti ? ` ${ti + 1}` : "") });
      for (const c of t) trackOf.set(c.id, index);
    });
  }
  const styles: Record<string, CardStyle> = {};
  const out: PanelCard[] = cards.map((c) => {
    const key = styleKeyOf(c);
    const base = styleOf({ ...c, color: undefined, position: undefined, angle: undefined }, roles, look);
    if (!styles[key]) styles[key] = base;
    const st = styleOf(c, roles, look);
    const position = c.position ?? twoLine.get(c.id) ?? st.position;
    const startFrame = secondsToFrames(c.start, opt.frameRate);
    const endFrame = Math.max(startFrame + 1, secondsToFrames(c.end, opt.frameRate));
    const pc: PanelCard = {
      id: c.id,
      kind: c.kind,
      text: c.text,
      start: c.start,
      end: c.end,
      startFrame,
      endFrame,
      startTimecode: framesToTimecode(startFrame, opt.frameRate),
      endTimecode: framesToTimecode(endFrame, opt.frameRate),
      track: trackOf.get(c.id) ?? 0,
      style: key,
      color: st.color,
      fontSize: st.fontSize,
      angle: st.angle,
      position,
      positionNormalized: { x: round4(position.x / CANVAS.width), y: round4(position.y / CANVAS.height) },
    };
    if (c.role) pc.role = c.role;
    if (c.speaker) pc.speaker = c.speaker;
    if (c.bigUse) pc.bigUse = c.bigUse;
    if (c.varietyType) pc.varietyType = c.varietyType;
    return pc;
  });
  return {
    format: PANEL_FORMAT,
    version: PANEL_VERSION,
    generator: "字幕台",
    canvas: { width: CANVAS.width, height: CANVAS.height },
    frameRate: { fps: r.fps, timebase: r.timebase, ntsc: r.ntsc, dropFrame: r.dropFrame, num: r.num, den: r.den },
    usesRoleColors: roles,
    tracks,
    styles,
    cards: out,
    checks: checkCards(cards, look ? { style: look.style, dialogPosition: { x: CANVAS.width / 2, y: look.dialogY }, dialogMax: opt.dialogMax } : {}),
  };
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** 檢查一份 JSON 是否符合面板格式，回傳問題清單（空陣列表示沒問題）。面板讀檔時也可以照這個規則檢查 */
export function validatePanelDoc(doc: unknown): string[] {
  const errs: string[] = [];
  const d = doc as Partial<PanelDoc> | null;
  if (!d || typeof d !== "object") return ["不是 JSON 物件"];
  if (d.format !== PANEL_FORMAT) errs.push(`format 應該是 ${PANEL_FORMAT}`);
  if (d.version !== PANEL_VERSION) errs.push(`version 應該是 ${PANEL_VERSION}`);
  if (!d.canvas || !(d.canvas.width > 0) || !(d.canvas.height > 0)) errs.push("canvas 缺寬高");
  const fr = d.frameRate;
  if (!fr || !(fr.timebase > 0) || typeof fr.ntsc !== "boolean" || !(fr.num > 0) || !(fr.den > 0)) errs.push("frameRate 不完整");
  if (!Array.isArray(d.tracks)) errs.push("tracks 應該是陣列");
  if (!d.styles || typeof d.styles !== "object") errs.push("styles 應該是物件");
  if (!Array.isArray(d.cards)) return [...errs, "cards 應該是陣列"];
  const kinds: CardKind[] = ["dialog", "big", "label", "variety"];
  d.cards.forEach((c, i) => {
    const at = `cards[${i}]`;
    if (typeof c.id !== "string" || !c.id) errs.push(`${at}.id 缺少`);
    if (!kinds.includes(c.kind)) errs.push(`${at}.kind 不認得`);
    if (typeof c.text !== "string") errs.push(`${at}.text 應該是文字`);
    if (!Number.isInteger(c.startFrame) || !Number.isInteger(c.endFrame) || c.endFrame <= c.startFrame) errs.push(`${at} 影格時間不對`);
    if (!/^\d{2}:\d{2}:\d{2}[:;]\d{2}$/.test(c.startTimecode ?? "")) errs.push(`${at}.startTimecode 格式不對`);
    if (!d.styles?.[c.style]) errs.push(`${at}.style 在 styles 裡找不到`);
    if (!d.tracks?.some((t) => t.index === c.track)) errs.push(`${at}.track 在 tracks 裡找不到`);
    if (!/^#[0-9A-F]{6}$/i.test(c.color ?? "")) errs.push(`${at}.color 應該是 #RRGGBB`);
    if (!c.position || typeof c.position.x !== "number" || typeof c.position.y !== "number") errs.push(`${at}.position 缺少`);
  });
  return errs;
}

// ---- 打包 ----

export type BundleOptions = PanelExportOptions & { baseName?: string };

/** 給 zip 裡附的說明 */
function readme(fr: FrameRate): string {
  const r = rateInfo(fr);
  return [
    "Audit 網頁版匯出的 Premiere 檔案",
    "",
    `影格率：${r.fps}${r.dropFrame ? "（drop frame）" : ""}，畫面 1080×1920`,
    "",
    "01-、02- 開頭的 .srt：每一層一份字幕。在 Premiere 選「檔案 > 讀入」，再把字幕拖到時間軸，各自套用字幕軌樣式。",
    "  檔名後面有 -2 的，是同一層裡時間重疊的句子（例如兩人同時說話），要放在另一條字幕軌。",
    "cards.xml：Final Cut Pro 7 XML。用「檔案 > 讀入」打開，會多出一個序列，每張字卡是一段文字。",
    "  陰影、描邊和底框帶不過去，要在 Premiere 裡補；位置和字形請先抽查幾張。",
    "cards.json：給 sweetice-premiere 面板讀的資料，面板可以用 Motion Graphics 範本建立可以改字的圖形。",
    "",
  ].join("\r\n");
}

export function buildPremiereFiles(cards: Card[], opt: BundleOptions): OutputFile[] {
  return [
    ...exportLayerSrts(cards, { baseName: opt.baseName, splitRoles: opt.splitRoles }),
    { name: `${safeBase(opt.baseName)}cards.xml`, content: exportFcpXml(cards, { frameRate: opt.frameRate, sequenceName: opt.baseName, splitRoles: opt.splitRoles, look: opt.look }) },
    { name: `${safeBase(opt.baseName)}cards.json`, content: JSON.stringify(exportPanelJson(cards, { frameRate: opt.frameRate, splitRoles: opt.splitRoles, look: opt.look }), null, 2) + "\n" },
    { name: "README.txt", content: readme(opt.frameRate) },
  ];
}

/** 全部包成一個 zip（store 模式） */
export function buildPremiereZip(cards: Card[], opt: BundleOptions, when?: Date): Uint8Array {
  const entries: ZipEntry[] = buildPremiereFiles(cards, opt);
  return makeZip(entries, when);
}
