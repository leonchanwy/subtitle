import { useState } from "react";
import { Alert, Field, FileDrop, PageHeader, Result, RunButton, Section } from "../components";
import { IconTextSize } from "../icons";
import { baseName, downloadText, readFileText } from "../lib/srt";
import { srtToTtml } from "../lib/ttml";
import { recordOutput } from "../lib/history";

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
      const text = await readFileText(file);
      const out = srtToTtml(text, size1, size2);
      setXml(out);
      // 存進「紀錄」
      const lines = text.split(/\r?\n\s*\r?\n/).filter((b) => b.includes("-->")).length;
      void recordOutput("resize", file.name, { label: `TTML（${size1}px／${size2}px）`, name: `${baseName(file.name)}_resized.xml`, content: out, mime: "application/xml" }, lines, `${size1}|${size2}`).catch(() => {});
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  return (
    <div>
      <PageHeader icon={<IconTextSize size={24} />} title="雙語字幕大小" desc="上下兩行用不同大小，做好的檔案可以放進 Premiere。" />
      <Section step={1} title="上傳雙語 SRT">
        <FileDrop accept=".srt" label="選擇 SRT 字幕檔" hint="每條字幕兩行：第一行和第二行會用不同字級" file={file} onFile={(f) => (setFile(f), setXml(null))} />
      </Section>
      <Section step={2} title="設定字級">
        <div className="row">
          <Field label="第一行（px）">
            <input type="number" min={1} max={200} value={size1} onChange={(e) => (setSize1(+e.target.value), setXml(null))} />
          </Field>
          <Field label="第二行（px）">
            <input type="number" min={1} max={200} value={size2} onChange={(e) => (setSize2(+e.target.value), setXml(null))} />
          </Field>
        </div>
        <RunButton running={false} disabled={!file} need="先放字幕檔" onRun={run} label="做好檔案" runningLabel="轉換中…" />
        {error && <Alert kind="error">{error}</Alert>}
      </Section>
      {xml && file && (
        <Result title="轉換完成" note={`第一行 ${size1}px，第二行 ${size2}px`} preview={xml}>
          <button className="btn primary big" onClick={() => downloadText(xml, `${baseName(file.name)}_resized.xml`, "application/xml")}>
            下載檔案
          </button>
        </Result>
      )}
    </div>
  );
}
