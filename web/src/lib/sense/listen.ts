// 讓瀏覽器自己把整場聽一遍：切段 → 幾個背景程式各拿一份模型一起聽 → 照時間接起來。不用 key、不花錢、聲音不離開這台電腦。
import type { SenseIn, SenseOut } from "../../workers/sense.worker";
import { type Cue, pieces } from "./cut";
import { type Manifest, fetchModel } from "./store";

export type Progress = { step: "model" | "open" | "listen"; value: number; /** 大約還要幾秒 */ left?: number };

/** 開幾個：一個大約吃 1 GB 記憶體，也不要把電腦的核心用光 */
export function howMany(cores = navigator.hardwareConcurrency || 4, gb = (navigator as { deviceMemory?: number }).deviceMemory ?? 8): number {
  return Math.max(1, Math.min(gb >= 8 ? 3 : gb >= 4 ? 2 : 1, Math.floor(cores / 2)));
}

type Hand = { hear: (id: number, pcm: Float32Array, offset: number) => Promise<Cue[]>; close: (why?: Error) => void };
const stopped = () => new DOMException("停止", "AbortError");
/** 多久沒回來就當它死了：一段最長 15 秒，正常幾秒就聽完；開模型要解壓兩百多 MB */
const PATIENCE = { open: 300_000, hear: 180_000 };

async function hire(manifest: Manifest, signal?: AbortSignal): Promise<Hand> {
  const w = new Worker(new URL("../../workers/sense.worker.ts", import.meta.url), { type: "module" });
  let wait: { resolve: (c: Cue[]) => void; reject: (e: Error) => void } | null = null;
  const turn = (m: SenseIn, move: Transferable[] = []) => {
    let timer: ReturnType<typeof setTimeout>;
    return new Promise<Cue[]>((resolve, reject) => {
      wait = { resolve, reject };
      timer = setTimeout(() => reject(new Error("聽寫程式沒有回應，可能是記憶體不夠")), PATIENCE[m.type]);
      w.postMessage(m, move);
    }).finally(() => clearTimeout(timer));
  };
  w.onmessage = (e: MessageEvent<SenseOut>) => (e.data.type === "error" ? wait?.reject(new Error(e.data.message)) : wait?.resolve(e.data.type === "heard" ? e.data.cues : []));
  w.onerror = (e) => wait?.reject(new Error(e.message || "聽寫程式打不開"));
  // 關掉時要把還在等的也叫醒，不然會永遠等下去
  const close = (why: Error = stopped()) => {
    signal?.removeEventListener("abort", onStop);
    w.terminate();
    wait?.reject(why);
  };
  // 按停就馬上放掉記憶體，不等這一段聽完
  const onStop = () => close();
  signal?.addEventListener("abort", onStop);
  try {
    await turn({ type: "open", manifest });
  } catch (e) {
    close();
    throw e;
  }
  return { hear: (id, pcm, offset) => turn({ type: "hear", id, pcm, offset }, [pcm.buffer as ArrayBuffer]), close };
}

export async function listen(pcm: Float32Array, manifest: Manifest, { onProgress, signal, hands = howMany() }: { onProgress: (p: Progress) => void; signal?: AbortSignal; hands?: number }): Promise<Cue[]> {
  const stop = () => {
    if (signal?.aborted) throw stopped();
  };
  await fetchModel(manifest, (value) => onProgress({ step: "model", value }), signal);
  stop();
  onProgress({ step: "open", value: 0 });
  const todo = pieces(pcm);
  const total = todo.reduce((n, p) => n + p.to - p.from, 0);
  const done: Cue[][] = todo.map(() => []);
  // 一個一個開：記憶體不夠時開幾個算幾個，至少要有一個
  const team: Hand[] = [];
  let next = 0;
  let heard = 0;
  let t0 = 0;
  let trouble: unknown = null;
  const work = async (h: Hand) => {
    while (next < todo.length && !signal?.aborted) {
      const id = next++;
      const { from, to } = todo[id];
      try {
        done[id] = await h.hear(id, pcm.slice(from, to), from / 16000);
      } catch (e) {
        // 這一個掛了（多半是記憶體）：這段留給別人，全部都掛才算失敗
        trouble = e;
        again.push(id);
        h.close();
        return;
      }
      tick(id);
    }
  };
  const tick = (id: number) => {
    heard += todo[id].to - todo[id].from;
    const spent = (performance.now() - t0) / 1000;
    onProgress({ step: "listen", value: heard / total, left: (spent / heard) * (total - heard) });
  };
  const again: number[] = [];
  try {
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < hands && !signal?.aborted; i++) {
      try {
        const h = await hire(manifest, signal);
        team.push(h);
        t0 ||= performance.now();
        jobs.push(work(h));
      } catch (e) {
        trouble = e;
        break;
      }
      onProgress({ step: "listen", value: heard / total });
    }
    await Promise.all(jobs);
    stop();
    // 掛掉的那幾段，請新的一個補聽
    if (again.length || next < todo.length) {
      const h = await hire(manifest, signal).catch((e) => {
        stop();
        throw trouble ?? e;
      });
      team.push(h);
      t0 ||= performance.now();
      for (const id of [...again, ...[...todo.keys()].slice(next)]) {
        stop();
        done[id] = await h.hear(id, pcm.slice(todo[id].from, todo[id].to), todo[id].from / 16000);
        tick(id);
      }
    }
    return done.flat();
  } finally {
    // 停在一半時，還在等的那幾個會被叫醒，不用再處理
    team.forEach((h) => h.close());
  }
}
