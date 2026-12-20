import { useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedKeys, PageHeader, Progress, Segmented } from "../components";
import { IconCheck, IconDownload, IconEye, IconLandscape, IconMic, IconPause, IconPortrait, IconSparkle, IconStyle, IconUpload } from "../icons";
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
import { friendlyError } from "../lib/llm";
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
import { type ReviewedCue, altTextForCues, reviewCues } from "../lib/review";
import { baseName, downloadText, handOff } from "../lib/srt";
import {
  type ChunkResult,
  type ProviderDef,
  type ProviderId,
  LANGUAGES,
  PROVIDERS,
  TranscribeError,
  cuesToSrt,
  getProvider,
  isMostlyCjk,
  transcribeChunks,
} from "../lib/transcribe";
import SubtitlePreview, { type PreviewLook, loadLook, needsCheck, saveLook } from "./SubtitlePreview";

const PROVIDER_KEY = "atsub.transcribeProvider";
const PRESET_KEY = "atsub.preset";
const RECOMMENDED_ORDER: ProviderId[] = ["elevenlabs", "gemini", "groq", "xai", "azure", "openai"];
/** 各家服務用中性的字母方塊代表（不使用各家商標） */
const MARKS: Record<ProviderId, string> = { elevenlabs: "EL", gemini: "Ge", groq: "Gq", xai: "xA", azure: "Ms", openai: "OA" };

const STEPS = [
  { n: 1, label: "上傳", icon: <IconUpload size={18} /> },
  { n: 2, label: "風格", icon: <IconStyle size={18} /> },
  { n: 3, label: "轉錄", icon: <IconMic size={18} /> },
  { n: 4, label: "校對", icon: <IconEye size={18} /> },
  { n: 5, label: "下載", icon: <IconDownload size={18} /> },
];

function Stepper({ step, reachable, doneUpTo, onGo }: { step: number; reachable: number; doneUpTo: number; onGo: (n: number) => void }) {
  return (
    <ol className="stepper" aria-label="步驟">
      {STEPS.map((s) => {
        const state = s.n === step ? "active" : s.n < step || s.n <= doneUpTo ? "done" : "";
        const can = s.n !== step && s.n <= reachable;
        return (
          <li key={s.n} className={state} aria-current={s.n === step ? "step" : undefined}>
            <button type="button" disabled={!can} onClick={() => onGo(s.n)}>
              <span className="stepper-icon">{state === "done" ? <IconCheck size={16} /> : s.icon}</span>
              <span className="stepper-label">{s.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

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

function ProviderCard({ p, selected, hasKey, onPick, disabled, compact }: { p: ProviderDef; selected: boolean; hasKey: boolean; onPick: () => void; disabled?: boolean; compact?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`provider ${selected ? "selected" : ""} ${compact ? "compact" : ""}`} onClick={onPick} disabled={disabled}>
      <span className="provider-mark" aria-hidden>
        {MARKS[p.id]}
      </span>
      <span className="provider-body">
        <span className="provider-top">
          {p.short}
          {p.recommended && !compact && <span className="pill accent">推薦</span>}
        </span>
        {!compact && <small title={p.blurb}>{p.tag ?? p.blurb}</small>}
      </span>
      {hasKey && <span className="key-dot" title="已填 key" />}
    </button>
  );
}

type SegMode = "rule" | "ai";
type AiOutcome = { items: { start: string; end: string; text: string }[]; matchRate: number; maxChars: number; presetId: PresetId; cost: CostTracker };

export default function Transcribe() {
  const { keys } = useKeys();
  const [step, setStep] = useState(1);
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
  const [dual, setDual] = useState(false);
  const [secondId, setSecondId] = useState<ProviderId>("gemini");

  const [stage, setStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChunkResult | null>(null);
  const [second, setSecond] = useState<ChunkResult | null>(null);
  const [segOpt, setSegOpt] = useState<SegmentOptions>(() => optionsFromPreset(getPreset(initialPreset)));
  const [ai, setAi] = useState<AiOutcome | null>(null);
  const [edits, setEdits] = useState<ReviewedCue[] | null>(null);
  const [reviewNote, setReviewNote] = useState<string | null>(null);
  const [reviewedBase, setReviewedBase] = useState<ReviewedCue[] | null>(null);
  const [look, setLookState] = useState<PreviewLook>(() => loadLook(getPreset(initialPreset).kind));
  const abort = useRef<AbortController | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const secondProvider = getProvider(secondId);
  const endpoint = keys.azureEndpoint;
  const hasKeyFor = (p: ProviderDef) => !!keys[p.keyId] && (!p.needsEndpoint || !!endpoint);
  const ready = !!file && hasKeyFor(provider) && (mode === "rule" || !!keys.openai) && (!dual || (hasKeyFor(secondProvider) && !!keys.anthropic && secondId !== providerId));
  const running = stage !== null;
  const rules = useMemo(() => parseKeywordRules(glossary), [glossary]);
  const reachable = result ? 5 : file ? 3 : 1;

  function go(n: number) {
    setStep(n);
    top.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  function setLook(l: PreviewLook) {
    setLookState(l);
    saveLook(kind, l);
  }

  /** 改斷句設定前，如果使用者已經改過字幕（或 AI 校對過），先問一下 */
  function okToResegment(): boolean {
    if (!edits) return true;
    if (!window.confirm("重新斷句會蓋掉你改過的字幕和 AI 校對的結果，要繼續嗎？")) return false;
    setEdits(null);
    setReviewNote(null);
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
    if (id === secondId) setSecondId(RECOMMENDED_ORDER.find((x) => x !== id && getProvider(x).recommended) ?? "gemini");
  }
  function changeSeg(p: Partial<SegmentOptions>) {
    if (!okToResegment()) return;
    setSegOpt((o) => ({ ...o, ...p }));
  }

  async function transcribeWith(p: ProviderDef, mdl: string, samples: Float32Array, signal: AbortSignal, onProgress: (f: number) => void): Promise<ChunkResult> {
    const terms = [...rules.keepTerms, ...rules.replacements.map(([, to]) => to)];
    let r = await transcribeChunks(
      p,
      {
        apiKey: keys[p.keyId],
        model: mdl,
        language,
        prompt: p.supportsPrompt ? prompt : undefined,
        terms: p.supportsTerms && terms.length ? terms : undefined,
        temperature: p.supportsPrompt ? 0 : undefined,
        endpoint,
      },
      splitToChunks(samples, p.chunkSec),
      { signal, onProgress: (done, total) => onProgress(total ? done / total : 0) },
    );
    if (!r.words.length && !r.segments.length) throw new TranscribeError(`${p.short} 轉錄完成，但沒有拿到任何有時間的句子。檔案可能沒有人聲。`);
    const sample = r.text || r.words.map((w) => w.text).join("");
    if (toTraditional && isMostlyCjk(sample)) {
      const wt = await convertLinesToTraditional(r.words.map((w) => w.text));
      const st = await convertLinesToTraditional(r.segments.map((s) => s.text));
      const [tt] = await convertLinesToTraditional([r.text]);
      r = { words: r.words.map((w, i) => ({ ...w, text: wt[i] ?? w.text })), segments: r.segments.map((s, i) => ({ ...s, text: st[i] ?? s.text })), text: tt ?? r.text };
    }
    return r;
  }

  async function runAi(r: ChunkResult, opt: SegmentOptions, ctrl: AbortController): Promise<AiOutcome> {
    const cost = new CostTracker();
    const raw = toAlignRaw(r);
    setStage(`${aiModel} 依語意斷句中…`);
    const seg = makeSegCaller(keys.openai, () => {}, ctrl.signal);
    const segmented = await segmentTextWithLlm(
      String(raw.text ?? ""),
      { maxChars: opt.maxChars, style: preset.aiStyle, extraPrompt, model: aiModel, reasoningEffort: aiModel.startsWith("gpt-5") ? effort : null, systemPrompt: presetAiPrompt(preset, opt.maxChars, extraPrompt) },
      seg,
      cost,
      () => {},
      (d, t) => setProgress(t ? d / t : 1),
    );
    setStage("對齊時間軸…");
    const aligned = alignTranscript(raw, segmented);
    const out = { items: aligned.srt, matchRate: aligned.total ? (aligned.matched / aligned.total) * 100 : 0, maxChars: opt.maxChars, presetId, cost };
    setAi(out);
    return out;
  }

  function buildCues(r: ChunkResult, opt: SegmentOptions, aiOut: AiOutcome | null): ReviewedCue[] {
    const base = mode === "ai" && aiOut ? finishAlignedCues(aiOut.items, opt) : buildPresetCues(r, opt);
    if (!rules.replacements.length) return base;
    const texts = applyReplacementsToLines(
      base.map((c) => c.text),
      rules.replacements,
    );
    return base.map((c, i) => ({ ...c, text: texts[i] ?? c.text }));
  }

  async function runReview(base: ReviewedCue[], alt: ChunkResult, ctrl: AbortController) {
    setStage("Claude Opus 比對兩份字幕中…");
    setProgress(0);
    const reviewed = await reviewCues(base, altTextForCues(base, alt), {
      apiKey: keys.anthropic,
      styleRules: preset.id === "ccy-long" ? preset.rules : [],
      signal: ctrl.signal,
      onProgress: (d, t) => setProgress(t ? d / t : 1),
    });
    const fixed = reviewed.filter((c) => c.review?.status === "fixed").length;
    const unsure = reviewed.filter((c) => c.review?.status === "unsure").length;
    setEdits(reviewed);
    setReviewedBase(reviewed);
    setReviewNote(`AI 改了 ${fixed} 句，有 ${unsure} 句要你確認。`);
  }

  async function run() {
    if (!file || !ready) return;
    setError(null);
    setResult(null);
    setSecond(null);
    setAi(null);
    setEdits(null);
    setReviewNote(null);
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
      setStage(dual ? `${provider.short} 和 ${secondProvider.short} 同時轉錄中…` : `${provider.short} 轉錄中…`);
      const prog = [0, 0];
      const report = () => setProgress(dual ? (prog[0] + prog[1]) / 2 : prog[0]);
      const [r, r2] = await Promise.all([
        transcribeWith(provider, model, samples, ctrl.signal, (f) => ((prog[0] = f), report())),
        dual ? transcribeWith(secondProvider, secondProvider.models[0].id, samples, ctrl.signal, (f) => ((prog[1] = f), report())) : Promise.resolve(null),
      ]);
      const opt = optionsFromPreset(preset, r.text || r.words.map((w) => w.text).join(""));
      setSegOpt(opt);
      setResult(r);
      setSecond(r2);
      const aiOut = mode === "ai" ? await runAi(r, opt, ctrl) : null;
      if (r2) {
        try {
          await runReview(buildCues(r, opt, aiOut), r2, ctrl);
        } catch (e) {
          if ((e as Error)?.name === "AbortError") throw e;
          setReviewNote(`AI 校對沒有完成：${friendlyError(e)} 字幕還是可以照常校對和下載。`);
        }
      }
      go(4);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError((e as Error)?.message ?? String(e));
    } finally {
      setStage(null);
    }
  }

  async function rerun(kindOfRun: "ai" | "review") {
    if (!result || !okToResegment()) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    try {
      const aiOut = kindOfRun === "ai" ? await runAi(result, segOpt, ctrl) : ai;
      if (kindOfRun === "review" && second) await runReview(buildCues(result, segOpt, aiOut), second, ctrl);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") setError("已停止。");
      else setError(friendlyError(e));
    } finally {
      setStage(null);
    }
  }

  const autoCues = useMemo<ReviewedCue[]>(() => (result ? buildCues(result, segOpt, ai) : []), [result, segOpt, mode, ai, rules]); // eslint-disable-line react-hooks/exhaustive-deps
  const cues = edits ?? autoCues;
  const srt = useMemo(() => cuesToSrt(cues), [cues]);
  const name = file ? baseName(file.name) : "subtitle";
  const overCount = cues.filter((c) => displayLength(c.text) > segOpt.maxChars).length;
  const pending = cues.filter(needsCheck).length;
  const aiStale = mode === "ai" && !!ai && (ai.maxChars !== segOpt.maxChars || ai.presetId !== presetId);

  const advancedSummary = [provider.models.find((m) => m.id === model)?.id, toTraditional ? "轉繁體" : null, glossary.trim() ? `詞彙表 ${rules.replacements.length + rules.keepTerms.length} 個` : null, mode === "ai" ? aiModel : null]
    .filter(Boolean)
    .join(" · ");

  const recommended = PROVIDERS.filter((p) => p.recommended).sort((a, b) => RECOMMENDED_ORDER.indexOf(a.id) - RECOMMENDED_ORDER.indexOf(b.id));
  const others = PROVIDERS.filter((p) => !p.recommended);

  return (
    <div ref={top}>
      <PageHeader icon="🎙️" title="影音轉字幕" desc="一步一步來：上傳、選風格、轉錄，再在影片上校對。" />
      <Stepper step={step} reachable={running ? 0 : reachable} doneUpTo={result ? 3 : 0} onGo={go} />

      {step === 1 && (
        <section className="card wizard-card">
          <h2 className="wizard-title">上傳影片</h2>
          <FileDrop
            accept="audio/*,video/*,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac"
            label="選擇影片或音檔"
            hint="拖進來或點一下；影片可以在校對時直接看字幕效果"
            file={file}
            onFile={(f) => {
              setFile(f);
              if (f) go(2);
            }}
          />
          <div className="wizard-nav">
            <span />
            <button className="btn primary" disabled={!file} onClick={() => go(2)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="card wizard-card">
          <h2 className="wizard-title">這是什麼影片？</h2>
          <div className="kind-cards" role="radiogroup" aria-label="影片類型">
            {(
              [
                { k: "long", icon: <IconLandscape size={30} />, title: "長影片", sub: "橫式・訪談、節目" },
                { k: "short", icon: <IconPortrait size={30} />, title: "短影片", sub: "直式・Reels、Shorts" },
              ] as const
            ).map((o) => (
              <button key={o.k} type="button" role="radio" aria-checked={kind === o.k} className={`kind-card ${kind === o.k ? "selected" : ""}`} onClick={() => pickKind(o.k)}>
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
              <Segmented label="斷句風格" value={presetId} onChange={pickPreset} options={presetsFor(kind).map((p) => ({ value: p.id, label: p.id === "ccy-long" ? "CCY 風格" : "一般" }))} />
              <span className="preset-sub">{preset.desc}</span>
            </div>
          )}
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(1)}>
              上一步
            </button>
            <button className="btn primary" onClick={() => go(3)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card wizard-card">
          <h2 className="wizard-title">用哪一家轉錄？</h2>
          <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
            {[...recommended, ...(showMore ? others : others.filter((p) => p.id === providerId))].map((p) => (
              <ProviderCard key={p.id} p={p} selected={p.id === providerId} hasKey={hasKeyFor(p)} onPick={() => pickProvider(p.id)} disabled={running} />
            ))}
          </div>
          {!showMore && (
            <button type="button" className="link-btn" onClick={() => setShowMore(true)}>
              更多服務（Grok、Microsoft、OpenAI）
            </button>
          )}

          <div className="option-rows">
            <div className="option-row">
              <span className="option-label">語言</span>
              <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running} aria-label="語言">
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="option-row">
              <span className="option-label">斷句</span>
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
            </div>
            <div className="option-row">
              <span className="option-label">AI 校對</span>
              <label className="switch-row">
                <input type="checkbox" role="switch" checked={dual} onChange={(e) => setDual(e.target.checked)} disabled={running} aria-label="AI 雙重校對" />
                <span>
                  再請一家轉錄，交給 Claude Opus 比對
                  <small>不確定的地方會標出來給你確認</small>
                </span>
              </label>
            </div>
            {dual && (
              <div className="option-row">
                <span className="option-label">第二家</span>
                <div className="provider-list compact" role="radiogroup" aria-label="第二家轉錄服務">
                  {[...recommended, ...others].filter((p) => p.id !== providerId && (p.recommended || p.id === secondId)).map((p) => (
                    <ProviderCard key={p.id} p={p} compact selected={p.id === secondId} hasKey={hasKeyFor(p)} onPick={() => setSecondId(p.id)} disabled={running} />
                  ))}
                </div>
              </div>
            )}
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
            {dual && <p className="hint">AI 校對用 Claude Opus 5.5，每 1,000 句字幕大約花 US$0.3–1（用你的 Claude key）。</p>}
          </Advanced>

          <NeedKeys
            ids={[
              ...(provider.needsEndpoint ? [provider.keyId, "azureEndpoint" as const] : [provider.keyId]),
              ...(mode === "ai" ? (["openai"] as const) : []),
              ...(dual ? [secondProvider.keyId, "anthropic" as const] : []),
            ]}
          />
          {running && <Progress value={progress} label={stage ?? ""} />}
          {error && <Alert kind="error">{error}</Alert>}
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(2)} disabled={running}>
              上一步
            </button>
            {running ? (
              <button className="btn" onClick={() => abort.current?.abort()}>
                停止
              </button>
            ) : (
              <button className="btn primary big" disabled={!ready} onClick={run}>
                {result ? "重新轉錄" : "開始轉字幕"}
              </button>
            )}
            {result && !running && (
              <button className="btn" onClick={() => go(4)}>
                回到校對
              </button>
            )}
          </div>
        </section>
      )}

      {step === 4 && result && file && (
        <section className="card wizard-card wide" aria-label="校對">
          <div className="wizard-head">
            <h2 className="wizard-title">在影片上校對</h2>
            <span className="result-note">
              {cues.length} 句 · {preset.label}
              {mode === "ai" && ai ? ` · AI 對齊 ${Math.round(ai.matchRate)}%` : ""}
              {edits && edits !== reviewedBase ? " · 有修改" : edits ? " · AI 校對過" : ""}
            </span>
          </div>
          {reviewNote && <Alert kind={pending ? "warn" : "info"}>{pending ? `${reviewNote}按「只看要確認的」一句一句看。` : reviewNote}</Alert>}
          {aiStale && (
            <Alert kind="info">
              你改了字數，AI 斷句要重跑才會照新的設定。
              <button className="btn small" style={{ marginLeft: 8 }} disabled={running || !keys.openai} onClick={() => rerun("ai")}>
                重新 AI 斷句
              </button>
            </Alert>
          )}
          {second && !edits && !running && (
            <Alert kind="info">
              斷句改過了，AI 校對的結果已經清掉。
              <button className="btn small" style={{ marginLeft: 8 }} disabled={!keys.anthropic} onClick={() => rerun("review")}>
                重新 AI 校對
              </button>
            </Alert>
          )}
          {running && <Progress value={progress} label={stage ?? ""} />}
          {error && <Alert kind="error">{error}</Alert>}
          <SubtitlePreview file={file} cues={cues} onChange={setEdits} look={look} onLook={setLook} kind={kind} maxChars={segOpt.maxChars} />
          <Advanced title="斷句設定" summary={`每句最多 ${segOpt.maxChars} 字、${segOpt.maxDuration} 秒${overCount ? ` · ${overCount} 句超過字數` : ""}`}>
            <div className="seg-controls">
              <label className="mini">
                <span>每句最多 {segOpt.maxChars} 字</span>
                <input type="range" min={kind === "short" ? 4 : 8} max={kind === "short" ? 16 : 30} value={segOpt.maxChars} onChange={(e) => changeSeg({ maxChars: +e.target.value, idealChars: Math.max(3, Math.round(+e.target.value * 0.5)) })} aria-label="每句最多字數" />
              </label>
              <label className="mini">
                <span>每句最長 {segOpt.maxDuration} 秒</span>
                <input type="range" min={1} max={8} step={0.5} value={segOpt.maxDuration} onChange={(e) => changeSeg({ maxDuration: +e.target.value })} aria-label="每句最長秒數" />
              </label>
              <label className="check inline">
                <input type="checkbox" checked={segOpt.fillGap > 0} onChange={(e) => changeSeg({ fillGap: e.target.checked ? 0.6 : 0 })} />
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
          </Advanced>
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(3)}>
              上一步
            </button>
            <button className="btn primary" onClick={() => go(5)}>
              {pending ? `下一步（還有 ${pending} 句沒確認）` : "下一步：下載"}
            </button>
          </div>
        </section>
      )}

      {step === 5 && result && (
        <section className="card wizard-card">
          <h2 className="wizard-title">下載字幕</h2>
          <p className="result-note">
            {cues.length} 句 · {preset.label}
          </p>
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
            <p className="next-title">{presetId === "ccy-long" ? "接下來：翻成馬來文，合併成雙語" : "接下來"}</p>
            <div className="next-links">
              <a className="btn" href="#/translate" onClick={() => handOff(`${name}.srt`, srt, presetId)}>
                {presetId === "ccy-long" ? "翻成馬來文雙語 →" : "翻成雙語 →"}
              </a>
              <a className="btn" href="#/correct" onClick={() => handOff(`${name}.srt`, srt, presetId)}>
                用詞彙表修錯字 →
              </a>
            </div>
          </div>
          <Advanced title="SRT 原始文字">
            <textarea readOnly rows={8} className="preview" value={srt} />
          </Advanced>
          <div className="wizard-nav">
            <button className="btn" onClick={() => go(4)}>
              回到校對
            </button>
            <span />
          </div>
        </section>
      )}
    </div>
  );
}
