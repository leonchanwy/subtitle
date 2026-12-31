// SRT 讀取與輸出，邏輯對應 SubtitleX 的 SubtitleProcessor
import type { Episode } from "./pipeline/types";
import { noBlankRows } from "./twoRows";

export type Subtitle = { id: string; timestamp: string; text: string };

// 常見字幕編碼，依序嘗試（與 SubtitleX 相同順序；utf-16 只在檔案開頭有 BOM 時才用，避免把 Big5 誤判成 utf-16）
const ENCODINGS = ["utf-8", "big5", "gbk", "gb18030", "shift_jis"] as const;

export function decodeFile(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  for (const enc of ENCODINGS) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(bytes);
    } catch {
      // 試下一個編碼
    }
  }
  return new TextDecoder("windows-1252").decode(bytes);
}

export function cleanText(content: string): string {
  return content.replace(/<[^>]+>/g, "").replace(/\{\\an\d\}/g, "");
}

const SRT_PATTERN =
  /(\d+)\s*\n(\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}).*?\n([\s\S]*?)(?=\n+\d+\s*\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}|$)/g;

export function parseSrt(raw: string): Subtitle[] {
  const content = raw.replace(/\r\n/g, "\n").trim();
  const matches: Subtitle[] = [];
  for (const m of content.matchAll(SRT_PATTERN)) {
    matches.push({ id: m[1].trim(), timestamp: m[2].trim(), text: m[3].trim() });
  }
  if (matches.length === 0) {
    for (const block of content.split("\n\n")) {
      const lines = block.trim().split("\n");
      if (lines.length >= 3 && /^\d+$/.test(lines[0]) && lines[1].includes("-->")) {
        matches.push({ id: lines[0].trim(), timestamp: lines[1].trim(), text: lines.slice(2).join("\n") });
      }
    }
  }
  if (matches.length === 0) {
    throw new Error("無法解析 SRT 檔案，請確認檔案格式正確。");
  }
  return uniqueIds(matches, "id");
}

/** 兩個 SRT 接在一起時編號會重複。翻譯、手動修改都用編號認句子，重複的會拿到別句的字：整份重新編號 */
export function uniqueIds<K extends string, T extends Record<K, string>>(rows: T[], key: K): T[] {
  return new Set(rows.map((r) => r[key])).size === rows.length ? rows : rows.map((r, i) => ({ ...r, [key]: String(i + 1) }));
}

export const FAIL_MARKER_ZH = "[翻譯失敗]";
export const FAIL_MARKER_EN = "[Translation failed]";
export const MISSING_MARKER_ZH = "[翻譯缺失]";
export const MISSING_MARKER_EN = "[Translation missing]";

export type Translation = { original: string } & Record<string, string>;
export type FormatType = "bilingual" | "dual_lang" | "single";

export function formatSrt(
  subtitles: Subtitle[],
  translations: (Translation | null | undefined)[],
  formatType: FormatType,
  lang1: string,
  lang2?: string,
  color?: string,
): string {
  const output: string[] = [];
  // CCY 定稿字幕每一行都包一層字色（Premiere 等軟體會讀）
  const paint = (text: string) => (color ? noBlankRows(text).split("\n").map((l) => `<font color=${color}>${l.trim()}</font>`).join("\n") : noBlankRows(text));
  subtitles.forEach((sub, i) => {
    const t: Translation =
      translations[i] ?? ({ original: sub.text, [lang1]: MISSING_MARKER_ZH, [lang2 ?? ""]: MISSING_MARKER_EN } as Translation);
    output.push(`${sub.id}\n${sub.timestamp}`);
    if (formatType === "bilingual") {
      output.push(paint(`${t.original ?? sub.text}\n${t[lang1] ?? MISSING_MARKER_ZH}`));
    } else if (formatType === "dual_lang") {
      output.push(paint(`${t[lang1] ?? MISSING_MARKER_ZH}\n${(lang2 && t[lang2]) ?? MISSING_MARKER_EN}`));
    } else {
      output.push(paint(t[lang1] ?? MISSING_MARKER_ZH));
    }
    output.push("");
  });
  return output.join("\n").trim();
}

/** 每行放什麼時，代表原文（上傳的 SRT 本來的字）的值 */
export const ORIGINAL_ROW = "原文";

/**
 * 使用者自己排每一行放什麼：rows 每一項是 ORIGINAL_ROW 或一種語言，第一項是第一行。
 * 某句沒有翻好就寫缺失標記；給 color 就每行包一層字色（CCY 定稿的深藍字）。
 */
export function formatSrtRows(subtitles: Subtitle[], translations: (Translation | null | undefined)[], rows: string[], color?: string): string {
  const paint = (text: string) => (color ? noBlankRows(text).split("\n").map((l) => `<font color=${color}>${l.trim()}</font>`).join("\n") : noBlankRows(text));
  return subtitles
    .map((sub, i) => {
      const t = translations[i];
      const text = rows.map((r, k) => (r === ORIGINAL_ROW ? (t?.original ?? sub.text) : (t?.[r] ?? (k === 0 ? MISSING_MARKER_ZH : MISSING_MARKER_EN))));
      return `${sub.id}\n${sub.timestamp}\n${paint(text.join("\n"))}\n`;
    })
    .join("\n")
    .trim();
}

export function downloadText(content: string, fileName: string, mime = "text/plain") {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readFileText(file: File): Promise<string> {
  return decodeFile(new Uint8Array(await file.arrayBuffer()));
}

export function baseName(fileName: string): string {
  const i = fileName.lastIndexOf(".");
  return i > 0 ? fileName.slice(0, i) : fileName;
}

// ---------- 頁面之間交接字幕（例如轉好字幕後直接拿去翻譯） ----------

const HANDOFF_KEY = "atsub.handoff";

/**
 * langs：華馬混講時每句講的語言（"zh"、"ms" 或 "en"），順序和字幕一樣。
 * extra.episode：新框架每句一筆的資料（LineRecord），翻譯頁有這份就照鎖定的原文翻，不用 SRT。
 * 分頁的暫存空間不夠時，拿掉各家候選（翻譯用不到）再存一次。
 */
export function handOff(name: string, content: string, preset?: string, langs?: string[], extra?: { episode?: Episode }) {
  const save = (episode?: Episode) => sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ name, content, preset, langs, ...(episode ? { episode } : {}) }));
  try {
    save(extra?.episode);
  } catch {
    try {
      const ep = extra?.episode;
      save(ep ? { ...ep, lines: ep.lines.map((l) => ({ ...l, candidates: [] })) } : undefined);
    } catch {
      // 還是放不下：只交 SRT
      try {
        save(undefined);
      } catch {
        /* ignore */
      }
    }
  }
}

/** 交接資料裡的 Episode 看起來對不對（只檢查翻譯頁會用到的欄位） */
export function isEpisode(v: unknown): v is Episode {
  const e = v as Episode | null;
  return !!e && typeof e === "object" && Array.isArray(e.lines) && e.lines.every((l) => !!l && typeof l.id === "string" && typeof l.source === "string" && typeof l.start === "number" && typeof l.end === "number");
}

export type Handoff = { file: File; preset?: string; langs?: ("zh" | "ms" | "en")[]; episode?: Episode };

/** 有沒有還沒取走的（只看，不取） */
export function hasHandoff(): boolean {
  try {
    return sessionStorage.getItem(HANDOFF_KEY) !== null;
  } catch {
    return false;
  }
}

/** 取出交接的字幕檔，取一次就清掉；preset 是上一步用的斷句風格（例如 ccy-long） */
export function takeHandoff(): Handoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(HANDOFF_KEY);
    const { name, content, preset, langs, episode } = JSON.parse(raw) as { name: string; content: string; preset?: string; langs?: unknown; episode?: unknown };
    if (typeof content !== "string" || !content) return null;
    const file = new File([content], typeof name === "string" && name ? name : "subtitle.srt", { type: "text/plain" });
    const okLangs = Array.isArray(langs) && langs.every((l) => l === "zh" || l === "ms" || l === "en") ? (langs as ("zh" | "ms" | "en")[]) : undefined;
    return { file, preset: typeof preset === "string" ? preset : undefined, langs: okLangs, ...(isEpisode(episode) ? { episode } : {}) };
  } catch {
    return null;
  }
}
