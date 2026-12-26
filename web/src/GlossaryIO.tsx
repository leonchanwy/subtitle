// 專有名詞表的「匯入名單檔」「匯出」：名單檔只在這台電腦的瀏覽器裡讀、存，不會上傳。
import { useRef, useState } from "react";
import { Alert } from "./components";
import { GROUP_LABELS, type Glossary, type ImportMode, type ParsedFile, describeSkipped, exportCsv, exportJson, mergeEntries, parseGlossaryFile } from "./lib/glossary";
import type { PresetId } from "./lib/presets";
import { downloadText, readFileText } from "./lib/srt";

export function GlossaryIO({ glossary, presetId, onChange }: { glossary: Glossary; presetId: PresetId; onChange: (g: Glossary) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; parsed: ParsedFile } | null>(null);
  const [done, setDone] = useState("");

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setDone("");
    try {
      const parsed = parseGlossaryFile(await readFileText(file));
      setPending({ name: file.name, parsed });
    } catch {
      setPending({ name: file.name, parsed: { format: "csv", entries: [], skipped: [], error: "檔案讀不出來，請確認權限或重新選擇。" } });
    }
  };

  const apply = (mode: ImportMode) => {
    if (!pending) return;
    const r = mergeEntries(glossary, pending.parsed.entries, mode);
    onChange(r.glossary);
    setPending(null);
    setDone(`匯入好了：新增 ${r.added} 個詞、更新 ${r.updated} 個${r.removed ? `、拿掉 ${r.removed} 個` : ""}。`);
  };

  const parsed = pending?.parsed;
  const merge = parsed && !parsed.error ? mergeEntries(glossary, parsed.entries, "merge") : null;
  const replace = parsed && !parsed.error ? mergeEntries(glossary, parsed.entries, "replace") : null;
  const replacedGroups = parsed ? [...new Set(parsed.entries.map((e) => GROUP_LABELS[e.group].title))] : [];

  return (
    <div className="glossary-io">
      <div className="glossary-io-row">
        <button type="button" className="btn small" onClick={() => input.current?.click()}>
          匯入名單檔
        </button>
        <button type="button" className="btn small" onClick={() => downloadText(exportJson(glossary), `專有名詞表-${presetId}.json`, "application/json")}>
          匯出 JSON
        </button>
        <button type="button" className="btn small" onClick={() => downloadText(exportCsv(glossary), `專有名詞表-${presetId}.csv`, "text/csv")}>
          匯出 CSV
        </button>
        <input
          ref={input}
          type="file"
          hidden
          accept=".json,.csv,.txt,application/json,text/csv"
          aria-label="選擇名單檔"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      <small className="hint">名單檔可以是 JSON 或 CSV（欄位 group、zh、ms、misheard），只會存在這台電腦的瀏覽器，不會上傳。</small>
      {pending && parsed && (
        <div className="glossary-import" role="group" aria-label="匯入名單檔">
          {parsed.error ? (
            <Alert kind="error">
              「{pending.name}」讀不了：{parsed.error}
            </Alert>
          ) : (
            <>
              <p>
                「{pending.name}」裡有 {parsed.entries.length} 個詞。
              </p>
              {parsed.skipped.length > 0 && (
                <Alert kind="warn">
                  有 {parsed.skipped.length} {parsed.format === "csv" ? "行" : "筆"}讀不了，會跳過：
                  {describeSkipped(parsed).map((s) => (
                    <div key={s}>{s}</div>
                  ))}
                </Alert>
              )}
              {merge && replace && parsed.entries.length > 0 && (
                <ul className="glossary-import-choices">
                  <li>
                    <button type="button" className="btn small primary" onClick={() => apply("merge")}>
                      合併
                    </button>{" "}
                    加進現在的表：新增 {merge.added} 個、更新 {merge.updated} 個，其他的不動。
                  </li>
                  <li>
                    <button type="button" className="btn small" onClick={() => apply("replace")}>
                      取代
                    </button>{" "}
                    「{replacedGroups.join("」「")}」整組換成名單上的詞（新增 {replace.added} 個、更新 {replace.updated} 個、拿掉 {replace.removed} 個），其他組不動。
                  </li>
                </ul>
              )}
            </>
          )}
          <button type="button" className="btn small" onClick={() => setPending(null)}>
            {parsed.error || !parsed.entries.length ? "關閉" : "取消"}
          </button>
        </div>
      )}
      {done && (
        <p className="hint" role="status">
          {done}
        </p>
      )}
    </div>
  );
}
