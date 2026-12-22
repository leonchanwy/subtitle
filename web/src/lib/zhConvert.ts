// 轉錄結果用的簡轉繁：看整句上下文轉，不是一個字一個字轉。
// 轉錄服務給的是逐字結果，而且常常繁體裡夾幾個簡體（「准時」「然后」「你們几點」「借口」）。
// 「准、后、几、借、里、干、只」這些字繁體也有，單獨一個字看不出要不要轉，要看前後的字才知道。
// 做法：整句先還原成簡體，再用 OpenCC 的詞組轉一次；原本就是繁體專用的字一律不動，
// 只有「簡體也這樣寫」的字才採用轉換結果。字數不變，所以可以放回每個字的時間上。只轉字形，不換用詞。

/** 繁體常見、CCY 定稿也這樣寫的字：OpenCC 會改成比較少用的寫法（台→臺、了解→瞭解），維持原樣 */
const KEEP = new Set([..."台了"]);

/** OpenCC 會改成比較少用、或和公司定稿不一樣的字（用 99 份定稿數過）：嘗試不是嚐試、發布不是發佈、念書不是唸書 */
const PLAIN: Record<string, string> = { 嚐: "嘗", 佈: "布", 豔: "艷", 唸: "念", 剋: "克", 揹: "背", 汙: "污", 叄: "叁" };
/** 簡體繁體都這樣寫、常常轉錯的字：沒有變也要看一次前後文 */
const SHARED = new Set([..."里面"]);
const near = (list: string) => {
  const set = new Set([...list]);
  return (ch: string) => ch !== "" && set.has(ch);
};
const counted = near("一二兩三四五六七八九十百千萬億幾半0123456789");
const afterOnly = near("有要是能會記可想好不剩知需差為得看聽講說做");
const aid = near("助成同許");
const hairBefore = near("頭理剪染燙洗短長白黑金假秀毛散束護吹脫掉落捲削");
const hairAfter = near("型夾廊蠟膠根際色尾絲圈箍膜量質");
const inside = near("面頭邊");
const rinse = near("涼泡洗水茶澡淡法");
const dry = near("杯辣淨燥脆醃貨糧洗枯爽眼旱冰煎撈拌炒貝");
const cook = near("吃煮炒撈拌泡");
const notNoodle = near("子前對試膜具談");
/** 轉錯的字照前後一個字修；不用修回 null */
function tidy(ch: string, before: string, after: string): string | null {
  if (PLAIN[ch]) return PLAIN[ch];
  // 「就是只有」會被當成「是隻」；「一隻有病的狗」是對的
  if (ch === "隻") return afterOnly(after) && !counted(before) ? "只" : null;
  if (ch === "贊") return aid(after) ? null : "讚";
  if (ch === "髮") return hairBefore(before) || hairAfter(after) ? null : "發";
  if (ch === "夥") return before === "小" || before === "傢" ? "伙" : null;
  if (ch === "衝") return rinse(after) ? "沖" : null;
  if (ch === "幹") return dry(after) ? "乾" : null;
  if (ch === "里") return (inside(after) && before !== "公") || (before === "巴" && after !== "島") ? "裡" : null;
  if (ch === "面") return cook(before) && !notNoodle(after) ? "麵" : null;
  return null;
}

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
    const out = a.map((ch, i) => (tradOnly(ch) || KEEP.has(ch) ? ch : b[i]));
    // 只修轉換出來的字：原本就寫成那樣的，是人寫的，不動
    return out.map((ch, i) => (ch === a[i] && !SHARED.has(ch) ? ch : (tidy(ch, out[i - 1] ?? "", out[i + 1] ?? "") ?? ch))).join("");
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
