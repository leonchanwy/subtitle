import { useState } from "react";
import { Advanced, Alert, Field, FileDrop, PageHeader, Result, RunButton, Section } from "../components";
import { IconClock } from "../icons";
import { baseName, downloadText, readFileText } from "../lib/srt";
import { DEFAULT_MAX_DIFFERENCE, syncSubtitles } from "../lib/timesync";
import { recordOutput } from "../lib/history";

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
      const name = `${baseName(srt.name)}_synced.srt`;
      setResult({ ...r, name });
      // 存進「紀錄」
      void recordOutput("timesync", srt.name, { label: "同步後的 SRT", name, content: r.srt }, r.srt.split(/\n\s*\n/).filter((b) => b.trim()).length, `${xml.name}|${maxDiff}`).catch(() => {});
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  return (
    <div>
      <PageHeader icon={<IconClock size={24} />} title="時間軸同步" desc="把字幕的開頭和結尾貼齊最近的剪接點，只動半秒以內。" />
      <Section step={1} title="上傳兩個檔案">
        <div className="drop-row">
          <FileDrop compact accept=".xml" label="剪接 XML" hint="Premiere：檔案 > 匯出 > Final Cut Pro XML" file={xml} onFile={(f) => (setXml(f), setResult(null))} />
          <FileDrop compact accept=".srt" label="字幕 SRT" hint="要貼齊的 .srt" file={srt} onFile={(f) => (setSrt(f), setResult(null))} />
        </div>
        <p className="hint">影片重剪過、整段字幕都錯開的，這裡修不了：用 Premiere 面板「剪輯 › 對齊字幕」。</p>
        <Advanced title="對齊範圍" summary={`${maxDiff.toFixed(1)} 秒內才對齊`}>
          <Field label={`最大時間差：${maxDiff.toFixed(1)} 秒`} hint="字幕時間和剪接點差距在這個範圍內才會移動。">
            <input type="range" min={0.1} max={2} step={0.1} value={maxDiff} onChange={(e) => setMaxDiff(+e.target.value)} />
          </Field>
        </Advanced>
        <RunButton running={false} disabled={!xml || !srt} need={!xml && !srt ? "先放上面兩個檔案" : !xml ? "還差剪接 XML" : "還差字幕 SRT"} onRun={run} label="開始貼齊" runningLabel="貼齊中…" />
        {error && <Alert kind="error">{error}</Alert>}
      </Section>
      {result && (
        <Result
          title={result.adjusted ? `貼齊了 ${result.adjusted} 條` : "沒有字幕需要移動"}
          note={result.adjusted ? `影格率 ${result.frameRate.toFixed(2)} fps。` : `每條都已經貼齊，或離剪接點超過 ${maxDiff.toFixed(1)} 秒。`}
          preview={result.srt}>
          <button className="btn primary big" onClick={() => downloadText(result.srt, result.name)}>
            下載 {result.name}
          </button>
        </Result>
      )}
    </div>
  );
}
