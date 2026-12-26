// 翻譯頁的新框架流程：從影音轉字幕帶過來每句一筆的資料（Episode），照鎖定的原文翻中文行和馬來文行。
// 講的語言那一行直接用原話，不送模型；原話版、全中文版、雙語版都從同一份資料輸出。
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Alert, CopyButton, Field, PageHeader, Progress, Result, RowPicker, RunButton, Section, Segmented, useLeaveWarning } from "../components";
import { NeedAiKey } from "../NeedAiKey";
import { errorNote } from "../errorNote";
import { IconGlobe } from "../icons";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type CheckCue, type Issue, malayBudget, runChecks } from "../lib/checks";
import { startPaid } from "../lib/busy";
import { PRICES_CHECKED, formatUsd, translateLinesCost } from "../lib/cost";
import { loadGlossary } from "../lib/glossary";
import { recordTranslate } from "../lib/history";
import { useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_OPENAI_MODEL, DEFAULT_TRANSLATE_MODEL, GEMINI_MODELS, OPENAI_SUGGESTED_MODELS, aiWithKey, isBusyError } from "../lib/llm";
import { type SrtRow, exportIssues, lineText, linesToSrt, lockNew, rowsMode } from "../lib/pipeline/lock";
import { type LineTranslateFlag, type TranslateTarget, type ZhRowChoice, keepWords, planTranslation, retranslateStale, staleLineIds, translateLines } from "../lib/pipeline/translate";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { translationSetup } from "../lib/pipeline/translateSetup";
import { type PresetId, getPreset, normalizePresetId, isCcy } from "../lib/presets";
import { type Subtitle, type Translation, baseName, downloadText } from "../lib/srt";
import { lockedSystemPrompt } from "../lib/zhms";

const ZH = "繁體中文";
const MS = "馬來語";

/** 馬來文規則、語體；名詞表和用字照這份字幕的風格（和翻譯頁套用 CCY 長影片標準時一樣；命令列也用同一份） */
export const lockedSetup = (preset: PresetId = "ccy-long") => translationSetup(loadGlossary(preset), { preset });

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

/** 下載時每一行可以放的東西 */
const ROW_CHOICES: { value: SrtRow; label: string }[] = [
  { value: "zh", label: "中文" },
  { value: "ms", label: "馬來文" },
  { value: "source", label: "原話（照實際講的話）" },
];
const ROW_NAMES: Record<SrtRow, string> = { zh: "中文", ms: "馬來文", source: "原話" };

/** 下載檔名：常用的三種照舊叫雙語、全中文、原話，其他照每行的順序 */
function rowsName(rows: SrtRow[]): string {
  const k = rows.join();
  return k === "zh,ms" ? "雙語" : k === "zh" ? "全中文" : k === "source" ? "原話" : rows.map((r) => ROW_NAMES[r]).join("");
}

export default function TranslateEpisode({ episode, name, preset, initial }: { episode: Episode; name: string; preset?: string; initial?: { target?: TranslateTarget; zhRow?: ZhRowChoice; reopenedAt?: number } }) {
  const { keys } = useKeys();
  const ccy = isCcy(preset);
  const [lines, setLines] = useState<LineRecord[]>(episode.lines);
  const [target, setTarget] = useState<TranslateTarget>(initial?.target ?? "bilingual");
  // CCY 長影片照長影片標準和定稿：雙語的中文行用全中文
  const [zhRow, setZhRow] = useState<ZhRowChoice>(initial?.zhRow ?? (ccy ? "zh" : "source"));
  const modelOf = (p: ApiProvider) => (p === "Claude" ? DEFAULT_TRANSLATE_MODEL : p === "Gemini" ? DEFAULT_GEMINI_MODEL : DEFAULT_OPENAI_MODEL);
  const [provider, setProvider] = useState<ApiProvider>(() => aiWithKey(keys, "Claude"));
  const [model, setModel] = useState(() => modelOf(provider));
  const apiKey = provider === "OpenAI" ? keys.openai : provider === "Gemini" ? keys.google : keys.anthropic;
  const models = provider === "Claude" ? CLAUDE_MODELS : provider === "Gemini" ? GEMINI_MODELS : OPENAI_SUGGESTED_MODELS;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<ReactNode>(null);
  const [notice, setNotice] = useState<string | null>(initial?.reopenedAt ? `從紀錄打開的翻譯結果（${new Date(initial.reopenedAt).toLocaleString()}）。可以換格式下載，或繼續翻譯。` : null);
  const [flags, setFlags] = useState<LineTranslateFlag[]>([]);
  const [translated, setTranslated] = useState(!!initial?.reopenedAt);
  // 下載時每行放什麼：預設上中文、下馬來文
  const [rows, setRows] = useState<SrtRow[]>(["zh", "ms"]);
  const output = rowsMode(rows);
  const [downloaded, setDownloaded] = useState(!!initial?.reopenedAt);
  const abort = useRef<AbortController | null>(null);
  useLeaveWarning(running || (translated && !downloaded));
  const toTrad = useToTraditional();

  const used = normalizePresetId(preset) ?? "ccy-long";
  const setup = useMemo(() => lockedSetup(used), [used]);
  const keep = useMemo(() => keepWords(setup), [setup]);
  const fromZh = !!episode.zhMain;
  const malay = getPreset("ccy-long").malay!;
  const live = useMemo(() => lines.filter((l) => l.source.trim()), [lines]);
  const unlocked = live.filter((l) => !l.locked).length;
  const langCount = { zh: 0, ms: 0, en: 0 };
  for (const l of live) langCount[l.lang ?? "zh"]++;
  const plan = useMemo(() => planTranslation(lines, { target, zhRow, keep, fromZh }), [lines, target, zhRow, keep, fromZh]);
  const stale = staleLineIds(lines, target);
  const systemChars = useMemo(() => lockedSystemPrompt({ ...setup, fromZh }).length, [setup, fromZh]);
  const cost = translateLinesCost(model, plan, systemChars);

  async function run(onlyStale: boolean) {
    if (!apiKey) return;
    setError(null);
    setNotice(null);
    setProgress(0);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    const finish = startPaid("translate");
    let ok = false;
    try {
      const opts = {
        apiKey,
        provider,
        model,
        target,
        zhRow,
        fromZh,
        setup,
        budgetOf: (sec: number) => malayBudget(sec, malay).max,
        signal: ctrl.signal,
        onProgress: (d: number, t: number) => setProgress(t ? d / t : 1),
      };
      const r = onlyStale ? await retranslateStale(lines, opts) : await translateLines(lines, opts);
      ok = !r.fatalError && !r.failures.length;
      setLines(r.lines);
      setFlags(r.flags);
      setTranslated(true);
      setDownloaded(false);
      setRows(target === "zh" ? ["zh"] : ["zh", "ms"]);
      const ep: Episode = { ...episode, lines: r.lines };
      void recordTranslate({ ...episodeToSubs(r.lines, zhRow), lang1: MS, lang2: ZH, name: baseName(name), standard: ccy, mixed: true, episode: ep, target, zhRow }, `${provider} ${model}`, preset).catch(() => {});
      const parts = [`送模型翻了 ${r.asked.zh} 句中文行、${r.asked.ms} 句馬來文行`, `${r.spoken.zh + r.spoken.ms} 行直接用原話`];
      if (r.costUsd != null) parts.push(`這次大約 ${formatUsd(r.costUsd)}`);
      if (r.fatalError) setError(`${r.fatalError} 已經翻好的部分仍可下載。`);
      else if (r.failures.length) {
        const n = r.failures.reduce((n, f) => n + f.ids.length, 0);
        const busy = r.failures.find((f) => isBusyError(f.message))?.message;
        setError(
          <>
            有 {n} 句沒有翻成功，再按一次會只重送這些句子。{busy && errorNote(busy, provider)}
          </>,
        );
      }
      setNotice(`完成：${parts.join("，")}。`);
    } catch (e) {
      setError(errorNote(e, provider));
    } finally {
      finish(ok);
      setRunning(false);
      abort.current = null;
    }
  }

  const srt = useMemo(() => linesToSrt(lines, output, { zhRow, rows }), [lines, output, zhRow, rows]);
  const issuesForOutput = exportIssues(lines, output);
  const index = useMemo(() => new Map(live.map((l, i) => [l.id, i])), [live]);
  const checkCues = useMemo<CheckCue[]>(
    () =>
      live.map((l) => {
        const [zh, ms] = lineText(l, "bilingual", { zhRow });
        return { start: l.start, end: l.end, text: zh, lang: fromZh ? "zh" : l.lang, ms: output === "bilingual" && l.ms?.text?.trim() ? ms : undefined };
      }),
    [live, zhRow, output, fromZh],
  );
  const issues = useMemo<Issue[]>(() => {
    if (!translated) return [];
    const confirm: Issue[] = flags.filter((f) => f.kind !== "glossary" && index.has(f.id)).map((f) => ({ i: index.get(f.id)!, kind: "confirm", msg: f.msg }));
    return [...confirm, ...runChecks(checkCues, { ...getPreset(used), malay }, { pairs: setup.pairs, toTraditional: toTrad })];
  }, [translated, flags, index, checkCues, setup, toTrad]);
  const fileName = `${baseName(name)}_${rowsName(rows)}.srt`;

  return (
    <div>
      <PageHeader icon={<IconGlobe size={24} />} title="雙語字幕翻譯" desc="照鎖定的原文翻中文行和馬來文行。講華文的句子中文行直接用原話、講馬來文的句子馬來文行直接用原話，只翻另一行。" />
      <Alert kind="info">
        已接上剛才校對好的 {live.length} 句：華文 {langCount.zh} 句、馬來文 {langCount.ms} 句、英文 {langCount.en} 句。原話版、全中文版、雙語版都從這份資料產生，不會各翻一次。
      </Alert>

      <Section step={1} title="原文">
        {unlocked > 0 ? (
          <>
            <Alert kind="warn">還有 {unlocked} 句原文沒有鎖定。原文鎖定了才會翻譯，之後再改原文，翻譯會自動標成需要更新。</Alert>
            <div className="actions">
              <button className="btn" onClick={() => setLines((ls) => lockNew(ls))} disabled={running}>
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
              setModel(modelOf(p));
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
        <NeedAiKey id={provider === "OpenAI" ? "openai" : provider === "Gemini" ? "google" : "anthropic"} what="中文加馬來文可以" />
        <RunButton running={running} disabled={!apiKey || (plan.send === 0 && plan.filled.zh + plan.filled.ms === 0)} need={!apiKey ? "先填上面的 API Key" : "這一集沒有要翻的句子"} onRun={() => run(false)} onStop={() => abort.current?.abort()} label="開始翻譯" runningLabel="翻譯中…" />
        {running && <Progress value={progress} label="翻譯中" />}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>

      {translated && (
        <Result title="翻譯完成" note={notice ?? `共 ${live.length} 句`} preview={srt} extra={<>
          {issuesForOutput.missing > 0 && <Alert kind="warn">這個格式還有 {issuesForOutput.missing} 句沒有翻譯，字幕裡會寫「〔待翻譯〕」。</Alert>}
          {issuesForOutput.unlocked > 0 && <Alert kind="warn">還有 {issuesForOutput.unlocked} 句原文沒有鎖定，這些句子沒有翻譯。</Alert>}
          {output !== "source" && <CheckPanel issues={issues} times={checkCues.map((c) => c.start)} manual />}
        </>}>
          <RowPicker choices={ROW_CHOICES} rows={rows} onRows={setRows} />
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
