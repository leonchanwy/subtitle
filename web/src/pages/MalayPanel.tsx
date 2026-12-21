// 交片步驟裡的「馬來文行」：校對好的中文接著請 AI 寫每句下面的馬來文，不用跳到翻譯頁。
// 和翻譯頁用同一套程式（lib/pipeline/translate.ts）：講馬來文的句子直接用原話，只翻講華文、英文的句子。
import { useMemo, useRef, useState } from "react";
import { Advanced, Alert, NeedKeys, Progress, Segmented } from "../components";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type CheckCue, type Issue, malayBudget, runChecks } from "../lib/checks";
import { aboutUsd, formatUsd, translateLinesCost } from "../lib/cost";
import type { Glossary } from "../lib/glossary";
import { useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_OPENAI_MODEL, DEFAULT_TRANSLATE_MODEL, GEMINI_MODELS, OPENAI_SUGGESTED_MODELS, friendlyError } from "../lib/llm";
import { exportIssues, lineText, lockLines } from "../lib/pipeline/lock";
import { type LineTranslateFlag, type ZhRowChoice, keepWords, planTranslation, retranslateStale, staleLineIds, translateLines } from "../lib/pipeline/translate";
import { translationSetup } from "../lib/pipeline/translateSetup";
import type { LineRecord } from "../lib/pipeline/types";
import { type PresetId, getPreset } from "../lib/presets";
import { lockedSystemPrompt } from "../lib/zhms";

const MODELS: Record<ApiProvider, string[]> = { Claude: CLAUDE_MODELS, OpenAI: OPENAI_SUGGESTED_MODELS, Gemini: GEMINI_MODELS };
const DEFAULT_MODEL: Record<ApiProvider, string> = { Claude: DEFAULT_TRANSLATE_MODEL, OpenAI: DEFAULT_OPENAI_MODEL, Gemini: DEFAULT_GEMINI_MODEL };
const KEY_OF = { Claude: "anthropic", OpenAI: "openai", Gemini: "google" } as const;

/** 馬來文行寫好了沒有：還沒寫幾句、改過中文要更新幾句 */
export function malayStatus(lines: LineRecord[]): { missing: number; stale: number } {
  return { missing: exportIssues(lines, "bilingual").missing, stale: staleLineIds(lines, "bilingual").length };
}

export default function MalayPanel({
  lines,
  onLines,
  presetId,
  glossary,
  people,
  onBusy,
  onJump,
}: {
  lines: LineRecord[];
  onLines: (lines: LineRecord[]) => void;
  presetId: PresetId;
  glossary: Glossary;
  /** 這集的人名（中文行照原文寫，不翻） */
  people: string[];
  onBusy?: (busy: boolean) => void;
  /** 點一個問題：回到校對跳到那一句 */
  onJump?: (i: number) => void;
}) {
  const { keys } = useKeys();
  // CCY 長影片的定稿：雙語的中文行用全中文
  const zhRow: ZhRowChoice = presetId === "ccy-long" ? "zh" : "source";
  // 有 Claude 的 key 就用 Claude（翻譯頁的推薦），沒有就用有 key 的另一家
  const firstWithKey = (["Claude", "OpenAI", "Gemini"] as const).find((p) => !!keys[KEY_OF[p]]) ?? "Claude";
  const [chosen, setChosen] = useState<ApiProvider | null>(null);
  const provider = chosen ?? firstWithKey;
  const [modelPick, setModelPick] = useState<string | null>(null);
  const model = modelPick && MODELS[provider].includes(modelPick) ? modelPick : DEFAULT_MODEL[provider];
  const apiKey = keys[KEY_OF[provider]];
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [flags, setFlags] = useState<LineTranslateFlag[]>([]);
  const abort = useRef<AbortController | null>(null);
  const toTrad = useToTraditional();

  const setup = useMemo(() => translationSetup(glossary, { preset: presetId, extraPeople: people }), [glossary, presetId, people]);
  const keep = useMemo(() => keepWords(setup), [setup]);
  const malay = (getPreset(presetId).malay ?? getPreset("ccy-long").malay)!;
  // 翻譯前會先鎖定原文；估算照鎖定後的樣子算
  const plan = useMemo(() => planTranslation(lockLines(lines), { target: "bilingual", zhRow, keep }), [lines, zhRow, keep]);
  const systemChars = useMemo(() => lockedSystemPrompt(setup).length, [setup]);
  const cost = translateLinesCost(model, plan, systemChars);
  const { missing, stale } = malayStatus(lines);
  const live = useMemo(() => lines.filter((l) => l.source.trim()), [lines]);
  const done = missing === 0 && stale === 0;
  // 還沒開始寫：講華文、英文的句子都還沒有馬來文（講馬來文的句子本來就有）
  const started = live.some((l) => (l.lang ?? "zh") !== "ms" && !!l.ms?.text?.trim());

  async function run(onlyStale: boolean) {
    if (!apiKey) return;
    setError(null);
    setNotice(null);
    setProgress(0);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    onBusy?.(true);
    try {
      const locked = lockLines(lines);
      const opts = { apiKey, provider, model, target: "bilingual" as const, zhRow, setup, budgetOf: (sec: number) => malayBudget(sec, malay).max, signal: ctrl.signal, onProgress: (d: number, t: number) => setProgress(t ? d / t : 1) };
      const r = onlyStale ? await retranslateStale(locked, opts) : await translateLines(locked, opts);
      onLines(r.lines);
      setFlags(r.flags);
      if (r.fatalError) setError(`${r.fatalError} 已經寫好的部分照樣可以下載。`);
      else if (r.failures.length) setError(`有 ${r.failures.reduce((n, f) => n + f.ids.length, 0)} 句沒有寫成功，再按一次只會重送這些句子。`);
      setNotice(`寫好了：AI 寫了 ${r.asked.ms} 句馬來文、${r.asked.zh} 句中文，${r.spoken.zh + r.spoken.ms} 行直接用原話${r.costUsd != null ? `，這次大約 ${formatUsd(r.costUsd)}` : ""}。`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setRunning(false);
      onBusy?.(false);
      abort.current = null;
    }
  }

  // 寫好之後的檢查：AI 標出要人看的句子，加上雙語字幕的規則（馬來文太長、標點、對照表）
  const index = useMemo(() => new Map(live.map((l, i) => [l.id, i])), [live]);
  const checkCues = useMemo<CheckCue[]>(
    () =>
      live.map((l) => {
        const [zh, ms] = lineText(l, "bilingual", { zhRow });
        return { start: l.start, end: l.end, text: zh, lang: l.lang, ms: l.ms?.text?.trim() ? ms : undefined };
      }),
    [live, zhRow],
  );
  const issues = useMemo<Issue[]>(() => {
    if (!started) return [];
    const confirm: Issue[] = flags.filter((f) => f.kind !== "glossary" && index.has(f.id)).map((f) => ({ i: index.get(f.id)!, kind: "confirm", msg: f.msg }));
    return [...confirm, ...runChecks(checkCues, getPreset(presetId), { pairs: setup.pairs, toTraditional: toTrad })];
  }, [started, flags, index, checkCues, presetId, setup, toTrad]);

  const sendText = plan.send === 0 ? "" : `${plan.send} 句要請 AI 寫${cost == null ? "" : `，${aboutUsd(cost).trim()}`}`;
  return (
    <div className="malay-panel" aria-label="馬來文行">
      <div className="malay-head">
        <div>
          <strong>馬來文行</strong>
          <small>
            {done
              ? `${live.length} 句都有馬來文了。`
              : !started
                ? `中文校對好了，接著請 AI 寫每句下面的馬來文。講馬來文的句子直接用原話；${sendText || "沒有要送 AI 的句子"}。`
                : missing > 0
                  ? `還有 ${missing} 句沒有馬來文。`
                  : `有 ${stale} 句改過中文，馬來文要跟著更新。`}
          </small>
        </div>
        {!done && (
          <div className="actions">
            {running ? (
              <button className="btn" onClick={() => abort.current?.abort()}>
                停止
              </button>
            ) : missing === 0 && stale > 0 ? (
              <button className="btn primary" onClick={() => run(true)} disabled={!apiKey}>
                更新這 {stale} 句
              </button>
            ) : (
              <button className="btn primary" onClick={() => run(false)} disabled={!apiKey}>
                {!started ? "寫馬來文" : `補寫 ${missing} 句`}
              </button>
            )}
          </div>
        )}
      </div>
      {!apiKey && <NeedKeys ids={[KEY_OF[provider]]} />}
      {running && <Progress value={progress} label="AI 寫馬來文中…" />}
      {error && <Alert kind="error">{error}</Alert>}
      {notice && !running && <p className="hint">{notice}</p>}
      {issues.length > 0 && <CheckPanel issues={issues} times={checkCues.map((c) => c.start)} manual onJump={onJump} />}
      <Advanced title="換翻譯的 AI" summary={`${provider} ${model}`}>
        <Segmented
          label="翻譯用的 AI"
          value={provider}
          onChange={(p) => {
            setChosen(p);
            setModelPick(null);
          }}
          disabled={running}
          options={[
            { value: "Claude", label: "Claude（推薦）" },
            { value: "OpenAI", label: "OpenAI" },
            { value: "Gemini", label: "Gemini" },
          ]}
        />
        <select value={model} onChange={(e) => setModelPick(e.target.value)} disabled={running} aria-label="翻譯用的模型">
          {MODELS[provider].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </Advanced>
    </div>
  );
}
