// 這次轉錄用哪幾家：照選的服務和有哪些 key 決定。不碰畫面，規則都在這裡，單獨測得到。
import type { Keys } from "./keys";
import { type ProviderDef, type ProviderId, getProvider, isRetired } from "./transcribe";

/** 設定裡列出來的順序 */
export const RECOMMENDED_ORDER: ProviderId[] = ["elevenlabs", "gemini", "groq", "xai", "azure", "openai"];
/** 選的主稿沒有 key 時，照這個順序找有 key 的（準的排前面） */
export const MAIN_ORDER: ProviderId[] = ["elevenlabs", "gemini", "azure", "xai", "groq", "openai"];
/** 第二家的優先順序：和主服務不同引擎、費用低的排前面 */
export const SECOND_ORDER: Record<ProviderId, ProviderId[]> = {
  elevenlabs: ["gemini", "groq", "xai", "azure", "openai"],
  gemini: ["elevenlabs", "groq", "xai", "azure", "openai"],
  groq: ["gemini", "elevenlabs", "xai", "azure", "openai"],
  xai: ["gemini", "elevenlabs", "groq", "azure", "openai"],
  azure: ["gemini", "elevenlabs", "groq", "xai", "openai"],
  openai: ["gemini", "elevenlabs", "groq", "xai", "azure"],
};

/** 這家現在能不能用：有 key（Azure 還要網址），而且沒有停用 */
export const usable = (p: ProviderDef, keys: Keys, now = Date.now()): boolean => !isRetired(p, now) && !!keys[p.keyId] && (!p.needsEndpoint || !!keys.azureEndpoint);

export type ServiceChoice = {
  /** 主稿；選的那家不能用就換一家能用的，一家都沒有就還是選的那家（畫面會說缺哪把 key） */
  mainId: ProviderId;
  /** 對照用的第二家；沒有能用的就是 undefined */
  autoSecondId?: ProviderId;
  hasKeyFor: (p: ProviderDef) => boolean;
};

export function chooseServices(o: { keys: Keys; main: ProviderId; second: ProviderId; /** 有沒有請 GPT Transcribe 整段聽 */ thirdOn: boolean; now?: number }): ServiceChoice {
  const hasKeyFor = (p: ProviderDef) => usable(p, o.keys, o.now);
  const ok = (id: ProviderId) => hasKeyFor(getProvider(id));
  // 剪輯不用自己選：選的那家沒有 key 就自動換
  const mainId = ok(o.main) ? o.main : (MAIN_ORDER.find(ok) ?? o.main);
  // OpenAI 的 key 已經用來請 GPT Transcribe 整段聽一次時，不再拿舊的 whisper-1 當第二家
  const heard = o.thirdOn && !!o.keys.openai;
  const autoSecondId = [o.second, ...SECOND_ORDER[mainId]].find((id) => id !== mainId && !(id === "openai" && heard) && ok(id));
  return { mainId, ...(autoSecondId ? { autoSecondId } : {}), hasKeyFor };
}
