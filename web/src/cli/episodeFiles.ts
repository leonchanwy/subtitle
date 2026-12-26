// 命令列讀這一集的檔案：名詞檔、整份文字稿
import { extname } from "node:path";
import { type Glossary, type GlossaryEntry, GROUPS, formatEntryLine, parseGlossaryFile } from "../lib/glossary";
import { tidyNotes } from "../lib/notes";
import { parseNameList } from "../lib/score";
import { decodeText, readDocx } from "../lib/script";

/** 名詞檔（Audit 網頁版匯出的 JSON 或 CSV）轉成名詞表；讀不懂的格式退回只讀人名欄 */
export function glossaryFromFile(text: string): { glossary: Glossary; entries: GlossaryEntry[]; note?: string } {
  const p = parseGlossaryFile(text);
  const glossary = Object.fromEntries(GROUPS.map((g) => [g, ""])) as Glossary;
  if (p.error || !p.entries.length) {
    const forms = parseNameList(text).flatMap((n) => n.forms);
    glossary.people = forms.join("\n");
    return { glossary, entries: forms.map((zh) => ({ group: "people", zh, ms: "", misheard: [] })), note: `名詞檔不是 Audit 網頁版匯出的格式${p.error ? `（${p.error}）` : ""}，只讀了 ${forms.length} 個名字。` };
  }
  for (const g of GROUPS) glossary[g] = p.entries.filter((e) => e.group === g).map((e) => formatEntryLine(e)).join("\n");
  return { glossary, entries: p.entries, ...(p.skipped.length ? { note: `名詞檔有 ${p.skipped.length} 行沒有讀進來。` } : {}) };
}

/** 整份文字稿：和網站從 Premiere 帶來的那份用同一個整理（notes.ts） */
export async function readEpisodeNotes(path: string, io: { readBytes: (p: string) => Uint8Array; exists: (p: string) => boolean }): Promise<string> {
  if (!io.exists(path)) throw new Error(`找不到文字稿 ${path}`);
  const ext = extname(path).toLowerCase();
  if (ext === ".pdf") throw new Error("PDF 的文字讀不準（尤其是中文），請把文字稿存成 .txt、.md 或 .docx 再給。");
  const text = tidyNotes(ext === ".docx" ? await readDocx(io.readBytes(path)) : decodeText(io.readBytes(path)));
  if (!text) throw new Error(`文字稿 ${path} 裡沒有字`);
  return text;
}
