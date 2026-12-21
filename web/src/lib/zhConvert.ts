// 轉錄結果用的簡轉繁：看整句上下文轉，不是一個字一個字轉。
// 轉錄服務給的是逐字結果，而且常常繁體裡夾幾個簡體（「准時」「然后」「你們几點」「借口」）。
// 「准、后、几、借、里、干、只」這些字繁體也有，單獨一個字看不出要不要轉，要看前後的字才知道。
// 做法：整句先還原成簡體，再用 OpenCC 的詞組轉一次；原本就是繁體專用的字一律不動，
// 只有「簡體也這樣寫」的字才採用轉換結果。字數不變，所以可以放回每個字的時間上。只轉字形，不換用詞。

/** 繁體常見、CCY 定稿也這樣寫的字：OpenCC 會改成比較少用的寫法（台→臺、了解→瞭解），維持原樣 */
const KEEP = new Set([..."台了"]);

/** conv 是 OpenCC 的 cn→tw（只轉字形的那種）；回傳看上下文的轉換函式，輸出和輸入的字數一定一樣 */
export function contextTraditional(conv: (s: string) => string): (s: string) => string {
  // 繁體→簡體的字表：把每個常用漢字轉一次，反過來記
  const toSimp = new Map<string, string>();
  const self = new Set<string>();
  for (let c = 0x4e00; c <= 0x9fff; c++) {
    const s = String.fromCharCode(c);
    const t = conv(s);
    if (t === s) self.add(s);
    else if (t.length === 1 && !toSimp.has(t)) toSimp.set(t, s);
  }
  /** 繁體專用的字：有對應的簡體，而且自己轉換後不變 */
  const tradOnly = (ch: string) => toSimp.has(ch) && self.has(ch);
  return (s: string) => {
    if (!/[\u4e00-\u9fff]/.test(s)) return s;
    const a = [...s];
    const b = [...conv(a.map((ch) => (tradOnly(ch) ? toSimp.get(ch)! : ch)).join(""))];
    if (a.length !== b.length) return conv(s).length === s.length ? conv(s) : s;
    return a.map((ch, i) => (tradOnly(ch) || KEEP.has(ch) ? ch : b[i])).join("");
  };
}

let loaded: ((s: string) => string) | null = null;
/** 載入轉錄用的簡轉繁（第一次呼叫時載入 OpenCC） */
export async function loadTranscriptTraditional(): Promise<(s: string) => string> {
  if (!loaded) {
    const OpenCC = await import("opencc-js/cn2t");
    loaded = contextTraditional(OpenCC.Converter({ from: "cn", to: "tw" }));
  }
  return loaded;
}
