import { useRef, useState } from "react";
import { Alert, Card, FileDrop, NeedKey, PageHeader, Progress } from "../components";
import { useKeys } from "../lib/keys";
import { friendlyError } from "../lib/llm";
import { type CorrectedCue, DEFAULT_CORRECTOR_MODEL, DEFAULT_TERMS, buildSrt, correctAll, loadTerms, saveTerms, validateSrt } from "../lib/corrector";
import { downloadText, readFileText } from "../lib/srt";

export default function Correct() {
  const { keys } = useKeys();
  const [terms, setTerms] = useState(() => loadTerms().join("\n"));
  const [model, setModel] = useState(DEFAULT_CORRECTOR_MODEL);
  const [file, setFile] = useState<File | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [cues, setCues] = useState<CorrectedCue[] | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const abort = useRef<AbortController | null>(null);

  const termList = () => terms.split("\n").map((t) => t.trim()).filter(Boolean);

  async function run() {
    if (!file || !keys.openai) return;
    setError(null);
    setCues(null);
    setEdits({});
    const srt = await readFileText(file);
    const v = validateSrt(srt);
    if (!v.ok) {
      setError(`SRT 格式有問題：${v.message}`);
      return;
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    setProgress(0);
    try {
      const r = await correctAll(keys.openai, model, srt, termList(), setProgress, ctrl.signal);
      setCues(r.cues);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setRunning(false);
    }
  }

  const changes = cues?.filter((c) => c.original !== c.content) ?? [];
  const autoSrt = cues ? buildSrt(cues) : "";
  const editedSrt = cues ? buildSrt(cues.map((c) => ({ ...c, content: edits[c.index] ?? c.content }))) : "";

  return (
    <div>
      <PageHeader icon="📝" title="錯字修正" desc="依自訂詞彙表修正地名、人名、民族名和明顯錯字，並轉成繁體。" />
      <Card title="詞彙表（一行一個）">
        <textarea rows={6} value={terms} onChange={(e) => (setTerms(e.target.value), setSaved(false))} />
        <div className="actions">
          <button className="btn" onClick={() => (saveTerms(termList()), setSaved(true))}>
            儲存在這台電腦
          </button>
          <button className="btn" onClick={() => (setTerms(DEFAULT_TERMS.join("\n")), setSaved(false))}>
            還原預設
          </button>
          {saved && <span className="ok">已儲存</span>}
        </div>
      </Card>
      <Card title="上傳 SRT">
        <label className="field">
          <span>OpenAI 模型</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} disabled={running} />
        </label>
        {!keys.openai && <NeedKey provider="OpenAI" />}
        <FileDrop accept=".srt" label="上傳 SRT" file={file} onFile={setFile} />
        <div className="actions">
          <button className="btn primary" disabled={!file || !keys.openai || running} onClick={run}>
            {running ? "修正中…" : "開始修正"}
          </button>
          {running && (
            <button className="btn" onClick={() => abort.current?.abort()}>
              停止
            </button>
          )}
        </div>
        {running && <Progress value={progress} />}
        {error && <Alert kind="error">{error}</Alert>}
      </Card>
      {cues && (
        <Card title={changes.length ? `找到 ${changes.length} 處修正（可以再手動改）` : "沒有需要修正的地方"}>
          {changes.map((c) => (
            <div key={c.index} className="change">
              <div className="change-head">#{c.index}</div>
              <div className="change-orig">{c.original}</div>
              <textarea rows={2} value={edits[c.index] ?? c.content} onChange={(e) => setEdits({ ...edits, [c.index]: e.target.value })} />
            </div>
          ))}
          <div className="actions">
            <button className="btn primary" onClick={() => downloadText(editedSrt, Object.keys(edits).length ? "edited_corrected.srt" : "corrected.srt")}>
              📥 下載修正後的 SRT
            </button>
            {Object.keys(edits).length > 0 && (
              <button className="btn" onClick={() => downloadText(autoSrt, "corrected.srt")}>
                下載自動修正版（不含手動修改）
              </button>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
