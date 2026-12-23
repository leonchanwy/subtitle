// 讓電腦聽 1A、文字稿放哪裡。和錄音機一樣放在元件外面：要聽好幾分鐘，切到別頁、看別場都不會停。
// 一次只聽一場，兩場一起聽記憶體會不夠。
import { useEffect, useSyncExternalStore } from "react";
import { decodeToMono16k } from "../audio";
import { setListening } from "../busy";
import { cuesToText } from "../sense/cut";
import { type Progress, listen } from "../sense/listen";
import type { Manifest } from "../sense/store";
import { kvDelete, kvGet, kvSet } from "../store";
import { loadTranscriptTraditional } from "../zhConvert";
import { type Session, hms, shootName } from "./notes";
import { dropAligning } from "./aligning";
import { stopLaughing } from "./laughing";
import { SHEET } from "./sessions";

/** 文字稿；heard 是電腦聽的（會有錯字，要跟 Claude 說）；of 是那時候對好的 1A */
export type Sheeted = { text: string; heard: boolean; of?: { name: string; sec: number } };
const EMPTY: Sheeted = { text: "", heard: false };

const sheets = new Map<string, Sheeted>();
const errors = new Map<string, string>();
let now: { id: string; title: string; progress: Progress; ear: AbortController } | null = null;
let version = 0;
const watchers = new Set<() => void>();
function tell() {
  version++;
  setListening(now && { title: now.title, percent: now.progress.step === "listen" ? Math.floor(now.progress.value * 100) : 0 });
  watchers.forEach((f) => f());
}
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};

export function useHearing(id: string) {
  useSyncExternalStore(watch, () => version);
  useEffect(() => {
    if (sheets.has(id)) return;
    void kvGet<Sheeted>(SHEET + id).then(
      (v) => {
        if (!v?.text || sheets.has(id)) return;
        sheets.set(id, v);
        tell();
      },
      () => {},
    );
  }, [id]);
  return {
    sheet: sheets.get(id) ?? EMPTY,
    progress: now?.id === id ? now.progress : null,
    error: errors.get(id) ?? null,
    /** 正在聽別場：那一場的名字 */
    elsewhere: now && now.id !== id ? now.title : null,
  };
}

export function saveSheet(id: string, v: Sheeted): Promise<void> {
  sheets.set(id, v);
  tell();
  return kvSet(SHEET + id, v);
}

/** 那一場刪掉了：讀 1A、聽寫、找笑聲都停下來，文字稿一起刪 */
export function dropHearing(id: string) {
  stopHearing(id);
  dropAligning(id);
  stopLaughing(id);
  sheets.delete(id);
  errors.delete(id);
  tell();
  void kvDelete(SHEET + id).catch(() => {});
}

export function stopHearing(id: string) {
  if (now?.id !== id) return;
  now.ear.abort();
  now = null;
  tell();
}

export async function startHearing(s: Session, file: File, model: Manifest): Promise<void> {
  if (now) return;
  const me = { id: s.id, title: shootName(s), progress: { step: "open", value: 0 } as Progress, ear: new AbortController() };
  now = me;
  errors.delete(s.id);
  tell();
  try {
    // 簡轉繁先載好：聽完才發現載不到就白聽了
    const tw = await loadTranscriptTraditional().catch(() => {
      throw new Error("網頁有東西沒載到，請檢查網路，重新整理再試。");
    });
    const pcm = await decodeToMono16k(file).catch((e: unknown) => {
      if (/dynamically imported|module script|Failed to fetch/i.test(String((e as Error)?.message))) throw new Error("網頁有東西沒載到，請檢查網路，重新整理再試。");
      throw e;
    });
    if (now !== me) return;
    // 星星的時間是照對好的那個 1A 算的，聽別的檔會整份錯開。先擋，不要聽完才知道
    const sec = pcm.length / 16000;
    if (s.sync && Math.abs(sec - s.sync.fullSec) > 5) throw new Error(`這個檔長 ${hms(sec)}，和第 3 步對好的 1A（${hms(s.sync.fullSec)}）不一樣長，可能放錯檔了。1A 有換過的話，請先回第 3 步重新對。`);
    const { cues, missed } = await listen(pcm, model, {
      signal: me.ear.signal,
      onProgress: (p) => {
        if (now !== me) return;
        me.progress = p;
        tell();
      },
    });
    if (now !== me) return;
    if (!cues.length) throw new Error("沒有聽到有人講話。請確認放的是 1A 的聲音。");
    const said: string[] = [];
    if (missed.length) said.push(`其他都聽好了，但有 ${missed.length} 小段沒聽到：${missed.map((m) => `${hms(m.from)} 到 ${hms(m.to)}`).join("、")}。這幾段請自己補，或關掉其他程式再聽一遍。`);
    await saveSheet(s.id, { text: cuesToText(cues.map((c) => ({ ...c, text: tw(c.text) }))), heard: true, ...(s.sync && { of: { name: s.sync.fullName, sec: s.sync.fullSec } }) }).catch(() => said.push("文字稿存不進這台電腦，關掉分頁就會不見。請先按下面的「有星星的文字稿」下載。"));
    if (said.length) errors.set(s.id, said.join(""));
  } catch (e) {
    if (now === me) errors.set(s.id, `聽寫沒有完成：${(e as Error)?.message ?? e}`);
  } finally {
    me.ear.abort(); // 不管怎麼結束，背景都不要再繼續聽
    if (now === me) now = null;
    tell();
  }
}

/** 測試用：忘掉記憶體裡的 */
export function forgetHearingForTests() {
  now?.ear.abort();
  now = null;
  sheets.clear();
  errors.clear();
  tell();
}
