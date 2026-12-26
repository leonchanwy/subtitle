// 沒有 key 也能把影片轉成字幕：這台電腦自己聽一遍，寫成和付費轉錄一樣的格式，後面斷句、看一遍、下載都走同一條路。
// 聲音不離開這台電腦。不碰畫面。
import { convertWords } from "./pipeline/words";
import { type Progress, listen } from "./sense/listen";
import { type Manifest, findModel, hasModel, totalBytes } from "./sense/store";
import type { ChunkResult } from "./transcribe";
import { loadTranscriptTraditional } from "./zhConvert";

const RATE = 16000;
/** 它學過的語言；沒有馬來語 */
export const HEARS = "華語、粵語、英語、日語、韓語";

export type EarReady = { model: Manifest; /** 要下載多大（MB） */ mb: number; /** 已經在這台電腦了 */ have: boolean };
/** 聽寫程式準備好了沒有；這個網站沒有放、或網路不通就是 null */
export async function earReady(): Promise<EarReady | null> {
  const model = await findModel();
  return model && { model, mb: Math.ceil(totalBytes(model) / 1048576), have: await hasModel(model) };
}

/** 只聽這幾段：其他地方變成沒有聲音，時間就不用再搬 */
export function onlyRanges(pcm: Float32Array, ranges: { start: number; end: number }[]): Float32Array {
  const out = new Float32Array(pcm.length);
  for (const r of ranges) out.set(pcm.subarray(Math.round(r.start * RATE), Math.round(r.end * RATE)), Math.round(r.start * RATE));
  return out;
}

export async function hearHere(pcm: Float32Array, o: { onProgress: (p: Progress) => void; signal?: AbortSignal; traditional?: boolean; ranges?: { start: number; end: number }[] | null }): Promise<ChunkResult> {
  const model = await findModel();
  if (!model) throw new Error("聽寫程式載不到。請檢查網路，再按一次「開始做字幕」。");
  // 簡轉繁先載好：聽完才發現載不到就白聽了
  const tw = o.traditional
    ? await loadTranscriptTraditional().catch(() => {
        throw new Error("網頁有東西沒載到，請檢查網路，重新整理再試。");
      })
    : null;
  const r = await listen(o.ranges?.length ? onlyRanges(pcm, o.ranges) : pcm, model, { onProgress: o.onProgress, signal: o.signal });
  if (!r.words.length) throw new Error(`沒有聽出任何字。這支片可能沒有人聲，或講的是它沒學過的語言（它會${HEARS}，不會馬來語）。`);
  // 一段一段轉：夾了幾句日文，整支片的中文還是要轉
  const foreign = (t: number) => r.langs.some((l) => (l.lang === "ja" || l.lang === "ko") && t >= l.from && t < l.to);
  const conv = <T extends { text: string; start: number; end: number }>(list: T[]): T[] => (tw ? list.map((x) => (foreign(x.start) ? x : { ...x, text: tw(x.text) })) : list);
  const words = tw ? convertWords(r.words.filter((w) => !foreign(w.start)), tw).concat(r.words.filter((w) => foreign(w.start))).sort((a, b) => a.start - b.start) : r.words;
  const segments = conv(r.cues);
  return { words, segments, text: segments.map((c) => c.text).join("\n"), here: { odd: r.odd, most: r.most, missed: r.missed } };
}
