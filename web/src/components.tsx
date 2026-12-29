import { type ReactNode, useEffect, useRef, useState } from "react";
import { IconFilm, IconUpload } from "./icons";
import { PRICES_CHECKED, aboutUsd, formatUsd, per1000Chars, srtStats } from "./lib/cost";
import { askUrl } from "./lib/problemText";

// ---------- 離開前提醒 ----------

/** 打開別的程式（claude://）時頁面還在，但瀏覽器一樣會問「確定離開」：這一下不要問 */
let openingApp = false;
export function openApp(href: string) {
  openingApp = true;
  const a = document.createElement("a");
  a.href = href;
  a.click();
  setTimeout(() => (openingApp = false), 1000);
}

/** 有還沒下載的結果時，關閉或離開頁面前請瀏覽器提醒 */
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (openingApp) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}

// ---------- 費用估算 ----------

export type SrtStats = { lines: number; chars: number };

/** 選了 SRT 檔就算出條數和字數，用來估算費用。 */
export function useSrtStats(file: File | null): SrtStats | null {
  const [stats, setStats] = useState<SrtStats | null>(null);
  useEffect(() => {
    setStats(null);
    if (!file) return;
    let alive = true;
    file
      .text()
      .then((t) => alive && setStats(srtStats(t)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [file]);
  return stats;
}

/** 一個模型選項的費用：有檔案就算這次，沒有就給每 1,000 字的單價。 */
export function modelPrice(fn: (s: SrtStats) => number | null, stats: SrtStats | null): string {
  const usd = stats ? fn(stats) : per1000Chars(fn);
  if (usd == null) return "價格未公布";
  return stats ? aboutUsd(usd) : `每千字${aboutUsd(usd)}`;
}

/** 選單下面的一行：這次大概多少錢。 */
export function PriceLine({ fn, stats, model }: { fn: (s: SrtStats) => number | null; stats: SrtStats | null; model: string }) {
  const usd = stats ? fn(stats) : per1000Chars(fn);
  return (
    <p className="price-line">
      {usd == null
        ? `${model} 的價格官方沒有公布，沒辦法估算。`
        : stats
          ? `用 ${model} 這次大概 ${formatUsd(usd)}（${stats.lines} 條字幕、約 ${stats.chars.toLocaleString()} 字）。`
          : `用 ${model} 每 1,000 字大約 ${formatUsd(usd)}，選好檔案後會算這次的費用。`}{" "}
      估算，價格查於 {PRICES_CHECKED}。
    </p>
  );
}

export { KEY_GROUPS, KeyDrawer, KeyStatus, NeedKeys, openKeys, useBadKeys, useKeyCount } from "./KeyDrawer";

/**
 * 下載前選每一行放什麼：第一行一定要有，第二行可以不要。
 * 選到和另一行一樣的東西就把兩行對調，不會出現兩行一樣。
 */
export function RowPicker<T extends string>({ choices, rows, onRows, disabled }: { choices: { value: T; label: string }[]; rows: T[]; onRows: (rows: T[]) => void; disabled?: boolean }) {
  const set = (k: 0 | 1, v: string) => {
    if (k === 1 && !v) return onRows([rows[0]]);
    const next = [...rows];
    next[k] = v as T;
    const other = k === 0 ? 1 : 0;
    if (next[other] === v) {
      if (rows[k] !== undefined) next[other] = rows[k];
      else next[other] = choices.find((c) => c.value !== v)!.value;
    }
    onRows(next);
  };
  return (
    <span className="row-picker">
      <label className="mini">
        <span>第一行</span>
        <select className="inline-select" aria-label="第一行" value={rows[0]} onChange={(e) => set(0, e.target.value)} disabled={disabled}>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mini">
        <span>第二行</span>
        <select className="inline-select" aria-label="第二行" value={rows[1] ?? ""} onChange={(e) => set(1, e.target.value)} disabled={disabled}>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
          <option value="">不要第二行</option>
        </select>
      </label>
    </span>
  );
}

// ---------- 版面元件 ----------

export function PageHeader({ icon, title, desc, beta }: { icon: ReactNode; title: string; desc: string; beta?: boolean }) {
  return (
    <header className="page-header">
      <span className="page-icon" aria-hidden>
        {icon}
      </span>
      <div>
        <h1>
          {title} {beta && <span className="pill beta big">實驗功能</span>}
        </h1>
        <p>{desc}</p>
      </div>
    </header>
  );
}

export function Section({ step, title, aside, children, className }: { step?: number; title?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      {(title || aside) && (
        <div className="card-head">
          {step !== undefined && <span className="step">{step}</span>}
          {title && <h2>{title}</h2>}
          {aside && <div className="card-aside">{aside}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Advanced({ title = "進階設定", summary, children, open }: { title?: string; summary?: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="advanced" open={open}>
      <summary>
        <span className="chev" aria-hidden>
          ›
        </span>
        <span>{title}</span>
        {summary && <small>{summary}</small>}
      </summary>
      <div className="advanced-body">{children}</div>
    </details>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <small className="hint">{hint}</small>}
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T;
  options: { value: T; label: string; sub?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? "on" : ""}
          onClick={() => onChange(o.value)}
          disabled={disabled}
        >
          {o.label}
          {o.sub && <small className="seg-sub">{o.sub}</small>}
        </button>
      ))}
    </div>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FileDrop({
  accept,
  label,
  file,
  onFile,
  hint,
  compact,
}: {
  accept: string;
  label: string;
  file: File | null;
  onFile: (f: File | null) => void;
  hint?: string;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop ${over ? "over" : ""} ${file ? "has-file" : ""} ${compact ? "compact" : ""}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) onFile(f);
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") input.current?.click();
      }}
    >
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          onFile(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      <span className="drop-icon" aria-hidden>
        {file ? <IconFilm size={22} /> : <IconUpload size={22} />}
      </span>
      {file ? (
        <span className="drop-text">
          <strong title={file.name}>{file.name}</strong>
          <small>{formatSize(file.size)} · 點一下換檔案</small>
        </span>
      ) : (
        <span className="drop-text">
          <strong>{label}</strong>
          <small>{hint ?? "拖進來，或點一下選檔案"}</small>
        </span>
      )}
    </div>
  );
}

/** 每個紅色的錯誤下面都有：打開 Claude，錯誤先填好，人自己按送出。內容按下去那一刻才讀，不會自動送 */
function AskAboutError() {
  return (
    <a
      className="ask-error"
      href="https://claude.ai/new"
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        const box = e.currentTarget.parentElement!.cloneNode(true) as HTMLElement;
        box.querySelector(".ask-error")?.remove();
        e.currentTarget.href = askUrl(box.textContent ?? "");
      }}
    >
      交給 Claude
    </a>
  );
}

export function Alert({ kind, children }: { kind: "error" | "success" | "info" | "warn"; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === "error" || kind === "warn" ? "alert" : undefined}>
      {children}
      {kind === "error" && <AskAboutError />}
    </div>
  );
}

export function Progress({ value, label }: { /** 算不出幾成就給 null：不寫數字，只讓人看得出還在動 */ value: number | null; label?: string }) {
  if (value === null)
    return (
      <div className="progress-wrap">
        {label && (
          <div className="progress-label">
            <span>{label}</span>
          </div>
        )}
        <div className="progress unsure" role="progressbar" aria-label={label}>
          <div />
        </div>
      </div>
    );
  const pct = Math.round(value * 100);
  return (
    <div className="progress-wrap">
      {label && (
        <div className="progress-label">
          <span>{label}</span>
          <span>{pct}%</span>
        </div>
      )}
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${Math.max(3, pct)}%` }} />
      </div>
    </div>
  );
}

/** 完成後的結果區：標題、主要下載按鈕、可展開的預覽 */
export function Result({
  title,
  note,
  children,
  preview,
  previewLabel = "預覽內容",
  extra,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
  preview?: string;
  previewLabel?: string;
  extra?: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // 做好時把結果捲到畫面上，不用自己往下找
    ref.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, []);
  return (
    <section className="card result" ref={ref}>
      <div className="result-head">
        <span className="result-check" aria-hidden>
          ✓
        </span>
        <div>
          <h2>{title}</h2>
          {note && <p>{note}</p>}
        </div>
      </div>
      <div className="actions">{children}</div>
      {extra}
      {preview !== undefined && (
        <Advanced title={previewLabel}>
          <textarea className="preview" readOnly value={preview} rows={14} aria-label={previewLabel} />
        </Advanced>
      )}
    </section>
  );
}

export function CopyButton({ text, label = "複製", small, title }: { text: string; label?: string; small?: boolean; title?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={small ? "btn small" : "btn"}
      title={title}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "已複製 ✓" : label}
    </button>
  );
}

/** need：按不下去的時候，按鈕旁邊說還缺什麼 */
export function RunButton({ running, disabled, need, onRun, onStop, label, runningLabel }: { running: boolean; disabled: boolean; need?: string | false; onRun: () => void; onStop?: () => void; label: string; runningLabel: string }) {
  return (
    <div className="actions">
      <button className="btn primary big" disabled={disabled || running} onClick={onRun}>
        {running ? (
          <>
            <span className="spinner" aria-hidden /> {runningLabel}
          </>
        ) : (
          label
        )}
      </button>
      {running && onStop && (
        <button className="btn" onClick={onStop}>
          停止
        </button>
      )}
      {!running && disabled && need && <span className="run-need">{need}</span>}
    </div>
  );
}
