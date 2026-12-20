import { useState } from "react";
import { Alert, Card, FileDrop, PageHeader } from "../components";
import { baseName, downloadText, readFileText } from "../lib/srt";
import { srtToTtml } from "../lib/ttml";

export default function Resize() {
  const [size1, setSize1] = useState(71);
  const [size2, setSize2] = useState(45);
  const [file, setFile] = useState<File | null>(null);
  const [xml, setXml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (!file) return;
    setError(null);
    try {
      setXml(srtToTtml(await readFileText(file), size1, size2));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  return (
    <div>
      <PageHeader icon="📏" title="雙語字幕大小" desc="雙語字幕的第一行和第二行用不同字級，輸出成剪接軟體可以匯入的 TTML（XML）。" />
      <Card>
        <div className="row">
          <label className="field">
            <span>第一行字級（px）</span>
            <input type="number" min={1} max={200} value={size1} onChange={(e) => setSize1(+e.target.value)} />
          </label>
          <label className="field">
            <span>第二行字級（px）</span>
            <input type="number" min={1} max={200} value={size2} onChange={(e) => setSize2(+e.target.value)} />
          </label>
        </div>
        <FileDrop accept=".srt" label="上傳 SRT" file={file} onFile={(f) => (setFile(f), setXml(null))} />
        <div className="actions">
          <button className="btn primary" disabled={!file} onClick={run}>
            轉成 XML
          </button>
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        {xml && file && (
          <>
            <textarea className="preview" readOnly value={xml} rows={10} />
            <div className="actions">
              <button className="btn primary" onClick={() => downloadText(xml, `${baseName(file.name)}_resized.xml`, "application/xml")}>
                📥 下載 XML
              </button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
