// API key 只存在使用者自己的瀏覽器：預設只存到這個分頁關掉為止（sessionStorage），
// 勾選「記住」才存到這台電腦（localStorage）。不會送到任何我們的伺服器。
import { useSyncExternalStore } from "react";

export type Provider = "openai" | "anthropic" | "elevenlabs" | "groq" | "google" | "xai" | "azure" | "azureEndpoint";
export type Keys = Record<Provider, string>;

const PREFIX = "atsub.key.";
const REMEMBER = "atsub.rememberKeys";
const PROVIDERS: Provider[] = ["openai", "anthropic", "elevenlabs", "groq", "google", "xai", "azure", "azureEndpoint"];
const emptyKeys = (): Keys => Object.fromEntries(PROVIDERS.map((p) => [p, ""])) as Keys;

const listeners = new Set<() => void>();
let snapshot: { keys: Keys; remember: boolean } = load();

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
  return { keys, remember };
}

function persist() {
  const local = storageAvailable(() => localStorage);
  const session = storageAvailable(() => sessionStorage);
  for (const p of PROVIDERS) {
    const v = snapshot.keys[p];
    const target = snapshot.remember ? local : session;
    const other = snapshot.remember ? session : local;
    other?.removeItem(PREFIX + p);
    if (v) target?.setItem(PREFIX + p, v);
    else target?.removeItem(PREFIX + p);
  }
  if (snapshot.remember) local?.setItem(REMEMBER, "1");
  else local?.removeItem(REMEMBER);
}

function emit() {
  for (const l of listeners) l();
}

export function setKey(p: Provider, value: string) {
  snapshot = { ...snapshot, keys: { ...snapshot.keys, [p]: value.trim() } };
  persist();
  emit();
}

export function setRemember(remember: boolean) {
  snapshot = { ...snapshot, remember };
  persist();
  emit();
}

export function clearKeys() {
  snapshot = { remember: false, keys: emptyKeys() };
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
export const panelInstead = (what = "") => `沒有 key？${what}在 Premiere 的 Sweetice 面板「剪輯 › 上字幕」做，用 Google 登入一次就好。`;
