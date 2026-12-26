// API key 面板、狀態檢查與缺 key 提示（從 components.tsx 拆出來，讓 components.tsx 保持精簡）
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Advanced } from "./components";
import { IconKey } from "./icons";
import { type Provider, clearKeys, setKey, setOwn, setRemember, useKeys } from "./lib/keys";
import { CHECKABLE, type CheckResult, cachedCheck, checkKey, rememberCheck } from "./lib/keycheck";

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
