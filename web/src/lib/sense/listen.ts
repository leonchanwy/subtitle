// 讓瀏覽器自己把整場聽一遍：切段 → 幾個背景程式各拿一份模型一起聽 → 照時間接起來。不用 key、不花錢、聲音不離開這台電腦。
import type { SenseIn, SenseOut } from "../../workers/sense.worker";
import { type Cue, pieces } from "./cut";
import { type Manifest, fetchModel } from "./store";

export type Progress = { step: "model" | "open" | "listen"; value: number; /** 大約還要幾秒 */ left?: number };

/** 開幾個：一個大約吃 1 GB 記憶體，也不要把電腦的核心用光 */
export function howMany(cores = navigator.hardwareConcurrency || 4, gb = (navigator as { deviceMemory?: number }).deviceMemory ?? 8): number {
  return Math.max(1, Math.min(gb >= 8 ? 3 : gb >= 4 ? 2 : 1, Math.floor(cores / 2)));
}

type Hand = { hear: (id: number, pcm: Float32Array, offset: number) => Promise<Cue[]>; close: () => void };
async function hire(manifest: Manifest): Promise<Hand> {
  const w = new Worker(new URL("../../workers/sense.worker.ts", import.meta.url), { type: "module" });
  let wait: { resolve: (c: Cue[]) => void; reject: (e: Error) => void } | null = null;
  const turn = (m: SenseIn, move: Transferable[] = []) =>
    new Promise<Cue[]>((resolve, reject) => {
      wait = { resolve, reject };
      w.postMessage(m, move);
    });
  w.onmessage = (e: MessageEvent<SenseOut>) => (e.data.type === "error" ? wait?.reject(new Error(e.data.message)) : wait?.resolve(e.data.type === "heard" ? e.data.cues : []));
  w.onerror = (e) => wait?.reject(new Error(e.message || "聽寫程式打不開"));
  try {
    await turn({ type: "open", manifest });
  } catch (e) {
    w.terminate();
    throw e;
  }
  return { hear: (id, pcm, offset) => turn({ type: "hear", id, pcm, offset }, [pcm.buffer as ArrayBuffer]), close: () => w.terminate() };
}

export async function listen(pcm: Float32Array, manifest: Manifest, { onProgress, onCues, signal, hands = howMany() }: { onProgress: (p: Progress) => void; onCues?: (c: Cue[]) => void; signal?: AbortSignal; hands?: number }): Promise<Cue[]> {
  const stop = () => {
    if (signal?.aborted) throw new DOMException("停止", "AbortError");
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
        return;
      }
      heard += to - from;
      const spent = (performance.now() - t0) / 1000;
      onProgress({ step: "listen", value: heard / total, left: (spent / heard) * (total - heard) });
      onCues?.(done.flat());
    }
  };
  const again: number[] = [];
  try {
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < hands && !signal?.aborted; i++) {
      try {
        const h = await hire(manifest);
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
      const h = await hire(manifest).catch((e) => {
        throw trouble ?? e;
      });
      team.push(h);
      for (const id of [...again, ...todo.keys()].filter((k, i, a) => a.indexOf(k) === i && (again.includes(k) || k >= next))) {
        stop();
        done[id] = await h.hear(id, pcm.slice(todo[id].from, todo[id].to), todo[id].from / 16000);
      }
    }
    if (!team.length) throw trouble ?? new Error("聽寫程式打不開");
    return done.flat();
  } finally {
    team.forEach((h) => h.close());
  }
}
