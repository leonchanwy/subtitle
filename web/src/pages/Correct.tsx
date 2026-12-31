import { isCcy } from "../lib/presets";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Advanced, Alert, Field, FileDrop, PageHeader, PriceLine, Progress, RunButton, Section, Segmented, modelPrice, useLeaveWarning, useSrtStats } from "../components";
import { NeedAiKey } from "../NeedAiKey";
import { errorNote } from "../errorNote";
import { IconSpell } from "../icons";
import { startPaid } from "../lib/busy";
import { aboutUsd, correctCost } from "../lib/cost";
import { useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, GEMINI_MODELS, OPENAI_SUGGESTED_MODELS, aiWithKey, friendlyError } from "../lib/llm";
import { type Corrected, type CorrectedCue, DEFAULT_CORRECTOR_MODEL, DEFAULT_CORRECT_MODEL, buildSrt, correctAll, correctLeft, defaultTerms, loadTerms, saveTerms, systemPrompt, validateSrt, whichCues } from "../lib/corrector";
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
  const [error, setError] = useState<ReactNode>(null);
  const [saved, setSaved] = useState(false);
  const [cues, setCues] = useState<CorrectedCue[] | null>(reopen?.data.cues ?? null);
  /** 還沒檢查的句子：那幾批沒做成，可以只重送這些 */
  const [left, setLeft] = useState<string[]>(reopen?.data.left ?? []);
  const stats = useSrtStats(file);
  const [downloaded, setDownloaded] = useState(!!reopen);
  useLeaveWarning(running || (!!cues && !downloaded));
  const systemChars = systemPrompt(terms.split("\n").map((t) => t.trim()).filter(Boolean)).length;
  const costFor = (m: string) => (s: { lines: number; chars: number }) => correctCost(m, s, systemChars);
  const [edits, setEdits] = useState<Record<string, string>>(reopen?.data.edits ?? {});
  // 重送的時候人還可以繼續改字，存的時候要拿最新的
  const editsNow = useRef(edits);
  editsNow.current = edits;
  // 存進「紀錄」：完成時、手動改了字、下載時。從紀錄打開的沒有重做過，就留著當時用的服務
  const record = (c: CorrectedCue[], e: Record<string, string>, l: string[]) => void recordCorrect(name.current, c, e, reopen && c === reopen.data.cues ? reopen.service : `${provider} ${model}`, handoff?.preset ?? reopen?.preset, l).catch(() => {});
  /** 畫面上這份結果的檔名：做好之後可能又選了別的檔 */
  const name = useRef(file?.name ?? "subtitle.srt");
  const abort = useRef<AbortController | null>(null);
  /** 自己改過字：停手半秒就存；切到別頁這一頁會收掉，收掉之前也要存 */
  const typed = useRef(false);
  const saveNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!cues || !typed.current) return;
    saveNow.current = () => {
      saveNow.current = null;
      record(cues, edits, left);
    };
    const t = setTimeout(() => saveNow.current?.(), 500);
    return () => clearTimeout(t);
  }, [cues, edits, left]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => saveNow.current?.(), []);

  const termList = () => terms.split("\n").map((t) => t.trim()).filter(Boolean);

  async function run() {
    if (!file || !apiKey) return;
    saveNow.current?.();
    typed.current = false;
    setError(null);
    setCues(null);
    setLeft([]);
    setEdits({});
    let srt: string;
    try {
      srt = await readFileText(file);
    } catch (e) {
      setError(`讀不到這個檔案：${friendlyError(e)}`);
      return;
    }
    const v = validateSrt(srt);
    if (!v.ok) {
      setError(`SRT 格式有問題：${v.message}`);
      return;
    }
    name.current = file.name;
    await send((signal) => correctAll(provider, apiKey, model, srt, termList(), setProgress, signal));
  }

  /** 只重送沒做成的那幾句，做好的、手動改過的都留著 */
  const resend = () => send((signal) => correctLeft({ provider, apiKey, model }, { cues: cues!, left }, termList(), { onProgress: setProgress, signal }));

  async function send(work: (signal: AbortSignal) => Promise<Corrected>) {
    const ctrl = new AbortController();
    abort.current = ctrl;
    const why = (e: unknown) => (ctrl.signal.aborted ? "已停止。" : errorNote(e, provider));
    setError(null);
    setRunning(true);
    setProgress(0);
    const finish = startPaid("correct");
    let ok = false;
    try {
      const r = await work(ctrl.signal);
      setCues(r.cues);
      setLeft(r.left);
      setDownloaded(false);
      record(r.cues, editsNow.current, r.left);
      ok = !r.left.length;
      if (!ok) setError(why(r.error));
    } catch (e) {
      setError(why(e));
    } finally {
      abort.current = null;
      finish(ok);
      setRunning(false);
    }
  }

  const changes = cues?.filter((c) => c.original !== c.content) ?? [];
  const unchecked = new Set(left);
  const leftChars = cues?.reduce((n, c) => n + (unchecked.has(c.index) ? c.content.replace(/\s/g, "").length : 0), 0) ?? 0;
  const leftCost = left.length ? costFor(model)({ lines: left.length, chars: leftChars }) : null;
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
        <NeedAiKey id={provider === "Claude" ? "anthropic" : provider === "Gemini" ? "google" : "openai"} />
        <RunButton running={running} disabled={!file || !apiKey} need={!file ? "先放字幕檔" : "先填上面的 API Key"} onRun={run} onStop={() => abort.current?.abort()} label="開始修正" runningLabel="修正中…" />
        {running && <Progress value={progress} label="修正中" />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>
      {cues && (
        <section className="card result">
          <div className="result-head">
            <span className="result-check" aria-hidden>
              {left.length ? "!" : "✓"}
            </span>
            <div>
              <h2>{changes.length ? `找到 ${changes.length} 處修正` : left.length ? "還沒檢查完" : "沒有需要修正的地方"}</h2>
              <p>{changes.length ? "劃線的是原文，下面的框可以再手動改。" : left.length ? "檢查過的句子都沒有改動。" : "字幕裡的字都沒有改動。"}</p>
            </div>
          </div>
          {left.length > 0 && (
            <>
              <Alert kind="warn">
                還有 {left.length} 條沒檢查到（{whichCues(cues, left)}），字先照原本的。做好的都留著，只重送這幾條就好，不用整份再付一次。
              </Alert>
              <div className="actions">
                <button className="btn" onClick={() => void resend()} disabled={running || !apiKey}>
                  {running ? "修正中…" : `只重送這 ${left.length} 條${leftCost == null ? "" : `（${aboutUsd(leftCost)}）`}`}
                </button>
              </div>
            </>
          )}
          {reopen && cues === reopen.data.cues && <Alert kind="info">這是從紀錄打開的修正結果，可以繼續改、再下載。</Alert>}
          <div className="actions">
            <button className="btn primary big" onClick={() => (downloadText(editedSrt, Object.keys(edits).length ? "edited_corrected.srt" : "corrected.srt"), setDownloaded(true), record(cues, edits, left))}>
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
                  <div className="change-head">
                    #{c.index}
                    {unchecked.has(c.index) && "・AI 還沒檢查，只轉了繁體"}
                  </div>
                  <div className="change-orig">{c.original}</div>
                  <textarea rows={2} value={edits[c.index] ?? c.content} onChange={(e) => ((typed.current = true), setEdits({ ...edits, [c.index]: e.target.value }), setDownloaded(false))} />
                </div>
              ))}
            </Advanced>
          )}
        </section>
      )}
    </div>
  );
}
