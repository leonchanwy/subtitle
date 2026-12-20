import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Card, FileDrop, NeedKey, PageHeader, Progress } from "../components";
import { useKeys } from "../lib/keys";
import {
  type ApiProvider,
  CLAUDE_MODELS,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_OPENAI_MODEL,
  friendlyError,
  isReasoningModel,
  listOpenAIChatModels,
} from "../lib/llm";
import { type Subtitle, type Translation, baseName, cleanText, downloadText, formatSrt, parseSrt, readFileText } from "../lib/srt";
import {
  type BatchStatus,
  LANGUAGE_OPTIONS,
  REASONING_EFFORT_OPTIONS,
  SubtitleTranslator,
  TEMPERATURE,
  downloadFileName,
  downloadFormats,
} from "../lib/translator";

const ICONS: Record<BatchStatus["status"], string> = { pending: "⏳", running: "🔄", success: "✅", failed: "❌" };

export default function Translate() {
  const { keys } = useKeys();
  const [provider, setProvider] = useState<ApiProvider>("OpenAI");
  const apiKey = provider === "OpenAI" ? keys.openai : keys.anthropic;

  const [openaiModels, setOpenaiModels] = useState<string[]>([DEFAULT_OPENAI_MODEL]);
  const [model, setModel] = useState(DEFAULT_OPENAI_MODEL);
  const [lang1, setLang1] = useState("廣東話口語");
  const [lang2, setLang2] = useState("英文");
  const [prompt1, setPrompt1] = useState("口語化帶俚語");
  const [prompt2, setPrompt2] = useState("都市俚語");
  const [continuous, setContinuous] = useState(true);
  const [temperature, setTemperature] = useState(TEMPERATURE);
  const [effort, setEffort] = useState("none");
  const [file, setFile] = useState<File | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statuses, setStatuses] = useState<BatchStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<{ subs: Subtitle[]; trans: Translation[]; lang1: string; lang2: string; name: string } | null>(null);
  const [formatIdx, setFormatIdx] = useState(0);
  const abort = useRef<AbortController | null>(null);

  // 取得 OpenAI 可用模型（失敗就用預設值）
  useEffect(() => {
    if (provider !== "OpenAI" || !keys.openai) return;
    let cancelled = false;
    listOpenAIChatModels(keys.openai)
      .then((list) => {
        if (cancelled || !list.length) return;
        setOpenaiModels(list);
        setModel((m) => (list.includes(m) ? m : list.includes(DEFAULT_OPENAI_MODEL) ? DEFAULT_OPENAI_MODEL : list[0]));
      })
      .catch(() => {
        if (!cancelled) setOpenaiModels([DEFAULT_OPENAI_MODEL]);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, keys.openai]);

  useEffect(() => {
    setModel(provider === "Claude" ? DEFAULT_CLAUDE_MODEL : openaiModels.includes(DEFAULT_OPENAI_MODEL) ? DEFAULT_OPENAI_MODEL : openaiModels[0]);
  }, [provider]);

  const models = provider === "Claude" ? CLAUDE_MODELS : openaiModels;
  const showEffort = provider === "OpenAI" && isReasoningModel(model);

  async function start() {
    if (!file || !apiKey) return;
    setError(null);
    setNotice(null);
    setResult(null);
    setStatuses([]);
    setProgress(0);
    let subs: Subtitle[];
    try {
      subs = parseSrt(cleanText(await readFileText(file)));
    } catch (e) {
      setError(friendlyError(e));
      return;
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    const t0 = performance.now();
    try {
      const translator = new SubtitleTranslator({
        apiKey,
        provider,
        model,
        lang1,
        lang2,
        prompt1,
        prompt2,
        continuous,
        reasoningEffort: showEffort ? effort : null,
        temperature,
        onProgress: setProgress,
        onStatus: setStatuses,
        signal: ctrl.signal,
      });
      const { results, fatalError } = await translator.translateAll(subs);
      setResult({ subs, trans: results, lang1, lang2, name: baseName(file.name) });
      setFormatIdx(0);
      if (fatalError) setError(`${fatalError} 已經翻好的部分仍可下載。`);
      else setNotice(`完成，共 ${subs.length} 條，花了 ${((performance.now() - t0) / 1000).toFixed(1)} 秒。`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setRunning(false);
      abort.current = null;
    }
  }

  const formats = useMemo(() => (result ? downloadFormats(result.lang1, result.lang2) : []), [result]);
  const fmt = formats[formatIdx];
  const output = useMemo(() => (result && fmt ? formatSrt(result.subs, result.trans, fmt.type, fmt.l1, fmt.l2) : ""), [result, fmt]);
  const failed = result ? result.trans.filter((t) => Object.values(t).some((v) => v.startsWith("[翻譯失敗]") || v === "[System Error]")).length : 0;
  const active = statuses.filter((s) => s.status !== "pending");

  return (
    <div>
      <PageHeader icon="🌐" title="雙語字幕翻譯" desc="把 SRT 同時翻成兩種語言，可下載原文＋譯文、雙譯文或單一語言。" />

      <Card title="1. 模型">
        <div className="row">
          <label className="field">
            <span>API 服務</span>
            <select value={provider} onChange={(e) => setProvider(e.target.value as ApiProvider)} disabled={running}>
              <option value="OpenAI">OpenAI</option>
              <option value="Claude">Claude</option>
            </select>
          </label>
          <label className="field">
            <span>模型</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
              {models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        </div>
        {!apiKey && <NeedKey provider={provider} />}
      </Card>

      <Card title="2. 語言與風格">
        <div className="row">
          <label className="field">
            <span>語言 1</span>
            <select value={lang1} onChange={(e) => setLang1(e.target.value)} disabled={running}>
              {LANGUAGE_OPTIONS.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>語言 2</span>
            <select value={lang2} onChange={(e) => setLang2(e.target.value)} disabled={running}>
              {LANGUAGE_OPTIONS.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>語言 1 風格</span>
            <input value={prompt1} onChange={(e) => setPrompt1(e.target.value)} disabled={running} />
          </label>
          <label className="field">
            <span>語言 2 風格</span>
            <input value={prompt2} onChange={(e) => setPrompt2(e.target.value)} disabled={running} />
          </label>
        </div>
        {lang1 === lang2 && <Alert kind="warn">兩個語言一樣，下載格式會分不出來，建議選不同的語言。</Alert>}
      </Card>

      <Card title="3. 上傳 SRT">
        <FileDrop accept=".srt" label="上傳 SRT 字幕檔" file={file} onFile={setFile} />
        <details className="advanced">
          <summary>進階設定</summary>
          <label className="check">
            <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} disabled={running} />
            連續上下文（前後更一致，但比較慢；取消勾選會同時翻 5 批，比較快）
          </label>
          <label className="field">
            <span>
              Temperature：{temperature.toFixed(1)}
              {provider === "Claude" && "（Claude 目前的模型不支援，會忽略）"}
            </span>
            <input type="range" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(+e.target.value)} disabled={running} />
            <small className="hint">數值低（0.1–0.3）翻譯比較一致；數值高比較有創意但可能不穩定。</small>
          </label>
          {showEffort && (
            <label className="field">
              <span>推理強度 Reasoning Effort</span>
              <select value={effort} onChange={(e) => setEffort(e.target.value)} disabled={running}>
                {REASONING_EFFORT_OPTIONS.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
              <small className="hint">none 會使用上面的 Temperature；low 以上會忽略 Temperature。一般翻譯建議 none。</small>
            </label>
          )}
        </details>
        <div className="actions">
          <button className="btn primary" disabled={!file || !apiKey || running} onClick={start}>
            {running ? "翻譯中…" : "開始翻譯"}
          </button>
          {running && (
            <button className="btn" onClick={() => abort.current?.abort()}>
              停止
            </button>
          )}
        </div>
        {(running || active.length > 0) && (
          <div className="status">
            <Progress value={progress} />
            <pre>
              {active.length > 5 && `…（前面 ${active.length - 5} 批已隱藏）\n`}
              {active
                .slice(-5)
                .map((s) => `${ICONS[s.status]} 第 ${s.batchNum} 批（${s.start}–${s.end}）${s.status === "failed" ? `：${s.error}` : ""}`)
                .join("\n")}
            </pre>
          </div>
        )}
        {error && <Alert kind="error">{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
      </Card>

      {result && fmt && (
        <Card title="4. 下載">
          {failed > 0 && <Alert kind="warn">有 {failed} 條翻譯失敗，會在字幕裡標示「[翻譯失敗]」。</Alert>}
          <label className="field">
            <span>格式</span>
            <select value={formatIdx} onChange={(e) => setFormatIdx(+e.target.value)}>
              {formats.map((f, i) => (
                <option key={f.label} value={i}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <textarea className="preview" readOnly value={output} rows={14} />
          <div className="actions">
            <button className="btn primary" onClick={() => downloadText(output, downloadFileName(fmt))}>
              📥 下載 SRT
            </button>
            <button className="btn" onClick={() => navigator.clipboard?.writeText(output)}>
              複製
            </button>
          </div>
          <p className="hint">原始檔案：{result.name}.srt</p>
        </Card>
      )}
    </div>
  );
}
