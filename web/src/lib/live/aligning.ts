// 放 1A：讀聲音、對時間，存進那一場，再接著找笑聲。放在元件外面，換頁、看別場都不會停。
// 一次只讀一場：80 分鐘的 1A 解開來要很多記憶體。
import { useSyncExternalStore } from "react";
import { setBusy } from "../busy";
import { alignSession } from "./align";
import { findSessionLaughs } from "./laughing";
import type { SyncInfo } from "./notes";
import { getSession, patchSession } from "./sessions";

type Job = { id: string; file: File; value: number; label: string };
let jobs: Job[] = [];
/** 1A 的檔案只留在這個分頁，重新整理要再選一次才能聽 */
const files = new Map<string, File>();
const errors = new Map<string, string>();
let version = 0;
const watchers = new Set<() => void>();
const tell = () => {
  version++;
  setBusy("align", jobs.length > 0);
  watchers.forEach((f) => f());
};
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};

export function useAligning(id: string) {
  useSyncExternalStore(watch, () => version);
  const i = jobs.findIndex((j) => j.id === id);
  return { file: files.get(id) ?? null, job: i < 0 ? null : { value: jobs[i].value, label: i ? "等另一場讀完" : jobs[i].label }, error: errors.get(id) ?? null };
}

export function stopAligning(id: string) {
  const first = jobs[0]?.id === id;
  jobs = jobs.filter((j) => j.id !== id);
  tell();
  if (first) void next();
}
export function dropAligning(id: string) {
  files.delete(id);
  errors.delete(id);
  stopAligning(id);
}

export function startAligning(id: string, file: File) {
  files.set(id, file);
  errors.delete(id);
  const busy = jobs.length > 0 && jobs[0].id !== id;
  jobs = [...jobs.filter((j) => j.id !== id), { id, file, value: 0, label: "讀 1A 的聲音" }];
  tell();
  if (!busy) void next();
}

/** 為了想聽，又放一次同一個檔：找好的笑聲留著，不用重找，也不用重新備份 */
function keep(old: SyncInfo | undefined, now: SyncInfo): SyncInfo {
  const same = old?.stamp && old.stamp === now.stamp && old.fullName === now.fullName && Math.abs(old.fullSec - now.fullSec) < 1;
  if (!same) return now;
  const takes = old.takes.length === now.takes.length && now.takes.every((t) => old.takes.some((o) => o.n === t.n));
  return { ...now, ...(takes && { at: old.at }), ...(old.laughs && { laughs: old.laughs, laughsAt: old.laughsAt }) };
}

async function next(): Promise<void> {
  const me = jobs[0];
  if (!me) return;
  try {
    const s = getSession(me.id);
    if (!s) return;
    const sync = await alignSession(s, me.file, (value, label) => {
      if (jobs[0] !== me) return;
      Object.assign(me, { value, label });
      tell();
    });
    if (jobs[0] !== me) return;
    await patchSession(me.id, (x) => ({ ...x, sync: keep(x.sync, { ...sync, stamp: `${me.file.size}-${me.file.lastModified}` }) }));
    if (jobs[0] === me && !getSession(me.id)?.sync?.laughs) findSessionLaughs(me.id, me.file);
  } catch (e) {
    if (jobs[0] === me) errors.set(me.id, String((e as Error)?.message ?? e));
  } finally {
    // 中途被換掉的，換掉它的人已經開始下一個了
    if (jobs[0] === me) {
      jobs = jobs.slice(1);
      tell();
      void next();
    }
  }
}

/** 測試用：忘掉記憶體裡的 */
export function forgetAligningForTests() {
  jobs = [];
  files.clear();
  errors.clear();
  tell();
}
