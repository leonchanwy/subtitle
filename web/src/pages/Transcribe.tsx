import { useMemo, useRef, useState } from "react";
import { Alert, Card, FileDrop, PageHeader, Progress } from "../components";
import { decodeToMono16k, splitToChunks } from "../lib/audio";
import { useKeys } from "../lib/keys";
import { baseName, downloadText } from "../lib/srt";
import {
  type ChunkResult,
  type CueOptions,
  type ProviderId,
  LANGUAGES,
  PROVIDERS,
  TranscribeError,
  buildCues,
  cuesToSrt,
  defaultCueOptions,
  getProvider,
  parseTerms,
  transcribeChunks,
} from "../lib/transcribe";

const PROVIDER_KEY = "atsub.transcribeProvider";

function initialProvider(): ProviderId {
  try {
    const v = localStorage.getItem(PROVIDER_KEY) as ProviderId | null;
    if (v && PROVIDERS.some((p) => p.id === v)) return v;
  } catch {
    /* ignore */
  }
  return "groq";
}

export default function Transcribe() {
  const { keys } = useKeys();
  const [providerId, setProviderId] = useState<ProviderId>(initialProvider);
  const provider = getProvider(providerId);
  const [model, setModel] = useState(provider.models[0].id);
  const [language, setLanguage] = useState("zh");
  const [prompt, setPrompt] = useState("繁體！");
  const [terms, setTerms] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [cueOpt, setCueOpt] = useState<CueOptions | null>(null);
  const abort = useRef<AbortController | null>(null);

  const apiKey = keys[provider.keyId];
  const endpoint = keys.azureEndpoint;
  const ready = !!file && !!apiKey && (!provider.needsEndpoint || !!endpoint);
  const running = stage !== null;

  function pickProvider(id: ProviderId) {
    setProviderId(id);
    setModel(getProvider(id).models[0].id);
    try {
      localStorage.setItem(PROVIDER_KEY, id);
    } catch {
      /* ignore */
    }
  }

  async function run() {
    if (!file || !ready) return;
    setError(null);
    setResult(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      setStage("在你的電腦上把檔案轉成音訊…");
      setProgress(0);
      let samples: Float32Array;
      try {
        samples = await decodeToMono16k(file);
      } catch {
        throw new TranscribeError("瀏覽器讀不了這個檔案的聲音。請換成 mp3、m4a、wav 或 mp4，或先用剪接軟體匯出音訊。");
      }
      const chunks = splitToChunks(samples, provider.chunkSec);
      setStage(`送到 ${provider.label} 轉錄中…`);
      const r = await transcribeChunks(
        provider,
        {
          apiKey,
          model,
          language,
          prompt: provider.supportsPrompt ? prompt : undefined,
          terms: provider.supportsTerms ? parseTerms(terms) : undefined,
          temperature: provider.supportsPrompt ? 0 : undefined,
          endpoint,
        },
        chunks,
        {
          signal: ctrl.signal,
          onProgress: (done, total) => {
            setProgress(total ? done / total : 0);
            setStage(total > 1 ? `送到 ${provider.label} 轉錄中…（第 ${Math.min(done + 1, total)}／${total} 段）` : `送到 ${provider.label} 轉錄中…`);
          },
        },
      );
      if (!r.words.length && !r.segments.length) throw new TranscribeError("轉錄完成，但沒有拿到任何有時間的句子。檔案可能沒有人聲。");
      setCueOpt((prev) => prev ?? defaultCueOptions(r.text || r.words.map((w) => w.text).join("")));
      setResult(r);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError((e as Error)?.message ?? String(e));
    } finally {
      setStage(null);
    }
  }

  const srt = useMemo(() => (result && cueOpt ? cuesToSrt(buildCues(result, cueOpt)) : ""), [result, cueOpt]);
  const name = file ? baseName(file.name) : "subtitle";

  return (
    <div>
      <PageHeader icon="🎙️" title="影音轉字幕" desc="上傳影片或音檔，選一家轉錄服務，直接產生 SRT。檔案在你的電腦上轉成音訊，只送到你選的服務。" />

      <Card title="1. 選轉錄服務">
        <div className="provider-list">
          {PROVIDERS.map((p) => (
            <label key={p.id} className={`provider ${p.id === providerId ? "selected" : ""}`}>
              <input type="radio" name="provider" checked={p.id === providerId} onChange={() => pickProvider(p.id)} disabled={running} />
              <span>
                <strong>{p.label}</strong> {keys[p.keyId] ? <span className="ok">● 已填 key</span> : null}
                <small>{p.note}</small>
              </span>
            </label>
          ))}
        </div>
        {!apiKey && <Alert kind="warn">請先在左側「轉字幕用的 key」填入 {provider.keyLabel} API Key。</Alert>}
        {provider.needsEndpoint && !endpoint && <Alert kind="warn">請在左側填 Azure 資源網址。</Alert>}
      </Card>

      <Card title="2. 設定">
        <div className="row">
          <label className="field">
            <span>模型</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
              {provider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>語言</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {provider.supportsPrompt && (
          <label className="field">
            <span>提示詞（例如「繁體！」讓中文輸出繁體，也可以放專有名詞）</span>
            <input value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={running} />
          </label>
        )}
        {provider.supportsTerms && (
          <label className="field">
            <span>專有名詞（一行一個，選填，幫助辨認人名、地名）</span>
            <textarea rows={3} value={terms} onChange={(e) => setTerms(e.target.value)} disabled={running} />
          </label>
        )}
      </Card>

      <Card title="3. 上傳影音檔">
        <FileDrop accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac" label="上傳影片或音檔" file={file} onFile={setFile} />
        <p className="hint">長的檔案會自動切段送出，再把時間接回來。很大的影片（幾 GB）可能會讓瀏覽器記憶體不夠，建議先匯出音訊。</p>
        <div className="actions">
          <button className="btn primary" disabled={!ready || running} onClick={run}>
            {running ? "轉錄中…" : "開始轉字幕"}
          </button>
          {running && (
            <button className="btn" onClick={() => abort.current?.abort()}>
              停止
            </button>
          )}
        </div>
        {running && (
          <>
            <p className="hint">{stage}</p>
            <Progress value={progress} />
          </>
        )}
        {error && <Alert kind="error">{error}</Alert>}
      </Card>

      {result && cueOpt && (
        <Card title="4. 結果">
          <div className="row">
            <label className="field">
              <span>每句最多幾個字</span>
              <input
                type="number"
                min={6}
                max={80}
                value={cueOpt.maxChars}
                onChange={(e) => setCueOpt({ ...cueOpt, maxChars: Math.max(6, +e.target.value || 6) })}
              />
            </label>
            <label className="field">
              <span>每句最長幾秒</span>
              <input
                type="number"
                min={2}
                max={15}
                step={0.5}
                value={cueOpt.maxDuration}
                onChange={(e) => setCueOpt({ ...cueOpt, maxDuration: Math.max(2, +e.target.value || 2) })}
              />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={cueOpt.stripPunct} onChange={(e) => setCueOpt({ ...cueOpt, stripPunct: e.target.checked })} />
            把中文標點換成空格（中文字幕常用）
          </label>
          {!result.words.length && <p className="hint">這家服務只給整句的時間，上面「每句最多幾個字」不會改變斷句。</p>}
          <textarea className="preview" readOnly value={srt} rows={14} />
          <div className="actions">
            <button className="btn primary" onClick={() => downloadText(srt, `${name}.srt`)}>
              下載 SRT
            </button>
            <button className="btn" onClick={() => downloadText(result.text, `${name}.txt`)}>
              下載純文字
            </button>
            <button className="btn" onClick={() => void navigator.clipboard?.writeText(srt)}>
              複製 SRT
            </button>
          </div>
          <p className="hint">要翻成雙語字幕，下載後到「雙語字幕翻譯」上傳這個 SRT。</p>
        </Card>
      )}
    </div>
  );
}
