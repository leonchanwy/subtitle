import { useRef, useState, type ReactNode } from "react";
import { type Provider, clearKeys, setKey, setRemember, useKeys } from "./lib/keys";

const KEY_FIELDS: { id: Provider; label: string; placeholder: string }[] = [
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "anthropic", label: "Claude", placeholder: "sk-ant-..." },
  { id: "elevenlabs", label: "ElevenLabs", placeholder: "（ExactSub 用，選填）" },
];

export function KeyPanel() {
  const { keys, remember } = useKeys();
  return (
    <section className="keys">
      <h3>🔐 API Key</h3>
      {KEY_FIELDS.map((f) => (
        <label key={f.id} className="field">
          <span>
            {f.label} {keys[f.id] ? <span className="ok">● 已填</span> : null}
          </span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={f.placeholder}
            value={keys[f.id]}
            onChange={(e) => setKey(f.id, e.target.value)}
          />
        </label>
      ))}
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        記住在這台電腦
      </label>
      <p className="hint">Key 只存在你的瀏覽器，直接送到 OpenAI／Anthropic，不經過我們的伺服器。{remember ? "" : "關掉分頁就會清除。"}</p>
      {(keys.openai || keys.anthropic || keys.elevenlabs) && (
        <button className="link" onClick={clearKeys}>
          清除所有 key
        </button>
      )}
    </section>
  );
}

export function PageHeader({ icon, title, desc }: { icon: string; title: string; desc: string }) {
  return (
    <div className="page-header">
      <h1>
        {icon} {title}
      </h1>
      <p>{desc}</p>
    </div>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="card">
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function FileDrop({
  accept,
  label,
  file,
  onFile,
}: {
  accept: string;
  label: string;
  file: File | null;
  onFile: (f: File | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop ${over ? "over" : ""} ${file ? "has-file" : ""}`}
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
      {file ? (
        <>
          <strong>📄 {file.name}</strong>
          <span>{(file.size / 1024).toFixed(1)} KB · 點一下換檔案</span>
        </>
      ) : (
        <>
          <strong>{label}</strong>
          <span>拖進來，或點一下選檔案（{accept}）</span>
        </>
      )}
    </div>
  );
}

export function Alert({ kind, children }: { kind: "error" | "success" | "info" | "warn"; children: ReactNode }) {
  return <div className={`alert ${kind}`}>{children}</div>;
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}

export function NeedKey({ provider }: { provider: string }) {
  return <Alert kind="warn">請先在左側填入 {provider} API Key。</Alert>;
}
