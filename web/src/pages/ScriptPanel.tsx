// 第 3 步「這集的腳本（可不填）」：上傳或貼上腳本，勾選抽到的名詞，加進這集人名；摘要給 Claude 校對當背景。
import { useRef, useState } from "react";
import { aboutUsd } from "../lib/cost";
import type { Glossary } from "../lib/glossary";
import { friendlyError } from "../lib/llm";
import {
  SCRIPT_ACCEPT,
  SCRIPT_CLAUDE_MODEL,
  SCRIPT_GEMINI_MODEL,
  SCRIPT_GROUPS,
  SCRIPT_GROUP_LABELS,
  SCRIPT_MODEL_MAX_CHARS,
  type ScriptState,
  appendNames,
  confirmedPeople,
  mergeCandidates,
  newScript,
  organizeScript,
  readScriptFile,
  scriptAiCost,
} from "../lib/script";

const SOURCE_LABEL: Record<string, string> = {
  glossary: "名詞表裡有",
  label: "說話者",
  honorific: "稱謂",
  book: "書名號",
  quote: "引號",
  latin: "英文字母",
  model: "模型找到",
};

/** 有 Claude key 用 Haiku（最便宜），沒有就用 Gemini 的便宜模型 */
export function scriptAiChoice(keys: { anthropic: string; google: string }) {
  if (keys.anthropic) return { provider: "claude" as const, apiKey: keys.anthropic, model: SCRIPT_CLAUDE_MODEL, label: "Claude Haiku" };
  if (keys.google) return { provider: "gemini" as const, apiKey: keys.google, model: SCRIPT_GEMINI_MODEL, label: "Gemini Flash-Lite" };
  return null;
}

export default function ScriptPanel({
  script,
  onScript,
  glossary,
  keys,
  names,
  onNames,
  disabled,
}: {
  script: ScriptState | null;
  onScript: (s: ScriptState | null) => void;
  glossary: Glossary;
  keys: { anthropic: string; google: string };
  names: string;
  onNames: (v: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(!!script);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ai = scriptAiChoice(keys);

  async function onFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    try {
      const text = await readScriptFile(f);
      onScript(newScript(text, f.name, glossary));
      setAdded(null);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function usePaste() {
    const text = paste.replace(/\r\n?/g, "\n").trim();
    if (!text) return;
    setError(null);
    onScript(newScript(text, "", glossary));
    setPaste("");
    setAdded(null);
  }

  async function organize() {
    if (!script || !ai) return;
    setBusy(true);
    setError(null);
    try {
      const r = await organizeScript(script.text, script.candidates, ai);
      const candidates = mergeCandidates(script.candidates, r.terms);
      // 原本勾的保留，模型新找到又有把握的也勾上
      const keep = new Set(script.terms.map((t) => t.toLowerCase()));
      const terms = candidates.filter((c) => keep.has(c.text.toLowerCase()) || (c.source === "model" && c.sure)).map((c) => c.text);
      onScript({ ...script, candidates, terms, summary: r.summary || script.summary, summaryBy: r.summary ? r.model : script.summaryBy });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle(text: string, on: boolean) {
    if (!script) return;
    const k = text.toLowerCase();
    const terms = on ? [...script.terms.filter((t) => t.toLowerCase() !== k), text] : script.terms.filter((t) => t.toLowerCase() !== k);
    onScript({ ...script, terms });
  }

  function addToNames() {
    if (!script) return;
    const people = confirmedPeople(script);
    const next = appendNames(names, people);
    setAdded(next === names ? 0 : people.length);
    onNames(next);
  }

  if (!open && !script) {
    return (
      <button type="button" className="link-btn" onClick={() => setOpen(true)} disabled={disabled}>
        有這集的腳本？上傳或貼上，用來找這集的人名和專有名詞
      </button>
    );
  }

  const chosen = new Set((script?.terms ?? []).map((t) => t.toLowerCase()));
  const cost = script && ai ? scriptAiCost(ai.model, script.text.length) : null;
  const people = script ? confirmedPeople(script) : [];

  return (
    <div className="glossary-panel script-panel" aria-label="這集的腳本">
      <p className="hint">腳本只存在這台電腦和你選的 AI 服務。腳本是拍攝前寫的，只用來確認名字的寫法和主題，字幕還是照實際講的話。</p>
      {!script ? (
        <>
          <div className="row">
            <button type="button" className="btn small" onClick={() => fileRef.current?.click()} disabled={disabled}>
              上傳腳本檔
            </button>
            <small className="hint">可以上傳 .txt、.md、.docx；PDF 請打開後複製貼上。</small>
            <input ref={fileRef} type="file" accept={SCRIPT_ACCEPT} hidden onChange={(e) => onFile(e.target.files?.[0])} aria-label="上傳這集的腳本" />
          </div>
          <textarea rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} disabled={disabled} placeholder="或把腳本貼在這裡" aria-label="貼上這集的腳本" />
          <div className="row">
            <button type="button" className="btn small" onClick={usePaste} disabled={disabled || !paste.trim()}>
              讀這份腳本
            </button>
            <button type="button" className="link-btn" onClick={() => setOpen(false)} disabled={disabled}>
              不用了
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row">
            <strong>{script.name || "貼上的腳本"}</strong>
            <small className="hint">
              {script.textDropped ? "全文太長，存檔時只留了摘要和名詞" : `${script.text.length.toLocaleString()} 個字`}・勾了 {script.terms.length} 個名詞
            </small>
            <button type="button" className="link-btn" onClick={() => (onScript(null), setAdded(null))} disabled={disabled}>
              拿掉腳本
            </button>
          </div>
          {script.candidates.length === 0 ? (
            <p className="hint">程式沒有抽到名詞。{ai ? "可以用下面的按鈕請模型找。" : ""}</p>
          ) : (
            <div className="glossary-grid">
              {SCRIPT_GROUPS.filter((g) => script.candidates.some((c) => c.group === g)).map((g) => (
                <fieldset key={g} className="glossary-group" aria-label={SCRIPT_GROUP_LABELS[g]}>
                  <legend>{SCRIPT_GROUP_LABELS[g]}</legend>
                  {script.candidates
                    .filter((c) => c.group === g)
                    .map((c) => (
                      <label key={c.text} className="check inline">
                        <input type="checkbox" checked={chosen.has(c.text.toLowerCase())} onChange={(e) => toggle(c.text, e.target.checked)} disabled={disabled} aria-label={c.text} />
                        <span>
                          {c.text}
                          <small>{[c.note, SOURCE_LABEL[c.source], c.count > 1 ? `${c.count} 次` : ""].filter(Boolean).join("・")}</small>
                        </span>
                      </label>
                    ))}
                </fieldset>
              ))}
            </div>
          )}
          <p className="hint">勾選的名詞會送給轉錄服務當關鍵詞，也會給 Claude 校對時照著寫。</p>
          <div className="row">
            <button type="button" className="btn small" onClick={addToNames} disabled={disabled || !people.length}>
              把勾選的人名加進這集人名{people.length ? `（${people.length} 個）` : ""}
            </button>
            {added !== null && <small className="hint">{added ? `加了 ${added} 個人名。` : "這些人名已經在這集人名裡了。"}</small>}
          </div>
          {script.text && (
            <div className="row">
              {ai ? (
                <button type="button" className="btn small" onClick={organize} disabled={disabled || busy}>
                  {busy ? "整理中…" : `用 ${ai.label} 整理分類並做摘要（${cost == null ? "價格未公布" : aboutUsd(cost)}）`}
                </button>
              ) : (
                <small className="hint">沒有 Claude 或 Gemini 的 key，只用程式抽詞；填了 key 可以請便宜的模型整理分類和做摘要。</small>
              )}
              {script.text.length > SCRIPT_MODEL_MAX_CHARS && <small className="hint">腳本很長，整理時只送前 {SCRIPT_MODEL_MAX_CHARS.toLocaleString()} 個字。</small>}
            </div>
          )}
          {script.summary && (
            <details className="script-summary">
              <summary>{script.summaryBy === "program" ? `腳本的段落（程式擷取${keys.anthropic ? "；用 Claude 校對時會先請 Haiku 做摘要" : ""}）` : "腳本摘要（給 Claude 校對當背景）"}</summary>
              <p>{script.summary}</p>
            </details>
          )}
        </>
      )}
      {error && <p className="fallback-note">{error}</p>}
    </div>
  );
}
