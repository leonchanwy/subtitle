import { useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, Result, Section, Segmented } from "../components";
import { useKeys } from "../lib/keys";
import { baseName, downloadText } from "../lib/srt";
import {
  CostTracker,
  LANGUAGE_OPTIONS,
  OPENAI_MODELS,
  type OutputStyle,
  REASONING_OPTIONS,
  SCRIBE_MODELS,
  type SrtItem,
  type SubtitleStyle,
  TRANSLATION_OPTIONS,
  alignTranscript,
  applyReplacementsToLines,
  convertLinesToTraditional,
  correctionPrompt,
  generateSrtString,
  llmTransformLines,
  makeSegCaller,
  parseKeywordRules,
  segmentTextWithLlm,
  setSrtTexts,
  transcribeWithScribe,
  translationPrompt,
  validateElevenLabsKey,
  validateOpenAIKey,
} from "../lib/exactsub";

const UPLOAD_MAX_SIZE_MB = 500;

type Outcome = {
  fullText: string;
  segmented: string;
  items: SrtItem[];
  srt: string;
  matchRate: number;
  cost: CostTracker;
  mismatch: boolean;
};

export default function ExactSub() {
  const { keys } = useKeys();
  const [file, setFile] = useState<File | null>(null);
  const [style, setStyle] = useState<SubtitleStyle>("youtube");
  const [maxChars, setMaxChars] = useState(16);
  const [language, setLanguage] = useState("auto");
  const [target, setTarget] = useState("繁體中文");
  const [useOpencc, setUseOpencc] = useState(true);
  const [scribeModel, setScribeModel] = useState(SCRIBE_MODELS[0].id);
  const [model, setModel] = useState("gpt-4.1");
  const [effort, setEffort] = useState<string>("none");
  const [diarize, setDiarize] = useState(false);
  const [extraPrompt, setExtraPrompt] = useState("保留語氣詞。");
  const [cleanPunct, setCleanPunct] = useState(true);
  const [correction, setCorrection] = useState(false);
  const [outputStyle, setOutputStyle] = useState<OutputStyle>("faithful");
  const [keywordRules, setKeywordRules] = useState("");
  const [retries, setRetries] = useState(2);

  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [transcript, setTranscript] = useState<{ key: string; data: Record<string, unknown> } | null>(null);
  const [keyCheck, setKeyCheck] = useState<string[] | null>(null);
  const abort = useRef<AbortController | null>(null);

  const running = stage !== null;
  const fileKey = file ? `${file.name}_${file.size}_${file.lastModified}` : "";
  const hasCache = !!transcript && transcript.key === fileKey;
  const tooBig = !!file && file.size / 1024 / 1024 > UPLOAD_MAX_SIZE_MB;
  const ready = !!file && !!keys.elevenlabs && !!keys.openai && !tooBig;
  const reasoningChoices = REASONING_OPTIONS[model];

  function changeStyle(s: SubtitleStyle) {
    setStyle(s);
    setMaxChars(s === "tiktok" ? 8 : 16);
  }
  function changeModel(m: string) {
    setModel(m);
    setEffort(REASONING_OPTIONS[m]?.[0] ?? "none");
  }

  async function run(reuse: boolean) {
    if (!file || !ready) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    const lines: string[] = [];
    const log = (m: string) => {
      lines.push(`${new Date().toLocaleTimeString()} ${m}`);
      setLogs([...lines]);
    };
    setError(null);
    setOutcome(null);
    setLogs([]);
    setProgress(0);
    const cost = new CostTracker();
    try {
      let raw: Record<string, unknown>;
      if (reuse && hasCache) {
        raw = transcript!.data;
        log("使用剛才的轉錄結果，不再上傳");
      } else {
        setStage("上傳到 ElevenLabs 轉錄中，長的檔案要等幾分鐘…");
        const { keepTerms } = parseKeywordRules(keywordRules);
        raw = await transcribeWithScribe(file, file.name, {
          apiKey: keys.elevenlabs,
          model: scribeModel,
          languageCode: language,
          diarize,
          keyterms: keepTerms,
          retries,
          signal: ctrl.signal,
          log,
        });
        setTranscript({ key: fileKey, data: raw });
        const dur = Number(raw.audio_duration) || 0;
        if (dur) cost.trackElevenLabs(dur);
      }
      setProgress(0.3);
      const fullText = String(raw.text ?? "");
      if (!fullText.trim()) throw new Error("轉錄結果是空白的，可能是靜音檔案或不支援的格式。");
      log(`轉錄文字共 ${Array.from(fullText).length} 個字`);

      setStage(`${model} 語意斷句中…`);
      const seg = makeSegCaller(keys.openai, log, ctrl.signal);
      const segmented = await segmentTextWithLlm(
        fullText,
        { maxChars, style, extraPrompt, model, reasoningEffort: model.startsWith("gpt-5") ? effort : null },
        seg,
        cost,
        log,
        (d, t) => setProgress(0.3 + 0.4 * (t ? d / t : 1)),
      );

      setStage("對齊時間軸…");
      const aligned = alignTranscript(raw, segmented, log);
      const matchRate = aligned.total ? (aligned.matched / aligned.total) * 100 : 0;
      log(`對齊匹配率 ${matchRate.toFixed(2)}%`);
      setProgress(0.75);

      let texts = aligned.srt.map((i) => i.text);
      const { replacements, keepTerms } = parseKeywordRules(keywordRules);
      if (replacements.length) texts = applyReplacementsToLines(texts, replacements);
      if (correction && texts.length) {
        setStage("校正字幕文字…");
        texts = await llmTransformLines(texts, keys.openai, model, correctionPrompt(outputStyle, style, replacements, keepTerms), 0.1, cost, log, ctrl.signal);
      }
      if (target !== "source" && texts.length) {
        if (target === "繁體中文" && useOpencc) {
          setStage("轉成繁體中文…");
          texts = await convertLinesToTraditional(texts);
        } else {
          setStage(`翻譯成${target}…`);
          texts = await llmTransformLines(texts, keys.openai, model, translationPrompt(target, outputStyle, style, replacements, keepTerms), 0.2, cost, log, ctrl.signal);
        }
      }
      const { items, mismatch } = setSrtTexts(aligned.srt, texts);
      setProgress(1);
      log("完成");
      setOutcome({ fullText, segmented, items, srt: generateSrtString(items, cleanPunct), matchRate, cost, mismatch });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError(String((e as Error)?.message ?? e));
      log(`錯誤：${String((e as Error)?.message ?? e)}`);
    } finally {
      setStage(null);
    }
  }

  const costLine = useMemo(() => {
    if (!outcome) return "";
    const c = outcome.cost;
    const openai = c.pricingAvailable ? `OpenAI US$${c.openaiCost.toFixed(4)}` : `OpenAI ${c.openaiInput.toLocaleString()}＋${c.openaiOutput.toLocaleString()} tokens`;
    return `估計費用：ElevenLabs ${c.elevenlabsMinutes.toFixed(1)} 分鐘 US$${c.elevenlabsCost.toFixed(4)}，${openai}`;
  }, [outcome]);

  const name = file ? baseName(file.name) : "subtitle";
  const targetLabel = TRANSLATION_OPTIONS.find((t) => t.value === target)?.label ?? target;

  return (
    <div>
      <PageHeader beta icon="🎯" title="ExactSub 精準字幕" desc="ElevenLabs 抓出每個字的時間，AI 依語意斷句，再把兩者對齊，時間軸很準。" />
      <Alert kind="info">這是實驗功能，還在測試中。結果可能不穩定，重要的影片建議先檢查字幕再用；正式流程可以用「影音轉字幕」。</Alert>

      <Section step={1} title="上傳影音檔">
        <FileDrop accept="audio/*,video/*,.mp3,.wav,.m4a,.flac,.ogg,.mp4,.mov" label="選擇影片或音檔" hint={`mp3、wav、m4a、mp4 都可以，最大 ${UPLOAD_MAX_SIZE_MB} MB`} file={file} onFile={setFile} />
        {tooBig && <Alert kind="error">檔案超過 {UPLOAD_MAX_SIZE_MB} MB，請先匯出成音訊檔再上傳。</Alert>}
      </Section>

      <Section step={2} title="字幕樣式">
        <Field label="字幕風格">
          <Segmented
            label="字幕風格"
            value={style}
            onChange={changeStyle}
            disabled={running}
            options={[
              { value: "youtube", label: "YouTube 完整句" },
              { value: "tiktok", label: "TikTok 短句" },
            ]}
          />
        </Field>
        <Field label={`每行最多 ${maxChars} 個字`}>
          <input type="range" min={style === "tiktok" ? 3 : 10} max={style === "tiktok" ? 15 : 30} value={maxChars} onChange={(e) => setMaxChars(+e.target.value)} disabled={running} />
        </Field>
        <div className="row">
          <Field label="影片裡說的語言">
            <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running}>
              {LANGUAGE_OPTIONS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="字幕輸出">
            <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={running}>
              {TRANSLATION_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Advanced summary={`${scribeModel} · ${model}${correction ? " · 校正" : ""}${keywordRules.trim() ? " · 詞彙表" : ""}`}>
          <div className="row">
            <Field label="轉錄模型">
              <select value={scribeModel} onChange={(e) => setScribeModel(e.target.value)} disabled={running}>
                {SCRIBE_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="斷句模型（OpenAI）">
              <select value={model} onChange={(e) => changeModel(e.target.value)} disabled={running}>
                {OPENAI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {reasoningChoices && (
            <Field label="推理強度" hint="越低越快；最低就夠用。">
              <select value={effort} onChange={(e) => setEffort(e.target.value)} disabled={running}>
                {reasoningChoices.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </Field>
          )}
          <Field label="給斷句 AI 的額外指令">
            <input value={extraPrompt} onChange={(e) => setExtraPrompt(e.target.value)} disabled={running} />
          </Field>
          <Field label="詞彙表" hint="一行一組：「原詞=修正詞」會取代；沒有等號的詞會原樣保留，也會幫 ElevenLabs 辨認。">
            <textarea rows={3} placeholder={"王小明=小明\nHokage"} value={keywordRules} onChange={(e) => setKeywordRules(e.target.value)} disabled={running} />
          </Field>
          {target === "繁體中文" && (
            <label className="check">
              <input type="checkbox" checked={useOpencc} onChange={(e) => setUseOpencc(e.target.checked)} disabled={running} />
              <span>
                只做繁簡轉換（OpenCC）
                <small>中文影片用這個就好，不花 AI 費用；取消勾選會用 AI 翻成繁體。</small>
              </span>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={correction} onChange={(e) => setCorrection(e.target.checked)} disabled={running} />
            <span>
              AI 校正錯字
              <small>斷句後再請 AI 修正聽錯的字。</small>
            </span>
          </label>
          {(correction || (target !== "source" && !(target === "繁體中文" && useOpencc))) && (
            <Field label="校正／翻譯風格">
              <Segmented
                label="校正／翻譯風格"
                value={outputStyle}
                onChange={setOutputStyle}
                disabled={running}
                options={[
                  { value: "faithful", label: "忠實呈現" },
                  { value: "fluent", label: "通順自然" },
                ]}
              />
            </Field>
          )}
          <label className="check">
            <input type="checkbox" checked={diarize} onChange={(e) => setDiarize(e.target.checked)} disabled={running} />
            <span>
              辨識不同說話者
              <small>多人對話時用。</small>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={cleanPunct} onChange={(e) => setCleanPunct(e.target.checked)} disabled={running} />
            <span>
              清理字幕標點
              <small>拿掉行首破折號和行尾逗號、句號。</small>
            </span>
          </label>
          <Field label="上傳失敗時重試幾次">
            <input type="number" min={0} max={5} value={retries} onChange={(e) => setRetries(Math.max(0, Math.min(5, +e.target.value || 0)))} disabled={running} />
          </Field>
          <div className="actions">
            <button
              className="btn small"
              disabled={!keys.elevenlabs && !keys.openai}
              onClick={async () => {
                setKeyCheck(["檢查中…"]);
                const r: string[] = [];
                if (keys.elevenlabs) r.push(await validateElevenLabsKey(keys.elevenlabs));
                if (keys.openai) r.push(await validateOpenAIKey(keys.openai));
                setKeyCheck(r);
              }}
            >
              檢查 API key
            </button>
          </div>
          {keyCheck && <pre className="log">{keyCheck.join("\n")}</pre>}
        </Advanced>
        <NeedKeys ids={["elevenlabs", "openai"]} />
        <div className="actions">
          <button className="btn primary big" disabled={!ready || running} onClick={() => run(false)}>
            {running ? (
              <>
                <span className="spinner" aria-hidden /> 處理中…
              </>
            ) : hasCache ? (
              "重新轉錄並產生字幕"
            ) : (
              "開始產生字幕"
            )}
          </button>
          {hasCache && !running && (
            <button className="btn" disabled={!ready} onClick={() => run(true)} title="不再上傳到 ElevenLabs，直接用剛才的轉錄重新斷句，省時間也省錢">
              只重新斷句
            </button>
          )}
          {running && (
            <button className="btn" onClick={() => abort.current?.abort()}>
              停止
            </button>
          )}
        </div>
        {running && <Progress value={progress} label={stage ?? ""} />}
        {error && <Alert kind="error">{error}</Alert>}
        {logs.length > 0 && (running || error) && (
          <Advanced title="執行紀錄" open={!!error}>
            <pre className="log">{logs.join("\n")}</pre>
          </Advanced>
        )}
      </Section>

      {outcome && (
        <Result
          title="字幕做好了"
          note={`${outcome.items.length} 行 · 對齊匹配率 ${outcome.matchRate.toFixed(1)}% · ${targetLabel}`}
          extra={
            <>
              {outcome.matchRate < 80 && <Alert kind="warn">匹配率偏低，可能是斷句時文字被改動，或繁簡不一致。時間軸可能不準，建議檢查一下。</Alert>}
              {outcome.mismatch && <Alert kind="warn">校正或翻譯後的行數和原本不同，部分字幕可能沒有更新。</Alert>}
              <div className="table-wrap" style={{ marginTop: 16 }}>
                <table className="cues">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>開始</th>
                      <th>結束</th>
                      <th>字幕</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.items.map((i) => (
                      <tr key={i.index}>
                        <td className="time">{i.index}</td>
                        <td className="time">{i.start}</td>
                        <td className="time">{i.end}</td>
                        <td>{i.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint" style={{ marginTop: 10 }}>
                {costLine}（依舊版定價估算）
              </p>
              <Advanced title="原始轉錄、斷句結果和紀錄">
                <Field label="原始轉錄文字">
                  <textarea readOnly rows={5} value={outcome.fullText} />
                </Field>
                <Field label="AI 斷句結果">
                  <textarea readOnly rows={6} className="preview" value={outcome.segmented} />
                </Field>
                <Field label="SRT 原始文字">
                  <textarea readOnly rows={6} className="preview" value={outcome.srt} />
                </Field>
                <Field label="執行紀錄">
                  <pre className="log">{logs.join("\n")}</pre>
                </Field>
                {transcript && (
                  <Field label="ElevenLabs 原始回應">
                    <textarea readOnly rows={6} className="preview" value={JSON.stringify(transcript.data, null, 2).slice(0, 200000)} />
                  </Field>
                )}
              </Advanced>
            </>
          }
        >
          <button className="btn primary big" onClick={() => downloadText(outcome.srt, `${name}.srt`)}>
            下載 SRT
          </button>
          <CopyButton text={outcome.srt} label="複製 SRT" />
          <a className="btn" href="#/translate">
            拿去做雙語 →
          </a>
        </Result>
      )}
    </div>
  );
}
