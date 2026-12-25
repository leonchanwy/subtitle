import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, CopyButton, Field, FileDrop, NeedAiKey, PageHeader, Progress, Result, RowPicker, RunButton, Section, Segmented, PriceLine, modelPrice, useLeaveWarning, useSrtStats } from "../components";
import { errorNote } from "../errorNote";
import { IconGlobe } from "../icons";
import { startPaid } from "../lib/busy";
import { translateCost } from "../lib/cost";
import { useKeys } from "../lib/keys";
import {
  type ApiProvider,
  CLAUDE_MODELS,
  DEFAULT_TRANSLATE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  GEMINI_MODELS,
  MALAY_MODEL,
  OPENAI_SUGGESTED_MODELS,
  aiWithKey,
  isBusyError,
  isReasoningModel,
  listOpenAIChatModels,
  reasoningOptionsFor,
} from "../lib/llm";
import { MIXED_ZH_STYLE, type SpokenLang, keepSpokenLines } from "../lib/lang";
import { type CheckCue, type Issue, malayBudget, runChecks } from "../lib/checks";
import { glossaryEntries, glossaryPairs, loadGlossary } from "../lib/glossary";
import { MALAY_REGISTERS, type MalayRegister, getPreset, loadPresetEdits, parseSrtTime, registerOf, savePresetEdits, variantPairs, doesCcy, isCcy } from "../lib/presets";
import { type TranslateFlag, type ZhMsSetup, UNCLEAR_MARKER, zhmsSystemPrompt } from "../lib/zhms";
import CheckPanel, { useToTraditional } from "../CheckPanel";
import { type Handoff, type Subtitle, type Translation, ORIGINAL_ROW, baseName, cleanText, downloadText, formatSrtRows, parseSrt, readFileText, takeHandoff } from "../lib/srt";
import TranslateEpisode from "./TranslateEpisode";
import {
  type BatchStatus,
  LANGUAGE_OPTIONS,
  SubtitleTranslator,
  TEMPERATURE,
  CCY_COLOR,
  CCY_MALAY_STYLE,
  defaultRows,
  rowChoices,
  rowsFileName,
} from "../lib/translator";
import { recordTranslate, subsToSrt, takePendingOpen } from "../lib/history";

const MS = "馬來語";
const ZH = "繁體中文";

/** 一句 SRT 的停留時間（秒） */
function duration(s: Subtitle): number {
  const [a, b] = s.timestamp.split("-->");
  return Math.max(0, parseSrtTime(b ?? "") - parseSrtTime(a ?? ""));
}

/**
 * 套用 CCY 長影片標準時的翻譯設定：中文行原樣保留、只翻馬來文；
 * 帶馬來文規則、人稱語體、中馬對照表、這集人名、每句的字元上限。
 */
function standardOptions(subs: Subtitle[], langs: SpokenLang[] | undefined, style: string): ZhMsSetup {
  const preset = getPreset("ccy-long");
  const malay = preset.malay!;
  const glossary = loadGlossary("ccy-long");
  const entries = glossaryEntries(glossary);
  const budgets: Record<string, number> = {};
  subs.forEach((s) => (budgets[s.id] = malayBudget(duration(s), malay).max));
  const setup: ZhMsSetup = {
    rules: malay.rules,
    register: registerOf(malay),
    contLower: malay.contLower === true,
    pairs: glossaryPairs(glossary),
    misheard: entries.flatMap((e) => e.misheard.map((m) => [m, e.zh] as [string, string])),
    budgets,
    langs,
    variants: variantPairs(preset.variants),
    style,
    people: entries.filter((e) => e.group === "people").map((e) => (e.ms && e.ms !== e.zh ? `${e.zh} → ${e.ms}` : e.zh)),
  };
  return setup;
}

const failed = (v?: string) => !v || v.startsWith("[翻譯失敗]") || v.startsWith("[翻譯缺失]") || v.startsWith("[Translation") || v === "[System Error]";

const countFailed = (trans: Translation[]) => trans.filter((t) => Object.values(t).some((v) => v.startsWith("[翻譯失敗]") || v === "[System Error]")).length;

const ICONS: Record<BatchStatus["status"], string> = { pending: "⏳", running: "🔄", success: "✅", failed: "❌" };

export default function Translate() {
  const [handoff] = useState(() => takeHandoff());
  // 從「紀錄」打開：帶回上次的翻譯結果
  const [reopen] = useState(() => takePendingOpen("translate"));
  // 從影音轉字幕帶來每句一筆的資料（新框架）：照鎖定的原文翻，三種輸出都從同一份資料產生
  const episode = handoff?.episode ?? reopen?.data.episode;
  if (episode) {
    return (
      <TranslateEpisode
        episode={episode}
        name={handoff?.episode ? handoff.file.name : (reopen?.sourceName ?? "subtitle.srt")}
        preset={handoff?.episode ? handoff.preset : reopen?.preset}
        initial={handoff?.episode ? undefined : { target: reopen?.data.target, zhRow: reopen?.data.zhRow, reopenedAt: reopen?.updatedAt }}
      />
    );
  }
  return <SrtTranslate handoff={handoff} reopen={reopen} />;
}

/** 收起來時寫的：長的只寫開頭，手機才不會被撐寬 */
const briefStyle = (s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s);

/** 使用者上傳 SRT（或從錯字修正、舊流程接過來）時的翻譯 */
function SrtTranslate({ handoff, reopen }: { handoff: Handoff | null; reopen: ReturnType<typeof takePendingOpen<"translate">> }) {
  const { keys } = useKeys();
  const [provider, setProvider] = useState<ApiProvider>(() => aiWithKey(keys, "Claude"));
  /** 自己選過 AI 就不再替他換 */
  const [pickedAi, setPickedAi] = useState(false);
  const apiKey = provider === "OpenAI" ? keys.openai : provider === "Gemini" ? keys.google : keys.anthropic;

  const [openaiModels, setOpenaiModels] = useState<string[]>(OPENAI_SUGGESTED_MODELS);
  const [model, setModel] = useState(DEFAULT_TRANSLATE_MODEL);
  // 從影音轉字幕（CCY 長影片）接過來時，預設翻成馬來文、下載 CCY 雙語格式
  // 直接打開這一頁、上次長片也是做 CCY 的人一樣：語言、標準、寫法、AI 要一起換，只換語言會把校對好的中文重寫一遍
  const [ccy] = useState(() => (handoff?.preset || handoff?.langs ? isCcy(handoff.preset) : !reopen && doesCcy()));
  // 華馬混講：講的那個語言保留原話，只翻另一種語言
  const [mixed, setMixed] = useState(!!handoff?.langs);
  const [lang1, setLang1] = useState(ccy || handoff?.langs ? "馬來語" : "廣東話口語");
  const [lang2, setLang2] = useState(handoff?.langs || ccy ? "繁體中文" : "英文");
  const [prompt1, setPrompt1] = useState(ccy || handoff?.langs ? CCY_MALAY_STYLE : "口語化帶俚語");
  const [prompt2, setPrompt2] = useState(handoff?.langs ? MIXED_ZH_STYLE : "都市俚語");
  const [continuous, setContinuous] = useState(true);
  const [temperature, setTemperature] = useState(TEMPERATURE);
  const [effort, setEffort] = useState("none");
  // 套用 CCY 長影片標準：從影音轉字幕的 CCY 長影片接過來時預設勾起來；別的風格不套
  const [standard, setStandard] = useState(ccy || (!!handoff?.langs && !handoff.preset));
  const hasMalay = lang1 === MS || lang2 === MS;
  // 標準只用在中文 ↔ 馬來文：中文行保留原樣，只翻馬來文
  const zhMsPair = hasMalay && (lang1 === ZH || lang2 === ZH);
  const useStandard = standard && zhMsPair;
  /** 選成「馬來語＋繁體中文」就是要中馬雙語：一起套上標準和寫法，不想要可以取消勾選 */
  const pickLang = (which: 1 | 2, v: string) => {
    const other = which === 1 ? lang2 : lang1;
    (which === 1 ? setLang1 : setLang2)(v);
    if (mixed || zhMsPair || !((v === MS && other === ZH) || (v === ZH && other === MS))) return;
    setStandard(true);
    ((which === 1) === (v === MS) ? setPrompt1 : setPrompt2)(CCY_MALAY_STYLE);
  };
  useEffect(() => {
    if (!pickedAi) setProvider(aiWithKey(keys, useStandard ? "OpenAI" : "Claude"));
  }, [pickedAi, useStandard, keys]);
  // 馬來文的人稱語體、後半句小寫：存在 CCY 長影片的規則裡
  const [register, setRegister] = useState<MalayRegister>(() => registerOf(getPreset("ccy-long").malay));
  const [contLower, setContLower] = useState(() => getPreset("ccy-long").malay?.contLower === true);
  const saveMalay = (patch: { register?: MalayRegister; contLower?: boolean }) => {
    const e = loadPresetEdits("ccy-long");
    savePresetEdits("ccy-long", { ...e, malay: { ...e.malay, ...patch } });
  };
  const toTrad = useToTraditional();
  const [file, setFile] = useState<File | null>(handoff?.file ?? (reopen ? new File([subsToSrt(reopen.data.subs)], reopen.sourceName, { type: "text/plain" }) : null));

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statuses, setStatuses] = useState<BatchStatus[]>([]);
  const [error, setError] = useState<ReactNode>(null);
  const [notice, setNotice] = useState<string | null>(reopen ? `從紀錄打開的翻譯結果（${new Date(reopen.updatedAt).toLocaleString()}），共 ${reopen.data.subs.length} 條。可以換格式下載，或重新翻譯。` : null);
  const [result, setResult] = useState<{
    subs: Subtitle[];
    trans: Translation[];
    lang1: string;
    lang2: string;
    name: string;
    standard: boolean;
    mixed: boolean;
    flags?: TranslateFlag[];
    cont?: boolean[];
  } | null>(() => (reopen ? { ...reopen.data, name: baseName(reopen.sourceName) } : null));
  // 下載時每行放什麼、要不要 CCY 深藍字；null 表示照這次結果的預設
  const [layout, setLayout] = useState<{ rows: string[]; ccy: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [downloaded, setDownloaded] = useState(!!reopen);
  useLeaveWarning(running || (!!result && !downloaded));
  // 從「紀錄」打開：語言和選項回到當時的設定，重新翻譯時也一樣
  useEffect(() => {
    if (!reopen) return;
    setLang1(reopen.data.lang1);
    setLang2(reopen.data.lang2);
    setMixed(reopen.data.mixed);
    setStandard(reopen.data.standard);
  }, [reopen]);

  // 取得 OpenAI 可用模型（失敗就用預設值）
  useEffect(() => {
    if (provider !== "OpenAI" || !keys.openai) return;
    let cancelled = false;
    listOpenAIChatModels(keys.openai)
      .then((list) => {
        if (cancelled || !list.length) return;
        // 目前推薦的模型排前面，其他是你帳號裡可以用的
        const rec = OPENAI_SUGGESTED_MODELS.filter((m) => list.includes(m));
        list = [...rec, ...list.filter((m) => !rec.includes(m))];
        setOpenaiModels(list);
        setModel((m) => (list.includes(m) ? m : list.includes(openaiDefault) ? openaiDefault : list[0]));
      })
      .catch(() => {
        if (!cancelled) setOpenaiModels(OPENAI_SUGGESTED_MODELS);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, keys.openai]);

  const openaiDefault = useStandard ? MALAY_MODEL : DEFAULT_OPENAI_MODEL;
  useEffect(() => {
    setModel(provider === "Claude" ? DEFAULT_TRANSLATE_MODEL : provider === "Gemini" ? DEFAULT_GEMINI_MODEL : openaiModels.includes(openaiDefault) ? openaiDefault : openaiModels[0]);
  }, [provider, openaiDefault]);

  const stats = useSrtStats(file);
  // 套用標準時每批送規則、語體和用到的對照表，每條多秒數和上限，只回傳馬來文，太長的再修一次
  const stdChars = useMemo(() => (useStandard ? zhmsSystemPrompt(standardOptions([], undefined, prompt1)).length + 300 : 0), [useStandard, prompt1, register]);
  const costFor = (m: string) => (st: { lines: number; chars: number }) => translateCost(m, st, continuous, useStandard ? { systemChars: stdChars, perLine: true, zhms: true } : undefined);
  const models = provider === "Claude" ? CLAUDE_MODELS : provider === "Gemini" ? GEMINI_MODELS : openaiModels;
  const showEffort = provider === "OpenAI" && isReasoningModel(model);
  const effortOptions = reasoningOptionsFor(model);
  useEffect(() => {
    if (!effortOptions.includes(effort)) setEffort(effortOptions[0]);
  }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    if (!file || !apiKey) return;
    setError(null);
    setNotice(null);
    setResult(null);
    setLayout(null);
    setStatuses([]);
    setProgress(0);
    let subs: Subtitle[];
    try {
      subs = parseSrt(cleanText(await readFileText(file)));
    } catch (e) {
      setError(errorNote(e));
      return;
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    const finish = startPaid("translate");
    let ok = false;
    const t0 = performance.now();
    try {
      const langs = handoff?.file === file ? handoff?.langs : undefined;
      const translator = new SubtitleTranslator({
        ...(useStandard ? { zhms: standardOptions(subs, langs, lang1 === MS ? prompt1 : prompt2) } : {}),
        apiKey,
        provider,
        model,
        lang1,
        lang2,
        prompt1,
        prompt2,
        continuous,
        reasoningEffort: showEffort ? effort : null,
        temperature,
        onProgress: setProgress,
        onStatus: setStatuses,
        signal: ctrl.signal,
      });
      const { results, fatalError, flags, cont } = await translator.translateAll(subs);
      // 套用標準時講的語言已經保留原話；沒套用的華馬混講在這裡換回原話
      const trans = mixed && !useStandard ? keepSpokenLines(subs, results, langs) : results;
      const done = { subs, trans, lang1, lang2, name: baseName(file.name), standard: useStandard, mixed, flags, cont };
      setResult(done);
      void recordTranslate(done, `${provider} ${model}`, handoff?.preset).catch(() => {});
      setDownloaded(false);
      setLayout(null);
      ok = !fatalError && !countFailed(trans);
      if (fatalError) setError(`${fatalError} 已經翻好的部分仍可下載。`);
      else setNotice(`完成，共 ${subs.length} 條，花了 ${((performance.now() - t0) / 1000).toFixed(1)} 秒。`);
    } catch (e) {
      setError(errorNote(e, provider));
    } finally {
      finish(ok);
      setRunning(false);
      abort.current = null;
    }
  }

  // 深藍字是 CCY 長片的格式；節目短片寫法一樣，但字是白的
  const lay =
    layout ?? (result ? { ...defaultRows(result.lang1, result.lang2, result.mixed, result.standard), ...(handoff?.preset === "short-show" ? { ccy: false } : {}) } : null);
  const choices = result ? rowChoices(result.lang1, result.lang2, result.standard).map((v) => ({ value: v, label: v === ORIGINAL_ROW ? "原文（上傳的字幕）" : v })) : [];
  // CCY 深藍字只在有馬來文時才給選
  const canColor = !!result && [result.lang1, result.lang2].includes(MS);
  const color = canColor && lay?.ccy ? CCY_COLOR : undefined;
  const output = useMemo(() => (result && lay ? formatSrtRows(result.subs, result.trans, lay.rows, color) : ""), [result, lay, color]);
  const failedCount = result ? countFailed(result.trans) : 0;
  // 交片前檢查：中文一行、馬來文一行（華馬混講用合併後的結果）；翻譯失敗的那行不檢查
  const checkCues = useMemo<CheckCue[]>(() => {
    if (!result?.standard) return [];
    return result.subs.map((s, i) => {
      const t = result.trans[i];
      const [a, b] = s.timestamp.split("-->");
      const zh = result.mixed || result.standard ? t?.[ZH] : (t?.original ?? s.text);
      const ms = t?.[MS];
      const skip = failed(ms) || ms === UNCLEAR_MARKER;
      return { start: parseSrtTime(a ?? ""), end: parseSrtTime(b ?? ""), text: failed(zh) ? s.text : zh, ms: skip ? undefined : ms, cont: result.cont?.[i] };
    });
  }, [result]);
  const issues = useMemo<Issue[]>(() => {
    if (!checkCues.length) return [];
    // 翻譯時標出來要確認的句子（可能轉錄錯、縮短後還是太長、沒照對照表）排最前面
    const confirm: Issue[] = (result?.flags ?? []).filter((f) => f.kind !== "glossary").map((f) => ({ i: f.i, kind: "confirm", msg: f.msg }));
    return [...confirm, ...runChecks(checkCues, getPreset("ccy-long"), { pairs: glossaryPairs(loadGlossary("ccy-long")), toTraditional: toTrad })];
  }, [checkCues, toTrad, result]);
  /** 沒翻成的是不是因為對方太忙：是的話說等一下再按就好 */
  const busyWhy = statuses.find((s) => s.status === "failed" && s.error && isBusyError(s.error))?.error;
  const active = statuses.filter((s) => s.status !== "pending");

  const done = statuses.filter((s) => s.status === "success" || s.status === "failed").length;

  return (
    <div>
      <PageHeader icon={<IconGlobe size={24} />} title="雙語字幕翻譯" desc="上傳 SRT，一次翻成兩種語言。下載時自己選第一行、第二行放什麼。" />

      {handoff?.langs && <Alert kind="info">已接上剛才的混講字幕：講華文的句子保留原話、補馬來文；講馬來文的句子保留原話、補中文；講英文的句子中文和馬來文都用翻譯。下載時預設就是上中文、下馬來文的深藍字。</Alert>}
      {ccy && handoff && !handoff.langs && <Alert kind="info">已接上剛才的中文字幕，並套用 CCY 設定：中文行照原樣保留、只翻馬來文，下載時預設就是上中文、下馬來文的深藍字。</Alert>}
      <Section step={1} title="上傳字幕">
        <FileDrop accept=".srt" label="選擇 SRT 字幕檔" hint="拖進來，或點一下選檔案（.srt）" file={file} onFile={setFile} />
      </Section>

      <Section step={2} title="翻成哪兩種語言">
        <div className="row">
          <Field label="第一種語言">
            <select value={lang1} onChange={(e) => pickLang(1, e.target.value)} disabled={running}>
              {LANGUAGE_OPTIONS.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </Field>
          <Field label="第二種語言">
            <select value={lang2} onChange={(e) => pickLang(2, e.target.value)} disabled={running}>
              {LANGUAGE_OPTIONS.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </Field>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={mixed}
            onChange={(e) => {
              setMixed(e.target.checked);
              if (e.target.checked) {
                setLang1("馬來語");
                setLang2("繁體中文");
                setPrompt1(CCY_MALAY_STYLE);
                setPrompt2(MIXED_ZH_STYLE);
              }
            }}
            disabled={running}
          />
          <span>
            華馬混講
            <small>每句講的是華文就保留中文、補馬來文；講馬來文就保留馬來文、補中文。{mixed && !handoff?.langs ? "會從字面判斷每句的語言。" : ""}</small>
          </span>
        </label>
        {hasMalay && (
          <label className="check">
            <input
              type="checkbox"
              checked={standard}
              onChange={(e) => {
                setStandard(e.target.checked);
                if (e.target.checked && !zhMsPair) {
                  setLang1(MS);
                  setLang2(ZH);
                  setPrompt1(CCY_MALAY_STYLE);
                }
              }}
              disabled={running}
            />
            <span>
              套用 CCY 長影片標準
              <small>中文行照原樣保留，只翻馬來文（講馬來文或英文的句子才補中文意思）；照 CCY 的規則和中馬對照表，依每句停留時間限制長度，太長的再縮短一次；翻完列出交片前檢查。</small>
            </span>
          </label>
        )}
        {standard && hasMalay && !zhMsPair && <Alert kind="warn">CCY 長影片標準要翻成「馬來語」和「繁體中文」才會套用。</Alert>}
        {useStandard && (
          <div className="row">
            <Field label="馬來文人稱和語體" hint="存在 CCY 長影片的規則裡，下次也會用這個。">
              <select
                aria-label="馬來文人稱和語體"
                value={register}
                onChange={(e) => {
                  const v = e.target.value as MalayRegister;
                  setRegister(v);
                  saveMalay({ register: v });
                }}
                disabled={running}
              >
                {MALAY_REGISTERS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <label className="check">
              <input
                type="checkbox"
                checked={contLower}
                onChange={(e) => {
                  setContLower(e.target.checked);
                  saveMalay({ contLower: e.target.checked });
                }}
                disabled={running}
              />
              <span>
                被切開的句子，後半句開頭小寫
                <small>一句話切成兩三句字幕時，後面幾句的馬來文照句子中間的寫法；關掉就每句都大寫開頭。</small>
              </span>
            </label>
          </div>
        )}
        {mixed && (lang1 !== "馬來語" || lang2 !== "繁體中文") && <Alert kind="warn">華馬混講要翻成「馬來語」和「繁體中文」才會保留原話。</Alert>}
        {lang1 === lang2 && <Alert kind="warn">兩個語言一樣，下載格式會分不出來，建議選不同的語言。</Alert>}
        <Field label="AI 服務">
          <Segmented
            label="AI 服務"
            value={provider}
            onChange={(v) => (setPickedAi(true), setProvider(v))}
            disabled={running}
            options={[
              { value: "Claude", label: useStandard ? "Claude" : "Claude（推薦）", sub: modelPrice(costFor(DEFAULT_TRANSLATE_MODEL), stats) },
              { value: "OpenAI", label: useStandard ? "OpenAI（推薦）" : "OpenAI", sub: modelPrice(costFor(openaiDefault), stats) },
              { value: "Gemini", label: "Gemini", sub: modelPrice(costFor(DEFAULT_GEMINI_MODEL), stats) },
            ]}
          />
        </Field>
        <Field label="模型" hint={provider === "Gemini" ? "可以從清單選，也可以輸入 Google 文件上的其他模型名稱。" : undefined}>
          {provider === "Gemini" ? (
            <>
              <input list="gemini-models" value={model} onChange={(e) => setModel(e.target.value)} disabled={running} aria-label="Gemini 模型" />
              <datalist id="gemini-models">
                {models.map((m) => (
                  <option key={m} value={m} label={modelPrice(costFor(m), stats)} />
                ))}
              </datalist>
            </>
          ) : (
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={running}>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}・{modelPrice(costFor(m), stats)}
                </option>
              ))}
            </select>
          )}
          <PriceLine fn={costFor(model)} stats={stats} model={model} />
        </Field>
        <Advanced title="翻譯風格" summary={useStandard ? "馬來文照 CCY 的寫法" : `${briefStyle(prompt1)}／${briefStyle(prompt2)}`}>
          <div className="row">
            <Field label={`${lang1}的風格`}>
              <input value={prompt1} onChange={(e) => setPrompt1(e.target.value)} disabled={running} />
            </Field>
            <Field label={`${lang2}的風格`}>
              <input value={prompt2} onChange={(e) => setPrompt2(e.target.value)} disabled={running} />
            </Field>
          </div>

          <label className="check">
            <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} disabled={running} />
            <span>
              連續上下文
              <small>前後用詞更一致，但比較慢；取消勾選會同時翻 5 批。</small>
            </span>
          </label>
          {provider === "OpenAI" && (
          <Field
            label={`Temperature：${temperature.toFixed(1)}`}
            hint="數值低（0.1–0.3）翻譯比較一致；數值高比較有創意但可能不穩定。"
          >
            <input type="range" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(+e.target.value)} disabled={running} />
          </Field>
          )}
          {showEffort && (
            <Field label="推理強度 Reasoning Effort" hint="none 會使用上面的 Temperature；low 以上會忽略 Temperature。一般翻譯建議 none。">
              <select value={effort} onChange={(e) => setEffort(e.target.value)} disabled={running}>
                {effortOptions.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </Field>
          )}
        </Advanced>
        <NeedAiKey id={provider === "OpenAI" ? "openai" : provider === "Gemini" ? "google" : "anthropic"} what="中文加馬來文可以" />
        <RunButton running={running} disabled={!file || !apiKey} need={!file ? "先放字幕檔" : "先填上面的 API Key"} onRun={start} onStop={() => abort.current?.abort()} label="開始翻譯" runningLabel="翻譯中…" />
        {(running || active.length > 0) && (
          <>
            <Progress value={progress} label={statuses.length ? `已完成 ${done}／${statuses.length} 批` : "準備中…"} />
            {active.length > 0 && (
              <Advanced title="每一批的狀態">
                <pre className="log">
                  {active
                    .map((s) => `${ICONS[s.status]} 第 ${s.batchNum} 批（${s.start}–${s.end}）${s.status === "failed" ? `：${s.error}` : ""}`)
                    .join("\n")}
                </pre>
              </Advanced>
            )}
          </>
        )}
        {error && <Alert kind="error">{error}</Alert>}
      </Section>

      {result && lay && (
        <Result
          title="翻譯完成"
          note={notice ?? `共 ${result.subs.length} 條`}
          preview={output}
          extra={
            failedCount > 0 || result.standard ? (
              <>
                {failedCount > 0 && <Alert kind="warn">有 {failedCount} 條翻譯失敗，字幕裡會標示「[翻譯失敗]」。{busyWhy && errorNote(busyWhy, provider, "再按會整份重翻，錢會再算一次。")}</Alert>}
                {result.standard && <CheckPanel issues={issues} times={checkCues.map((c) => c.start)} manual />}
              </>
            ) : undefined
          }
        >
          <RowPicker choices={choices} rows={lay.rows} onRows={(rows) => setLayout({ ...lay, rows })} />
          {canColor && (
            <label className="check inline">
              <input type="checkbox" checked={lay.ccy} onChange={(e) => setLayout({ ...lay, ccy: e.target.checked })} />
              深藍字（CCY 定稿）
            </label>
          )}
          <button className="btn primary big" onClick={() => (downloadText(output, rowsFileName(lay.rows, color)), setDownloaded(true))}>
            下載 SRT
          </button>
          <CopyButton text={output} />
        </Result>
      )}
    </div>
  );
}

