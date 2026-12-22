// 下載步驟裡的翻譯行（預設馬來文，也可以是其他語言）：看完一遍按下一步就自動寫，寫完只問 AI 沒把握的幾句，一次一句。
// 和翻譯頁用同一套程式（lib/pipeline/translate.ts）：講馬來文的句子直接用原話，只翻講華文、英文的句子。
import { useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, NeedKeys, Progress, Segmented } from "../components";
import { useToTraditional } from "../CheckPanel";
import { IconAlert, IconCheck, IconGlobe } from "../icons";
import { type CheckCue, malayBudget, runChecks } from "../lib/checks";
import { aboutUsd, translateLinesCost } from "../lib/cost";
import type { Glossary } from "../lib/glossary";
import { type Keys, useKeys } from "../lib/keys";
import { type ApiProvider, CLAUDE_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_TRANSLATE_MODEL, GEMINI_MODELS, friendlyError } from "../lib/llm";
import { notify } from "../lib/notify";
import { exportIssues, lineText, lockNew, setTranslation } from "../lib/pipeline/lock";
import { type ZhRowChoice, keepWords, msWritten, planTranslation, retranslateStale, staleLineIds, translateLines } from "../lib/pipeline/translate";
import { translationSetup } from "../lib/pipeline/translateSetup";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type OutLang, outLang } from "../lib/output";
import { lacksZh, otherSystemPrompt, translateOther } from "../lib/pipeline/translateOther";
import { type PresetId, getPreset } from "../lib/presets";
import { lockedSystemPrompt } from "../lib/zhms";

/**
 * 2026-12-22 拿兩集定稿各 150 句盲評（馬來文審稿角度，滿分 5）：gpt-6-luna 不思考 意思 4.81、自然 4.80，和剪輯的定稿（4.80、4.50）同級，
 * 一集約 US$0.03；gpt-6.1-terra 4.74、4.80 約 US$0.28；gpt-6.2-sol 沒有更好，約 US$0.58。所以預設用最便宜的這個。
 */
export const MALAY_MODEL = "gpt-6-luna";
const MODELS: Record<ApiProvider, string[]> = { OpenAI: [MALAY_MODEL, "gpt-6.1-terra", "gpt-6.2-sol"], Claude: CLAUDE_MODELS, Gemini: GEMINI_MODELS };
const DEFAULT_MODEL: Record<ApiProvider, string> = { OpenAI: MALAY_MODEL, Claude: DEFAULT_TRANSLATE_MODEL, Gemini: DEFAULT_GEMINI_MODEL };
const KEY_OF = { Claude: "anthropic", OpenAI: "openai", Gemini: "google" } as const;
/** 這兩個不用思考就寫得好，思考反而會把句子縮太短 */
const NO_THINKING = new Set([MALAY_MODEL, "gpt-6.1-terra"]);
/** 寫好之後值得問人的；太長、太快是 AI 縮短過還是多一點點，定稿自己也有 5–10% 這樣，不問 */
const ASK_KINDS: ReadonlySet<string> = new Set(["msPunct", "msCase", "msWord", "glossary"]);
const PICK: ApiProvider[] = ["OpenAI", "Claude", "Gemini"];
const providerFor = (keys: Keys): ApiProvider => PICK.find((p) => !!keys[KEY_OF[p]]) ?? "OpenAI";
/** CCY 長影片的定稿：雙語的中文行用全中文 */
const zhRowOf = (id: PresetId, fromZh = false): ZhRowChoice => (fromZh || id === "ccy-long" ? "zh" : "source");

/** AI 寫不出來、留給人填的 */
const blank = (t: LineRecord["ms"]) => !!t?.unsure && !t.text?.trim() && !t.stale;

/** 馬來文行寫好了沒有：還沒寫幾句、改過中文要更新幾句 */
/** needZh：上面那行要中文，外語句的中文意思也要寫好才算 */
export function malayStatus(lines: LineRecord[], fromZh = false, needZh = false): { missing: number; stale: number } {
  // 不印中文的時候，中文意思舊了不用管
  const stale = (fromZh && !needZh ? lines.filter((l) => l.ms?.stale) : staleLineIds(lines, "bilingual")).length;
  if (!fromZh) return { missing: exportIssues(lines, "bilingual").missing, stale };
  return { missing: lines.filter((l) => l.source.trim() && !l.ms?.stale && !(msWritten(l) && l.ms?.text?.trim() && !(needZh && lacksZh(l)))).length, stale };
}

type Stored = Pick<Episode, "lines" | "to" | "other" | "zhMain">;
const seenText = (l: LineRecord) => l.zh?.text?.trim() || l.source;
/** 第二行換成這種語言：以前翻過的拿回來（之後文字改過的標成要更新），沒翻過就是空的 */
export function linesFor(ep: Stored, to: OutLang): LineRecord[] {
  if ((ep.to ?? "ms") === to) return ep.lines;
  const kept = ep.other?.[to];
  return ep.lines.map((l) => {
    const k = kept?.[l.id];
    if (!k) return l.ms ? { ...l, ms: undefined } : l;
    const { from, ...t } = k;
    // 中文行不是定稿的字幕：後來只是補了中文意思，原話沒變就不用重翻
    const same = from === seenText(l) || (!ep.zhMain && from !== "" && from === l.source);
    return { ...l, ms: same ? t : { ...t, stale: true } };
  });
}
/** 這種語言寫好的放回去；原本那種語言的收起來。一句都沒寫成（key 不對、按了停止）就什麼都不動 */
export function withLines<T extends Stored>(ep: T, to: OutLang, lines: LineRecord[]): T {
  const old = ep.to ?? "ms";
  if (old === to) return { ...ep, lines };
  if (!lines.some((l) => l.ms?.text?.trim())) return ep;
  const keep = Object.fromEntries(ep.lines.filter((l) => l.ms?.text?.trim()).map((l) => [l.id, { ...l.ms!, from: l.ms!.stale ? "" : seenText(l) }]));
  const other = { ...ep.other, ...(Object.keys(keep).length ? { [old]: keep } : {}) };
  delete other[to];
  return { ...ep, to: to === "ms" ? undefined : to, other, lines };
}

/** 接下來寫馬來文大約多少錢；不用寫就 0，沒有公布價格就 null */
export function malayCost(lines: LineRecord[], o: { presetId: PresetId; glossary: Glossary; people: string[]; keys: Keys; model?: string; fromZh?: boolean; to?: OutLang }): number | null {
  const model = o.model ?? DEFAULT_MODEL[providerFor(o.keys)];
  const setup = translationSetup(o.glossary, { preset: o.presetId, extraPeople: o.people });
  const plan = planTranslation(lockNew(lines), { target: "bilingual", zhRow: zhRowOf(o.presetId, o.fromZh), keep: keepWords(setup), fromZh: o.fromZh });
  return translateLinesCost(model, plan, (o.to && o.to !== "ms" ? otherSystemPrompt(o.to) : lockedSystemPrompt({ ...setup, fromZh: o.fromZh })).length, NO_THINKING.has(model) ? 0 : undefined);
}

export default function MalayPanel({
  lines,
  onLines,
  presetId,
  glossary,
  people,
  fromZh = false,
  to = "ms",
  withZh = true,
  takeAuto,
  onBusy,
  onLeft,
}: {
  lines: LineRecord[];
  onLines: (lines: LineRecord[]) => void;
  presetId: PresetId;
  glossary: Glossary;
  /** 這集的人名（中文行照原文寫，不翻） */
  people: string[];
  /** 中文行就是人校對過的定稿：馬來文從中文行翻 */
  fromZh?: boolean;
  /** 翻成什麼語言 */
  to?: OutLang;
  /** 上面要不要一行中文 */
  withZh?: boolean;
  /** 剛按「看完了，寫馬來文」過來：回傳 true 一次，就直接開始寫 */
  takeAuto?: () => boolean;
  onBusy?: (busy: boolean) => void;
  /** 還有幾句馬來文要看 */
  onLeft?: (n: number) => void;
}) {
  const { keys } = useKeys();
  const zhRow = zhRowOf(presetId, fromZh);
  const [chosen, setChosen] = useState<ApiProvider | null>(null);
  const provider = chosen ?? providerFor(keys);
  const [modelPick, setModelPick] = useState<string | null>(null);
  const model = modelPick && MODELS[provider].includes(modelPick) ? modelPick : DEFAULT_MODEL[provider];
  const apiKey = keys[KEY_OF[provider]];
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** 寫的時候人可能去了別頁：通知點回這一步 */
  const backTo = useRef(window.location.hash);
  const toTrad = useToTraditional();

  const setup = useMemo(() => translationSetup(glossary, { preset: presetId, extraPeople: people }), [glossary, presetId, people]);
  const label = outLang(to).label;
  /** 其他語言而且不是從中文定稿翻：外語句的中文意思要一起寫 */
  const needZh = to !== "ms" && withZh && !fromZh;
  const malay = (getPreset(presetId).malay ?? getPreset("ccy-long").malay)!;
  const { missing, stale } = malayStatus(lines, fromZh || to !== "ms", needZh);
  const done = missing === 0 && stale === 0;
  const cost = useMemo(() => (done ? 0 : malayCost(lines, { presetId, glossary, people, keys, model, fromZh, to })), [done, lines, presetId, glossary, people, keys, model, fromZh, to]);
  const live = useMemo(() => lines.filter((l) => l.source.trim()), [lines]);
  // 還沒開始寫：講華文、英文的句子都還沒有馬來文（講馬來文的句子本來就有）
  const started = live.some((l) => (fromZh || to !== "ms" ? !!l.ms?.model : (l.lang ?? "zh") !== "ms") && !!l.ms?.text?.trim());
  // AI 說聽不懂、留空的句子：再送也一樣，只能由人填（下面會問）
  const askable = live.filter((l) => blank(l.ms) || (!fromZh && blank(l.zh))).length;

  async function run(onlyStale: boolean) {
    if (!apiKey || abort.current) return;
    setError(null);
    setNotice(null);
    setProgress(0);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    onBusy?.(true);
    try {
      // 只鎖還沒鎖的：整份重鎖會把校對好的中文行換回轉錄的原話
      const locked = lockNew(lines);
      const opts = {
        apiKey,
        provider,
        model,
        target: "bilingual" as const,
        zhRow,
        fromZh,
        keepBlank: true,
        setup,
        budgetOf: (sec: number) => malayBudget(sec, malay).max,
        signal: ctrl.signal,
        onProgress: (d: number, t: number) => setProgress(t ? d / t : 1),
        ...(NO_THINKING.has(model) ? { reasoningEffort: "none", concurrency: 6 } : {}),
      };
      const r =
        to === "ms"
          ? await (onlyStale ? retranslateStale(locked, opts) : translateLines(locked, opts)).then((x) => ({ ...x, n: x.asked.ms }))
          : // 其他語言：名單只給人名、品牌的拼法，馬來文的對照表用不上
            await translateOther(locked, { ...opts, to, onlyStale, needZh, names: setup.people }).then((x) => ({ ...x, n: x.asked }));
      onLines(r.lines);
      const failed = r.failures.reduce((n, f) => n + f.ids.length, 0);
      if (r.fatalError) setError(`${r.fatalError} 已經寫好的部分有留著。`);
      else if (failed) setError(`有 ${failed} 句沒有寫成功，再按一次只會重送這些句子。`);
      else notify(`${label}寫好了`, "點一下回去下載雙語字幕", window.location.hash.startsWith("#/transcribe") ? undefined : backTo.current);
      setNotice(`AI 寫了 ${r.n} 句${label}${r.costUsd != null ? `，${aboutUsd(r.costUsd).trim()}` : ""}。`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      abort.current = null;
      setRunning(false);
      onBusy?.(false);
    }
  }
  // 從「看一遍」按下一步過來：不用再按一次
  useEffect(() => {
    // 記號一進來就用掉：已經寫好的話，之後只是點步驟過來也不會自己再跑
    const auto = takeAuto?.();
    if (auto && !done) void run(missing === 0);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 寫好之後只問 AI 標出來的，加上標點、對照表。中文行也是 AI 寫的時候（一般長片的馬來文句、英文句），中文行也問
  const [okd, setOkd] = useState<ReadonlySet<string>>(() => new Set());
  const review = useMemo<AskItem[]>(() => {
    if (!started || running) return [];
    const out: AskItem[] = [];
    const cues = live.map<CheckCue>((l) => {
      const [zh, ms] = lineText(l, "bilingual", { zhRow });
      return { start: l.start, end: l.end, text: zh, lang: fromZh ? "zh" : l.lang, ms: l.ms?.text?.trim() ? ms : undefined };
    });
    const found = new Map<number, string[]>();
    // 標點、對照表的檢查是馬來文的規則
    if (to === "ms") for (const x of runChecks(cues, getPreset(presetId), { pairs: setup.pairs, toTraditional: toTrad })) if (ASK_KINDS.has(x.kind)) found.set(x.i, [...(found.get(x.i) ?? []), x.msg]);
    live.forEach((l, i) => {
      if (!fromZh && l.zh?.unsure && !l.zh.stale) out.push({ line: l, row: "zh", over: l.source, text: l.zh.text ?? "", why: l.zh.unsure });
      const why = l.ms?.stale ? undefined : (l.ms?.unsure ?? (fromZh || (l.lang ?? "zh") !== "ms" ? found.get(i)?.join("；") : undefined));
      if (why) out.push({ line: l, row: "ms", over: cues[i].text, text: l.ms?.text ?? "", why });
    });
    return out;
  }, [started, running, live, zhRow, fromZh, to, presetId, setup, toTrad]);
  const okKey = (x: Pick<AskItem, "line" | "row" | "text">) => `${x.line.id}|${x.row}|${x.text}`;
  // 空白的不能跳過，不然下載不了
  const left = review.filter((x) => !x.text.trim() || !okd.has(okKey(x)));
  useEffect(() => {
    onLeft?.(running ? 0 : left.length);
  }, [left.length, running]); // eslint-disable-line react-hooks/exhaustive-deps
  function answer(x: AskItem, typed: string) {
    const text = typed.trim();
    if (!text) return;
    const was = x.line[x.row];
    if (text !== was?.text || was?.unsure) onLines(lines.map((l) => (l.id === x.line.id ? setTranslation(lockNew([l])[0], x.row, { text, model: was?.model ?? "human" }, { spoken: true }) : l)));
    setOkd((s) => new Set(s).add(okKey({ ...x, text })));
  }

  return (
    <div className="malay-panel" aria-label={`${label}行`}>
      <div className="malay-head">
        <span className={`malay-icon ${done ? "ok" : ""}`}>{done ? <IconCheck size={20} /> : <IconGlobe size={20} />}</span>
        <div>
          <strong>{running ? `AI 正在寫${label}` : done ? `${label}寫好了` : `${label}行`}</strong>
          <small>
            {running
              ? "大約一兩分鐘，寫好會跳通知。"
              : done
                ? (notice ?? `${live.length} 句都有${label}了。`)
                : !started
                  ? `${fromZh ? "從校對好的中文" : "從校對好的字幕"}寫成${label}${cost ? `，${aboutUsd(cost).trim()}` : ""}。`
                  : missing > 0
                    ? missing > askable
                      ? `還有 ${missing} 句沒有${label}。`
                      : `剩 ${missing} 句 AI 寫不出來，請你填。`
                    : `有 ${stale} 句改過中文，${label}要跟著更新。`}
          </small>
        </div>
        {(running || missing > askable || stale > 0) && (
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
                {!started ? `寫${label}` : `補寫 ${missing - askable} 句`}
              </button>
            )}
          </div>
        )}
      </div>
      {!apiKey && !done && <NeedKeys ids={[KEY_OF[provider]]} />}
      {running && <Progress value={progress} label={`寫${label}中…`} />}
      {error && <Alert kind="error">{error}</Alert>}
      {left.length > 0 && <Ask key={okKey(left[0])} label={label} item={left[0]} left={left.length} onOk={(t) => answer(left[0], t)} onAll={() => setOkd(new Set([...okd, ...left.map(okKey)]))} />}
      {!done && (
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
              { value: "OpenAI", label: "OpenAI（推薦）" },
              { value: "Claude", label: "Claude" },
              { value: "Gemini", label: "Gemini" },
            ]}
          />
          <select value={model} onChange={(e) => setModelPick(e.target.value)} disabled={running} aria-label="翻譯用的模型">
            {MODELS[provider].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </Advanced>
      )}
    </div>
  );
}

/** 要人看的一句：row 是哪一行要看，over 是對照的那一行 */
type AskItem = { line: LineRecord; row: "zh" | "ms"; over: string; text: string; why: string };

/** 一次問一句：看中文和馬來文，改一改或按沒問題 */
function Ask({ label, item, left, onOk, onAll }: { label: string; item: AskItem; left: number; onOk: (text: string) => void; onAll: () => void }) {
  const { over, why, text: was } = item;
  const [text, setText] = useState(was);
  return (
    <div className="malay-ask" role="group" aria-label={`看這句${label}`}>
      <p className="malay-ask-head">
        <IconAlert size={18} />
        <span>
          還有 {left} 句看一下：{why}
        </span>
      </p>
      <p className="malay-zh">{over}</p>
      <textarea
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\n/g, " "))}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.key !== "Enter") return;
          e.preventDefault();
          onOk(text);
        }}
        aria-label={item.row === "zh" ? "中文" : label}
        placeholder={item.row === "zh" ? "這句的中文" : `這句的${label}`}
      />
      <div className="actions">
        <button type="button" className="btn primary" onClick={() => onOk(text)} disabled={!text.trim()}>
          <IconCheck size={18} />
          {text.trim() === was ? "沒問題" : "改好了"}
        </button>
        {!!was && left > 1 && (
          <button type="button" className="link-btn" onClick={onAll}>
            全部沒問題
          </button>
        )}
      </div>
    </div>
  );
}
