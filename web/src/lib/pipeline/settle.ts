// 只知道「這十幾秒講了什麼」的聽寫（面板在 Mac 上跑的 Whisper）→ 每個字的時間。
// 平均分的話字會跑到隔壁句：同一個模型，平均分只少 8% 的錯，對齊了少 29%（sweetice-research 035 第二段、第九段）。
// 做法：和主稿同一段時間裡一樣的字對起來，跟著主稿的時間；中間不一樣的字夾在兩邊平均分。
import type { TimedWord } from "./types";
import { alignUnits } from "./textAlign";
import { normalizeTokens } from "./normalize";

export type HeardPart = { start: number; end: number; text: string };

/** 主稿往前後多看幾秒：兩個程式切段的地方不一樣 */
const EDGE = 1.5;

export function settle(parts: HeardPart[], main: TimedWord[], conv: (s: string) => string = (s) => s): TimedWord[] {
  const keyOf = (t: string) => normalizeTokens(conv(t), { dropFillers: false }).join("") || t;
  const units = [...main]
    .sort((x, y) => x.start - y.start)
    .flatMap((w) => {
      const chars = pieces(w.text);
      return chars.map((c, i) => ({ key: keyOf(c), mid: w.start + ((w.end - w.start) * (i + 0.5)) / chars.length }));
    });
  // 時間只往後走：段的頭尾、相鄰兩段常常伸進對方那邊，不擋的話照時間排起來字會倒過來
  let clock = 0;
  return parts.flatMap(({ start, end, text }) => {
    const said = pieces(text);
    if (!said.length) return [];
    const near = units.filter((u) => u.mid >= start - EDGE && u.mid <= end + EDGE);
    const guess = said.map((c, i) => ({ key: keyOf(c), mid: start + ((end - start) * (i + 0.5)) / said.length }));
    // 平均分的時間不準（一段四十秒，中間停一下就差十幾秒），對的時候幾乎只看順序。
    // 差幾秒照算的話，明明一樣的字會配不起來，後面整串往後推好幾行（2026-12-24 上線後在真資料抓到）
    const loose = (u: { key: string; mid: number }[]) => u.map((x) => ({ ...x, mid: x.mid * 0.1 }));
    const map = alignUnits(loose(near), loose(guess), end - start + 2 * EDGE);
    const same = map.map((k, i) => k >= 0 && near[k].key === guess[i].key);
    const at: (number | null)[] = map.map((k, i) => (same[i] && (same[i - 1] || same[i + 1] || said.length < 8) ? near[k].mid : null)); // 只有孤零零一個字一樣，多半是碰巧
    const fixed = at.flatMap((t, i) => (t === null ? [] : [{ i, t }]));
    const known = [{ i: -1, t: Math.min(start, fixed[0]?.t ?? start) }, ...fixed, { i: said.length, t: Math.max(end, fixed.at(-1)?.t ?? end) }];
    for (let k = 0; k + 1 < known.length; k++) {
      const [a, b] = [known[k], known[k + 1]];
      for (let i = a.i + 1; i < b.i; i++) at[i] = a.t + ((b.t - a.t) * (i - a.i)) / (b.i - a.i);
    }
    return said.map((c, i) => {
      clock = Math.max(clock, at[i]!);
      return { text: /^[A-Za-z0-9]/.test(c) ? ` ${c}` : c, start: clock, end: clock + 0.01 };
    });
  });
}

/** 一個中文字、一個英文詞、一個數字（1,000 不拆）；標點跟著前面的字 */
const pieces = (t: string): string[] => t.match(/(?:[A-Za-z0-9](?:[A-Za-z0-9'’.%-]|,(?=\d{3}(?!\d)))*|[\p{L}\p{N}])[^\p{L}\p{N}]*/gu)?.map((x) => x.trimEnd()) ?? [];
