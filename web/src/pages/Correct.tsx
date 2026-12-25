import { isCcy } from "../lib/presets";
import { useRef, useState } from "react";
import { Advanced, Alert, Field, FileDrop, NeedKeys, PageHeader, PriceLine, Progress, RunButton, Section, Segmented, modelPrice, useLeaveWarning, useSrtStats } from "../components";
import { IconSpell } from "../icons";
import { startPaid } from "../lib/busy";
import { correctCost } from "../lib/cost";
import { useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, GEMINI_MODELS, OPENAI_SUGGESTED_MODELS, aiWithKey, friendlyError } from "../lib/llm";
import { type CorrectedCue, DEFAULT_CORRECTOR_MODEL, DEFAULT_CORRECT_MODEL, buildSrt, correctAll, defaultTerms, loadTerms, saveTerms, systemPrompt, validateSrt } from "../lib/corrector";
import { downloadText, handOff, readFileText, takeHandoff } from "../lib/srt";
import { recordCorrect, takePendingOpen } from "../lib/history";

export default function Correct() {
  const { keys } = useKeys();
  const [terms, setTerms] = useState(() => loadTerms().join("\n"));
  const modelOf = (p: ApiProvider) => (p === "Claude" ? DEFAULT_CORRECT_MODEL : p === "Gemini" ? DEFAULT_GEMINI_MODEL : DEFAULT_CORRECTOR_MODEL);
  const [provider, setProvider] = useState<ApiProvider>(() => aiWithKey(keys, "Claude"));
  const [model, setModel] = useState(() => modelOf(provider));
  const apiKey = provider === "Claude" ? keys.anthropic : provider === "Gemini" ? keys.google : keys.openai;
  const [handoff] = useState(() => takeHandoff());
  // 從「紀錄」打開：帶回上次修正的結果和手動改的地方
  const [reopen] = useState(() => takePendingOpen("correct"));
  const [file, setFile] = useState<File | null>(
    handoff?.file ?? (reopen ? new File([reopen.data.cues.map((c, i) => `${i + 1}\n${c.start} --> ${c.end}\n${c.original}\n`).join("\n") + "\n"], reopen.sourceName, { type: "text/plain" }) : null),
  );
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [cues, setCues] = useState<CorrectedCue[] | null>(reopen?.data.cues ?? null);
  const stats = useSrtStats(file);
  const [downloaded, setDownloaded] = useState(!!reopen);
  useLeaveWarning(running || (!!cues && !downloaded));
  const systemChars = systemPrompt(terms.split("\n").map((t) => t.trim()).filter(Boolean)).length;
  const costFor = (m: string) => (s: { lines: number; chars: number }) => correctCost(m, s, systemChars);
  const [edits, setEdits] = useState<Record<string, string>>(reopen?.data.edits ?? {});
  // 存進「紀錄」：完成時和下載時（下載時連同手動改的地方）
  const record = (c: CorrectedCue[], e: Record<string, string>) => void recordCorrect(file?.name ?? "subtitle.srt", c, e, `${provider} ${model}`, handoff?.preset).catch(() => {});
  const abort = useRef<AbortController | null>(null);

  const termList = () => terms.split("\n").map((t) => t.trim()).filter(Boolean);

  async function run() {
    if (!file || !apiKey) return;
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
    const finish = startPaid("correct");
    let ok = false;
    try {
      const r = await correctAll(provider, apiKey, model, srt, termList(), setProgress, ctrl.signal);
      setCues(r.cues);
      setDownloaded(false);
      record(r.cues, {});
      ok = true;
    } catch (e) {
      setError(friendlyError(e, provider));
    } finally {
      finish(ok);
      setRunning(false);
    }
  }

  const changes = cues?.filter((c) => c.original !== c.content) ?? [];
  const autoSrt = cues ? buildSrt(cues) : "";
  const editedSrt = cues ? buildSrt(cues.map((c) => ({ ...c, content: edits[c.index] ?? c.content }))) : "";

  return (
    <div>
      <PageHeader icon={<IconSpell size={24} />} title="錯字修正" desc="依你的詞彙表修正人名、地名、民族名和明顯錯字，並轉成繁體。每一處修改都可以再手動調整。" />
      <Section step={1} title="上傳字幕">
        <FileDrop accept=".srt" label="選擇 SRT 字幕檔" hint="拖進來，或點一下選檔案（.srt）" file={file} onFile={setFile} />
        <Advanced title="詞彙表" summary={`${termList().length} 個詞`}>
          <Field label="一行一個詞" hint="會優先用這些寫法。儲存後下次打開還在。">
            <textarea rows={7} value={terms} onChange={(e) => (setTerms(e.target.value), setSaved(false))} />
          </Field>
          <div className="actions">
            <button className="btn small" onClick={() => (saveTerms(termList()), setSaved(true))}>
              儲存在這台電腦
            </button>
            <button className="btn small" onClick={() => (setTerms(defaultTerms().join("\n")), setSaved(false))}>
              還原預設
            </button>
            {saved && <span className="pill ok">已儲存</span>}
          </div>
        </Advanced>
        <Field label="AI 服務">
          <Segmented
            label="AI 服務"
            value={provider}
            onChange={(v) => {
              setProvider(v);
              setModel(modelOf(v));
            }}
            disabled={running}
            options={[
              { value: "Claude", label: "Claude（推薦）", sub: modelPrice(costFor(DEFAULT_CORRECT_MODEL), stats) },
              { value: "OpenAI", label: "OpenAI", sub: modelPrice(costFor(DEFAULT_CORRECTOR_MODEL), stats) },
              { value: "Gemini", label: "Gemini", sub: modelPrice(costFor(DEFAULT_GEMINI_MODEL), stats) },
            ]}
          />
        </Field>
        <Field label="模型">
          {provider === "Claude" ? (
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
              {CLAUDE_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}・{modelPrice(costFor(m), stats)}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input list="correct-models" value={model} onChange={(e) => setModel(e.target.value)} disabled={running} aria-label="模型名稱" />
              <datalist id="correct-models">
                {(provider === "Gemini" ? GEMINI_MODELS : OPENAI_SUGGESTED_MODELS).map((m) => (
                  <option key={m} value={m} label={modelPrice(costFor(m), stats)} />
                ))}
              </datalist>
            </>
          )}
          <PriceLine fn={costFor(model)} stats={stats} model={model} />
        </Field>
        <NeedKeys ids={[provider === "Claude" ? "anthropic" : provider === "Gemini" ? "google" : "openai"]} />
        <RunButton running={running} disabled={!file || !apiKey} need={!file ? "先放字幕檔" : "先填上面的 API Key"} onRun={run} onStop={() => abort.current?.abort()} label="開始修正" runningLabel="修正中…" />
        {running && <Progress value={progress} label="修正中" />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>
      {cues && (
        <section className="card result">
          <div className="result-head">
            <span className="result-check" aria-hidden>
              ✓
            </span>
            <div>
              <h2>{changes.length ? `找到 ${changes.length} 處修正` : "沒有需要修正的地方"}</h2>
              <p>{changes.length ? "劃線的是原文，下面的框可以再手動改。" : "字幕裡的字都沒有改動。"}</p>
            </div>
          </div>
          {reopen && cues === reopen.data.cues && <Alert kind="info">這是從紀錄打開的修正結果，可以繼續改、再下載。</Alert>}
          <div className="actions">
            <button className="btn primary big" onClick={() => (downloadText(editedSrt, Object.keys(edits).length ? "edited_corrected.srt" : "corrected.srt"), setDownloaded(true), cues && record(cues, edits))}>
              下載修正後的 SRT
            </button>
            {Object.keys(edits).length > 0 && (
              <button className="btn" onClick={() => (downloadText(autoSrt, "corrected.srt"), setDownloaded(true))}>
                下載自動修正版
              </button>
            )}
            <a className="btn" href="#/translate" onClick={() => handOff("corrected.srt", editedSrt, handoff?.preset)}>
              {isCcy(handoff?.preset) ? "接著翻成馬來文 →" : "接著翻成雙語 →"}
            </a>
          </div>
          {changes.length > 0 && (
            <Advanced title="查看每一處修改" open={changes.length <= 12}>
              {changes.map((c) => (
                <div key={c.index} className="change">
                  <div className="change-head">#{c.index}</div>
                  <div className="change-orig">{c.original}</div>
                  <textarea rows={2} value={edits[c.index] ?? c.content} onChange={(e) => setEdits({ ...edits, [c.index]: e.target.value })} />
                </div>
              ))}
            </Advanced>
          )}
        </section>
      )}
    </div>
  );
}
