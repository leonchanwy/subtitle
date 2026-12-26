import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { IconFilm, IconKey, IconUpload } from "./icons";
import { type Provider, clearKeys, setKey, setOwn, setRemember, useKeys } from "./lib/keys";
import { CHECKABLE, type CheckResult, cachedCheck, checkKey, rememberCheck } from "./lib/keycheck";
import { PRICES_CHECKED, aboutUsd, formatUsd, per1000Chars, srtStats } from "./lib/cost";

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

// ---------- API key 面板（從右邊滑出來） ----------

type KeyField = { id: Provider; label: string; placeholder: string; hint: string; url?: boolean };

export const KEY_GROUPS: { title: string; fields: KeyField[] }[] = [
  {
    title: "翻譯、斷句、錯字修正",
    fields: [
      { id: "openai", label: "OpenAI", placeholder: "sk-...", hint: "翻譯、AI 語意斷句、錯字修正" },
      { id: "anthropic", label: "Claude", placeholder: "sk-ant-...", hint: "翻譯（可代替 OpenAI）" },
    ],
  },
  {
    title: "轉字幕",
    fields: [
      { id: "elevenlabs", label: "ElevenLabs", placeholder: "Scribe", hint: "影音轉字幕（逐字時間最準）" },
      { id: "groq", label: "Groq", placeholder: "gsk_...", hint: "Whisper large-v3，便宜又快" },
      { id: "google", label: "Google AI Studio", placeholder: "AIza...", hint: "Gemini Transcribe 1，有免費額度" },
      { id: "xai", label: "xAI", placeholder: "xai-...", hint: "Grok Voice Transcribe 2.0" },
      { id: "azure", label: "Azure Speech", placeholder: "key", hint: "MAI-Transcribe-2.5" },
      { id: "azureEndpoint", label: "Azure 資源網址", placeholder: "https://名稱.cognitiveservices.azure.com", hint: "和上面的 key 一起用", url: true },
    ],
  },
];

const KEY_LABEL: Record<string, string> = Object.fromEntries(KEY_GROUPS.flatMap((g) => g.fields.map((f) => [f.id, f.label])));

/** 預設的做法（最準確）只要這兩把，馬來文也用 OpenAI 這把 */
const DEFAULT_NEED: Provider[] = ["elevenlabs", "openai"];
let drawerState: { open: boolean; focus: Provider | null; need: Provider[] } = { open: false, focus: null, need: DEFAULT_NEED };
const drawerListeners = new Set<() => void>();
/** need：這次要用的那幾把，排最前面，其他收起來 */
export function openKeys(focus?: Provider, need?: Provider[]) {
  drawerState = { open: true, focus: focus ?? null, need: need ?? DEFAULT_NEED };
  drawerListeners.forEach((l) => l());
}
function closeKeys() {
  drawerState = { ...drawerState, open: false, focus: null };
  drawerListeners.forEach((l) => l());
}
function useDrawer() {
  return useSyncExternalStore(
    (cb) => {
      drawerListeners.add(cb);
      return () => drawerListeners.delete(cb);
    },
    () => drawerState,
  );
}

export function useKeyCount() {
  const { keys } = useKeys();
  return KEY_GROUPS.flatMap((g) => g.fields).filter((f) => !f.url && keys[f.id]).length;
}

let checked = 0;
const checkListeners = new Set<() => void>();
/** 查過、確定不能用的那幾把 */
export function useBadKeys(): Provider[] {
  const { keys } = useKeys();
  useSyncExternalStore((cb) => (checkListeners.add(cb), () => void checkListeners.delete(cb)), () => checked);
  return KEY_GROUPS.flatMap((g) => g.fields)
    .filter((f) => !f.url && keys[f.id] && cachedCheck(f.id, keys[f.id].trim(), f.id === "azure" ? keys.azureEndpoint : undefined)?.state === "invalid")
    .map((f) => f.id);
}

const CHECK_ICON: Record<string, string> = { checking: "…", valid: "✓", invalid: "✕", unknown: "?" };

/** 輸入停下來 0.8 秒後檢查 key；同一把 key 檢查過就不再呼叫 */
function useKeyCheck(id: Provider, value: string, endpoint: string): CheckResult {
  const [res, setRes] = useState<CheckResult>({ state: "idle", message: "" });
  useEffect(() => {
    const key = value.trim();
    if (!CHECKABLE[id] || !key) {
      setRes({ state: "idle", message: "" });
      return;
    }
    const ep = id === "azure" ? endpoint : undefined;
    const hit = cachedCheck(id, key, ep);
    if (hit) {
      setRes(hit);
      return;
    }
    const ctrl = new AbortController();
    setRes({ state: "checking", message: "檢查中…" });
    const t = setTimeout(() => {
      checkKey(id, key, { endpoint: ep, signal: ctrl.signal })
        .then((r) => {
          rememberCheck(id, key, ep, r);
          checked++;
          for (const l of checkListeners) l();
          setRes(r);
        })
        .catch(() => {});
    }, 800);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [id, value, endpoint]);
  return res;
}

export function KeyStatus({ r }: { r: CheckResult }) {
  if (r.state === "idle") return null;
  return (
    <span className={`key-status ${r.state}`} title={r.message}>
      <span aria-hidden>{CHECK_ICON[r.state]}</span> {r.state === "valid" ? "有效" : r.state === "invalid" ? "無效" : r.state === "checking" ? "檢查中" : "無法檢查"}
    </span>
  );
}

function KeyInput({ f, value, endpoint, autoFocus }: { f: KeyField; value: string; endpoint: string; autoFocus: boolean }) {
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const check = useKeyCheck(f.id, value, endpoint);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <label className="key-field">
      <span className="key-label">
        <strong>{f.label}</strong>
        {value && !f.url && (check.state === "idle" ? <span className="pill ok">已填</span> : <KeyStatus r={check} />)}
        <small>{f.hint}</small>
      </span>
      <span className="key-input">
        <input
          ref={ref}
          type={f.url ? "url" : show ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          placeholder={f.placeholder}
          value={value}
          aria-invalid={check.state === "invalid" || undefined}
          className={check.state === "invalid" ? "bad" : check.state === "valid" ? "good" : undefined}
          onChange={(e) => setKey(f.id, e.target.value)}
        />
        {!f.url && value && (
          <button type="button" className="ghost small" onClick={() => setShow((v) => !v)}>
            {show ? "隱藏" : "顯示"}
          </button>
        )}
      </span>
      {value && !f.url && (check.state === "invalid" || check.state === "unknown") && <small className={`key-msg ${check.state}`}>{check.message}</small>}
    </label>
  );
}

export function KeyDrawer() {
  const { open, focus, need } = useDrawer();
  const { stored: keys, remember, own } = useKeys();
  const badKeys = useBadKeys();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeKeys();
    if (open) window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!open) return null;
  const anyKey = Object.values(keys).some(Boolean);
  const fields = KEY_GROUPS.flatMap((g) => g.fields);
  const first = need.map((id) => fields.find((f) => f.id === id)).filter((f): f is KeyField => !!f);
  const rest = fields.filter((f) => !first.includes(f));
  const input = (f: KeyField) => <KeyInput key={f.id} f={f} value={keys[f.id]} endpoint={keys.azureEndpoint} autoFocus={focus === f.id} />;
  const left = first.filter((f) => !keys[f.id]).length;
  const bad = first.filter((f) => badKeys.includes(f.id)).length;
  return (
    <div className="drawer-wrap" role="dialog" aria-modal="true" aria-label="自己的 AI key">
      <div className="backdrop" onClick={closeKeys} />
      <aside className="drawer">
        <header className="drawer-head">
          <div>
            <h2>自己的 AI key</h2>
            <p>{!own ? "選填。沒有 key 也能把影片轉成字幕。" : bad ? `有 ${bad} 把不能用，看下面紅色的說明。` : left ? `填這 ${left} 把就能開始。` : "都填好了，可以開始。"}</p>
          </div>
          <button className="icon-btn" onClick={closeKeys} aria-label="關閉">
            ✕
          </button>
        </header>
        <div className="drawer-body">
          <label className="switch-row own-key">
            <input type="checkbox" role="switch" checked={own} onChange={(e) => setOwn(e.target.checked)} aria-label="用自己的 AI key" />
            <span>
              用自己的 AI key
              <small>
                {own
                  ? "聲音和字幕會送到你填了 key 的 AI 服務（下面那幾家），費用算你自己的，資料怎麼用照那一家的條款。key 只存在你的瀏覽器，不經過我們的伺服器。"
                  : "關著的時候，聲音和字幕都不會送出去。打開後會送到你填了 key 的 AI 服務，費用算你自己的：轉錄更準，也能翻譯、修錯字、請 AI 校對。"}
              </small>
            </span>
          </label>
          {own && <>
          <section className="key-group">
            {first.map(input)}
            <label className={`check key-remember ${remember ? "" : "warn"}`}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>
                記住在這台電腦
                <small>{remember ? "下次打開不用再填" : "沒勾的話，關掉分頁就要重填。別人也會用的電腦不要勾"}</small>
              </span>
            </label>
          </section>
          <Advanced title="其他服務" summary="用別的做法才需要" open={rest.some((f) => f.id === focus)}>
            <section className="key-group">{rest.map(input)}</section>
          </Advanced>
          </>}
        </div>
        <footer className="drawer-foot">
          <div className="drawer-actions">
            {own && anyKey && (
              <button className="ghost danger" onClick={clearKeys}>
                清除全部
              </button>
            )}
            <button className="btn primary" onClick={closeKeys}>
              完成
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}

/** 頁面上缺 key 的提示，按一下打開 key 面板 */
export function NeedKeys({ ids, children }: { ids: Provider[]; /** 沒有 key 的人還能怎麼做 */ children?: ReactNode }) {
  const { keys } = useKeys();
  const missing = ids.filter((id) => !keys[id]);
  if (!missing.length) return null;
  return (
    <div className="need-key">
      <span className="need-key-icon">
        <IconKey size={18} />
      </span>
      <span>
        還需要 {missing.map((m) => KEY_LABEL[m]).join("、")} 的 API Key
        {children && <small>{children}</small>}
      </span>
      <button className="btn small" onClick={() => openKeys(missing[0], ids)}>
        填入
      </button>
    </div>
  );
}

/** 沒有 key 的人還能去哪裡做。what：那邊做得到的是哪一種 */
export const panelInstead = (what = "") => `沒有 key？${what}在 Premiere 的 Sweetice 面板「剪輯 › 上字幕」做，用 Google 登入一次就好。`;

/** 翻譯、錯字修正缺 key：一把都沒有的人才說哪幾家都可以、不用 key 要去哪裡做 */
export function NeedAiKey({ id, what }: { id: "anthropic" | "openai" | "google"; what?: string }) {
  const { keys } = useKeys();
  const none = !keys.anthropic && !keys.openai && !keys.google;
  return (
    <NeedKeys ids={[id]}>
      {none && (
        <>
          這一步還不能在這台電腦上做，要用自己的 AI key。Claude、OpenAI、Google AI Studio 有一把就能用，在上面的「AI 服務」換。
          <br />
          {panelInstead(what)}
        </>
      )}
    </NeedKeys>
  );
}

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

export function Alert({ kind, children }: { kind: "error" | "success" | "info" | "warn"; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === "error" || kind === "warn" ? "alert" : undefined}>
      {children}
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

export function Actions({ children }: { children: ReactNode }) {
  return <div className="actions">{children}</div>;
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
