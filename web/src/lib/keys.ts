// API key 只存在使用者自己的瀏覽器：預設只存到這個分頁關掉為止（sessionStorage），
// 勾選「記住」才存到這台電腦（localStorage）。不會送到任何我們的伺服器。
//
// 用自己的 key 是選填、預設關：沒打開之前，全站拿到的 key 都是空的（useKeys、getKeys），所以不管哪一頁都不會把東西送出去。
// 這個開關出現之前就填過 key 的人算是打開的，用起來和以前一樣。
import { useSyncExternalStore } from "react";

export type Provider = "openai" | "anthropic" | "elevenlabs" | "groq" | "google" | "xai" | "azure" | "azureEndpoint";
export type Keys = Record<Provider, string>;

const PREFIX = "atsub.key.";
const REMEMBER = "atsub.rememberKeys";
const OWN = "atsub.ownKey";
const PROVIDERS: Provider[] = ["openai", "anthropic", "elevenlabs", "groq", "google", "xai", "azure", "azureEndpoint"];
const emptyKeys = (): Keys => Object.fromEntries(PROVIDERS.map((p) => [p, ""])) as Keys;

const listeners = new Set<() => void>();
const NONE = emptyKeys();
type Snapshot = {
  /** 現在用得到的：開關沒打開就全部是空的 */
  keys: Keys;
  /** 存著的：只有填 key 的面板要看 */
  stored: Keys;
  remember: boolean;
  /** 要不要用自己的 key */
  own: boolean;
  /** 自己選的；沒選過是 null，照有沒有填過 key 決定 */
  choice: boolean | null;
};
function snap(stored: Keys, remember: boolean, choice: boolean | null): Snapshot {
  const own = choice ?? Object.values(stored).some(Boolean);
  return { keys: own ? stored : NONE, stored, remember, own, choice };
}
let snapshot: Snapshot = load();

function storageAvailable(s: () => Storage): Storage | null {
  try {
    return s();
  } catch {
    return null;
  }
}

function load() {
  const local = storageAvailable(() => localStorage);
  const session = storageAvailable(() => sessionStorage);
  const remember = local?.getItem(REMEMBER) === "1";
  const keys = {} as Keys;
  for (const p of PROVIDERS) {
    keys[p] = (remember ? local?.getItem(PREFIX + p) : session?.getItem(PREFIX + p)) ?? "";
  }
  const picked = local?.getItem(OWN);
  return snap(keys, remember, picked === "on" ? true : picked === "off" ? false : null);
}

/** 瀏覽器的空間滿了會存不進去：這一頁照樣要能用，只是重新整理之後要再填 */
function persist() {
  try {
    write();
  } catch {
    // 存不了：下次再填
  }
}
function write() {
  const local = storageAvailable(() => localStorage);
  const session = storageAvailable(() => sessionStorage);
  for (const p of PROVIDERS) {
    const v = snapshot.stored[p];
    const target = snapshot.remember ? local : session;
    const other = snapshot.remember ? session : local;
    other?.removeItem(PREFIX + p);
    if (v) target?.setItem(PREFIX + p, v);
    else target?.removeItem(PREFIX + p);
  }
  if (snapshot.remember) local?.setItem(REMEMBER, "1");
  else local?.removeItem(REMEMBER);
  if (snapshot.choice === null) local?.removeItem(OWN);
  else local?.setItem(OWN, snapshot.choice ? "on" : "off");
}

function emit() {
  for (const l of listeners) l();
}

export function setKey(p: Provider, value: string) {
  snapshot = snap({ ...snapshot.stored, [p]: value.trim() }, snapshot.remember, snapshot.choice);
  persist();
  emit();
}

/** 打開、關掉「用自己的 key」。關掉不會刪掉填好的 key，再打開還在 */
export function setOwn(on: boolean) {
  snapshot = snap(snapshot.stored, snapshot.remember, on);
  persist();
  emit();
}

export function setRemember(remember: boolean) {
  snapshot = { ...snapshot, remember };
  persist();
  emit();
}

export function clearKeys() {
  snapshot = snap(emptyKeys(), false, null);
  persist();
  emit();
}

export function getKeys(): Keys {
  return snapshot.keys;
}

export function useKeys() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}

/** 沒有 key 的人還能去哪裡做。what：那邊做得到的是哪一種 */
export const panelInstead = (what = "") => `沒有 key？${what ? `${what}在` : "也可以在"} Premiere 面板「剪輯 › 上字幕」處理。`;
