// 「字幕要什麼語言？」：準備頁第一個要選的，下載頁也可以再換
import type { JSX } from "react";
import { IconChinese, IconGlobe, IconMic } from "../icons";
import { OUT_LANGS, type OutLang, type Output } from "../lib/output";

const KINDS: { kind: Output["kind"]; icon: JSX.Element; label: string; tip: string }[] = [
  { kind: "source", icon: <IconMic size={24} />, label: "原文", tip: "講什麼寫什麼，混著講也照寫" },
  { kind: "zh", icon: <IconChinese size={24} />, label: "中文", tip: "外語也寫成中文意思" },
  { kind: "to", icon: <IconGlobe size={24} />, label: "翻譯", tip: "翻成其他語言，可以加中文" },
];

export default function OutputPick({ value, last, onChange, disabled, onlySource }: { value: Output; /** 上次翻成什麼 */ last: () => Output; onChange: (o: Output) => void; disabled?: boolean; /** 這台電腦自己聽的只寫得出原話；中文、翻譯要自己的 AI key */ onlySource?: boolean }) {
  return (
    <div className="output-pick">
      <div className="output-cards" role="radiogroup" aria-label="字幕要什麼語言">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            role="radio"
            aria-checked={value.kind === k.kind}
            className={`output-card ${value.kind === k.kind ? "selected" : ""}`}
            disabled={disabled || (onlySource && k.kind !== "source")}
            onClick={() => value.kind !== k.kind && onChange(k.kind === "to" ? last() : { kind: k.kind })}
          >
            {k.icon}
            <strong>{k.label}</strong>
            <small>{onlySource && k.kind !== "source" ? "要用自己的 AI key" : k.tip}</small>
          </button>
        ))}
      </div>
      {value.kind === "to" && (
        <div className="output-more">
          <label>
            翻成
            <select value={value.lang} disabled={disabled} aria-label="翻譯成什麼語言" onChange={(e) => onChange({ ...value, lang: e.target.value as OutLang })}>
              {OUT_LANGS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check inline">
            <input type="checkbox" checked={value.withZh} disabled={disabled} onChange={(e) => onChange({ ...value, withZh: e.target.checked })} />
            <span>上面加一行中文</span>
          </label>
        </div>
      )}
    </div>
  );
}
