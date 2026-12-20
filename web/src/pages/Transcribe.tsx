import { useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, RunButton, Section, Segmented } from "../components";
import { decodeToMono16k, splitToChunks } from "../lib/audio";
import {
  CostTracker,
  OPENAI_MODELS,
  REASONING_OPTIONS,
  alignTranscript,
  applyReplacementsToLines,
  convertLinesToTraditional,
  makeSegCaller,
  parseKeywordRules,
  segmentTextWithLlm,
} from "../lib/exactsub";
import { useKeys } from "../lib/keys";
import {
  type PresetId,
  type SegmentOptions,
  type VideoKind,
  buildPresetCues,
  displayLength,
  finishAlignedCues,
  getPreset,
  optionsFromPreset,
  presetAiPrompt,
  presetsFor,
  toAlignRaw,
} from "../lib/presets";
import { baseName, downloadText, handOff } from "../lib/srt";
import {
  type ChunkResult,
  type Cue,
  type ProviderId,
  LANGUAGES,
  PROVIDERS,
  TranscribeError,
  cuesToSrt,
  getProvider,
  isMostlyCjk,
  transcribeChunks,
} from "../lib/transcribe";
import { IconCheck, IconDownload, IconEye, IconLandscape, IconMic, IconPause, IconPortrait, IconSparkle, IconStyle, IconUpload } from "../icons";
import SubtitlePreview, { type PreviewLook, loadLook, saveLook } from "./SubtitlePreview";

const RECOMMENDED_ORDER: ProviderId[] = ["elevenlabs", "gemini", "groq", "xai", "azure", "openai"];
/** 各家服務用中性的字母方塊代表（不使用各家商標） */
const MARKS: Record<ProviderId, string> = { elevenlabs: "EL", gemini: "Ge", groq: "Gq", xai: "xA", azure: "Ms", openai: "OA" };

const STEPS = [
  { n: 1, label: "上傳", icon: <IconUpload size={18} /> },
  { n: 2, label: "風格", icon: <IconStyle size={18} /> },
  { n: 3, label: "轉錄", icon: <IconMic size={18} /> },
  { n: 4, label: "預覽", icon: <IconEye size={18} /> },
  { n: 5, label: "下載", icon: <IconDownload size={18} /> },
];

function Stepper({ current }: { current: number }) {
  return (
    <ol className="stepper" aria-label="步驟">
      {STEPS.map((s) => (
        <li key={s.n} className={s.n < current ? "done" : s.n === current ? "active" : ""} aria-current={s.n === current ? "step" : undefined}>
          <span className="stepper-icon">{s.n < current ? <IconCheck size={16} /> : s.icon}</span>
          <span className="stepper-label">{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

const PROVIDER_KEY = "atsub.transcribeProvider";
const PRESET_KEY = "atsub.preset";

function stored<T extends string>(key: string, ok: (v: string) => boolean, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v && ok(v)) return v as T;
  } catch {
    /* ignore */
  }
  return fallback;
}
function store(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* ignore */
  }
}

type SegMode = "rule" | "ai";
type AiOutcome = { items: { start: string; end: string; text: string }[]; matchRate: number; maxChars: number; presetId: PresetId; cost: CostTracker };

export default function Transcribe() {
  const { keys } = useKeys();
  const [file, setFile] = useState<File | null>(null);
  const initialPreset = stored<PresetId>(PRESET_KEY, (v) => ["ccy-long", "long", "short"].includes(v), "ccy-long");
  const [presetId, setPresetId] = useState<PresetId>(initialPreset);
  const preset = getPreset(presetId);
  const kind: VideoKind = preset.kind;
  const [providerId, setProviderId] = useState<ProviderId>(() => stored<ProviderId>(PROVIDER_KEY, (v) => PROVIDERS.some((p) => p.id === v), "elevenlabs"));
  const provider = getProvider(providerId);
  const [model, setModel] = useState(provider.models[0].id);
  const [language, setLanguage] = useState("zh");
  const [prompt, setPrompt] = useState("繁體！");
  const [glossary, setGlossary] = useState("");
  const [toTraditional, setToTraditional] = useState(true);
  const [mode, setMode] = useState<SegMode>(window.location.hash.includes("exactsub") ? "ai" : "rule");
  const [aiModel, setAiModel] = useState("gpt-4.1");
  const [effort, setEffort] = useState<string>("none");
  const [extraPrompt, setExtraPrompt] = useState("保留語氣詞。");
  const [showMore, setShowMore] = useState(false);

  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [segOpt, setSegOpt] = useState<SegmentOptions>(() => optionsFromPreset(getPreset(initialPreset)));
  const [ai, setAi] = useState<AiOutcome | null>(null);
  const [edits, setEdits] = useState<Cue[] | null>(null);
  const [look, setLookState] = useState<PreviewLook>(() => loadLook(getPreset(initialPreset).kind));
  const abort = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // 轉好時把預覽捲到畫面上
    if (result) resultRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [result]);

  const apiKey = keys[provider.keyId];
  const endpoint = keys.azureEndpoint;
  const providerReady = !!apiKey && (!provider.needsEndpoint || !!endpoint);
  const aiReady = mode === "rule" || !!keys.openai;
  const ready = !!file && providerReady && aiReady;
  const running = stage !== null;
  const rules = useMemo(() => parseKeywordRules(glossary), [glossary]);

  function setLook(l: PreviewLook) {
    setLookState(l);
    saveLook(kind, l);
  }

  /** 改斷句設定前，如果使用者已經手動改過字幕，先問一下 */
  function okToResegment(): boolean {
    if (!edits) return true;
    if (!window.confirm("重新斷句會蓋掉你在預覽裡手動改的字幕，要繼續嗎？")) return false;
    setEdits(null);
    return true;
  }

  function pickPreset(id: PresetId) {
    if (id === presetId || !okToResegment()) return;
    const p = getPreset(id);
    setPresetId(id);
    store(PRESET_KEY, id);
    setSegOpt(optionsFromPreset(p, result?.text ?? ""));
    if (p.kind !== kind) setLookState(loadLook(p.kind));
  }
  function pickKind(k: VideoKind) {
    if (k === kind) return;
    pickPreset(presetsFor(k)[0].id);
  }
  function pickProvider(id: ProviderId) {
    setProviderId(id);
    setModel(getProvider(id).models[0].id);
    store(PROVIDER_KEY, id);
  }
  function changeSeg(p: Partial<SegmentOptions>) {
    if (!okToResegment()) return;
    setSegOpt((o) => ({ ...o, ...p }));
  }

  async function runAi(r: ChunkResult, ctrl: AbortController) {
    const cost = new CostTracker();
    const raw = toAlignRaw(r);
    const fullText = String(raw.text ?? "");
    setStage(`${aiModel} 依語意斷句中…`);
    const seg = makeSegCaller(keys.openai, () => {}, ctrl.signal);
    const segmented = await segmentTextWithLlm(
      fullText,
      {
        maxChars: segOpt.maxChars,
        style: preset.aiStyle,
        extraPrompt,
        model: aiModel,
        reasoningEffort: aiModel.startsWith("gpt-5") ? effort : null,
        systemPrompt: presetAiPrompt(preset, segOpt.maxChars, extraPrompt),
      },
      seg,
      cost,
      () => {},
      (d, t) => setProgress(t ? d / t : 1),
    );
    setStage("對齊時間軸…");
    const aligned = alignTranscript(raw, segmented);
    setAi({ items: aligned.srt, matchRate: aligned.total ? (aligned.matched / aligned.total) * 100 : 0, maxChars: segOpt.maxChars, presetId, cost });
  }

  async function run() {
    if (!file || !ready) return;
    setError(null);
    setResult(null);
    setAi(null);
    setEdits(null);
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
      const terms = [...rules.keepTerms, ...rules.replacements.map(([, to]) => to)];
      let r = await transcribeChunks(
        provider,
        {
          apiKey,
          model,
          language,
          prompt: provider.supportsPrompt ? prompt : undefined,
          terms: provider.supportsTerms && terms.length ? terms : undefined,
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
      const sample = r.text || r.words.map((w) => w.text).join("");
      if (toTraditional && isMostlyCjk(sample)) {
        setStage("轉成繁體中文…");
        const wt = await convertLinesToTraditional(r.words.map((w) => w.text));
        const st = await convertLinesToTraditional(r.segments.map((s) => s.text));
        const [tt] = await convertLinesToTraditional([r.text]);
        r = { words: r.words.map((w, i) => ({ ...w, text: wt[i] ?? w.text })), segments: r.segments.map((s, i) => ({ ...s, text: st[i] ?? s.text })), text: tt ?? r.text };
      }
      setSegOpt(optionsFromPreset(preset, sample));
      setResult(r);
      if (mode === "ai") await runAi(r, ctrl);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError((e as Error)?.message ?? String(e));
    } finally {
      setStage(null);
    }
  }

  async function rerunAi() {
    if (!result || !keys.openai || !okToResegment()) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    try {
      await runAi(result, ctrl);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError((e as Error)?.message ?? String(e));
    } finally {
      setStage(null);
    }
  }

  const autoCues = useMemo(() => {
    if (!result) return [];
    const base = mode === "ai" && ai ? finishAlignedCues(ai.items, segOpt) : buildPresetCues(result, segOpt);
    if (!rules.replacements.length) return base;
    const texts = applyReplacementsToLines(
      base.map((c) => c.text),
      rules.replacements,
    );
    return base.map((c, i) => ({ ...c, text: texts[i] ?? c.text }));
  }, [result, segOpt, mode, ai, rules]);
  const cues = edits ?? autoCues;
  const srt = useMemo(() => cuesToSrt(cues), [cues]);
  const name = file ? baseName(file.name) : "subtitle";
  const overCount = cues.filter((c) => displayLength(c.text) > segOpt.maxChars).length;
  const aiStale = mode === "ai" && !!ai && (ai.maxChars !== segOpt.maxChars || ai.presetId !== presetId);

  const stepNow = result ? 4 : !file ? 1 : running ? 3 : 2;
  const advancedSummary = [
    provider.models.find((m) => m.id === model)?.id,
    toTraditional ? "轉繁體" : null,
    glossary.trim() ? `詞彙表 ${rules.replacements.length + rules.keepTerms.length} 個` : null,
    mode === "ai" ? aiModel : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      <PageHeader icon="🎙️" title="影音轉字幕" desc="上傳影片，選風格，轉好後直接在影片上看效果。" />

      <Stepper current={stepNow} />

      <Section step={1} title="上傳影片" className="step-card">
        <FileDrop accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac" label="選擇影片或音檔" hint="拖進來或點一下；影片可以在最後一步預覽字幕" file={file} onFile={setFile} />
      </Section>

      <Section step={2} title="選風格" className="step-card">
        <div className="kind-cards" role="radiogroup" aria-label="影片類型">
          {(
            [
              { k: "long", icon: <IconLandscape size={30} />, title: "長影片", sub: "橫式・訪談、節目" },
              { k: "short", icon: <IconPortrait size={30} />, title: "短影片", sub: "直式・Reels、Shorts" },
            ] as const
          ).map((o) => (
            <button key={o.k} type="button" role="radio" aria-checked={kind === o.k} className={`kind-card ${kind === o.k ? "selected" : ""}`} onClick={() => pickKind(o.k)} disabled={running}>
              <span className="kind-icon">{o.icon}</span>
              <strong>{o.title}</strong>
              <small>{o.sub}</small>
              {kind === o.k && (
                <span className="kind-check">
                  <IconCheck size={14} />
                </span>
              )}
            </button>
          ))}
        </div>
        {presetsFor(kind).length > 1 && (
          <div className="preset-pick">
            <Segmented
              label="斷句風格"
              value={presetId}
              onChange={pickPreset}
              disabled={running}
              options={presetsFor(kind).map((p) => ({ value: p.id, label: p.id === "ccy-long" ? "CCY 風格" : "一般" }))}
            />
            <span className="preset-sub">{preset.desc}</span>
          </div>
        )}
      </Section>

      <Section step={3} title="轉錄" className="step-card">
        <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
          {PROVIDERS.filter((p) => p.recommended || showMore || p.id === providerId)
            .sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended) || RECOMMENDED_ORDER.indexOf(a.id) - RECOMMENDED_ORDER.indexOf(b.id))
            .map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={p.id === providerId}
                className={`provider ${p.id === providerId ? "selected" : ""}`}
                onClick={() => pickProvider(p.id)}
                disabled={running}
              >
                <span className="provider-mark" aria-hidden>
                  {MARKS[p.id]}
                </span>
                <span className="provider-body">
                  <span className="provider-top">
                    {p.short}
                    {p.recommended && <span className="pill accent">推薦</span>}
                  </span>
                  <small title={p.blurb}>{p.tag ?? p.blurb}</small>
                </span>
                {keys[p.keyId] && <span className="key-dot" title="已填 key" />}
              </button>
            ))}
        </div>
        {!showMore && (
          <button type="button" className="link-btn" onClick={() => setShowMore(true)}>
            更多服務（Grok、Microsoft、OpenAI）
          </button>
        )}
        <div className="row compact-row">
          <Field label="語言">
            <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="斷句">
            <div className="mode-cards" role="radiogroup" aria-label="斷句方式">
              {(
                [
                  { m: "rule", icon: <IconPause size={18} />, label: "依停頓", tip: "免費、即時" },
                  { m: "ai", icon: <IconSparkle size={18} />, label: "AI 語意", tip: "較準・要 OpenAI" },
                ] as const
              ).map((o) => (
                <button key={o.m} type="button" role="radio" aria-checked={mode === o.m} className={`mode-card ${mode === o.m ? "selected" : ""}`} onClick={() => setMode(o.m)} disabled={running}>
                  {o.icon}
                  <span>
                    <span className="mode-label">
                      {o.label}
                      {o.m === "ai" && <span className="pill beta">Beta</span>}
                    </span>
                    <small>{o.tip}</small>
                  </span>
                </button>
              ))}
            </div>
          </Field>
        </div>
        <Advanced summary={advancedSummary}>
          <p className="provider-note">{provider.note}</p>
          <div className="row">
            <Field label="轉錄模型">
              <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
                {provider.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            {provider.supportsPrompt && (
              <Field label="提示詞" hint="例如「繁體！」讓中文輸出繁體。">
                <input value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={running} />
              </Field>
            )}
          </div>
          <Field label="詞彙表" hint="一行一組：「原詞=修正詞」會在字幕裡取代；沒有等號的詞會原樣保留，也會幫轉錄服務辨認人名、地名。">
            <textarea rows={3} placeholder={"王小明=小明\nAmy"} value={glossary} onChange={(e) => setGlossary(e.target.value)} disabled={running} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={toTraditional} onChange={(e) => setToTraditional(e.target.checked)} disabled={running} />
            <span>
              中文轉成繁體
              <small>用 OpenCC 在你的電腦上轉，不花 AI 費用。</small>
            </span>
          </label>
          {mode === "ai" && (
            <>
              <p className="hint">AI 語意斷句就是原本的 ExactSub：OpenAI 依意思斷句，再對回每個字的時間。</p>
              <div className="row">
                <Field label="斷句模型（OpenAI）">
                  <select
                    value={aiModel}
                    onChange={(e) => {
                      setAiModel(e.target.value);
                      setEffort(REASONING_OPTIONS[e.target.value]?.[0] ?? "none");
                    }}
                    disabled={running}
                  >
                    {OPENAI_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {REASONING_OPTIONS[aiModel] && (
                  <Field label="推理強度" hint="越低越快；最低就夠用。">
                    <select value={effort} onChange={(e) => setEffort(e.target.value)} disabled={running}>
                      {REASONING_OPTIONS[aiModel].map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
              <Field label="給斷句 AI 的額外指令">
                <input value={extraPrompt} onChange={(e) => setExtraPrompt(e.target.value)} disabled={running} />
              </Field>
            </>
          )}
        </Advanced>
        <NeedKeys ids={[...(provider.needsEndpoint ? [provider.keyId, "azureEndpoint" as const] : [provider.keyId]), ...(mode === "ai" ? (["openai"] as const) : [])]} />
        <RunButton running={running} disabled={!ready} onRun={run} onStop={() => abort.current?.abort()} label={result ? "重新轉錄" : "開始轉字幕"} runningLabel="處理中…" />
        {running && <Progress value={progress} label={stage ?? ""} />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>

      {result && file && (
        <section className="card result" aria-label="預覽和調整" ref={resultRef}>
          <div className="card-head">
            <span className="step">4</span>
            <h2>預覽和調整斷點</h2>
          </div>
          <p className="result-note">
            {cues.length} 句 · {preset.label} · 用 {provider.short} 轉錄{mode === "ai" && ai ? ` · AI 對齊 ${ai.matchRate.toFixed(0)}%` : ""}
            {edits ? " · 有手動修改" : ""}
          </p>
          <div className="seg-controls">
            <label className="mini">
              <span>每句最多 {segOpt.maxChars} 字</span>
              <input type="range" min={kind === "short" ? 4 : 8} max={kind === "short" ? 16 : 30} value={segOpt.maxChars} onChange={(e) => changeSeg({ maxChars: +e.target.value, idealChars: Math.max(3, Math.round(+e.target.value * 0.6)) })} aria-label="每句最多字數" />
            </label>
            <label className="mini">
              <span>每句最長 {segOpt.maxDuration} 秒</span>
              <input type="range" min={1} max={8} step={0.5} value={segOpt.maxDuration} onChange={(e) => changeSeg({ maxDuration: +e.target.value })} aria-label="每句最長秒數" />
            </label>
            <label className="check inline">
              <input type="checkbox" checked={segOpt.fillGap > 0} onChange={(e) => changeSeg({ fillGap: e.target.checked ? 1.5 : 0 })} />
              <span>字幕一句接一句</span>
            </label>
            <label className="check inline">
              <input type="checkbox" checked={segOpt.punct !== "keep"} onChange={(e) => changeSeg({ punct: e.target.checked ? "ccy" : "keep" })} />
              <span>拿掉標點</span>
            </label>
            {edits && (
              <button className="btn small" onClick={() => okToResegment()}>
                恢復自動斷句
              </button>
            )}
          </div>
          {aiStale && (
            <Alert kind="info">
              你改了字數或風格，AI 斷句要重跑才會照新的設定。
              <button className="btn small" style={{ marginLeft: 8 }} disabled={running || !keys.openai} onClick={rerunAi}>
                重新 AI 斷句
              </button>
            </Alert>
          )}
          {mode === "ai" && ai && ai.matchRate < 80 && <Alert kind="warn">AI 斷句和原文對上的比例偏低，時間軸可能不準，建議看一下預覽。</Alert>}
          {overCount > 0 && <p className="hint">有 {overCount} 句超過 {segOpt.maxChars} 字（多半是英文詞或沒有停頓的長句），清單裡用紅字標出來。</p>}
          <SubtitlePreview file={file} cues={cues} onChange={setEdits} look={look} onLook={setLook} kind={kind} maxChars={segOpt.maxChars} />

          <div className="card-head" style={{ marginTop: 28 }}>
            <span className="step">5</span>
            <h2>下載</h2>
          </div>
          <div className="actions">
            <button className="btn primary big" onClick={() => downloadText(srt, `${name}.srt`)}>
              下載 SRT
            </button>
            <button className="btn" onClick={() => downloadText(cues.map((c) => c.text).join("\n"), `${name}.txt`)}>
              下載純文字
            </button>
            <CopyButton text={srt} label="複製 SRT" />
          </div>
          <div className="next-steps">
            <p className="next-title">{presetId === "ccy-long" ? "接下來（CCY 的順序：先修好中文，再翻馬來文，最後合併成雙語）" : "接下來"}</p>
            <ol>
              <li>
                <strong>修好中文：</strong>在上面的清單直接改字、合併或拆開；要批次修人名，用
                <a href="#/correct" onClick={() => handOff(`${name}.srt`, srt, presetId)}>
                  錯字修正 →
                </a>
              </li>
              <li>
                <strong>{presetId === "ccy-long" ? "翻成馬來文並合併：" : "翻成雙語："}</strong>
                <a href="#/translate" onClick={() => handOff(`${name}.srt`, srt, presetId)}>
                  雙語字幕翻譯 →
                </a>
                {presetId === "ccy-long" ? "（會自動選馬來文，下載「CCY 雙語」就是上中文、下馬來文的深藍字幕）" : ""}
              </li>
            </ol>
          </div>
          <Advanced title="SRT 原始文字">
            <textarea readOnly rows={8} className="preview" value={srt} />
          </Advanced>
        </section>
      )}
    </div>
  );
}
