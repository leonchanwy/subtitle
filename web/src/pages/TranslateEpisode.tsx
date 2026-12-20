// 翻譯頁的新框架流程：從影音轉字幕帶過來每句一筆的資料（Episode），照鎖定的原文翻中文行和馬來文行。
// 講的語言那一行直接用原話，不送模型；原話版、全中文版、雙語版都從同一份資料輸出。
import { useMemo, useRef, useState } from "react";
import { Alert, CopyButton, Field, NeedKeys, PageHeader, Progress, Result, RunButton, Section, Segmented, useLeaveWarning } from "../components";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type CheckCue, type Issue, malayBudget, runChecks } from "../lib/checks";
import { PRICES_CHECKED, formatUsd, translateLinesCost } from "../lib/cost";
import { glossaryEntries, glossaryPairs, loadGlossary } from "../lib/glossary";
import { recordTranslate } from "../lib/history";
import { useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_OPENAI_MODEL, DEFAULT_TRANSLATE_MODEL, GEMINI_MODELS, OPENAI_SUGGESTED_MODELS, friendlyError } from "../lib/llm";
import { exportIssues, lineText, linesToSrt, lockLines } from "../lib/pipeline/lock";
import { type LineTranslateFlag, type TranslateTarget, type ZhRowChoice, keepWords, planTranslation, retranslateStale, staleLineIds, translateLines } from "../lib/pipeline/translate";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { getPreset, registerOf, variantPairs } from "../lib/presets";
import { type Subtitle, type Translation, baseName, downloadText } from "../lib/srt";
import { CCY_MALAY_STYLE } from "../lib/translator";
import { type ZhMsSetup, lockedSystemPrompt } from "../lib/zhms";

const ZH = "繁體中文";
const MS = "馬來語";

/** CCY 長影片的馬來文規則、語體、對照表、這集人名（和翻譯頁套用 CCY 長影片標準時一樣） */
export function lockedSetup(style = CCY_MALAY_STYLE): Omit<ZhMsSetup, "budgets" | "langs"> {
  const preset = getPreset("ccy-long");
  const malay = preset.malay!;
  const glossary = loadGlossary("ccy-long");
  const entries = glossaryEntries(glossary);
  return {
    rules: malay.rules,
    register: registerOf(malay),
    contLower: malay.contLower === true,
    pairs: glossaryPairs(glossary),
    misheard: entries.flatMap((e) => e.misheard.map((m) => [m, e.zh] as [string, string])),
    variants: variantPairs(preset.variants),
    style,
    people: entries.filter((e) => e.group === "people").map((e) => (e.ms && e.ms !== e.zh ? `${e.zh} → ${e.ms}` : e.zh)),
  };
}

const srtTime = (sec: number) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))},${p(ms % 1000, 3)}`;
};

/** 舊版紀錄頁也讀得到的格式：原文放 subs，中文行和馬來文行放 trans */
export function episodeToSubs(lines: LineRecord[], zhRow: ZhRowChoice): { subs: Subtitle[]; trans: Translation[] } {
  const live = lines.filter((l) => l.source.trim());
  return {
    subs: live.map((l, i) => ({ id: String(i + 1), timestamp: `${srtTime(l.start)} --> ${srtTime(l.end)}`, text: l.source })),
    trans: live.map((l) => {
      const [zh, ms] = lineText(l, "bilingual", { zhRow });
      return { original: l.source, [ZH]: zh, [MS]: ms } as Translation;
    }),
  };
}

type Output = "bilingual" | "zh" | "source";
const OUTPUTS: { value: Output; label: string }[] = [
  { value: "bilingual", label: "雙語：上中文、下馬來文" },
  { value: "zh", label: "全中文版" },
  { value: "source", label: "原話版（照實際講的話）" },
];

export default function TranslateEpisode({ episode, name, preset, initial }: { episode: Episode; name: string; preset?: string; initial?: { target?: TranslateTarget; zhRow?: ZhRowChoice; reopenedAt?: number } }) {
  const { keys } = useKeys();
  const ccy = preset === "ccy-long";
  const [lines, setLines] = useState<LineRecord[]>(episode.lines);
  const [target, setTarget] = useState<TranslateTarget>(initial?.target ?? "bilingual");
  // CCY 長影片照長影片標準和定稿：雙語的中文行用全中文
  const [zhRow, setZhRow] = useState<ZhRowChoice>(initial?.zhRow ?? (ccy ? "zh" : "source"));
  const [provider, setProvider] = useState<ApiProvider>("Claude");
  const [model, setModel] = useState(DEFAULT_TRANSLATE_MODEL);
  const apiKey = provider === "OpenAI" ? keys.openai : provider === "Gemini" ? keys.google : keys.anthropic;
  const models = provider === "Claude" ? CLAUDE_MODELS : provider === "Gemini" ? GEMINI_MODELS : OPENAI_SUGGESTED_MODELS;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initial?.reopenedAt ? `從紀錄打開的翻譯結果（${new Date(initial.reopenedAt).toLocaleString()}）。可以換格式下載，或繼續翻譯。` : null);
  const [flags, setFlags] = useState<LineTranslateFlag[]>([]);
  const [translated, setTranslated] = useState(!!initial?.reopenedAt);
  const [output, setOutput] = useState<Output>("bilingual");
  const [downloaded, setDownloaded] = useState(!!initial?.reopenedAt);
  const abort = useRef<AbortController | null>(null);
  useLeaveWarning(translated && !downloaded);
  const toTrad = useToTraditional();

  const setup = useMemo(() => lockedSetup(), []);
  const keep = useMemo(() => keepWords(setup), [setup]);
  const malay = getPreset("ccy-long").malay!;
  const live = useMemo(() => lines.filter((l) => l.source.trim()), [lines]);
  const unlocked = live.filter((l) => !l.locked).length;
  const langCount = { zh: 0, ms: 0, en: 0 };
  for (const l of live) langCount[l.lang ?? "zh"]++;
  const plan = useMemo(() => planTranslation(lines, { target, zhRow, keep }), [lines, target, zhRow, keep]);
  const stale = staleLineIds(lines, target);
  const systemChars = useMemo(() => lockedSystemPrompt(setup).length, [setup]);
  const cost = translateLinesCost(model, plan, systemChars);

  async function run(onlyStale: boolean) {
    if (!apiKey) return;
    setError(null);
    setNotice(null);
    setProgress(0);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    try {
      const opts = {
        apiKey,
        provider,
        model,
        target,
        zhRow,
        setup,
        budgetOf: (sec: number) => malayBudget(sec, malay).max,
        signal: ctrl.signal,
        onProgress: (d: number, t: number) => setProgress(t ? d / t : 1),
      };
      const r = onlyStale ? await retranslateStale(lines, opts) : await translateLines(lines, opts);
      setLines(r.lines);
      setFlags(r.flags);
      setTranslated(true);
      setDownloaded(false);
      setOutput(target === "zh" ? "zh" : "bilingual");
      const ep: Episode = { ...episode, lines: r.lines };
      void recordTranslate({ ...episodeToSubs(r.lines, zhRow), lang1: MS, lang2: ZH, name: baseName(name), standard: ccy, mixed: true, episode: ep, target, zhRow }, `${provider} ${model}`, preset).catch(() => {});
      const parts = [`送模型翻了 ${r.asked.zh} 句中文行、${r.asked.ms} 句馬來文行`, `${r.spoken.zh + r.spoken.ms} 行直接用原話`];
      if (r.costUsd != null) parts.push(`這次大約 ${formatUsd(r.costUsd)}`);
      if (r.fatalError) setError(`${r.fatalError} 已經翻好的部分仍可下載。`);
      else if (r.failures.length) setError(`有 ${r.failures.reduce((n, f) => n + f.ids.length, 0)} 句沒有翻成功，再按一次會只重送這些句子。`);
      setNotice(`完成：${parts.join("，")}。`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setRunning(false);
      abort.current = null;
    }
  }

  const srt = useMemo(() => linesToSrt(lines, output, { zhRow }), [lines, output, zhRow]);
  const issuesForOutput = exportIssues(lines, output);
  const index = useMemo(() => new Map(live.map((l, i) => [l.id, i])), [live]);
  const checkCues = useMemo<CheckCue[]>(
    () =>
      live.map((l) => {
        const [zh, ms] = lineText(l, "bilingual", { zhRow });
        return { start: l.start, end: l.end, text: zh, lang: l.lang, ms: output === "bilingual" && l.ms?.text?.trim() ? ms : undefined };
      }),
    [live, zhRow, output],
  );
  const issues = useMemo<Issue[]>(() => {
    if (!translated) return [];
    const confirm: Issue[] = flags.filter((f) => f.kind !== "glossary" && index.has(f.id)).map((f) => ({ i: index.get(f.id)!, kind: "confirm", msg: f.msg }));
    return [...confirm, ...runChecks(checkCues, getPreset("ccy-long"), { pairs: setup.pairs, toTraditional: toTrad })];
  }, [translated, flags, index, checkCues, setup, toTrad]);
  const fileName = `${baseName(name)}_${output === "bilingual" ? "雙語" : output === "zh" ? "全中文" : "原話"}.srt`;

  return (
    <div>
      <PageHeader icon="🌐" title="雙語字幕翻譯" desc="照鎖定的原文翻中文行和馬來文行。講華文的句子中文行直接用原話、講馬來文的句子馬來文行直接用原話，只翻另一行。" />
      <Alert kind="info">
        已接上剛才校對好的 {live.length} 句：華文 {langCount.zh} 句、馬來文 {langCount.ms} 句、英文 {langCount.en} 句。原話版、全中文版、雙語版都從這份資料產生，不會各翻一次。
      </Alert>

      <Section step={1} title="原文">
        {unlocked > 0 ? (
          <>
            <Alert kind="warn">還有 {unlocked} 句原文沒有鎖定。原文鎖定了才會翻譯，之後再改原文，翻譯會自動標成需要更新。</Alert>
            <div className="actions">
              <button className="btn" onClick={() => setLines((ls) => lockLines(ls))} disabled={running}>
                鎖定全部原文
              </button>
            </div>
          </>
        ) : (
          <p>全部 {live.length} 句原文都鎖定了。</p>
        )}
        {stale.length > 0 && (
          <>
            <Alert kind="warn">有 {stale.length} 句原文改過，翻譯需要更新。</Alert>
            <div className="actions">
              <button className="btn" onClick={() => run(true)} disabled={running || !apiKey}>
                更新這 {stale.length} 句
              </button>
            </div>
          </>
        )}
      </Section>

      <Section step={2} title="要做什麼">
        <Field label="要做">
          <Segmented
            label="要做"
            value={target}
            onChange={setTarget}
            disabled={running}
            options={[
              { value: "bilingual", label: "雙語版", sub: "中文行加馬來文行" },
              { value: "zh", label: "全中文版", sub: "不翻馬來文，比較省" },
            ]}
          />
        </Field>
        {target === "bilingual" && (
          <Field label="雙語的中文行" hint={ccy ? "CCY 長影片的定稿用全中文。" : undefined}>
            <Segmented
              label="雙語的中文行"
              value={zhRow}
              onChange={setZhRow}
              disabled={running}
              options={[
                { value: "zh", label: "全中文", sub: "夾雜的英文、馬來文詞也寫成中文" },
                { value: "source", label: "原話", sub: "華文句照實際講的話" },
              ]}
            />
          </Field>
        )}
        <Field label="AI 服務">
          <Segmented
            label="AI 服務"
            value={provider}
            onChange={(p) => {
              setProvider(p);
              setModel(p === "Claude" ? DEFAULT_TRANSLATE_MODEL : p === "Gemini" ? DEFAULT_GEMINI_MODEL : DEFAULT_OPENAI_MODEL);
            }}
            disabled={running}
            options={[
              { value: "Claude", label: "Claude（推薦）" },
              { value: "OpenAI", label: "OpenAI" },
              { value: "Gemini", label: "Gemini" },
            ]}
          />
        </Field>
        <Field label="模型">
          <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running} aria-label="模型">
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <p className="price-line">
            {plan.send === 0
              ? `沒有要送模型的句子${plan.spoken.zh + plan.spoken.ms ? `，${plan.spoken.zh + plan.spoken.ms} 行會直接用原話` : ""}。`
              : `這次要送 ${plan.send} 句：${plan.zh.n} 句寫中文行、${plan.ms.n} 句寫馬來文行；${plan.spoken.zh + plan.spoken.ms} 行直接用原話。${cost == null ? `${model} 的價格官方沒有公布，沒辦法估算。` : `用 ${model} 大概 ${formatUsd(cost)}。`}`}{" "}
            估算，價格查於 {PRICES_CHECKED}。
          </p>
        </Field>
        <NeedKeys ids={[provider === "OpenAI" ? "openai" : provider === "Gemini" ? "google" : "anthropic"]} />
        <RunButton running={running} disabled={!apiKey || (plan.send === 0 && plan.filled.zh + plan.filled.ms === 0)} onRun={() => run(false)} onStop={() => abort.current?.abort()} label="開始翻譯" runningLabel="翻譯中…" />
        {running && <Progress value={progress} label="翻譯中" />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>

      {translated && (
        <Result title="翻譯完成" note={notice ?? `共 ${live.length} 句`} preview={srt} extra={<>
          {issuesForOutput.missing > 0 && <Alert kind="warn">這個格式還有 {issuesForOutput.missing} 句沒有翻譯，字幕裡會寫「〔待翻譯〕」。</Alert>}
          {issuesForOutput.unlocked > 0 && <Alert kind="warn">還有 {issuesForOutput.unlocked} 句原文沒有鎖定，這些句子沒有翻譯。</Alert>}
          {output !== "source" && <CheckPanel issues={issues} times={checkCues.map((c) => c.start)} manual />}
        </>}>
          <select className="inline-select" aria-label="下載格式" value={output} onChange={(e) => setOutput(e.target.value as Output)}>
            {OUTPUTS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <button className="btn primary big" onClick={() => (downloadText(srt, fileName), setDownloaded(true))}>
            下載 SRT
          </button>
          <CopyButton text={srt} />
        </Result>
      )}
      {notice && !translated && <Alert kind="info">{notice}</Alert>}
    </div>
  );
}
