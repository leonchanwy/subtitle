// 每半秒一個「多像在笑」的分數 → 一次一次的笑。純函式。
/** at 從第幾秒開始、sec 笑多久、power 笑得多大（分數加總，只拿來互相比） */
export type Laugh = { at: number; sec: number; power: number };

/** 模型一次聽多久 */
const HEAR = 0.975;
const HALF = 0.5;
/** 考過的門檻（研究 013）：兩集付費轉錄標的笑聲，抓到 71% 和 96% */
const FLOOR = 0.03;

export function findLaughs(scores: ArrayLike<number>): Laugh[] {
  const out: Laugh[] = [];
  for (let i = 0; i < scores.length; i++) {
    if (!(scores[i] >= FLOOR)) continue;
    const t = i * HALF;
    const last = out[out.length - 1];
    if (last && t - (last.at + last.sec) < 0.1) {
      last.sec = t + HEAR - last.at;
      last.power += scores[i];
    } else out.push({ at: t, sec: HEAR, power: scores[i] });
  }
  return out.map((l) => ({ at: l.at, sec: Math.round(l.sec * 10) / 10, power: Math.round(l.power * 100) / 100 }));
}

/** 笑得最大的幾次，照時間排 */
export const biggest = (list: Laugh[], n: number) => [...list].sort((a, b) => b.power - a.power).slice(0, n).sort((a, b) => a.at - b.at);
