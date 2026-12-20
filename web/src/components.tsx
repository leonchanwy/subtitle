import { useRef, useState, type ReactNode } from "react";
import { type Provider, clearKeys, setKey, setRemember, useKeys } from "./lib/keys";

type KeyField = { id: Provider; label: string; placeholder: string; secret?: boolean };

const KEY_FIELDS: KeyField[] = [
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "anthropic", label: "Claude", placeholder: "sk-ant-..." },
];

const TRANSCRIBE_FIELDS: KeyField[] = [
  { id: "elevenlabs", label: "ElevenLabs", placeholder: "Scribe v3" },
  { id: "groq", label: "Groq", placeholder: "gsk_...（Whisper large-v3）" },
  { id: "google", label: "Google AI Studio", placeholder: "Gemini Transcribe 1" },
  { id: "xai", label: "xAI", placeholder: "xai-...（Grok Transcribe）" },
  { id: "azure", label: "Azure Speech", placeholder: "MAI-Transcribe 的 key" },
  { id: "azureEndpoint", label: "Azure 資源網址", placeholder: "https://名稱.cognitiveservices.azure.com", secret: false },
];

function KeyInput({ f, value }: { f: KeyField; value: string }) {
  return (
    <label className="field">
      <span>
        {f.label} {value && f.secret !== false ? <span className="ok">● 已填</span> : null}
      </span>
      <input
        type={f.secret === false ? "url" : "password"}
        autoComplete="off"
        spellCheck={false}
        placeholder={f.placeholder}
        value={value}
        onChange={(e) => setKey(f.id, e.target.value)}
      />
    </label>
  );
}

export function KeyPanel() {
  const { keys, remember } = useKeys();
  const anyKey = Object.values(keys).some(Boolean);
  const transcribeFilled = TRANSCRIBE_FIELDS.filter((f) => f.secret !== false && keys[f.id]).length;
  return (
    <section className="keys">
      <h3>🔐 API Key</h3>
      {KEY_FIELDS.map((f) => (
        <KeyInput key={f.id} f={f} value={keys[f.id]} />
      ))}
      <details className="more-keys">
        <summary>轉字幕用的 key（選填{transcribeFilled ? `，已填 ${transcribeFilled} 個` : ""}）</summary>
        {TRANSCRIBE_FIELDS.map((f) => (
          <KeyInput key={f.id} f={f} value={keys[f.id]} />
        ))}
      </details>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        記住在這台電腦
      </label>
      <p className="hint">Key 只存在你的瀏覽器，直接送到各家 AI 服務，不經過我們的伺服器。{remember ? "" : "關掉分頁就會清除。"}</p>
      {anyKey && (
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
