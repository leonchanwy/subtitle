import { useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, Result, RunButton, Section } from "../components";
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
      setStage(`${provider.short} 轉錄中…`);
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
            setStage(total > 1 ? `${provider.short} 轉錄中（第 ${Math.min(done + 1, total)}／${total} 段）` : `${provider.short} 轉錄中…`);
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

  const cues = useMemo(() => (result && cueOpt ? buildCues(result, cueOpt) : []), [result, cueOpt]);
  const srt = useMemo(() => cuesToSrt(cues), [cues]);
  const name = file ? baseName(file.name) : "subtitle";
  const advancedSummary = [provider.models.find((m) => m.id === model)?.id, provider.supportsPrompt && prompt ? `提示詞：${prompt}` : null, provider.supportsTerms && terms.trim() ? `${parseTerms(terms).length} 個專有名詞` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      <PageHeader icon="🎙️" title="影音轉字幕" desc="上傳影片或音檔，選一家轉錄服務，直接得到 SRT。檔案先在你的電腦上轉成音訊，只送到你選的服務。" />

      <Section step={1} title="上傳影音檔">
        <FileDrop accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac" label="選擇影片或音檔" hint="mp4、mov、mp3、m4a、wav 都可以；長檔案會自動切段" file={file} onFile={setFile} />
      </Section>

      <Section step={2} title="選服務和語言">
        <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
          {PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={p.id === providerId}
              className={`provider ${p.id === providerId ? "selected" : ""}`}
              onClick={() => pickProvider(p.id)}
              disabled={running}
            >
              <span className="provider-top">
                {p.short}
                {keys[p.keyId] ? <span className="pill ok">已填 key</span> : p.tag ? <span className={`pill ${p.id === "openai" ? "warn" : "accent"}`}>{p.tag}</span> : null}
              </span>
              <small>{p.blurb}</small>
            </button>
          ))}
        </div>
        <p className="provider-note">{provider.note}</p>
        <Field label="影片裡說的語言">
          <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
        <Advanced summary={advancedSummary}>
          <Field label="模型">
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
              {provider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          {provider.supportsPrompt && (
            <Field label="提示詞" hint="例如「繁體！」讓中文輸出繁體，也可以放專有名詞。">
              <input value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={running} />
            </Field>
          )}
          {provider.supportsTerms && (
            <Field label="專有名詞（一行一個）" hint="幫助辨認人名、地名。">
              <textarea rows={3} value={terms} onChange={(e) => setTerms(e.target.value)} disabled={running} />
            </Field>
          )}
        </Advanced>
        <NeedKeys ids={provider.needsEndpoint ? [provider.keyId, "azureEndpoint"] : [provider.keyId]} />
        <RunButton running={running} disabled={!ready} onRun={run} onStop={() => abort.current?.abort()} label="開始轉字幕" runningLabel="轉錄中…" />
        {running && <Progress value={progress} label={stage ?? ""} />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>

      {result && cueOpt && (
        <Result
          title="字幕做好了"
          note={`${cues.length} 句，用 ${provider.short} 轉錄`}
          preview={srt}
          extra={
            <Advanced title="斷句設定" summary={`每句最多 ${cueOpt.maxChars} 字、${cueOpt.maxDuration} 秒`}>
              <div className="row">
                <Field label="每句最多幾個字">
                  <input type="number" min={6} max={80} value={cueOpt.maxChars} onChange={(e) => setCueOpt({ ...cueOpt, maxChars: Math.max(6, +e.target.value || 6) })} />
                </Field>
                <Field label="每句最長幾秒">
                  <input type="number" min={2} max={15} step={0.5} value={cueOpt.maxDuration} onChange={(e) => setCueOpt({ ...cueOpt, maxDuration: Math.max(2, +e.target.value || 2) })} />
                </Field>
              </div>
              <label className="check">
                <input type="checkbox" checked={cueOpt.stripPunct} onChange={(e) => setCueOpt({ ...cueOpt, stripPunct: e.target.checked })} />
                <span>把中文標點換成空格（中文字幕常用）</span>
              </label>
              {!result.words.length && <p className="hint">這家服務只給整句的時間，字數設定不會改變斷句。</p>}
            </Advanced>
          }
        >
          <button className="btn primary big" onClick={() => downloadText(srt, `${name}.srt`)}>
            下載 SRT
          </button>
          <button className="btn" onClick={() => downloadText(result.text, `${name}.txt`)}>
            下載純文字
          </button>
          <CopyButton text={srt} label="複製 SRT" />
          <a className="btn" href="#/translate">
            拿去翻譯 →
          </a>
        </Result>
      )}
    </div>
  );
}
