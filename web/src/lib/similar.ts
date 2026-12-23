// 比較兩句字幕有多像：用在兩家轉錄的分歧，以及片頭預告和正片是不是同一句。

/** 比較前先拿掉空格、標點，英文一律小寫 */
export function normText(s: string): string {
  return s.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

/** 編輯距離（以字計） */
function editDistance(a: string[], b: string[]): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * 兩句差多少：0 是一模一樣，1 是完全不同。
 * 只看字，不管空格和標點；兩句都是空的算一樣。
 */
export function textDiff(a: string, b: string): number {
  const x = [...normText(a)];
  const y = [...normText(b)];
  const n = Math.max(x.length, y.length);
  return n ? editDistance(x, y) / n : 0;
}

/** 兩家轉錄的同一句差到這個程度，就請 Claude 特別看、而且一定要標出來給人確認 */
export const DIVERGE_AT = 0.5;

/** 兩家聽到的差很多：至少一邊有三個字以上，而且差一半以上 */
export function diverges(a: string, b: string): boolean {
  if (Math.max([...normText(a)].length, [...normText(b)].length) < 3) return false;
  return textDiff(a, b) >= DIVERGE_AT;
}

export type IntroPair = {
  /** 片頭預告那一句的編號（從 0 開始） */
  intro: number;
  /** 正片那一句的編號 */
  main: number;
  /** 0 是一模一樣 */
  diff: number;
};

/**
 * 片頭預告重播正片的句子：前 introSec 秒裡的句子，在後面（至少隔 20 秒）找最像的一句。
 * 只配夠長（五個字以上）而且差不到三成的句子，免得把「對 而且很熱」這種常見短句配錯；
 * 而且要連著好幾句都配得上才算（只重播一句的預告會漏掉，寧可漏掉也不要改錯）。
 */
export function introPairs(cues: { start: number; text: string }[], introSec = 90, maxDiff = 0.3): IntroPair[] {
  const out: IntroPair[] = [];
  // 每句只整理一次：以前每比一次就重新整理兩邊的字，一集一千多句要一百多毫秒，清單裡每打一個字都會算一次
  const norm = cues.map((c) => [...normText(c.text)]);
  for (let i = 0; i < cues.length && cues[i].start < introSec; i++) {
    const a = norm[i];
    if (a.length < 5) continue;
    const count = new Map<string, number>();
    for (const ch of a) count.set(ch, (count.get(ch) ?? 0) + 1);
    let best: IntroPair | null = null;
    for (let j = i + 1; j < cues.length; j++) {
      if (cues[j].start < Math.max(introSec, cues[i].start + 20)) continue;
      const b = norm[j];
      if (Math.abs(a.length - b.length) > a.length * maxDiff + 1) continue;
      // 相同的字不夠多就不可能夠像，不用算編輯距離
      const n = Math.max(a.length, b.length);
      const left = new Map(count);
      let same = 0;
      for (const ch of b) {
        const k = left.get(ch);
        if (!k) continue;
        same++;
        left.set(ch, k - 1);
      }
      if ((n - same) / n > maxDiff) continue;
      const diff = editDistance(a, b) / n;
      if (diff <= maxDiff && (!best || diff < best.diff)) best = { intro: i, main: j, diff };
    }
    if (best) out.push(best);
  }
  // 片頭預告是連著好幾句重播：只留旁邊也配得上（前後兩句內、正片那邊也在前後三句內、方向一樣）的，
  // 免得把「然後會有什麼活動」和後面另一句「然後通常會有什麼活動」配在一起
  return out.filter((p) =>
    out.some((q) => q !== p && Math.abs(q.intro - p.intro) <= 2 && Math.abs(q.main - p.main) <= 3 && Math.sign(q.intro - p.intro) === Math.sign(q.main - p.main)),
  );
}
