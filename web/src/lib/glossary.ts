// 專有名詞表：每個斷句風格各有一份，分組存在瀏覽器裡。
// 每組是一段文字，一行一個詞。一行的完整寫法是「聽錯1／聽錯2=正確寫法 | 馬來文」：
// - 只寫詞：交給轉錄服務優先辨認，Claude 校對時照這個寫法。
// - 「聽錯=正確」：字幕裡出現聽錯的寫法會直接換成正確寫法，聽錯的可以用／分開寫好幾個。
// - 「| 馬來文」：翻譯和交片前檢查會照這個馬來文寫法；沒寫就不指定。
// 名單檔（JSON、CSV）的格式說明在 web/docs/glossary-format.md。
import { parseKeywordRules } from "./exactsub";
import { type PresetId, migrateLegacyKey } from "./presets";

export type GlossaryGroup = "people" | "brands" | "malaysia" | "other";
export type Glossary = Record<GlossaryGroup, string>;

export const GROUP_LABELS: Record<GlossaryGroup, { title: string; hint: string }> = {
  people: { title: "主持人和固定來賓", hint: "人名，可以寫成「小明 | Ming」；來賓照英文名的兩邊寫一樣" },
  brands: { title: "公司和品牌", hint: "節目、公司、店名、App" },
  malaysia: { title: "馬來西亞專有名詞", hint: "地名、民族、食物、交通、貨幣" },
  other: { title: "其他", hint: "常被聽錯的詞，可以寫成「聽錯=正確」" },
};
export const GROUPS = Object.keys(GROUP_LABELS) as GlossaryGroup[];

const EMPTY: Glossary = { people: "", brands: "", malaysia: "", other: "" };

// CCY 的預設名單：節目名和主持人的中馬對照取自 Leon 的「長影片字幕標準」，其他是 CCY 定稿字幕裡出現的公開名稱
const CCY: Glossary = {
  people: ["小胖 | Lim Li"].join("\n"),
  brands: ["西西歪 | CCY", "CCWhy=西西歪", "種族奇事 | Kisah Pelik Kaum", "CCY", "ZUS", "Grab", "WhatsApp", "LINE"].join("\n"),
  malaysia: "",
  other: "",
};

export function defaultGlossary(id: PresetId): Glossary {
  // 短片也是同一個團隊的節目：沒有帶節目名，「種族奇事」常常聽錯
  return id === "long" ? { ...EMPTY } : { ...CCY };
}

// ---------- 一個詞的完整資訊 ----------

export interface GlossaryEntry {
  group: GlossaryGroup;
  /** 正確的中文寫法（或節目裡固定用的英文寫法） */
  zh: string;
  /** 馬來文寫法；空字串表示和中文一樣、不另外指定 */
  ms: string;
  /** 常被聽錯的寫法，可以有好幾個 */
  misheard: string[];
}

const MS_SEP = /\s*[|｜\t]\s*/;
const MISHEARD_SEP = /[／/;；]/;

/** 讀一行：「聽錯1／聽錯2=正確寫法 | 馬來文」，舊的「詞」和「聽錯=正確」照樣能讀；空行和 # 開頭的說明回傳 null */
export function parseEntryLine(raw: string): Omit<GlossaryEntry, "group"> | null {
  const line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  let left = line;
  let ms = "";
  const m = MS_SEP.exec(line);
  if (m) {
    left = line.slice(0, m.index).trim();
    ms = line.slice(m.index + m[0].length).trim();
  }
  let zh = left;
  let misheard: string[] = [];
  const sep = ["=>", "->", "="].find((s) => left.includes(s));
  if (sep) {
    const i = left.indexOf(sep);
    zh = left.slice(i + sep.length).trim();
    misheard = left
      .slice(0, i)
      .split(MISHEARD_SEP)
      .map((x) => x.trim())
      .filter((x) => x && x !== zh);
  }
  if (!zh) return null;
  return { zh, ms, misheard: [...new Set(misheard)] };
}

/** 寫回一行，和 parseEntryLine 互為反向 */
export function formatEntryLine(e: Pick<GlossaryEntry, "zh" | "ms" | "misheard">): string {
  const left = e.misheard.length ? `${e.misheard.join("／")}=${e.zh}` : e.zh;
  return e.ms ? `${left} | ${e.ms}` : left;
}

/** 整份表拆成一個一個的詞 */
export function glossaryEntries(g: Glossary): GlossaryEntry[] {
  return GROUPS.flatMap((group) =>
    (g[group] ?? "")
      .split(/\r\n|\r|\n/)
      .map(parseEntryLine)
      .filter((e): e is Omit<GlossaryEntry, "group"> => e !== null)
      .map((e) => ({ group, ...e })),
  );
}

/** 判斷兩個詞是不是同一個：前後空白和英文大小寫不算 */
export const entryKey = (zh: string) => zh.trim().toLowerCase();

// ---------- 存在瀏覽器 ----------

const key = (id: string) => `atsub.glossary.${id}`;
const STORE_VERSION = 2;

// 舊版的預設內容，用來判斷使用者有沒有改過
const OLD_CCY_PAIRS = ["西西歪 | CCY", "小胖 | Lim Li", "種族奇事 | Kisah Pelik Kaum"].join("\n");
const OLD_CCY_MALAYSIA = [
  "RM", "LRT", "MRT", "馬來西亞", "吉隆坡", "馬來人", "華人", "印度人", "嘛嘛", "椰漿飯", "雙威",
  "東馬", "沙巴", "沙拉越", "Sabah", "Sarawak", "Kuching", "Sibu", "Bintulu", "Niah", "Miri", "Limbang",
  "Long San", "Long Sukang", "Sarikei", "Telok Melano", "Kota Kinabalu", "Kudat", "Sandakan", "Tawau",
  "Semporna", "Kundasang", "Gunung Kinabalu", "Uma Belor", "Bidayuh", "Iban", "Melanau", "Kayan", "Kenyah",
  "Lun Bawang", "Dusun", "Rungus", "Orang Sungai", "Bajau",
].join("\n");

const sameText = (a: string, b: string) =>
  a
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n") === b;

/**
 * 把舊版的存檔轉成新格式：
 * - 舊的「中馬對照表」（pairs）每一行搬進其他組：已經有這個詞就補上馬來文，沒有就照預設名單的組別放，其他放進「主持人和固定來賓」。
 *   使用者原本就寫了不同馬來文的詞，保留使用者寫的。
 * - 「馬來西亞專有名詞」如果還是舊的預設內容（沒改過）就清空；改過的照樣保留。
 */
export function migrateGlossary(id: PresetId, saved: Record<string, unknown>): Glossary {
  const text = (k: string) => (typeof saved[k] === "string" ? (saved[k] as string) : "");
  const g: Glossary = { people: text("people"), brands: text("brands"), malaysia: text("malaysia"), other: text("other") };
  if (id === "ccy-long" && sameText(g.malaysia, OLD_CCY_MALAYSIA)) g.malaysia = "";
  // 最早的版本沒有對照表，那時 CCY 會自動補上預設的對照
  const pairsText = typeof saved.pairs === "string" ? saved.pairs : id === "ccy-long" ? OLD_CCY_PAIRS : "";
  const defaults = glossaryEntries(defaultGlossary(id));
  const existing = new Map(glossaryEntries(g).map((e) => [entryKey(e.zh), e]));
  const incoming: GlossaryEntry[] = parsePairs(pairsText)
    .map(([zh, ms]) => ({
      group: defaults.find((d) => entryKey(d.zh) === entryKey(zh))?.group ?? ("people" as GlossaryGroup),
      zh,
      ms,
      misheard: [],
    }))
    .filter((e) => {
      const old = existing.get(entryKey(e.zh));
      return !(old && old.ms && old.ms !== e.ms);
    });
  return mergeEntries(g, incoming, "merge").glossary;
}

export function loadGlossary(id: PresetId): Glossary {
  // 舊版「短影片」（short）的名單搬到節目短片
  migrateLegacyKey(id, key);
  try {
    const v = localStorage.getItem(key(id));
    if (v) {
      const saved = JSON.parse(v) as Record<string, unknown>;
      if (saved && typeof saved === "object") {
        if (saved.v === STORE_VERSION) {
          const s = (k: GlossaryGroup) => (typeof saved[k] === "string" ? (saved[k] as string) : "");
          return { people: s("people"), brands: s("brands"), malaysia: s("malaysia"), other: s("other") };
        }
        // 舊版的存檔：轉成新格式後馬上存回去
        const g = migrateGlossary(id, saved);
        saveGlossary(id, g);
        return g;
      }
    }
  } catch {
    // 用預設值
  }
  return defaultGlossary(id);
}

export function saveGlossary(id: PresetId, g: Glossary | null) {
  try {
    if (g) {
      const out: Record<string, unknown> = { v: STORE_VERSION };
      for (const k of GROUPS) out[k] = g[k] ?? "";
      localStorage.setItem(key(id), JSON.stringify(out));
    } else localStorage.removeItem(key(id));
  } catch {
    // 存不了就算了
  }
}

// ---------- 給轉錄、校對、翻譯用 ----------

/** 一行「中文 | 馬來文」（也接受全形｜和 tab）；只寫一邊就兩邊一樣 */
export function parsePairs(text: string): [string, string][] {
  return text
    .split("\n")
    .map((l) => l.split(/\s*[|｜\t]\s*/).map((x) => x.trim()))
    .filter((p) => p[0])
    .map((p) => [p[0], p[1] || p[0]] as [string, string]);
}

/** 這一集的人名：逗號、頓號或換行分隔；可以寫成「中文名|馬來文名」。同一個名字填兩次只算一個 */
export function episodeNames(raw: string): string[] {
  return [...new Set(episodePairs(raw).map(([zh]) => zh))];
}

export function episodePairs(raw: string): [string, string][] {
  return parsePairs(raw.split(/[,，、\n]/).join("\n"));
}

/** 中馬對照：表上寫了馬來文的詞，加上這集的人名 */
export function glossaryPairs(g: Glossary, names = ""): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const e of glossaryEntries(g)) {
    if (!e.ms || seen.has(entryKey(e.zh))) continue;
    seen.add(entryKey(e.zh));
    out.push([e.zh, e.ms]);
  }
  return [...out, ...episodePairs(names)];
}

/** 合併成一份規則：取代表（聽錯 → 正確）+ 要保留的詞 + 全部的正確寫法 */
export function glossaryRules(g: Glossary, extraNames: string[] = []) {
  const lines = glossaryEntries(g).flatMap((e) => (e.misheard.length ? e.misheard.map((m) => `${m}=${e.zh}`) : [e.zh]));
  const rules = parseKeywordRules([...lines, ...extraNames].join("\n"));
  const keepTerms = [...new Set(rules.keepTerms)];
  const terms = [...new Set([...keepTerms, ...rules.replacements.map(([, to]) => to)])];
  return { replacements: rules.replacements, keepTerms, terms };
}

export function countTerms(g: Glossary): number {
  return glossaryRules(g).terms.length;
}

// ---------- 合併、取代 ----------

export type ImportMode = "merge" | "replace";

export interface MergeResult {
  glossary: Glossary;
  added: number;
  updated: number;
  removed: number;
}

/** 同一個詞出現好幾次就併成一個：馬來文以後面有寫的為準，聽錯的寫法全部留下 */
export function dedupeEntries(list: GlossaryEntry[]): GlossaryEntry[] {
  const map = new Map<string, GlossaryEntry>();
  for (const e of list) {
    const k = entryKey(e.zh);
    const old = map.get(k);
    if (!old) map.set(k, { ...e, misheard: [...new Set(e.misheard)] });
    else map.set(k, { ...old, ms: e.ms || old.ms, misheard: [...new Set([...old.misheard, ...e.misheard])] });
  }
  return [...map.values()];
}

const sameEntry = (a: GlossaryEntry, b: GlossaryEntry) =>
  a.ms === b.ms && a.misheard.length === b.misheard.length && a.misheard.every((m) => b.misheard.includes(m));

/**
 * 把名單併進表裡。
 * - merge（合併）：已經有的詞就地更新（名單有寫馬來文就用名單的，聽錯的寫法合在一起），沒有的加在該組最後。原本的說明行和順序不動。
 * - replace（取代）：名單裡有出現的組別整組換掉，名單裡沒有的組別不動。
 * 同一個詞不會重複加：別組已經有的詞就在那一組更新。
 */
export function mergeEntries(g: Glossary, incomingRaw: GlossaryEntry[], mode: ImportMode): MergeResult {
  const incoming = dedupeEntries(incomingRaw);
  const before = glossaryEntries(g);
  const base: Glossary = { ...EMPTY, ...g };
  if (mode === "replace") for (const grp of new Set(incoming.map((e) => e.group))) base[grp] = "";

  const lines: Record<GlossaryGroup, string[]> = { people: [], brands: [], malaysia: [], other: [] };
  const where = new Map<string, { group: GlossaryGroup; i: number; entry: GlossaryEntry }>();
  for (const grp of GROUPS) {
    lines[grp] = base[grp] ? base[grp].split(/\r\n|\r|\n/) : [];
    lines[grp].forEach((l, i) => {
      const e = parseEntryLine(l);
      if (e && !where.has(entryKey(e.zh))) where.set(entryKey(e.zh), { group: grp, i, entry: { group: grp, ...e } });
    });
  }
  for (const inc of incoming) {
    const k = entryKey(inc.zh);
    const hit = where.get(k);
    if (hit) {
      // 只差大小寫、名單又說舊的寫法是錯的（Youtube=YouTube）：改成名單的寫法
      const zh = inc.zh !== hit.entry.zh && inc.misheard.includes(hit.entry.zh) ? inc.zh : hit.entry.zh;
      const merged: GlossaryEntry = { ...hit.entry, zh, ms: inc.ms || hit.entry.ms, misheard: [...new Set([...hit.entry.misheard, ...inc.misheard])] };
      if (!sameEntry(merged, hit.entry)) {
        lines[hit.group][hit.i] = formatEntryLine(merged);
        hit.entry = merged;
      }
    } else {
      const arr = lines[inc.group];
      while (arr.length && !arr[arr.length - 1].trim()) arr.pop();
      arr.push(formatEntryLine(inc));
      where.set(k, { group: inc.group, i: arr.length - 1, entry: inc });
    }
  }
  const glossary = Object.fromEntries(GROUPS.map((grp) => [grp, lines[grp].join("\n")])) as Glossary;

  const beforeMap = new Map(dedupeEntries(before).map((e) => [entryKey(e.zh), e]));
  const after = dedupeEntries(glossaryEntries(glossary));
  const afterKeys = new Set(after.map((e) => entryKey(e.zh)));
  let added = 0;
  let updated = 0;
  for (const e of after) {
    const old = beforeMap.get(entryKey(e.zh));
    if (!old) added++;
    else if (!sameEntry(old, e)) updated++;
  }
  const removed = [...beforeMap.keys()].filter((k) => !afterKeys.has(k)).length;
  return { glossary, added, updated, removed };
}

// ---------- 名單檔：匯出 ----------

export const FILE_FORMAT = "subtitle-glossary";
export const FILE_VERSION = 1;

export interface GlossaryFileEntry {
  group: GlossaryGroup;
  zh: string;
  ms: string;
  misheard: string[];
}

export function exportJson(g: Glossary): string {
  const entries: GlossaryFileEntry[] = glossaryEntries(g).map(({ group, zh, ms, misheard }) => ({ group, zh, ms, misheard }));
  return JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, entries }, null, 2) + "\n";
}

const CSV_HEADER = ["group", "zh", "ms", "misheard"];

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** CSV：開頭加 BOM、用 CRLF 換行，Excel 直接打開中文不會變亂碼 */
export function exportCsv(g: Glossary): string {
  const rows = [CSV_HEADER, ...glossaryEntries(g).map((e) => [e.group, e.zh, e.ms, e.misheard.join(";")])];
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------- 名單檔：匯入 ----------

export interface SkippedRow {
  /** CSV 是檔案裡的第幾行（第 1 行是欄位名稱）；JSON 是 entries 裡的第幾筆 */
  line: number;
  reason: string;
}

export interface ParsedFile {
  format: "json" | "csv";
  entries: GlossaryEntry[];
  skipped: SkippedRow[];
  /** 整個檔案讀不了的原因；有這個就沒有 entries */
  error?: string;
}

const GROUP_ALIASES: Record<string, GlossaryGroup> = {
  people: "people",
  person: "people",
  人名: "people",
  主持人: "people",
  來賓: "people",
  brands: "brands",
  brand: "brands",
  品牌: "brands",
  公司: "brands",
  malaysia: "malaysia",
  馬來西亞: "malaysia",
  other: "other",
  others: "other",
  其他: "other",
};
for (const g of GROUPS) GROUP_ALIASES[GROUP_LABELS[g].title] = g;

/** 組別：接受英文 id 和中文組名；空的放進「其他」 */
export function parseGroup(raw: string): GlossaryGroup | null {
  const v = raw.trim();
  if (!v) return "other";
  return GROUP_ALIASES[v] ?? GROUP_ALIASES[v.toLowerCase()] ?? null;
}

const BAD_CHARS = /[|｜=\t\r\n]|->/;

/** 檢查一筆，回傳整理好的詞或不能用的原因 */
function checkEntry(group: string, zh: string, ms: string, misheard: string[]): GlossaryEntry | string {
  const grp = parseGroup(group);
  if (!grp) return `不認得的組別「${group.trim()}」`;
  const z = zh.trim();
  const m = ms.trim();
  if (!z) return "沒有中文寫法";
  if (z.startsWith("#")) return "中文寫法不能用 # 開頭";
  if (BAD_CHARS.test(z)) return "中文寫法裡不能有 | 或 =";
  if (BAD_CHARS.test(m)) return "馬來文寫法裡不能有 | 或 =";
  const heard = [
    ...new Set(
      misheard
        .flatMap((x) => x.split(MISHEARD_SEP))
        .map((x) => x.trim())
        .filter((x) => x && x !== z),
    ),
  ];
  if (heard.some((x) => BAD_CHARS.test(x))) return "常被聽錯的寫法裡不能有 | 或 =";
  return { group: grp, zh: z, ms: m, misheard: heard };
}

function parseJsonFile(text: string): ParsedFile {
  const out: ParsedFile = { format: "json", entries: [], skipped: [] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ...out, error: "這不是正確的 JSON 檔，請確認檔案沒有被截斷或改壞。" };
  }
  let list: unknown;
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    if (o.format !== undefined && o.format !== FILE_FORMAT) return { ...out, error: `這個 JSON 不是專有名詞名單檔（format 應該是 ${FILE_FORMAT}）。` };
    list = o.entries;
  }
  if (!Array.isArray(list)) return { ...out, error: "JSON 裡找不到 entries 名單。" };
  const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  list.forEach((item, i) => {
    const line = i + 1;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      out.skipped.push({ line, reason: "格式不對" });
      return;
    }
    const o = item as Record<string, unknown>;
    const heard = Array.isArray(o.misheard) ? o.misheard.map(str) : [str(o.misheard)];
    const r = checkEntry(str(o.group), str(o.zh), str(o.ms), heard);
    if (typeof r === "string") out.skipped.push({ line, reason: r });
    else out.entries.push(r);
  });
  return out;
}

/** 讀 CSV：處理引號、欄位裡的逗號和換行、CRLF；回傳每一列和它在檔案裡從第幾行開始 */
export function parseCsv(text: string, delimiter = ","): { cells: string[]; line: number }[] {
  const rows: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        cell += c;
      }
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (c === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      cells.push(cell);
      rows.push({ cells, line: rowLine });
      cells = [];
      cell = "";
      line++;
      rowLine = line;
    } else cell += c;
  }
  if (cell || cells.length) {
    cells.push(cell);
    rows.push({ cells, line: rowLine });
  }
  return rows;
}

const HEADER_ALIASES: Record<string, keyof GlossaryFileEntry> = {
  group: "group",
  組別: "group",
  分組: "group",
  zh: "zh",
  中文: "zh",
  中文寫法: "zh",
  正確寫法: "zh",
  正確中文寫法: "zh",
  ms: "ms",
  malay: "ms",
  馬來文: "ms",
  馬來文寫法: "ms",
  misheard: "misheard",
  聽錯: "misheard",
  常被聽錯的寫法: "misheard",
};

function parseCsvFile(text: string): ParsedFile {
  const out: ParsedFile = { format: "csv", entries: [], skipped: [] };
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] ?? "";
  // Excel 在某些地區會存成分號或 tab 分隔
  const delimiter = firstLine.includes(",") ? "," : firstLine.includes("\t") ? "\t" : firstLine.includes(";") ? ";" : ",";
  const rows = parseCsv(text, delimiter);
  const header = rows[0]?.cells.map((h) => HEADER_ALIASES[h.trim()] ?? HEADER_ALIASES[h.trim().toLowerCase()]);
  if (!header || !header.includes("zh")) return { ...out, error: "CSV 第一行要是欄位名稱：group,zh,ms,misheard。" };
  const col = (cells: string[], name: keyof GlossaryFileEntry) => {
    const i = header.indexOf(name);
    return i >= 0 ? (cells[i] ?? "") : "";
  };
  for (const { cells, line } of rows.slice(1)) {
    if (cells.every((c) => !c.trim())) continue;
    const r = checkEntry(col(cells, "group"), col(cells, "zh"), col(cells, "ms"), [col(cells, "misheard")]);
    if (typeof r === "string") out.skipped.push({ line, reason: r });
    else out.entries.push(r);
  }
  return out;
}

/** 讀名單檔：內容以 { 或 [ 開頭當 JSON，其他當 CSV */
export function parseGlossaryFile(raw: string): ParsedFile {
  const text = raw.replace(/^\uFEFF/, "");
  const head = text.trimStart()[0];
  return head === "{" || head === "[" ? parseJsonFile(text) : parseCsvFile(text);
}

/** 把略過的行寫成一句話，例如「第 3、7 行：沒有中文寫法」 */
export function describeSkipped(p: Pick<ParsedFile, "format" | "skipped">): string[] {
  const unit = p.format === "csv" ? "行" : "筆";
  const byReason = new Map<string, number[]>();
  for (const s of p.skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.line]);
  return [...byReason].map(([reason, lines]) => {
    const shown = lines.length > 10 ? `${lines.slice(0, 10).join("、")} 等 ${lines.length} ` : `${lines.join("、")} `;
    return `第 ${shown}${unit}：${reason}`;
  });
}
