import { useState } from "react";
import { Alert, Card, FileDrop, PageHeader } from "../components";
import { baseName, downloadText, readFileText } from "../lib/srt";
import { DEFAULT_MAX_DIFFERENCE, syncSubtitles } from "../lib/timesync";

export default function TimeSync() {
  const [xml, setXml] = useState<File | null>(null);
  const [srt, setSrt] = useState<File | null>(null);
  const [maxDiff, setMaxDiff] = useState(DEFAULT_MAX_DIFFERENCE);
  const [result, setResult] = useState<{ srt: string; frameRate: number; adjusted: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (!xml || !srt) return;
    setError(null);
    setResult(null);
    try {
      const r = syncSubtitles(await xml.text(), await readFileText(srt), maxDiff);
      setResult({ ...r, name: `${baseName(srt.name)}_synced.srt` });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  return (
    <div>
      <PageHeader icon="⏱️" title="時間軸同步" desc="把字幕的起訖時間對齊到最近的剪接點，修正和畫面對不上的字幕。" />
      <Card>
        <details className="advanced">
          <summary>怎麼用</summary>
          <ol>
            <li>從 Premiere Pro 或 Final Cut 匯出時間軸的 XML。</li>
            <li>上傳 XML 和對不上的 SRT。</li>
            <li>工具會把每條字幕的開始和結束時間，移到容許範圍內最近的剪接點。</li>
          </ol>
        </details>
        <div className="row">
          <FileDrop accept=".xml" label="上傳剪接 XML" file={xml} onFile={setXml} />
          <FileDrop accept=".srt" label="上傳 SRT" file={srt} onFile={setSrt} />
        </div>
        <label className="field">
          <span>最大時間差：{maxDiff.toFixed(1)} 秒</span>
          <input type="range" min={0.1} max={2} step={0.1} value={maxDiff} onChange={(e) => setMaxDiff(+e.target.value)} />
          <small className="hint">字幕時間和剪接點差距在這個範圍內才會對齊。</small>
        </label>
        <div className="actions">
          <button className="btn primary" disabled={!xml || !srt} onClick={run}>
            開始同步
          </button>
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        {result && (
          <>
            <Alert kind="success">
              同步完成，偵測到的影格率 {result.frameRate.toFixed(2)}，調整了 {result.adjusted} 條字幕。
            </Alert>
            <textarea className="preview" readOnly value={result.srt} rows={10} />
            <div className="actions">
              <button className="btn primary" onClick={() => downloadText(result.srt, result.name)}>
                📥 下載 {result.name}
              </button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
