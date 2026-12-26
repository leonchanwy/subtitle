// Transcribe 啟動轉錄、重新做、重新交給 AI 與停頓斷句組裝 hook
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from "react";
import { errorNote } from "../errorNote";
import { applyReplacementsToLines } from "../lib/exactsub";
import { cleanForLang, labelLangs } from "../lib/lang";
import { askNotify } from "../lib/notify";
import { type PendingRun, type RunSetup, loadPendings, sameSetup, transcriptKey, withRunLock } from "../lib/pending";
import { collapseRepeats, collapseWords, tidyWords } from "../lib/pipeline/words";
import { type Preset, type SegmentOptions, applyVariants, buildPresetCues, optionsFromPreset, variantPairs } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { type ReviewedCue, fixShortCues } from "../lib/review";
import type { ScriptState } from "../lib/script";
import type { ChunkResult, ProviderDef, ProviderId } from "../lib/transcribe";
import { NO_WATCH, type WatchLog } from "../lib/watchLog";
import { formatTime, loadWork, sameFile } from "../lib/work";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import type { Highlight } from "../lib/pipeline/highlights";
import type { HistoryEntry } from "../lib/history";
import { forgetAsked } from "./AskClaude";
import { dropHighlightJob, fileKey } from "./HighlightsPanel";
import type { RunStage } from "./RunSteps";
import { type Prior, type RunMeta, type SegMode, PROOF } from "./transcribeParts";

export function buildCuesFor(
  r: ChunkResult,
  opt: SegmentOptions,
  preset: Preset,
  rules: { terms: string[]; replacements: [string, string][] },
  mixed: boolean,
): ReviewedCue[] {
  // 和有 key 的流程一樣：黏在一起的字先拆開，連講兩三次的詞留一次
  const words = tidyWords(r.words);
  let base: ReviewedCue[] = buildPresetCues({ ...r, words: preset.collapseRepeats ? collapseWords(words) : words }, opt, rules.terms);
  // 太短的句子先借前後的時間，借不到又非常短就併到前後句
  base = fixShortCues(base, opt);
  if (preset.collapseRepeats) base = base.map((c) => ({ ...c, text: collapseRepeats(c.text) }));
  // 華馬混講：每句標出講的語言，馬來文的行用半形標點
  if (mixed) base = labelLangs(base).map((c) => ({ ...c, text: cleanForLang(c.text, opt.punct, c.lang) }));
  if (rules.replacements.length) {
    const texts = applyReplacementsToLines(
      base.map((c) => c.text),
      rules.replacements,
    );
    base = base.map((c, i) => ({ ...c, text: texts[i] ?? c.text }));
  }
  // 最後套用用字表（例如 什麽=什麼），馬來文的句子不用
  const pairs = variantPairs(preset.variants);
  if (!pairs.length) return base;
  return base.map((c) => (c.lang === "ms" ? c : { ...c, text: applyVariants(c.text, pairs) }));
}

export function useTranscribeRun({
  file,
  ready,
  local,
  made,
  names,
  topic,
  script,
  preset,
  mixed,
  rules,
  provider,
  model,
  effectiveMode,
  paying,
  result,
  second,
  episode,
  runMeta,
  edits,
  samples,
  abort,
  paid,
  rewriting,
  reachableRef,
  removed,
  usedFor,
  makeSetup,
  decode,
  runNew,
  transcribeHere,
  transcribeWith,
  resumePending,
  discard,
  refreshHalfway,
  clearRename,
  go,
  setMade,
  setGotFile,
  setPaidNote,
  setDownloaded,
  setError,
  setResult,
  setSecond,
  setEpisode,
  setRunMeta,
  setEdits,
  setSeen,
  setOkCues,
  setWatched,
  setHighlights,
  setCutAligned,
  setTrouble,
  setJump,
  setTake,
  setProgress,
  setRunStage,
  setStage,
  setSegOpt,
  setParked,
}: {
  file: File | null;
  ready: boolean;
  local: boolean;
  made: HistoryEntry | null;
  names: string;
  topic: string;
  script: ScriptState | null;
  preset: Preset;
  mixed: boolean;
  rules: { terms: string[]; replacements: [string, string][] };
  provider: ProviderDef;
  model: string;
  effectiveMode: SegMode;
  paying: number | null;
  result: ChunkResult | null;
  second: ChunkResult | null;
  episode: Episode | null;
  runMeta: RunMeta | null;
  edits: ProofCue[] | null;
  samples: MutableRefObject<Float32Array | null>;
  abort: MutableRefObject<AbortController | null>;
  paid: MutableRefObject<PendingRun | null>;
  rewriting: MutableRefObject<boolean>;
  reachableRef: MutableRefObject<number>;
  removed: MutableRefObject<Map<string, LineRecord>>;
  usedFor: MutableRefObject<{ file: File; names: string; topic: string; script: ScriptState | null } | null>;
  makeSetup: () => RunSetup;
  decode: (f?: File | null) => Promise<Float32Array>;
  runNew: (f: File, pcm: Float32Array, ctrl: AbortController, s: RunSetup, prior: Prior | null) => Promise<boolean>;
  transcribeHere: (pcm: Float32Array, signal: AbortSignal) => Promise<ChunkResult>;
  transcribeWith: (p: ProviderDef, mdl: string, pcm: Float32Array, signal: AbortSignal, onProgress: (f: number) => void) => Promise<ChunkResult>;
  resumePending: (p: PendingRun, f: File) => void;
  discard: (p: PendingRun) => Promise<void>;
  refreshHalfway: () => void;
  clearRename: () => void;
  go: (n: number) => void;
  setMade: Dispatch<SetStateAction<HistoryEntry | null>>;
  setGotFile: Dispatch<SetStateAction<boolean>>;
  setPaidNote: Dispatch<SetStateAction<boolean>>;
  setDownloaded: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ReactNode>>;
  setResult: Dispatch<SetStateAction<ChunkResult | null>>;
  setSecond: Dispatch<SetStateAction<ChunkResult | null>>;
  setEpisode: Dispatch<SetStateAction<Episode | null>>;
  setRunMeta: Dispatch<SetStateAction<RunMeta | null>>;
  setEdits: Dispatch<SetStateAction<ProofCue[] | null>>;
  setSeen: Dispatch<SetStateAction<number>>;
  setOkCues: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setWatched: Dispatch<SetStateAction<WatchLog>>;
  setHighlights: Dispatch<SetStateAction<Highlight[] | null>>;
  setCutAligned: Dispatch<SetStateAction<number | null>>;
  setTrouble: Dispatch<SetStateAction<"offline" | "busy" | null>>;
  setJump: Dispatch<SetStateAction<{ i: number; n: number } | undefined>>;
  setTake: Dispatch<SetStateAction<number>>;
  setProgress: Dispatch<SetStateAction<number>>;
  setRunStage: Dispatch<SetStateAction<RunStage>>;
  setStage: Dispatch<SetStateAction<string | null>>;
  setSegOpt: Dispatch<SetStateAction<SegmentOptions>>;
  setParked: Dispatch<SetStateAction<boolean>>;
}) {
  const buildCues = (r: ChunkResult, opt: SegmentOptions): ReviewedCue[] => buildCuesFor(r, opt, preset, rules, mixed);

  /** 開始做：清掉上一次的結果，轉成聲音，跑整條流程 */
  async function start(f: File, s: RunSetup | null, prior: Prior | null) {
    setMade(null);
    setGotFile(false);
    usedFor.current = { file: f, names, topic, script };
    forgetAsked(`suspect:${fileKey(f)}`);
    setPaidNote(false);
    setDownloaded(false);
    setError(null);
    setResult(null);
    setSecond(null);
    setEpisode(null);
    setRunMeta(null);
    setEdits(null);
    setSeen(0);
    setOkCues(new Set());
    setWatched(NO_WATCH);
    setHighlights(null);
    dropHighlightJob(fileKey(f));
    setCutAligned(null);
    setTrouble(null);
    // 上一份點過的「跳到第幾句」不要帶到這一份
    setJump(undefined);
    removed.current.clear();
    setTake((n) => n + 1);
    // 之前那份已經清掉，瀏覽器的上一頁不能再回到看一遍（會是空白的）
    reachableRef.current = 1;
    clearRename();
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      samples.current = null;
      const pcm = await decode(f);
      setProgress(0);
      if (s) {
        // 主稿、對照、第三家、Opus 一次跑完；只跑幾段（測試模式）也是按一次就跑到校對
        if (await withRunLock(f, () => runNew(f, pcm, ctrl, s, prior))) go(PROOF);
        return;
      }
      let r: ChunkResult;
      if (local) r = await transcribeHere(pcm, ctrl.signal);
      else {
        setRunStage("transcribe");
        setStage(`${provider.short} 轉錄中…`);
        r = await transcribeWith(provider, model, pcm, ctrl.signal, (x) => setProgress(x));
      }
      setSegOpt(optionsFromPreset(preset, r.text || r.words.map((w) => w.text).join("")));
      setResult(r);
      go(PROOF);
    } catch (e) {
      // 各家套件停下來時丟的錯不一樣（有的不叫 AbortError），看是不是自己按的停止
      setError(ctrl.signal.aborted || (e as Error)?.name === "AbortError" ? "已停止。" : ((e as Error)?.message ?? String(e)));
      setPaidNote(!!s && !!paid.current?.got.main);
    } finally {
      setParked(false);
      setStage(null);
      refreshHalfway();
    }
  }

  /** 重做會蓋掉人花過時間的東西：改過的字、AI 寫好的翻譯 */
  const touched = !!edits || !!episode?.lines.some((l) => l.decision?.by === "human" || (l.ms?.model && l.ms.text.trim()));

  async function run() {
    if (!file || !ready) return;
    // 瀏覽器只在點擊當下才會問能不能跳通知
    void askNotify();
    const done = loadWork();
    if ((touched || (!result && done && sameFile(file, done))) && !window.confirm("重新做一次會蓋掉你校對過的字幕和寫好的翻譯，要繼續嗎？")) return;
    if (made && !window.confirm(`這支影片做過了（${formatTime(made.updatedAt)} 改的），字幕在「紀錄」裡。\n${local ? "重新做要" : "重新做會再付一次錢、"}從頭再看一遍。確定要重新做嗎？`)) return;
    const s = effectiveMode === "opus" && !local ? makeSetup() : null;
    if (!s) return start(file, null, null);
    // 這支影片之前付過錢的：按停止、關掉分頁前、換去做別支之前留下來的
    const all = (await loadPendings()).filter((p) => sameFile(file, p));
    const key = transcriptKey(file, s);
    const prior = all.find((p) => p.key === key) ?? (paid.current?.key === key ? paid.current : null);
    // 已經送給 AI 寫、但設定和現在不一樣：先問，不要悄悄整份重付
    const sent = all.find((p) => Object.keys(p.jobs).length && !(p.key === key && sameSetup(p.setup, s)));
    if (sent) {
      if (window.confirm("這支影片上次已經送去給 AI 寫了，但現在的設定和上次不一樣。\n\n按「確定」：照上次的設定接著拿，不用再付這部分的錢。\n按「取消」：照現在的設定重新做，要重新付錢。")) return resumePending(sent, file);
      await withRunLock(file, () => discard(sent)).catch(() => {});
    }
    await start(file, s, prior && prior.key === sent?.key ? { key: prior.key, got: prior.got } : prior);
  }

  /** 校對步驟按「重新交給 AI」：用已經轉錄好的結果，照現在的斷句設定重新對齊、重聽、判斷（不再轉錄） */
  async function rerunClaude(): Promise<void> {
    if (!result || effectiveMode !== "opus" || paying !== null) return;
    if (touched && !window.confirm("重新交給 AI 會蓋掉你改過的字和寫好的翻譯，要繼續嗎？")) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    // 重寫可能要等很久：停在準備頁，校對頁先不能改（改了也會被新的蓋掉）
    go(1);
    rewriting.current = true;
    let ok = false;
    try {
      const pcm = await decode();
      const s = makeSetup();
      const hasRaw = !!file && (result.words.length > 0 || result.segments.length > 0);
      const prev = (runMeta?.settings.services as { second?: { provider: string; model: string } | null } | undefined)?.second;
      if (second && prev) s.second = { id: prev.provider as ProviderId, model: prev.model };
      const key = file ? `${transcriptKey(file, s)}#rewrite` : "";
      const sent = file ? (await loadPendings()).find((p) => sameFile(file, p) && p.key.endsWith("#rewrite") && Object.keys(p.jobs).length) : undefined;
      if (sent && !(sent.key === key && sameSetup(sent.setup, s))) {
        if (!window.confirm("這支影片上次已經送去給 AI 重寫了，但現在的設定和上次不一樣。照現在的設定重寫要重新付錢，上次那份會取消。要繼續嗎？\n\n想拿上次那份：按「取消」，再按上面的「接著做」。")) return;
        await withRunLock(file!, () => discard(sent)).catch(() => {});
      }
      const taken = sent && sent.key === key && sameSetup(sent.setup, s) ? sent : null;
      const { breaks, ...plain } = result;
      const main: ChunkResult = breaks && !breaks.off ? result : plain;
      const prior: Prior | null =
        paid.current?.key === key && sameSetup(paid.current.setup, s)
          ? paid.current
          : taken
            ? taken
            : hasRaw
              ? { key, got: { main, ...(second ? { second } : {}), ...(episode ? { heard: episode.lines } : {}) } }
              : null;
      if (file) ok = await withRunLock(file, () => runNew(file, pcm, ctrl, s, prior));
    } catch (e) {
      setError((e as Error)?.name === "AbortError" ? "已停止。" : /原本的字幕沒有變/.test((e as Error)?.message ?? "") ? (e as Error).message : errorNote(e));
    } finally {
      rewriting.current = false;
      setParked(false);
      setStage(null);
      refreshHalfway();
      if (ok) {
        setSeen(0);
        setOkCues(new Set());
        if (file) forgetAsked(`suspect:${fileKey(file)}`);
        setWatched((l) => ({ ...l, lines: [] }));
        setCutAligned(null);
        removed.current.clear();
        setJump(undefined);
        setTake((n) => n + 1);
        go(PROOF);
      }
    }
  }

  return { buildCues, start, run, rerunClaude, touched };
}
