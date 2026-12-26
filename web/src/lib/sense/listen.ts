// 讓瀏覽器自己把整場聽一遍：切段 → 幾個背景程式各拿一份模型一起聽 → 照時間接起來。不用 key、不花錢、聲音不離開這台電腦。
import type { SenseIn, SenseOut } from "../../workers/sense.worker";
import { type Cue, oddPieces, pieces } from "./cut";
import { type Manifest, fetchModel } from "./store";

export type Progress = { step: "model" | "open" | "listen"; value: number; /** 大約還要幾秒 */ left?: number };

/** 開幾個：一個大約吃 0.8 GB 記憶體，8 GB 的電腦開兩個就好；也不要把核心用光 */
export function howMany(cores = navigator.hardwareConcurrency || 4, gb = (navigator as { deviceMemory?: number }).deviceMemory ?? 8): number {
  return Math.max(1, Math.min(gb > 8 ? 3 : gb >= 4 ? 2 : 1, Math.floor(cores / 2)));
}

const RATE = 16000;

type Said = { cues: Cue[]; words: Cue[]; lang?: string };
type Hand = { hear: (id: number, pcm: Float32Array, offset: number) => Promise<Said>; close: (why?: Error) => void };
const stopped = () => new DOMException("停止", "AbortError");
/** 多久沒回來就當它死了：一段最長 15 秒，正常幾秒就聽完；開模型要解壓兩百多 MB */
const PATIENCE = { open: 300_000, hear: 180_000 };

async function hire(manifest: Manifest, signal?: AbortSignal): Promise<Hand> {
  const w = new Worker(new URL("../../workers/sense.worker.ts", import.meta.url), { type: "module" });
  let wait: { resolve: (c: Said) => void; reject: (e: Error) => void } | null = null;
  const turn = (m: SenseIn, move: Transferable[] = []) => {
    let timer: ReturnType<typeof setTimeout>;
    return new Promise<Said>((resolve, reject) => {
      wait = { resolve, reject };
      timer = setTimeout(() => reject(new Error("聽寫程式沒有回應，可能是記憶體不夠")), PATIENCE[m.type]);
      w.postMessage(m, move);
    }).finally(() => clearTimeout(timer));
  };
  w.onmessage = (e: MessageEvent<SenseOut>) => (e.data.type === "error" ? wait?.reject(new Error(e.data.message)) : wait?.resolve(e.data.type === "heard" ? { cues: e.data.cues, words: e.data.words ?? [], lang: e.data.lang } : { cues: [], words: [] }));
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

/** 程式的英文錯誤換成看得懂、知道要做什麼的話 */
function plain(e: unknown): Error {
  const m = String((e as Error)?.message ?? e ?? "");
  if (/bad_alloc|out of memory|allocation failed|ERROR_CODE|create a session|沒有回應/i.test(m)) return new Error("這台電腦的記憶體不夠。請關掉其他分頁和程式，再按一次。");
  return e instanceof Error ? e : new Error(m || "聽寫程式打不開");
}

/** missed 是怎麼都沒聽成的幾段（秒）：聽好的照樣給，不要整場白等 */
export type Heard = { cues: Cue[]; /** 每個字的時間 */ words: Cue[]; missed: { from: number; to: number }[]; /** 聽了但聽不懂的幾段（秒），見 oddPieces；most 是大半支都這樣 */ odd: { from: number; to: number }[]; most: boolean; /** 這一段是哪種語言，照時間排 */ langs: { from: number; to: number; lang: string }[] };

export async function listen(pcm: Float32Array, manifest: Manifest, { onProgress, signal, hands = howMany() }: { onProgress: (p: Progress) => void; signal?: AbortSignal; hands?: number }): Promise<Heard> {
  const stop = () => {
    if (signal?.aborted) throw stopped();
  };
  await fetchModel(manifest, (value) => onProgress({ step: "model", value }), signal);
  stop();
  onProgress({ step: "open", value: 0 });
  const todo = pieces(pcm);
  const total = todo.reduce((n, p) => n + p.to - p.from, 0);
  const done: (Said | null)[] = todo.map(() => null);
  const tries = todo.map(() => 0);
  const team: Hand[] = [];
  /** 別人掛掉時沒聽完的，先補這些 */
  const again: number[] = [];
  let next = 0;
  let heard = 0;
  let t0 = 0;
  let trouble: unknown = null;
  const take = () => again.shift() ?? (next < todo.length ? next++ : -1);
  const work = async (h: Hand) => {
    for (let id = take(); id >= 0; id = take()) {
      const { from, to } = todo[id];
      try {
        done[id] = await h.hear(id, pcm.slice(from, to), from / RATE);
      } catch (e) {
        // 掛了（多半是記憶體）：先關掉讓出空間，這段給別人。兩次都不行就跳過，可能是那一段的問題
        trouble = e;
        if (++tries[id] < 2) again.push(id);
        break;
      }
      heard += to - from;
      const spent = (performance.now() - t0) / 1000;
      // 剛開始還在開第二個、第三個，估出來會太久，先不說
      onProgress({ step: "listen", value: heard / total, ...(heard > total * 0.05 && { left: (spent / heard) * (total - heard) }) });
    }
    h.close();
  };
  try {
    const jobs: Promise<void>[] = [];
    const start = async () => {
      const h = await hire(manifest, signal);
      team.push(h);
      t0 ||= performance.now();
      jobs.push(work(h));
    };
    // 一個一個開：記憶體不夠時，開得起幾個算幾個
    for (let i = 0; i < hands && !signal?.aborted; i++) {
      try {
        await start();
      } catch (e) {
        trouble = e;
        break;
      }
      onProgress({ step: "listen", value: heard / total });
    }
    await Promise.all(jobs);
    stop();
    // 還有沒聽的（掛太多個）：一次開一個補，補幾次都不行就算了
    for (let i = 0; i < 4 && (again.length || next < todo.length); i++) {
      await start().catch((e) => void (trouble = e));
      await Promise.all(jobs);
      stop();
    }
    if (total && heard < total / 2) throw plain(trouble);
    const sec = (p: { from: number; to: number }) => ({ from: p.from / RATE, to: p.to / RATE });
    const { odd, most } = oddPieces(pcm, todo.flatMap((p, i) => (done[i] ? [{ ...p, text: done[i].cues.map((c) => c.text).join(" "), lang: done[i].lang }] : [])));
    return { odd: odd.map(sec), most, langs: todo.flatMap((p, i) => (done[i]?.lang ? [{ ...sec(p), lang: done[i].lang }] : [])), cues: done.flatMap((c) => c?.cues ?? []), words: done.flatMap((c) => c?.words ?? []), missed: todo.filter((_, i) => !done[i]).map(sec) };
  } finally {
    team.forEach((h) => h.close());
  }
}
