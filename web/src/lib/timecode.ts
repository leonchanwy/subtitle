// 影格率與時間碼換算：23.976、24、25、29.97（可選 drop frame）、30、50、59.94（可選 drop frame）、60

export const FPS_LIST = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
export type Fps = (typeof FPS_LIST)[number];

export type FrameRate = { fps: Fps; dropFrame?: boolean };

export type RateInfo = {
  fps: Fps;
  /** 時間碼一秒數幾格（23.976 數 24 格、29.97 數 30 格） */
  timebase: number;
  /** NTSC 速率（實際速度是 timebase × 1000/1001） */
  ntsc: boolean;
  dropFrame: boolean;
  /** 實際影格率 = num / den */
  num: number;
  den: number;
};

export function rateInfo(rate: FrameRate): RateInfo {
  const { fps } = rate;
  if (!FPS_LIST.includes(fps)) throw new Error(`不支援的影格率：${fps}`);
  const timebase = Math.round(fps);
  const ntsc = timebase !== fps;
  const dropFrame = !!rate.dropFrame;
  if (dropFrame && fps !== 29.97 && fps !== 59.94) throw new Error(`只有 29.97 和 59.94 有 drop frame，${fps} 沒有。`);
  return { fps, timebase, ntsc, dropFrame, num: ntsc ? timebase * 1000 : timebase, den: ntsc ? 1001 : 1 };
}

/** 秒數換成第幾格（四捨五入到最近的一格） */
export function secondsToFrames(seconds: number, rate: FrameRate): number {
  const r = rateInfo(rate);
  return Math.round((seconds * r.num) / r.den + 1e-9);
}

export function framesToSeconds(frames: number, rate: FrameRate): number {
  const r = rateInfo(rate);
  return (frames * r.den) / r.num;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 第幾格換成時間碼；drop frame 用分號分隔影格（HH:MM:SS;FF） */
export function framesToTimecode(frames: number, rate: FrameRate): string {
  const r = rateInfo(rate);
  let f = Math.max(0, Math.round(frames));
  if (r.dropFrame) {
    // 每分鐘開頭跳過 2 格（59.94 跳 4 格），每 10 分鐘的那一分鐘不跳
    const drop = r.timebase / 15;
    const per10Min = r.timebase * 600 - drop * 9;
    const perMin = r.timebase * 60 - drop;
    const tens = Math.floor(f / per10Min);
    const rem = f % per10Min;
    f += drop * 9 * tens + (rem > drop ? drop * Math.floor((rem - drop) / perMin) : 0);
  }
  const ff = f % r.timebase;
  const totalSec = Math.floor(f / r.timebase);
  const sep = r.dropFrame ? ";" : ":";
  return `${pad(Math.floor(totalSec / 3600))}:${pad(Math.floor(totalSec / 60) % 60)}:${pad(totalSec % 60)}${sep}${pad(ff)}`;
}

/** 時間碼換成第幾格；接受 : 或 ; 分隔 */
export function timecodeToFrames(tc: string, rate: FrameRate): number {
  const r = rateInfo(rate);
  const m = tc.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[:;.](\d{2})$/);
  if (!m) throw new Error(`看不懂的時間碼：${tc}`);
  const [h, mi, s, f] = m.slice(1).map(Number);
  if (f >= r.timebase) throw new Error(`影格數超過 ${r.timebase - 1}：${tc}`);
  let frames = (h * 3600 + mi * 60 + s) * r.timebase + f;
  if (r.dropFrame) {
    const drop = r.timebase / 15;
    const totalMin = h * 60 + mi;
    frames -= drop * (totalMin - Math.floor(totalMin / 10));
  }
  return frames;
}

export function secondsToTimecode(seconds: number, rate: FrameRate): string {
  return framesToTimecode(secondsToFrames(seconds, rate), rate);
}
