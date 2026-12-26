// Transcribe 流程組裝 hook：設定快照、腳本摘要、付費進度保存、runPipeline 與音訊解碼
import { type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction, useMemo, useState } from "react";
import { AudioReadError, decodeToMono16k } from "../lib/audio";
import { rangesSeconds } from "../lib/ranges";
import { loadTraditionalConverter } from "../lib/exactsub";
import { type Glossary, episodeNames, glossaryEntries } from "../lib/glossary";
import { type PendingRun, type RunSetup, type RunSummary, type WaitChoice, sameSetup, savePending, transcriptKey } from "../lib/pending";
import { breakerFor } from "../lib/pipeline/breaks";
import { COMPOSE_PLANS, type ComposePlan, type SavedJob, createComposer, unwrittenLines } from "../lib/pipeline/compose";
import { type FlowPlan } from "../lib/pipeline/deps";
import { audioListener } from "../lib/pipeline/listen";
import { type PipelineDeps, type PipelineInput, claudeJudge, gptThird, providerTranscriber, runPipeline } from "../lib/pipeline/run";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type EpisodeNotes, pickNotes, pickedNotes } from "../lib/notes";
import { type Output, presetFor, writingFor } from "../lib/output";
import { type Preset, type PresetId, type SegmentOptions, optionsFromPreset, variantPairs, wordingRules, writingOf } from "../lib/presets";
import type { TimeRange } from "../lib/ranges";
import { type ScriptState, confirmedPeople, mergeCandidates, organizeScript, scriptForSave } from "../lib/script";
import { type ChunkResult, type ProviderDef, TranscribeError, getProvider } from "../lib/transcribe";
import { APP_VERSION } from "../lib/version";
import { loadTranscriptTraditional } from "../lib/zhConvert";
import type { ProofCue } from "../lib/proofread";
import type { estimate } from "../lib/cost";
import { fileKey } from "./HighlightsPanel";
import type { Premiere } from "./PremiereBack";
import type { RunStage } from "./RunSteps";
import { AUTO_CUT_MOVE, type KeepDraft, type Prior, type RunMeta, LOST_WARNING, metaSegment, metaWarnings, writtenJobs } from "./transcribeParts";

export function useTranscribePipeline({
  keys,
  file,
  script,
  setScript,
  glossary,
  names,
  presetId,
  preset,
  out,
  composing,
  plan,
  wait,
  useFlex,
  budget,
  language,
  mixed,
  diarize,
  toTraditional,
  prompt,
  show,
  topic,
  extraPrompt,
  sttTerms,
  rulesReplacements,
  ranges,
  rangesText,
  provider,
  model,
  useDual,
  secondProvider,
  useThird,
  listenBy,
  sttOptions,
  premiere,
  episode,
  samples,
  paid,
  gone,
  finished,
  rewriting,
  oldSave,
  costForRef,
  clearRenameRef,
  setStage,
  setRunStage,
  setProgress,
  setMinutes,
  setError,
  setKept,
  setParked,
  setTrouble,
  setResult,
  setSecond,
  setSegOpt,
  setEpisode,
  setRunMeta,
  setEdits,
}: {
  keys: Record<string, string>;
  file: File | null;
  script: ScriptState | null;
  setScript: Dispatch<SetStateAction<ScriptState | null>>;
  glossary: Glossary;
  names: string;
  presetId: PresetId;
  preset: Preset;
  out: Output;
  composing: boolean;
  plan: FlowPlan;
  wait: WaitChoice;
  useFlex: boolean;
  budget: number | null;
  language: string;
  mixed: boolean;
  diarize: boolean;
  toTraditional: boolean;
  prompt: string;
  show: string;
  topic: string;
  extraPrompt: string;
  sttTerms: string[];
  rulesReplacements: [string, string][];
  ranges: TimeRange[] | null;
  rangesText: string;
  provider: ProviderDef;
  model: string;
  useDual: boolean;
  secondProvider: ProviderDef;
  useThird: boolean;
  listenBy: "openai" | "gemini" | null;
  sttOptions: (p: ProviderDef, mdl: string, s?: Pick<RunSetup, "terms" | "language" | "prompt" | "diarize">) => ReturnType<typeof import("./transcribeParts").buildSttOptions>;
  premiere: Premiere | null;
  episode: Episode | null;
  samples: MutableRefObject<Float32Array | null>;
  paid: MutableRefObject<PendingRun | null>;
  gone: MutableRefObject<boolean>;
  finished: MutableRefObject<File | null>;
  rewriting: MutableRefObject<boolean>;
  oldSave: MutableRefObject<boolean>;
  costForRef: MutableRefObject<(mins: number) => ReturnType<typeof estimate>>;
  clearRenameRef: MutableRefObject<() => void>;
  setStage: Dispatch<SetStateAction<string | null>>;
  setRunStage: Dispatch<SetStateAction<RunStage>>;
  setProgress: Dispatch<SetStateAction<number>>;
  setMinutes: Dispatch<SetStateAction<number | null>>;
  setError: Dispatch<SetStateAction<ReactNode>>;
  setKept: Dispatch<SetStateAction<boolean>>;
  setParked: Dispatch<SetStateAction<boolean>>;
  setTrouble: Dispatch<SetStateAction<"offline" | "busy" | null>>;
  setResult: Dispatch<SetStateAction<ChunkResult | null>>;
  setSecond: Dispatch<SetStateAction<ChunkResult | null>>;
  setSegOpt: Dispatch<SetStateAction<SegmentOptions>>;
  setEpisode: Dispatch<SetStateAction<Episode | null>>;
  setRunMeta: Dispatch<SetStateAction<RunMeta | null>>;
  setEdits: Dispatch<SetStateAction<ProofCue[] | null>>;
}) {
  /** 有腳本但還只有程式擷取的段落：判斷前先請 Haiku 做一次摘要（便宜，失敗就用程式擷取的） */
  async function ensureScriptSummary(signal: AbortSignal): Promise<RunSummary> {
    if (!script) return { text: "", by: "program" };
    const now = { text: script.summary, by: script.summaryBy ?? "program" };
    if (script.summaryBy !== "program" || !script.text || !keys.anthropic) return now;
    try {
      setStage("Claude Haiku 整理這集的腳本…");
      const r = await organizeScript(script.text, script.candidates, { provider: "claude", apiKey: keys.anthropic, signal });
      if (!r.summary) return now;
      // 模型新找到的詞只加進候選（不勾選），使用者勾過的不變
      setScript({ ...script, candidates: mergeCandidates(script.candidates, r.terms), summary: r.summary, summaryBy: r.model });
      return { text: r.summary, by: r.model ?? "ai" };
    } catch (e) {
      if (signal.aborted) throw e;
      return now;
    }
  }

  /** 人名：名詞表的主持人和來賓（中文、馬來文、聽錯的寫法）、這集人名、腳本確認的人名；給旗標和第三家用 */
  const flagNames = useMemo(
    () => [...new Set([...episodeNames(names), ...(script ? confirmedPeople(script) : []), ...glossaryEntries(glossary).filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms, ...e.misheard])].map((n) => n.trim()).filter(Boolean))],
    [names, script, glossary],
  );
  const brandTerms = useMemo(() => [...new Set(glossaryEntries(glossary).filter((e) => e.group === "brands").flatMap((e) => [e.zh, e.ms]).map((n) => n.trim()).filter(Boolean))], [glossary]);

  /** 這集的文字稿：從 Premiere 來的由面板帶來，自己選影片的在「準備」貼，記在這台電腦，換影片就不會用到別集的 */
  const ownId = file && !premiere ? fileKey(file) : "";
  const kept = useMemo(() => (ownId ? (pickedNotes(ownId) ?? undefined) : undefined), [ownId]);
  const [own, setOwn] = useState<{ id: string; notes?: EpisodeNotes }>();
  const ownNotes = own && own.id === ownId ? own.notes : kept;
  const setOwnNotes = (notes: EpisodeNotes | undefined) => {
    pickNotes(ownId, notes ?? null);
    setOwn({ id: ownId, notes });
  };
  /** 只在寫中文字幕時給 AI 看：文字稿是中文寫的，照原文寫（馬來文節目）的沒考過，怕它跟著寫成中文 */
  const canNote = (output: Output) => writingFor(preset, output) !== "general";
  const notesFor = (output: Output) => (canNote(output) ? (premiere ? premiere.session.notes : ownNotes) : undefined);
  /** 付費的只有「最準確」考過（研究紀錄 044：會誤導的錯少四成），其他做法不給 */
  const paidNotes = (p: FlowPlan, output: Output) => (p === "best" ? notesFor(output)?.text : undefined);

  /** 現在畫面上的設定，跑一次要用到的全部 */
  function makeSetup(): RunSetup {
    const notes = composing ? paidNotes(plan, out) : undefined;
    return {
      ...(notes ? { notes } : {}),
      presetId,
      preset: presetFor(preset, out),
      output: out,
      plan: composing ? plan : "steps",
      wait: composing && plan === "best" ? wait : "now",
      flex: useFlex,
      budget,
      language,
      mixed,
      diarize,
      toTraditional,
      prompt,
      show,
      topic,
      extraPrompt,
      names,
      terms: sttTerms,
      people: flagNames,
      brands: brandTerms,
      replacements: rulesReplacements,
      rangesText: ranges ? rangesText.trim() : "",
      ranges,
      main: { id: provider.id, model },
      second: useDual ? { id: secondProvider.id, model: secondProvider.models[0].id } : null,
      third: useThird,
      listenBy,
    };
  }

  /** 付過錢的東西一有新的就記下來，也存進瀏覽器 */
  function keepPaid(patch: Partial<Pick<PendingRun, "got" | "parked">> & { job?: [string, SavedJob | null] }) {
    const now = paid.current;
    // 這一頁已經關掉（重新整理、當掉重開）：新的那一頁會自己接手，舊的不要再寫
    if (!now || gone.current) return;
    const jobs = { ...now.jobs };
    if (patch.job) {
      if (patch.job[1]) jobs[patch.job[0]] = patch.job[1];
      else {
        delete jobs[patch.job[0]];
        setParked(false);
      }
    }
    paid.current = { ...now, got: { ...now.got, ...patch.got }, jobs, parked: patch.job && !patch.job[1] ? false : (patch.parked ?? now.parked), savedAt: Date.now() };
    void savePending(paid.current).then(setKept);
  }

  /** window 只給整集用：補寫幾句很便宜，不值得等 */
  const makeComposer = (p: ComposePlan, s: RunSetup | null, keepWritten = false) =>
    createComposer(p, COMPOSE_PLANS[p].provider === "openai" ? keys.openai : keys.google, {
      flex: s ? s.flex : useFlex,
      ...(s
        ? {
            ...(s.wait !== "now" ? { window: s.wait } : {}),
            jobs: paid.current?.jobs,
            keepWritten,
            onJob: (batch: string, job: SavedJob | null) => keepPaid({ job: [batch, job] }),
            onParked: (v: boolean) => {
              setParked(v);
              if (v !== paid.current?.parked) keepPaid({ parked: v });
            },
            onTrouble: setTrouble,
          }
        : {}),
    });

  /** 照設定組給流程的輸入（聲音另外給）：付費的、免費貼給 Claude 的都用這一份，寫法才會一樣 */
  function pipelineInput(f: File, s: RunSetup, summary: RunSummary): Omit<PipelineInput, "pcm"> {
    return {
      sourceName: f.name,
      segment: (sample) => optionsFromPreset(s.preset, sample),
      terms: s.terms,
      names: s.people,
      brands: s.brands,
      replacements: s.replacements,
      variants: variantPairs(s.preset.variants),
      style: wordingRules(s.preset),
      aiBreaks: !!s.preset.aiBreaks,
      writing: writingOf(s.preset),
      collapseRepeats: !!s.preset.collapseRepeats,
      scriptSummary: summary.text,
      ...(s.notes ? { episodeNotes: s.notes } : {}),
      show: s.show,
      topic: s.topic,
      extraPrompt: s.extraPrompt,
      limits: { msMaxChars: s.preset.malay?.maxChars },
      mixed: s.mixed,
      toTraditional: s.toTraditional,
      appVersion: APP_VERSION,
      audioId: { name: f.name, size: f.size, modified: f.lastModified },
      settings: {
        preset: s.presetId,
        writing: writingOf(s.preset),
        language: s.language,
        mixed: s.mixed,
        diarize: s.diarize,
        toTraditional: s.toTraditional,
        show: s.show,
        topic: s.topic,
        names: episodeNames(s.names),
        ...(summary.text ? { scriptSummaryBy: summary.by } : {}),
        rangesText: s.rangesText,
        ...(s.notes ? { episodeNotesChars: s.notes.length } : {}),
      },
    };
  }

  async function decode(f: File | null = file): Promise<Float32Array> {
    if (samples.current && f === file) return samples.current;
    if (!f) throw new TranscribeError("請先選影片。");
    setRunStage("prepare");
    setStage("在你的電腦上把檔案轉成音訊…");
    setProgress(0);
    try {
      const pcm = await decodeToMono16k(f, (x) => setProgress(x));
      samples.current = pcm;
      setMinutes(pcm.length / 16000 / 60);
      return pcm;
    } catch (e) {
      throw new TranscribeError(e instanceof AudioReadError ? e.message : "瀏覽器讀不了這個檔案的聲音。請改用 Chrome 或 Edge 最新版，或在剪接軟體只匯出聲音（m4a、mp3、wav）。");
    }
  }

  /**
   * 新流程（Claude 模式）：主稿、對照、第三家、Opus 判斷一次跑完（lib/pipeline/run.ts）。設定全部照 s，不看畫面。
   * prior：這支影片之前付過錢的（按停止、關掉分頁、重寫字幕），用得上的就接著用。
   * keep：從 Premiere 來的，寫不成就留著原本的草稿，不要換成轉錄的原文
   */
  async function runNew(f: File, pcm: Float32Array, ctrl: AbortController, s: RunSetup, prior: Prior | null, keep?: KeepDraft): Promise<boolean> {
    const key = prior?.key ?? transcriptKey(f, s);
    const got = prior?.got ?? {};
    // 送出去、寫好的：設定一模一樣才接得上
    const same = prior?.setup && prior.summary && sameSetup(prior.setup, s) ? { summary: prior.summary, jobs: prior.jobs ?? {} } : null;
    const summary = same ? same.summary : await ensureScriptSummary(ctrl.signal);
    paid.current = { v: 2, key, fileName: f.name, fileSize: f.size, fileModified: f.lastModified, savedAt: Date.now(), setup: s, summary, script: scriptForSave(script && { ...script, summary: summary.text, summaryBy: summary.by }) ?? prior?.script ?? null, got, jobs: same ? same.jobs : {}, parked: false, ...(keep ? { premiere: true } : {}) };
    setParked(false);
    if (Object.keys(got).length) keepPaid({});
    const wrote = writtenJobs(paid.current.jobs);
    const again = { ...(got.main ? { main: got.main } : {}), ...(got.second && s.second ? { second: got.second } : {}), ...(got.heard && s.third ? { heard: got.heard, thirdDone: got.thirdDone } : {}) };
    let tt: ((t: string) => string) | undefined;
    try {
      // 和依停頓斷句一樣用台灣用詞的詞組轉換（「然后」→「然後」）
      tt = await loadTraditionalConverter();
    } catch {
      tt = undefined;
    }
    let transcriptTraditional: ((t: string) => string) | undefined;
    try {
      // 轉錄結果先看整句上下文轉成繁體（「几點」→「幾點」），各家才比得準
      transcriptTraditional = s.toTraditional ? await loadTranscriptTraditional() : undefined;
    } catch {
      transcriptTraditional = undefined;
    }
    const main = getProvider(s.main.id);
    const deps: PipelineDeps = {
      main: providerTranscriber(main, sttOptions(main, s.main.model, s)),
      second: s.second ? providerTranscriber(getProvider(s.second.id), sttOptions(getProvider(s.second.id), s.second.model, s)) : null,
      third: s.third ? gptThird(keys.openai, { coverage: "all" }) : null,
      listener: s.listenBy ? audioListener(s.listenBy, s.listenBy === "openai" ? keys.openai : keys.google) : null,
      judge: s.plan === "steps" ? claudeJudge(keys.anthropic) : null,
      composer: s.plan === "steps" ? null : makeComposer(s.plan, s, !!keep),
      breaker: s.preset.aiBreaks ? breakerFor(keys) : null,
      toTraditional: tt,
      ...(transcriptTraditional ? { transcriptTraditional } : {}),
    };
    setProgress(0);
    const outRes = await runPipeline(
      { ...pipelineInput(f, s, summary), pcm },
      deps,
      {
        ranges: s.ranges,
        budgetUsd: s.budget,
        signal: ctrl.signal,
        reuse: Object.keys(again).length ? again : undefined,
        onCheckpoint: (c) => keepPaid({ got: { ...paid.current?.got, ...c } }),
        estimate: (() => {
          // 開始前的估算（照實際送出的長度），記進結果檔對照實際用量
          const e = (keep?.cost ?? costForRef.current)(s.ranges ? rangesSeconds(s.ranges) / 60 : pcm.length / 16000 / 60);
          return { totalUsd: Math.round(e.total * 10000) / 10000, parts: e.parts };
        })(),
        onProgress: (p) => {
          setStage(p.label);
          setRunStage(p.stage === "relisten" || p.stage === "judge" ? p.stage : "transcribe");
          setProgress(p.fraction);
        },
      },
    );
    if (!outRes.main) {
      setError(outRes.stopped?.message ?? "這次沒有轉錄。");
      return false;
    }
    const { episode: made, ...meta } = outRes.result;
    let ep = made;
    if (keep) {
      const left = unwrittenLines(made.lines).length;
      const all = made.lines.filter((l) => l.source.trim()).length;
      const why = metaWarnings(meta).find((w) => LOST_WARNING.test(w))?.split("：").slice(1).join("：");
      const because = why ? `：${why}` : "。";
      if (left >= all) throw new Error(`沒有寫成，字幕沒有變${because}聽寫的部分已經付過、留著了，再按一次會接著寫。`);
      // 少了一大段：草稿留著，寫好的也留著，再按只補剩下的。再試還是同樣那幾批，才問要不要先收下
      const stuck = wrote > 0 && writtenJobs(paid.current?.jobs) <= wrote;
      if (left > all * 0.1 && !(stuck && window.confirm(`這次還是有 ${left} 句沒寫成${because}\n要先收下寫好的 ${all - left} 句嗎？草稿會整份換掉，沒寫成的先放 ElevenLabs 聽的原文。`)))
        throw new Error(`沒有寫完，字幕沒有變：寫好 ${all - left} 句，還有 ${left} 句沒寫成${because}寫好的留著了，再按一次只補剩下的。`);
      keep.made = made.lines;
    }
    // 重寫的時候有句子沒寫成（額度用完、斷線）：留著重寫前的字，不要換成轉錄的原文
    const lost = rewriting.current && episode ? new Set(unwrittenLines(made.lines)) : null;
    if (lost?.size) {
      const why = metaWarnings(meta).find((w) => LOST_WARNING.test(w))?.split("：").slice(1).join("：") ?? "";
      if (lost.size >= made.lines.filter((l) => l.source.trim()).length) throw new Error(`沒有重寫成功，原本的字幕沒有變${why ? `：${why}` : "。"}`);
      // 用編號找：貼齊鏡頭會移一點時間。結尾也要差不多，切過的句子才不會只剩前半句；時間用新的，之後會再貼齊一次
      const old = new Map(episode!.lines.map((l) => [l.id, l]));
      const near = (a: number, b: number) => Math.abs(a - b) <= AUTO_CUT_MOVE + 0.01;
      const back = (l: LineRecord) => {
        const o = old.get(l.id);
        return o && near(o.start, l.start) && near(o.end, l.end) ? { ...o, start: l.start, end: l.end } : l;
      };
      ep = { ...made, lines: made.lines.map((l) => (lost.has(l.id) ? back(l) : l)) };
      meta.settings = { ...meta.settings, warnings: [...metaWarnings(meta).filter((w) => !LOST_WARNING.test(w)), `有 ${lost.size} 句這次沒寫成，先留著重寫前的字${why ? `：${why}` : "。"}`] };
    }
    // 因為費用上限停下來的，這個分頁裡再按開始可以接著做；字幕存好之後才清掉做到一半的紀錄
    if (!outRes.stopped) paid.current = null;
    finished.current = f;
    setParked(false);
    setResult(outRes.main);
    setSecond(outRes.second);
    const seg = metaSegment(meta);
    if (seg) setSegOpt(seg);
    setEpisode(ep);
    setRunMeta(meta);
    setEdits(null);
    clearRenameRef.current();
    oldSave.current = false;
    return true;
  }

  const freeOutput: Output = out.kind === "to" ? { kind: "zh" } : out;

  return {
    flagNames,
    brandTerms,
    makeSetup,
    keepPaid,
    makeComposer,
    pipelineInput,
    decode,
    runNew,
    canNote,
    notesFor,
    paidNotes,
    ownNotes,
    setOwnNotes,
    freeOutput,
  };
}
