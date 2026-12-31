// Transcribe 進階設定（名詞表、字幕規則、轉錄與 AI 服務選擇、費用估計）
import { Advanced, Field } from "../components";
import { GlossaryIO } from "../GlossaryIO";
import { aboutUsd, estimate, formatUsd, listenCost, sttCost, sttPriceText } from "../lib/cost";
import { GROUPS, GROUP_LABELS, type Glossary, countTerms, defaultGlossary, saveGlossary } from "../lib/glossary";
import { type Output, writingFor } from "../lib/output";
import { LISTEN_MODELS, listenerFor } from "../lib/pipeline/listen";
import { type MalayRules, type Preset, type PresetEdits, type PresetId, autoCutAlignOf, basePreset, loadPresetEdits } from "../lib/presets";
import { formatClock, rangesSeconds, type TimeRange } from "../lib/ranges";
import { type ShortLook } from "../lib/shortStyle";
import { GPT_TRANSCRIBE_MODEL } from "../lib/thirdListen";
import { LANGUAGES, type ProviderDef, type ProviderId } from "../lib/transcribe";
import { CostLine, ProviderCard, type SegMode } from "./transcribeParts";

export function TranscribeProviderSection({
  advSummary, local, glossary, setGlossaryState, presetId, preset, editPreset, editLook, editMalay,
  rulesReset, setRulesReset, recommended, others, showMore, setShowMore, providerId, pickProvider,
  chosenProvider, chosenModel, setModel, hasKeyFor, running, runMinutes, minutes, language, setLanguage,
  show, setShow, brandNames, topic, setTopic, compare, composing, dual, setDual, useDual, secondProvider,
  setSecondId, third, setThird, effectiveMode, listen, setListen, listenName, listenBy, keys,
  provider, diarize, setDiarize, useThird, composeWith, out, prompt, setPrompt, toTraditional, setToTraditional,
  parsedRangesErrors, ranges, rangesText, setRangesText, mode, extraPrompt, setExtraPrompt, budgetText,
  setBudgetText, budget, cost,
}: {
  advSummary: string; local: boolean; glossary: Glossary; setGlossaryState: (g: Glossary) => void;
  presetId: PresetId; preset: Preset; editPreset: (p: PresetEdits | null) => void;
  editLook: (p: Partial<Omit<ShortLook, "style">>) => void; editMalay: (p: Partial<MalayRules>) => void;
  rulesReset: number; setRulesReset: (fn: (n: number) => number) => void;
  recommended: ProviderDef[]; others: ProviderDef[]; showMore: boolean; setShowMore: (v: boolean) => void;
  providerId: ProviderId; pickProvider: (id: ProviderId) => void; chosenProvider: ProviderDef; chosenModel: string;
  setModel: (m: string) => void; hasKeyFor: (p: ProviderDef) => boolean; running: boolean;
  runMinutes: number | null; minutes: number | null; language: string; setLanguage: (l: string) => void;
  show: string; setShow: (v: string) => void; brandNames: string[]; topic: string; setTopic: (v: string) => void;
  compare: boolean; composing: boolean; dual: boolean; setDual: (v: boolean) => void; useDual: boolean;
  secondProvider: ProviderDef; setSecondId: (id: ProviderId) => void; third: boolean; setThird: (v: boolean) => void;
  effectiveMode: SegMode; listen: boolean; setListen: (v: boolean) => void;
  listenName: (p: "openai" | "gemini") => string; listenBy: "openai" | "gemini" | null;
  keys: import("../lib/keys").Keys; provider: ProviderDef; diarize: boolean; setDiarize: (v: boolean) => void;
  useThird: boolean; composeWith: { model: string; label: string } | null; out: Output;
  prompt: string; setPrompt: (v: string) => void; toTraditional: boolean; setToTraditional: (v: boolean) => void;
  parsedRangesErrors: string[]; ranges: TimeRange[] | null; rangesText: string; setRangesText: (v: string) => void;
  mode: SegMode; extraPrompt: string; setExtraPrompt: (v: string) => void;
  budgetText: string; setBudgetText: (v: string) => void; budget: number | null; cost: ReturnType<typeof estimate> | null;
}) {
  return (
    <>
      <Advanced title="進階設定" summary={advSummary}>
        <h3 className="adv-title">專有名詞表（{countTerms(glossary)} 個）</h3>
        <div className="glossary-panel">
          <p className="hint">{local ? "寫成「聽錯=正確寫法」的，字幕裡會自動換掉。這台電腦聽的時候不會優先辨認這些詞，要自己的 AI key 才會。" : "一行一個詞。轉錄服務會優先辨認這些詞，AI 寫字幕時也會照這些寫法。"}完整寫法是「聽錯1／聽錯2=正確寫法 | 馬來文」，聽錯和馬來文都可以不寫。存在這台電腦的瀏覽器裡，每個風格各一份。</p>
          <div className="glossary-grid">
            {GROUPS.map((g) => (
              <label key={g} className="glossary-group">
                <span><strong>{GROUP_LABELS[g].title}</strong> <small>{GROUP_LABELS[g].hint}</small></span>
                <textarea
                  rows={5}
                  value={glossary[g]}
                  aria-label={GROUP_LABELS[g].title}
                  onChange={(e) => {
                    const next = { ...glossary, [g]: e.target.value };
                    setGlossaryState(next);
                    saveGlossary(presetId, next);
                  }}
                />
              </label>
            ))}
          </div>
          <GlossaryIO
            glossary={glossary}
            presetId={presetId}
            onChange={(next) => {
              setGlossaryState(next);
              saveGlossary(presetId, next);
            }}
          />
          <button
            type="button"
            className="btn small"
            onClick={() => {
              saveGlossary(presetId, null);
              setGlossaryState(defaultGlossary(presetId));
            }}
          >
            恢復預設名單
          </button>
        </div>
        <h3 className="adv-title">字幕規則（每句最多 {preset.maxChars} 字、{preset.maxDuration} 秒）</h3>
        <div className="glossary-panel rules-panel">
          <p className="hint">改了會存在這台電腦的瀏覽器，下次打開還在。{preset.source ? ` ${preset.source}` : ""}</p>
          <div className="seg-controls">
            <label className="mini">
              <span>每句最多 {preset.maxChars} 字</span>
              <input type="range" min={4} max={30} value={preset.maxChars} onChange={(e) => editPreset({ maxChars: +e.target.value })} aria-label="規則：每句最多字數" />
            </label>
            <label className="mini">
              <span>每句最長 {preset.maxDuration} 秒</span>
              <input type="range" min={1} max={8} step={0.5} value={preset.maxDuration} onChange={(e) => editPreset({ maxDuration: +e.target.value })} aria-label="規則：每句最長秒數" />
            </label>
            <label className="mini">
              <span>每句最短 {preset.minDuration} 秒</span>
              <input type="range" min={0.1} max={1.5} step={0.05} value={preset.minDuration} onChange={(e) => editPreset({ minDuration: +e.target.value })} aria-label="規則：每句最短秒數" />
            </label>
            <label className="mini">
              <span>停頓 {preset.hardGap} 秒以上一定斷句</span>
              <input type="range" min={0.2} max={2} step={0.1} value={preset.hardGap} onChange={(e) => editPreset({ hardGap: +e.target.value })} aria-label="規則：停頓多久一定斷句" />
            </label>
            <label className="mini">
              <span>{preset.fillGap > 0 ? `停頓不到 ${preset.fillGap} 秒就一句接一句` : "句子之間保留停頓"}</span>
              <input type="range" min={0} max={1.5} step={0.1} value={preset.fillGap} onChange={(e) => editPreset({ fillGap: +e.target.value })} aria-label="規則：一句接一句" />
            </label>
            <label className="mini">
              <span>標點</span>
              <select value={preset.punct} onChange={(e) => editPreset({ punct: e.target.value as PresetEdits["punct"] })} aria-label="規則：標點">
                <option value="ccy">逗號換空格、問句留全形？、英文前後空格</option>
                <option value="none">拿掉所有標點、中英文之間不空格</option>
                <option value="basic">拿掉句尾標點</option>
                <option value="keep">保留標點</option>
              </select>
            </label>
          </div>
          <label className="check inline">
            <input type="checkbox" checked={autoCutAlignOf(preset)} onChange={(e) => editPreset({ autoCutAlign: e.target.checked })} aria-label="規則：自動對齊鏡頭" />
            <span>自動對齊鏡頭：進到校對時，把字幕的開始和結束貼到附近的鏡頭切換（預設開，影片不會上傳）</span>
          </label>
          {preset.look && (
            <>
              <p className="hint">畫面上的字幕（像素以 1080×1920 計算，預覽和匯出 Premiere 都照這些數字）：</p>
              <div className="seg-controls">
                <label className="mini">
                  <span>小字字級 {preset.look.dialogSize} px（畫面寬 {((preset.look.dialogSize / 1080) * 100).toFixed(1)}%）</span>
                  <input type="range" min={30} max={90} value={preset.look.dialogSize} onChange={(e) => editLook({ dialogSize: +e.target.value })} aria-label="規則：小字字級" />
                </label>
                <label className="mini">
                  <span>小字中心 y {preset.look.dialogY}（由上往下 {Math.round((preset.look.dialogY / 1920) * 100)}%）</span>
                  <input type="range" min={900} max={1700} step={1} value={preset.look.dialogY} onChange={(e) => editLook({ dialogY: +e.target.value })} aria-label="規則：小字位置" />
                </label>
                <label className="mini">
                  <span>小字底框不透明度 {Math.round(preset.look.boxOpacity * 100)}%</span>
                  <input type="range" min={0} max={80} value={Math.round(preset.look.boxOpacity * 100)} onChange={(e) => editLook({ boxOpacity: +e.target.value / 100 })} aria-label="規則：底框不透明度" />
                </label>
                {preset.look.style === "show" && (
                  <>
                    <label className="mini">
                      <span>開場標題字級 {preset.look.titleSize} px</span>
                      <input type="range" min={40} max={130} value={preset.look.titleSize} onChange={(e) => editLook({ titleSize: +e.target.value })} aria-label="規則：開場標題字級" />
                    </label>
                    <label className="mini">
                      <span>開場標題中心 y {preset.look.titleY}（由上往下 {Math.round((preset.look.titleY / 1920) * 100)}%）</span>
                      <input type="range" min={120} max={600} value={preset.look.titleY} onChange={(e) => editLook({ titleY: +e.target.value })} aria-label="規則：開場標題位置" />
                    </label>
                  </>
                )}
                <label className="mini">
                  <span>{preset.look.style === "show" ? "重點字" : "黃色大字"}字級 {preset.look.bigSize} px</span>
                  <input type="range" min={50} max={180} value={preset.look.bigSize} onChange={(e) => editLook({ bigSize: +e.target.value })} aria-label="規則：大字字級" />
                </label>
                <label className="mini">
                  <span>{preset.look.style === "show" ? "重點字" : "黃色大字"}中心 y {preset.look.bigY}</span>
                  <input type="range" min={600} max={1500} value={preset.look.bigY} onChange={(e) => editLook({ bigY: +e.target.value })} aria-label="規則：大字位置" />
                </label>
              </div>
            </>
          )}
          <Field label="給 AI 的字幕風格說明" hint="一行一條。AI 寫字幕時會照這些規則；斷句的長短用上面的設定。">
            <textarea rows={6} value={(loadPresetEdits(presetId).aiRules ?? preset.aiRules).join("\n")} onChange={(e) => editPreset({ aiRules: e.target.value.split("\n") })} aria-label="規則：給 Claude 的風格說明" />
          </Field>
          {preset.malay && (
            <>
              <p className="hint">雙語字幕的第二行選馬來文時，翻譯和交片前檢查會照這些規則。</p>
              <div className="seg-controls">
                <label className="mini">
                  <span>第二行最多 {preset.malay.maxChars} 個字元</span>
                  <input type="range" min={20} max={60} value={preset.malay.maxChars} onChange={(e) => editMalay({ maxChars: +e.target.value })} aria-label="規則：第二行最多字元" />
                </label>
                <label className="mini">
                  <span>第二行每秒目標 {preset.malay.cpsTarget} 個字元</span>
                  <input type="range" min={8} max={30} value={preset.malay.cpsTarget} onChange={(e) => editMalay({ cpsTarget: +e.target.value })} aria-label="規則：第二行每秒目標字元" />
                </label>
                <label className="mini">
                  <span>第二行每秒上限 {preset.malay.cpsMax} 個字元</span>
                  <input type="range" min={8} max={30} value={preset.malay.cpsMax} onChange={(e) => editMalay({ cpsMax: +e.target.value })} aria-label="規則：第二行每秒上限" />
                </label>
              </div>
              <Field label="第二行規則" hint="一行一條，翻譯時會照這些規則。">
                <textarea rows={6} value={(loadPresetEdits(presetId).malay?.rules ?? preset.malay.rules).join("\n")} onChange={(e) => editMalay({ rules: e.target.value.split("\n") })} aria-label="規則：第二行規則" />
              </Field>
              <Field label="用字表" hint="一行一組「錯的寫法=對的寫法」，字幕做好時會自動改，交片前檢查也會列出來。">
                <textarea rows={4} value={loadPresetEdits(presetId).variants ?? preset.variants ?? ""} onChange={(e) => editPreset({ variants: e.target.value })} aria-label="規則：用字表" />
              </Field>
              <Field label="語助詞" hint="用逗號分開。只有這些字的句子會在交片前檢查裡列出來，沒有反應作用就刪掉。">
                <input key={`fillers-${presetId}-${rulesReset}`} defaultValue={(preset.fillers ?? []).join(", ")} onChange={(e) => editPreset({ fillers: e.target.value.split(/[,，、\s]+/).filter(Boolean) })} aria-label="規則：語助詞" />
              </Field>
            </>
          )}
          <button
            type="button"
            className="btn small"
            onClick={() => {
              editPreset(null);
              setRulesReset((n) => n + 1);
            }}
            disabled={!Object.keys(loadPresetEdits(presetId)).length}
          >
            恢復 {basePreset(presetId).label} 的預設規則
          </button>
        </div>
        {!local && (
          <>
            <h3 className="adv-title">轉錄和 AI</h3>
            <div className="provider-list" role="radiogroup" aria-label="轉錄服務">
              {[...recommended, ...(showMore ? others : others.filter((p) => p.id === providerId))].map((p) => (
                <ProviderCard key={p.id} p={p} selected={p.id === providerId} hasKey={hasKeyFor(p)} onPick={() => pickProvider(p.id)} disabled={running} price={sttPriceText(p.id, p.id === providerId ? chosenModel : p.models[0].id, runMinutes)} />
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
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </div>
              <div className="option-row">
                <span className="option-label">節目</span>
                <input value={show} onChange={(e) => setShow(e.target.value)} disabled={running} list="show-names" placeholder="節目名（可以不填），例如專有名詞表裡的節目" aria-label="節目名" />
                <datalist id="show-names">{brandNames.map((b) => <option key={b} value={b} />)}</datalist>
              </div>
              <div className="option-row">
                <span className="option-label">在講什麼</span>
                <input value={topic} onChange={(e) => setTopic(e.target.value)} disabled={running} placeholder="一句話說這支影片的內容（可以不填），例如：各族怎麼約會、守不守時" aria-label="這支影片在講什麼" />
              </div>
              {compare && !composing && (
                <div className="option-row">
                  <span className="option-label">參考</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={dual} onChange={(e) => setDual(e.target.checked)} disabled={running} aria-label="再請一家轉錄當參考" />
                    <span>再請一家轉錄，給 {composing ? "AI" : "Claude"} 比對<small>兩家說法不同的地方更容易抓到</small></span>
                  </label>
                </div>
              )}
              {useDual && (
                <div className="option-row">
                  <span className="option-label">第二家</span>
                  <div className="provider-list compact" role="radiogroup" aria-label="第二家轉錄服務">
                    {[...recommended, ...others].filter((p) => p.id !== providerId && (p.recommended || p.id === secondProvider.id)).map((p) => (
                      <ProviderCard key={p.id} p={p} compact selected={p.id === secondProvider.id} hasKey={hasKeyFor(p)} onPick={() => setSecondId(p.id)} disabled={running} price={sttPriceText(p.id, p.models[0].id, runMinutes)} />
                    ))}
                  </div>
                </div>
              )}
              {compare && (
                <div className="option-row">
                  <span className="option-label">第三家</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={third} onChange={(e) => setThird(e.target.checked)} disabled={running} aria-label="再請 GPT Transcribe 聽一次" />
                    <span>再請 GPT Transcribe 聽一次，多一家交叉比對<small>{runMinutes == null ? `每小時 ${formatUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, 60)!)}` : `預估${aboutUsd(sttCost("openai", GPT_TRANSCRIBE_MODEL, runMinutes)!)}`}</small></span>
                  </label>
                </div>
              )}
              {effectiveMode === "opus" && !composing && (
                <div className="option-row">
                  <span className="option-label">重聽</span>
                  <label className="switch-row">
                    <input type="checkbox" role="switch" checked={listen} onChange={(e) => setListen(e.target.checked)} disabled={running} aria-label="有疑問的句子重聽一次" />
                    <span>
                      有疑問的句子，請 {listenName(listenerFor(keys) ?? "openai")} 對照各家寫法再聽一次
                      <small>最花錢，想省錢可以關・{runMinutes == null ? `每小時影片${aboutUsd(listenCost(60, LISTEN_MODELS[listenerFor(keys) ?? "openai"]) ?? 0)}` : `預估${aboutUsd(listenCost(runMinutes, LISTEN_MODELS[listenerFor(keys) ?? "openai"]) ?? 0)}`}</small>
                    </span>
                  </label>
                </div>
              )}
            </div>
            {effectiveMode === "opus" && (
              <ul className="role-list" aria-label="這次的分工">
                <li><strong>主稿</strong>：{provider.short}（文字、逐字時間{provider.speakers && diarize ? "、說話者" : ""}）</li>
                {useDual && <li><strong>對照</strong>：{secondProvider.short}（另一家獨立聽一次，比對哪裡不同）</li>}
                {useThird && <li><strong>第三家</strong>：GPT Transcribe（也獨立聽一次，交叉比對）</li>}
                {listenBy && <li><strong>重聽</strong>：{listenName(listenBy)}（只聽有疑問的句子，看過各家寫法再聽一次）</li>}
                <li>
                  <strong>定案</strong>：
                  {composing && composeWith
                    ? `${composeWith.label}（聽著聲音、看${compare ? "各家" : "主稿"}的寫法，${writingFor(preset, out) !== "general" ? "直接寫出全中文版" : "照講的語言直接寫出字幕"}；沒把握的才請你聽）`
                    : "Claude Opus（只看有疑問的句子，決定每句怎麼寫並直接套用；沒把握的才請你聽）"}
                </li>
              </ul>
            )}
            <p className="provider-note">{provider.note}</p>
            <div className="row">
              <Field label="轉錄模型">
                <select value={chosenModel} onChange={(e) => setModel(e.target.value)} disabled={running}>
                  {chosenProvider.models.map((m) => <option key={m.id} value={m.id}>{m.label}・{sttPriceText(chosenProvider.id, m.id, minutes)}</option>)}
                </select>
              </Field>
              {provider.supportsPrompt && (
                <Field label="提示詞" hint="例如「繁體！」讓中文輸出繁體。">
                  <input value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={running} />
                </Field>
              )}
            </div>
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={toTraditional} onChange={(e) => setToTraditional(e.target.checked)} disabled={running} />
          <span>中文轉成繁體<small>用 OpenCC 在你的電腦上轉，不花 AI 費用。</small></span>
        </label>
        {!local && provider.speakers && (
          <label className="check">
            <input type="checkbox" checked={diarize} onChange={(e) => setDiarize(e.target.checked)} disabled={running} aria-label="分辨說話者" />
            <span>分辨說話者<small>只有混音也可以，由轉錄服務分辨。{provider.short}：{provider.speakers.note}。</small></span>
          </label>
        )}
        <Field
          label="只跑這幾段（可以不填）"
          hint={parsedRangesErrors.length ? <span className="error-text">{parsedRangesErrors.join(" ")}</span> : ranges ? `只送 ${ranges.map((r) => `${formatClock(r.start)}–${formatClock(r.end)}`).join("、")}，共 ${formatClock(rangesSeconds(ranges))}；字幕的時間照整集算。${effectiveMode === "opus" ? `這是測試模式：按開始會一次跑完轉錄和${composing ? "寫字幕" : "第三家、Claude 判斷"}，跑完可以下載測試結果檔交給 Claude 看。` : ""}` : "一行一組「開始–結束」，格式 m:ss 或 h:mm:ss，例如 9:00–11:00。不填就是整集。"}
        >
          <textarea rows={2} value={rangesText} onChange={(e) => setRangesText(e.target.value)} disabled={running} placeholder={"9:00–11:00\n23:20–26:20"} aria-label="只跑這幾段的時間範圍" />
        </Field>
        {!local && mode === "opus" && (
          <Field label={composing ? "給 AI 的額外指令" : "給 Claude 的額外指令"} hint={`例如：人名「Amira」不要改。會接在節目背景後面，${composing ? "AI 寫字幕" : "Claude 判斷每句"}時參考。`}>
            <input value={extraPrompt} onChange={(e) => setExtraPrompt(e.target.value)} disabled={running} />
          </Field>
        )}
        {!local && effectiveMode === "opus" && (
          <Field label="這次最多花多少美元（可以不填）" hint={budgetText.trim() && budget == null ? <span className="error-text">請填大於 0 的數字，例如 2。</span> : budget != null ? `下一步估計會超過 US$${budget} 就停下來，已經做完的部分照樣可以校對和下載。` : "不填就不限制。"}>
            <input value={budgetText} onChange={(e) => setBudgetText(e.target.value)} disabled={running} inputMode="decimal" placeholder="例如 2" aria-label="費用上限（美元）" />
          </Field>
        )}
      </Advanced>
      {!local && <CostLine minutes={runMinutes} cost={cost} providers={[...new Set<ProviderId>([provider.id, ...(useDual ? [secondProvider.id] : []), ...(useThird ? (["openai"] as ProviderId[]) : [])])]} />}
    </>
  );
}
