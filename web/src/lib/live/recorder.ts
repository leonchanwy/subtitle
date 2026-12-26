// 現場錄音機：放在元件外面，錄到一半切到別頁也不會停。
// 每 5 秒存一小塊；麥克風掉了、電腦快睡著、聽不到聲音都要馬上說，因為拍攝不能重來。
import { useSyncExternalStore } from "react";
import type { Mark, MarkKind, Take } from "./notes";
import { uid } from "./notes";
import { setRecording } from "../busy";
import { getSession, patchSession } from "./sessions";
import { addChunk, dropTape, saveRest } from "./tape";

export type RecState = {
  /** off 沒在錄；starting 等麥克風；on 錄音中；lost 錄到一半斷了，還沒重接 */
  phase: "off" | "starting" | "on" | "lost";
  session: string | null;
  take: number;
  /** 這一段錄了幾秒 */
  sec: number;
  /** 音量 0–1 */
  level: number;
  /** 好一陣子聽不到聲音 */
  quiet: boolean;
  /** 錄到一半斷過，正在重接或沒接好：星星照樣可以按 */
  resuming: boolean;
  /** 中間有幾秒沒錄到（電腦睡著、麥克風停住） */
  hole: number;
  mic: string;
  error: string | null;
};
const IDLE: RecState = { phase: "off", session: null, take: 0, sec: 0, level: 0, quiet: false, resuming: false, hole: 0, mic: "", error: null };

let state = IDLE;
const listeners = new Set<() => void>();
function set(p: Partial<RecState>) {
  state = { ...state, ...p };
  setRecording(state.phase !== "off");
  listeners.forEach((f) => f());
}
const watch = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
export const useRecorder = () => useSyncExternalStore(watch, () => state);
/** 只看有沒有在錄：選單用，不用每秒重畫 */
export const useRecording = () => useSyncExternalStore(watch, () => (state.phase === "off" ? null : state.phase === "lost" || state.resuming ? "lost" : "on"));
export const recorderState = () => state;

/** 每幾毫秒存一塊 */
const SLICE = 5000;
/** 幾秒沒聲音就提醒 */
const QUIET_SEC = 20;
const QUIET_LEVEL = 0.004;

type Live = { rec: MediaRecorder; stream: MediaStream; t0: number; startedAt: number; chunks: Promise<unknown>; stop: () => Promise<void> };
let live: Live | null = null;

function pickMime(): string {
  const can = (m: string) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(m);
  return ["audio/webm;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm"].find(can) ?? "";
}

export function micError(e: unknown): string {
  const name = (e as DOMException)?.name ?? "";
  if (name === "NotAllowedError") return "瀏覽器沒有開放麥克風。請按網址列左邊的圖示，把麥克風改成「允許」，再按一次開始。Mac 還要在「系統設定 → 隱私權與安全性 → 麥克風」勾選瀏覽器。";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "找不到麥克風。請接上麥克風，或換一台有內建麥克風的電腦。";
  if (name === "NotReadableError") return "麥克風被別的程式佔住了。請先關掉其他正在錄音或開會的程式，再按一次開始。";
  return `錄音打不開：${(e as Error)?.message ?? e}`;
}

/** 開始錄新的一段 */
export async function startRecording(session: string): Promise<void> {
  if (state.phase === "on" || state.phase === "starting") return;
  // 斷過再接：接不起來也要回到「斷了」，不能連星星都按不了
  const resuming = state.phase === "lost" && state.session === session;
  const take = state.take;
  const fail = (error: string) => set(resuming ? { ...IDLE, phase: "lost", session, take, error: `${error}星星照樣可以按。` } : { ...IDLE, session, error });
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return fail("這個瀏覽器不能錄音，請用最新版的 Chrome、Edge 或 Safari。");
  set({ ...IDLE, phase: "starting", session, take, resuming });
  // 兩個分頁同時錄會互相蓋掉
  const release = await lock();
  if (!release) return fail("另一個分頁正在錄音。請回到那個分頁，或先把它停下來。");
  let stream: MediaStream;
  try {
    // 不要消回音、不要降噪：那是給開會用的，會把遠一點的來賓當成雜音拿掉
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
  } catch (e) {
    release();
    return fail(micError(e));
  }
  void navigator.storage?.persist?.().catch(() => false);
  const mime = pickMime();
  const s = getSession(session);
  const n = Math.max(0, ...(s?.takes.map((t) => t.n) ?? [])) + 1;
  let awake: (() => void) | null = null;
  let meter: { read: () => number; close: () => void } | null = null;
  let tick: ReturnType<typeof setInterval> | null = null;
  try {
    const rec = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 32_000 });
    awake = keepAwake();
    meter = listen(stream);
    let i = 0;
    let bytes = 0;
    let ending: Promise<void> | null = null;
    const self: Live = {
      rec,
      stream,
      t0: performance.now(),
      startedAt: Date.now(),
      chunks: Promise.resolve(),
      stop: () =>
        (ending ??= (async () => {
          if (tick !== null) clearInterval(tick);
          try {
            if (rec.state !== "inactive") {
              // 等最後一小塊；瀏覽器不回應也不要一直卡著
              const ended = new Promise((r) => (rec.addEventListener("stop", r, { once: true }), setTimeout(r, 5000)));
              rec.stop();
              await ended;
            }
            await self.chunks;
            await saveRest(session);
          } catch {
            // 收尾照做，沒存進去的 tape.ts 會留在記憶體並提醒
          }
          stream.getTracks().forEach((t) => t.stop());
          meter?.close();
          awake?.();
          release();
          if (live === self) live = null;
        })()),
    };
    const elapsed = () => (performance.now() - self.t0) / 1000;
    const saveTake = (sec: number) => {
      const take: Take = { n, startedAt: self.startedAt, sec, mime: rec.mimeType || mime, bytes };
      return patchSession(session, (x) => ({ ...x, takes: [...x.takes.filter((t) => t.n !== n), take].sort((a, b) => a.n - b.n) }));
    };
    rec.addEventListener("start", () => {
      self.t0 = performance.now();
      self.startedAt = Date.now();
    });
    let lastChunk = 0;
    rec.addEventListener("dataavailable", (e) => {
      const sec = elapsed();
      // 每 5 秒該來一塊，隔很久才來：電腦睡著或卡住過。時間不會錯（對 1A 時會補空白），但要讓人知道
      if (sec - lastChunk > SLICE / 1000 + 5 && live === self) set({ hole: state.hole + Math.round(sec - lastChunk - SLICE / 1000) });
      lastChunk = sec;
      if (!e.data.size) return;
      const at = i++;
      bytes += e.data.size;
      self.chunks = self.chunks.then(async () => {
        // 這一場被刪掉了：不要再存沒有主人的錄音
        if (!getSession(session)) {
          if (live === self && !ending) void stopRecording();
          return dropTape(session);
        }
        await addChunk(session, n, at, e.data);
        // 不等筆記存好：存不進去時它自己會再試，錄音不能跟著卡住
        void saveTake(sec);
      });
    });
    const lost = (why: string) => {
      if (live !== self || ending) return;
      set({ phase: "lost", level: 0, quiet: false, error: why });
      void self.stop();
    };
    rec.addEventListener("error", () => lost("錄音斷了。星星照樣可以按，請按「接著錄」。"));
    stream.getAudioTracks().forEach((t) => t.addEventListener("ended", () => lost("麥克風斷了。星星照樣可以按，接好之後按「接著錄」。")));
    let hush = 0;
    let shown = 0;
    tick = setInterval(() => {
      const level = meter!.read();
      const sec = elapsed();
      hush = level < QUIET_LEVEL ? hush || sec || 0.001 : 0;
      const quiet = !!hush && sec - hush > QUIET_SEC;
      // 分頁在背景時瀏覽器會把這裡放慢，時間一律用時鐘算
      if (Math.abs(level - state.level) > 0.01 || Math.floor(sec) !== shown || quiet !== state.quiet) {
        shown = Math.floor(sec);
        set({ level, sec, quiet });
      }
    }, 120);
    void saveTake(0);
    live = self;
    rec.start(SLICE);
    set({ phase: "on", resuming: false, take: n, sec: 0, mic: stream.getAudioTracks()[0]?.label ?? "", error: null });
  } catch (e) {
    if (tick !== null) clearInterval(tick);
    meter?.close();
    awake?.();
    stream.getTracks().forEach((t) => t.stop());
    release();
    live = null;
    fail(micError(e));
  }
}

export async function stopRecording(): Promise<void> {
  try {
    await live?.stop();
  } finally {
    set({ ...IDLE });
  }
}

/** 記一筆：at 不填就是現在。評論用「開始打字」的時間，不是打完的時間 */
export function stamp(): Pick<Mark, "at" | "take" | "t"> {
  const on = state.phase === "on" && live;
  return { at: Date.now(), take: on ? state.take : null, t: on ? Math.max(0, (performance.now() - live!.t0) / 1000) : null };
}
export function addMark(session: string, kind: MarkKind, text = "", when = stamp()): Mark {
  const mark: Mark = { id: uid(), kind, text, ...when };
  void patchSession(session, (s) => ({ ...s, marks: [...s.marks, mark] }));
  return mark;
}

/** 拿到就回傳放開的方法；別的分頁拿著就是 null */
async function lock(): Promise<(() => void) | null> {
  if (!navigator.locks) return () => {};
  return new Promise((resolve) => {
    void navigator.locks
      .request("atsub.live.rec", { ifAvailable: true }, (l) => {
        if (!l) return resolve(null);
        return new Promise<void>((free) => resolve(() => free()));
      })
      .catch(() => resolve(() => {}));
  });
}

/** 錄音時不要讓螢幕睡著；切走再回來要重新要一次 */
function keepAwake(): () => void {
  let held: WakeLockSentinel | null = null;
  let over = false;
  const ask = () => {
    if (document.hidden || over) return;
    void navigator.wakeLock?.request("screen").then((w) => (over ? void w.release() : (held = w)), () => {});
  };
  ask();
  document.addEventListener("visibilitychange", ask);
  return () => {
    over = true;
    document.removeEventListener("visibilitychange", ask);
    void held?.release().catch(() => {});
  };
}

function listen(stream: MediaStream): { read: () => number; close: () => void } {
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      read: () => {
        an.getFloatTimeDomainData(buf);
        let e = 0;
        for (const v of buf) e += v * v;
        return Math.sqrt(e / buf.length);
      },
      close: () => void ctx.close().catch(() => {}),
    };
  } catch {
    // 沒有音量表也照錄；當作有聲音，不要一直跳提醒
    return { read: () => 0.05, close: () => {} };
  }
}
