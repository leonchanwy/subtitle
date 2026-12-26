// CCY 長影片的中文 → 馬來文翻譯（套用長影片字幕標準時用）：
// - 已經校對好的中文行由程式原樣保留，模型只回傳馬來文；講馬來文或英文的句子才回傳中文意思。
// - 每句帶停留秒數和字元上限；太長、沒照對照表寫的句子再送一次修正，還是不行就標成要確認。
// - 一句話被切成好幾句字幕時，標成同一組，讓模型整組理解再分回各行；程式再整理大小寫和標點。
// - 模型覺得語意不通（可能是轉錄錯）的句子標成要確認，不硬翻。
import { type MalayRegister, MALAY_REGISTERS, applyVariants, cleanText } from "./presets";
import { type SpokenLang, detectLang } from "./lang";
import type { Subtitle } from "./srt";

export const UNCLEAR_MARKER = "[要確認]";

export type ZhMsSetup = {
  /** 馬來文規則（preset 的 malay.rules） */
  rules: string[];
  register: MalayRegister;
  /** 被切開的句子，後半句開頭用小寫 */
  contLower: boolean;
  /** 中文 → 馬來文對照表 */
  pairs: [string, string][];
  /** 聽錯 → 正確（中文行出現聽錯的寫法時標出來，不改中文行） */
  misheard?: [string, string][];
  /** 每句馬來文最多幾個字元，id → 字元數 */
  budgets: Record<string, number>;
  /** 每句實際講的語言（從影音轉字幕接過來的）；沒給就從字面判斷 */
  langs?: (SpokenLang | undefined)[];
  /** 中文用字表（寫外語句的中文意思時套用） */
  variants?: [string, string][];
  /** 馬來文的風格說明（翻譯風格欄位） */
  style?: string;
  /** 這集出現的人，例如「小胖 → Lim Li」，每批都送 */
  people?: string[];
};

/** 送給模型的一句 */
export type ZhMsCue = {
  id: string;
  /** 字幕原文（講華文的句子就是中文行） */
  text: string;
  sec: number;
  max: number;
  lang: SpokenLang;
  /** 同一組（一句話被切開）的編號；自己一組時是 undefined */
  group?: number;
  /** 新框架：這句要模型寫哪幾行（沒給時照 lang 決定，舊的 SRT 流程） */
  need?: ("zh" | "ms")[];
  /** 從中文行翻的時候：這句實際講的話（夾了馬來文或英文才給） */
  heard?: string;
  /** 這句本來就整句講馬來文（heard 是原話）：馬來文行忠實照寫，不換說法、不為了長度縮短 */
  verbatim?: boolean;
  /** 人改過這句的中文：還是請模型照原話寫，但程式不硬換回原話（可能就是原話聽錯了才改） */
  edited?: boolean;
};

/** 模型回傳的一句；cont 是 null 時用程式的分組 */
export type ZhMsRaw = { ms: string; zh: string; cont: boolean | null; unclear: string };

export type TranslateFlagKind = "long" | "unclear" | "glossary" | "name" | "zhMissing";
export type TranslateFlag = { i: number; kind: TranslateFlagKind; msg: string };

// ---------------- 分組：一句話被切成好幾句字幕 ----------------

/** 前一句結尾是這些詞，通常話還沒講完（只放很少單獨結尾的詞，避免把兩句話接在一起） */
const DANGLING_END = /(跟|和|把|被|從|讓|因為|然後|所以|但是|可是|如果|還有|就是|都是|其實|一個|這個|那個|還是|或者|比較|最|很|那種|這種|一些|的那個|在那邊|去到|\b(?:for|and|or|to|the|a|an|with|of|but|because|like|so|if))$/i;
/** 下一句開頭是這些詞，通常是接著上一句 */
const CONT_START = /^(的|跟|和|或者|而已|一下|的時候|以後|之後|之前|那邊|這邊)/;
const SENTENCE_END = /[？?！!。]\s*$/;

export function continuesSentence(prev: { text: string; end: number; lang: SpokenLang }, next: { text: string; start: number; lang: SpokenLang }): boolean {
  if (prev.lang !== next.lang) return false;
  if (next.start - prev.end > 0.3) return false;
  const a = prev.text.trim();
  const b = next.text.trim();
  if (!a || !b || SENTENCE_END.test(a)) return false;
  if (prev.lang === "zh") return DANGLING_END.test(a) || CONT_START.test(b);
  // 英文、馬來文：上一句沒有句尾標點，下一句小寫開頭
  return !/[,.;:]$/.test(a) && /^[a-z]/.test(b);
}

/** 每句的組號：連在一起的同組句子組號一樣，自己一組的是 undefined */
export function markGroups(cues: { text: string; start: number; end: number; lang: SpokenLang }[]): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(cues.length).fill(undefined);
  let g = 0;
  for (let i = 1; i < cues.length; i++) {
    if (!continuesSentence(cues[i - 1], cues[i])) continue;
    if (out[i - 1] === undefined) out[i - 1] = ++g;
    out[i] = out[i - 1];
  }
  return out;
}

/** 整理成送給模型的資料：語言、秒數、上限、組號 */
export function prepareCues(subs: Subtitle[], setup: Pick<ZhMsSetup, "budgets" | "langs">, timeOf: (s: Subtitle, i: number) => { start: number; end: number }): ZhMsCue[] {
  const base = subs.map((s, i) => {
    const { start, end } = timeOf(s, i);
    return { s, start, end, text: s.text, lang: setup.langs?.[i] ?? detectLang(s.text).lang };
  });
  const groups = markGroups(base);
  return base.map((c, i) => ({
    id: c.s.id,
    text: c.text,
    sec: Math.round((c.end - c.start) * 10) / 10,
    max: setup.budgets[c.s.id] ?? 42,
    lang: c.lang,
    group: groups[i],
  }));
}

/** 切批次：每批大約 size 句，不把同一組拆到兩批 */
export function batchRanges(cues: ZhMsCue[], size: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = 0;
  while (start < cues.length) {
    let end = Math.min(cues.length, start + size);
    while (end < cues.length && cues[end].group !== undefined && cues[end].group === cues[end - 1].group) end++;
    out.push({ start, end });
    start = end;
  }
  return out;
}

// ---------------- 提示詞 ----------------

/** 這批字幕裡有出現的對照表詞（全部列出太長，只列用得到的） */
export function pairsFor(text: string, pairs: [string, string][]): [string, string][] {
  const t = text.toLowerCase();
  return pairs.filter(([zh]) => zh && t.includes(zh.toLowerCase()));
}

/** 寫中文意思時的規則（外語句的中文行、夾雜外語詞的華文句） */
const ZH_MEANING_RULE = "寫中文意思時照中文字幕的規則：不加逗號、句號、冒號、驚嘆號，停頓用一個半形空格，問句用全形「？」；人名、品牌、全大寫的縮寫（LRT、OK、NPC）和 RM 金額照原文，其他英文和馬來文寫成中文。";

/** CCY 定稿字幕固定用的中文寫法（兩集定稿裡出現過的一般詞） */
export const ZH_WORDS: [string, string][] = [
  ["nasi lemak", "椰漿飯"],
  ["sambal", "參巴"],
  ["rendang", "仁當"],
  ["ikan bilis", "江魚仔"],
  ["kangkung", "蕹菜"],
  ["timun", "黃瓜"],
  ["kacang", "花生"],
  ["sotong", "魷魚"],
  ["pandan", "斑蘭"],
  ["santan", "椰漿"],
  ["asam pedas", "亞參辣魚"],
  ["mamak", "嘛嘛檔"],
];

const CONT_RULE = "cont：這句的馬來文是不是接著上一句、同一句話的後半段（true／false）。";

const UNCLEAR_RULE = "unclear：這句中文看起來語意不通、前後接不上，或人名像被聽成地名、常見詞（可能是轉錄錯），就用一句中文寫原因，例如「『香港你先講』像是在叫人，可能是人名聽錯」；這種句子不要硬翻，有把握的話 ms 寫最保守的意思，沒把握就留空字串。沒問題就留空字串。";

/** 馬來文的寫法：規則、人稱語體、風格、長度、問號 */
export function malayWriting(setup: Pick<ZhMsSetup, "rules" | "register" | "style">): string {
  const reg = MALAY_REGISTERS.find((r) => r.value === setup.register) ?? MALAY_REGISTERS[0];
  const rules = setup.rules.map((r, i) => `${i + 1}. ${r}`).join("\n");
  return `馬來文的寫法：
${rules}
${reg.prompt}
${setup.style ? `風格：${setup.style}\n` : ""}- 不超過 max 個字元；寫不下就先刪不影響意思的字（Saya rasa、Lepas itu、juga），再換成較短的說法，寫意思就好。
- 中文是問句（結尾是「？」），馬來文結尾也用 ?。
- 馬來文行不能有中文字：網路用語、語助詞也要寫成馬來文的意思，例如「絕了」寫 Memang terbaik。`;
}

export function zhmsSystemPrompt(setup: Pick<ZhMsSetup, "rules" | "register" | "style">): string {
  return `你是馬來西亞節目的字幕翻譯。輸入是已經校對好的中文字幕，要做成上中文、下馬來文的雙語字幕。

每句輸入有：
- id：編號
- text：字幕原文
- lang：這句實際講的語言，zh 是華文，ms 是馬來文，en 是英文
- sec：這句在畫面上停留幾秒
- max：這句馬來文最多幾個字元（含空格），照停留時間的閱讀速度算的
- g：組號。組號一樣的連續幾句是同一句話被切開，要整組一起理解，翻成一句完整的馬來文，再照中文的切法分回各行，每行對應自己那段中文的意思

怎麼回傳：
- lang 是 zh 的句子：中文行已經定稿，程式會原樣保留，你只寫 ms（馬來文），zh 留空字串。不要改寫、潤飾或重抄中文。
- lang 是 en 的句子：ms 寫馬來文翻譯，zh 寫這句的中文意思。
- lang 是 ms 的句子：馬來文行程式會用原話，ms 留空字串，zh 寫這句的中文意思。
- ${ZH_MEANING_RULE}
- ${CONT_RULE}
- ${UNCLEAR_RULE}

${malayWriting(setup)}

只輸出 JSON，格式：
{"items":[{"id":"編號","ms":"馬來文"},{"id":"編號","ms":"馬來文","cont":true},{"id":"編號","ms":"","zh":"中文意思"}]}
每一句都要回傳，id 要和輸入一樣。為了省字數：zh 只有外語句才寫，cont 只有 true 才寫，unclear 只有可疑的句子才寫，沒寫就當作空字串或 false。`;
}

/**
 * 新框架（每句一筆資料、原文鎖定後才翻譯）用的提示詞：每句帶 need，說這句要寫中文行、馬來文行還是兩行都要。
 * 講的語言那一行由程式直接用原話，不送模型；馬來文從原話翻，不從中文翻。
 * fromZh：中文行才是人校對過的那一行（一次寫定稿的全中文版），馬來文從中文行翻，原話只當參考。
 */
export function lockedSystemPrompt(setup: Pick<ZhMsSetup, "rules" | "register" | "style"> & { fromZh?: boolean }): string {
  if (setup.fromZh)
    return `你是馬來西亞節目的字幕翻譯。輸入是人已經校對好的中文字幕，要在每句下面寫一行馬來文，做成雙語字幕。

每句輸入有：
- id：編號
- text：校對好的中文字幕
- heard：這句實際講出來的話，只有夾了馬來文或英文時才有；是機器轉錄的，可能有聽錯的字
- sec：這句在畫面上停留幾秒
- max：這句馬來文最多幾個字元（含空格），照停留時間的閱讀速度算的
- g：組號。組號一樣的連續幾句是同一句話被切開，要整組一起理解，翻成一句完整的馬來文，再照中文的切法分回各行，每行對應自己那段中文的意思

怎麼寫：
- 意思、人名、數字以 text 為準。
- verbatim 是 true 的句子，他本來就是講馬來文：ms 把 heard 照抄，只改聽錯、拼錯的字（拿 text 對照）。text 的意思和 heard 明顯不一樣時照 text 寫。不換說法、不縮短、不管 max，也不套用下面的人稱和語體規則：他說 aku、korang、takpelah、je、weh，就寫 aku、korang、takpelah、je、weh。
- 人名、店名照 text 的寫法，不翻譯。
- ${CONT_RULE}
- 中文已經有人對著影片看過，不用懷疑；只有半句、語氣詞、網路用語也照上下文寫出意思。
- unclear：完全不知道在講什麼、寫不出馬來文時，ms 留空字串，用一句中文寫原因；寫得出來就留空字串。

${malayWriting(setup)}

只輸出 JSON，格式：
{"items":[{"id":"編號","ms":"馬來文"},{"id":"編號","ms":"馬來文","cont":true}]}
每一句都要回傳，id 要和輸入一樣。cont 只有 true 才寫，unclear 只有寫不出來才寫。`;
  return `你是馬來西亞節目的字幕翻譯。輸入是已經校對、鎖定的原話字幕：照實際講的話寫，華文、馬來文、英文可能混著講。要做的是中文行（全中文版用）和馬來文行（雙語字幕用）。

每句輸入有：
- id：編號
- text：原話
- lang：這句實際講的語言，zh 是華文，ms 是馬來文，en 是英文
- need：這句要你寫哪幾行，"zh" 是中文行，"ms" 是馬來文行；沒列在 need 裡的那一行不用寫，留空字串
- sec：這句在畫面上停留幾秒
- max：這句馬來文最多幾個字元（含空格），照停留時間的閱讀速度算的
- g：組號。組號一樣的連續幾句是同一句話被切開，要整組一起理解，翻成一句完整的馬來文，再照原話的切法分回各行，每行對應自己那段原話的意思

怎麼寫：
- ms（馬來文行）：從原話翻成馬來文。lang 是 zh 的句子照華文原話翻，lang 是 en 的句子照英文原話翻。
- zh（中文行），lang 是 ms 或 en 的句子：寫這句的中文意思。
- zh（中文行），lang 是 zh 的句子（只有夾了英文、馬來文詞或講到金額時才會要你寫）：只把夾雜的英文、馬來文詞換成中文意思，其他字一個都不要改，不要潤飾、不要重寫句子，例如「我們去 pasar 買菜」寫「我們去巴剎買菜」。
- 中文行裡的地名、族群、食物用馬來西亞華語的慣用寫法，例如 Brickfields 寫十五碑、${ZH_WORDS.map(([a, b]) => `${a} 寫${b}`).join("、")}；同一個東西整集寫法要一樣；沒有慣用中文名的地名和所有人名、品牌照原文。
- 中文行裡講到馬幣價錢，寫 RM 加阿拉伯數字、中間不空格，例如「八塊」寫 RM8、「三塊半」寫 RM3.50、「十到十五塊」寫 RM10 到 RM15，一千以上寫中文數字（四千、一千五、十萬），不寫 5k、100k；約數（幾百塊）照原話寫。「一塊肉」這種不是價錢的不要改。
- ${ZH_MEANING_RULE}
- ${CONT_RULE}
- ${UNCLEAR_RULE}

${malayWriting(setup)}

只輸出 JSON，格式：
{"items":[{"id":"編號","ms":"馬來文"},{"id":"編號","ms":"馬來文","cont":true},{"id":"編號","zh":"中文意思"},{"id":"編號","ms":"馬來文","zh":"中文意思"}]}
每一句都要回傳，id 要和輸入一樣。為了省字數：只寫 need 裡有的行，cont 只有 true 才寫，unclear 只有可疑的句子才寫，沒寫就當作空字串或 false。`;
}

export function buildZhMsUser(batch: ZhMsCue[], context: ZhMsCue[] | null, pairs: [string, string][], people: string[] = []): string {
  const parts: string[] = [];
  if (people.length) parts.push(`這集出現的人（中文 → 馬來文）：${people.join("、")}`);
  if (pairs.length) parts.push(`對照表（中文行有左邊的詞，馬來文一律寫右邊）：\n${pairs.map(([a, b]) => `${a} → ${b}`).join("\n")}`);
  if (context?.length) parts.push(`【前情提要，只供參考，不用翻】\n${context.map((c) => `[${c.id}] ${c.text}`).join("\n")}`);
  const data = batch.map((c) => ({ id: c.id, text: c.text, lang: c.lang, ...(c.need ? { need: c.need } : {}), ...(c.heard ? { heard: c.heard } : {}), ...(c.verbatim ? { verbatim: true } : {}), sec: c.sec, max: c.max, ...(c.group !== undefined ? { g: c.group } : {}) }));
  parts.push(`翻譯以下字幕 (JSON):\n${JSON.stringify(data)}`);
  return parts.join("\n\n");
}

export function zhmsSchema() {
  return {
    type: "json_schema" as const,
    json_schema: {
      name: "zhms_response",
      strict: true,
      schema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string" }, ms: { type: "string" }, zh: { type: "string" }, cont: { type: "boolean" }, unclear: { type: "string" } },
              required: ["id", "ms", "zh", "cont", "unclear"],
              additionalProperties: false,
            },
          },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
  };
}

/** 讀模型的回覆；回傳的中文只收下，之後只有外語句才會用 */
export function parseZhMs(json: string): Map<string, ZhMsRaw> {
  const parsed = JSON.parse(json) as { items?: unknown } | null;
  const out = new Map<string, ZhMsRaw>();
  const items = parsed && typeof parsed === "object" && Array.isArray(parsed.items) ? parsed.items : [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as Record<string, unknown>;
    out.set(String(it.id), {
      ms: typeof it.ms === "string" ? it.ms : "",
      zh: typeof it.zh === "string" ? it.zh : "",
      // 沒寫 cont 就是 false（提示要模型只在 true 時才寫）
      cont: typeof it.cont === "boolean" ? it.cont : false,
      unclear: typeof it.unclear === "string" ? it.unclear.trim() : "",
    });
  }
  return out;
}

// ---------------- 修正請求（太長、沒照對照表） ----------------

export type FixItem = { id: string; zh: string; ms: string; max: number; fix: string[] };

export function fixSystemPrompt(setup: Pick<ZhMsSetup, "rules" | "register">): string {
  const reg = MALAY_REGISTERS.find((r) => r.value === setup.register) ?? MALAY_REGISTERS[0];
  return `你是馬來西亞節目的字幕翻譯。下面每句馬來文字幕有問題，照 fix 改好，意思要和中文一樣。
- 太長的句子要寫在 max 個字元（含空格）以內：先刪不影響意思的字（Saya rasa、Lepas itu、juga），再換成較短的說法。
- 指定的寫法一定要照寫。
- 開頭大小寫和問號照原本的馬來文。
馬來文的寫法：
${setup.rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}
${reg.prompt}

只輸出 JSON：{"items":[{"id":"編號","ms":"改好的馬來文"}]}`;
}

export function buildFixUser(items: FixItem[]): string {
  return `修正以下字幕 (JSON):\n${JSON.stringify(items)}`;
}

export function fixSchema() {
  return {
    type: "json_schema" as const,
    json_schema: {
      name: "zhms_fix",
      strict: true,
      schema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" }, ms: { type: "string" } }, required: ["id", "ms"], additionalProperties: false },
          },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
  };
}

export function parseFix(json: string): Map<string, string> {
  const parsed = JSON.parse(json) as { items?: unknown } | null;
  const out = new Map<string, string>();
  const items = parsed && typeof parsed === "object" && Array.isArray(parsed.items) ? parsed.items : [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as Record<string, unknown>;
    if (typeof it.ms === "string" && it.ms.trim()) out.set(String(it.id), it.ms);
  }
  return out;
}

// ---------------- 後處理 ----------------

/** 一律大寫開頭的字：民族、地名、宗教、節日 */
const ALWAYS_CAPITAL = new Set(
  "Melayu Cina India Malaysia Singapura Indonesia Jawa Iban Kadazan Dusun Bajau Bidayuh Sabah Sarawak Kuala Lumpur Selangor Johor Penang Pulau Pinang Melaka Perak Kedah Kelantan Terengganu Pahang Perlis Negeri Sembilan Putrajaya Allah Islam Kristian Hindu Buddha Raya Ramadan Deepavali Krismas Tahun Baru Cina Merdeka Encik Puan Cik Datuk Dato Tan Sri I".split(" "),
);

/** 字串開頭的字是不是專有名詞（要保留大寫） */
function protectedWord(word: string, keep: Set<string>): boolean {
  const bare = word.replace(/[^\p{L}\p{N}'-]/gu, "");
  if (!bare) return true;
  if (ALWAYS_CAPITAL.has(bare)) return true;
  if (bare.length > 1 && bare === bare.toUpperCase()) return true; // LRT、OK、CCY
  if (/[A-Z]/.test(bare.slice(1))) return true; // WhatsApp、iPhone 這類
  return keep.has(bare.toLowerCase());
}

function lowerFirst(s: string, keep: Set<string>): string {
  const m = /^(\s*[“"']?)(\S+)/.exec(s);
  if (!m || protectedWord(m[2], keep)) return s;
  return m[1] + m[2].charAt(0).toLowerCase() + m[2].slice(1) + s.slice(m[0].length);
}

function upperFirst(s: string): string {
  return s.replace(/^(\s*[“"']?)([a-z])/, (_, a: string, b: string) => a + b.toUpperCase());
}

/**
 * 整理一行馬來文的標點：句中的逗號、分號、冒號、驚嘆號換成空格，句中的句號換成空格（後面的字不是專有名詞就改小寫），
 * 句尾不留句號；問號用半形。小數點（14.99）不動。
 */
export function cleanMalayPunct(text: string, keep: Set<string> = new Set()): string {
  let t = text.replace(/\s+/g, " ").trim();
  t = t.replace(/？/g, "?").replace(/，/g, ",").replace(/。/g, ".").replace(/！/g, "!").replace(/；/g, ";").replace(/：/g, ":");
  t = t.replace(/\.{2,}|…/g, " ");
  // 數字裡的逗號、冒號（1,000、4:30）不動
  t = t.replace(/[;!]+|[,:](?!\d)|(?<!\d)[,:]/g, " ");
  // 句中的句號：後面接空格和字；小數點後面沒有空格，不會被換掉
  t = t.replace(/\.\s+(\S+)/g, (_, w: string) => ` ${protectedWord(w, keep) ? w : w.charAt(0).toLowerCase() + w.slice(1)}`);
  t = t.replace(/\.+\s*$/, "");
  t = t.replace(/\s+\?/g, "?").replace(/\s+/g, " ").trim();
  return t;
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 馬來文裡有沒有這個寫法：英文字要整個字對上（Lim Li 不算出現在 Lim Lia 裡），不分大小寫 */
export function hasTerm(text: string, term: string): boolean {
  if (!/[A-Za-z]/.test(term)) return text.includes(term);
  return new RegExp(`(?<![A-Za-z0-9])${escapeRe(term)}(?![A-Za-z0-9])`, "i").test(text);
}

/** 對照表：中文行有這個詞，馬來文就要有指定寫法；能直接換的就換（例如馬來文裡留了中文） */
export function enforceGlossary(zh: string, ms: string, pairs: [string, string][], misheard: [string, string][] = []): { ms: string; missing: [string, string][] } {
  let out = ms;
  const missing: [string, string][] = [];
  for (const [z, m] of pairs) {
    if (!z || !m || z === m || !zh.includes(z)) continue;
    if (hasTerm(out, m)) continue;
    if (out.includes(z)) {
      out = out.split(z).join(m);
      continue;
    }
    // 名單上「聽錯 → 正確」的錯寫法出現在馬來文裡，就換成正確寫法
    const wrong = misheard.find(([w, right]) => (right === z || right === m) && /[A-Za-z]/.test(w) && hasTerm(out, w));
    if (wrong) {
      out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(wrong[0])}(?![A-Za-z0-9])`, "gi"), m);
      continue;
    }
    missing.push([z, m]);
  }
  return { ms: out, missing };
}

/**
 * 語助詞照定稿的習慣。只處理拿掉絕對不會改變意思的寫法（兩集定稿、四種做法都變準或一樣，合起來約 0.1 個百分點，2026-12-22）：
 * 單獨的「哎」寫「欸」；連接詞後面的「吼」；「的／了／啦」後面、句尾、不是問句的「呢」「嘛」。
 * 不能一看到就拿掉：「你不要吼我」「喇嘛」「去嘛嘛檔」「那你媽媽呢」都是有意思的字。
 */
export function trimParticles(text: string): string {
  return text
    .replace(/(?<!哎)哎(?![呀喲哟呦唷哎叫])/g, "欸")
    .replace(/(覺得|就是|然後|因為|所以|但是|可是|其實|如果|或者)吼(?=\s|$)/g, "$1")
    .replace(/(\S{4,}[的了啦啊])呢(?=\s|$)/g, (m, before: string) => (/^[那你妳我他她它]|[誰哪怎嗎]|什麼|幾|多少|如果|要是|假如|萬一|若是/.test(before) ? m : before))
    .replace(/([的了啦])嘛(?=\s|$)/g, "$1")
    // 句尾的「啊」「哦」：兩集定稿只留兩三成，拿掉後逐字比少差 0.2–0.4 個百分點（2026-12-22）。問句（啊？）、很短的句子不動
    .replace(/(\S{3,})[啊哦](?=\s|$)/g, "$1");
}

const CN = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const cn2 = (n: number): string => (n < 10 ? CN[n] : `${n < 20 ? "" : CN[Math.floor(n / 10)]}十${n % 10 ? CN[n % 10] : ""}`);
/**
 * 時間照 CCY 定稿寫中文數字：三點半、兩點五十五分、十五分鐘、一個小時。
 * 兩集定稿 62 次「幾點」全部這樣寫；以前寫「3 點」，剪輯要一句一句改（逐字比，第一集光這一項差 0.5 個百分點，2026-12-22）。
 */
export function zhTimes(text: string): string {
  const say = (n: string, alone = true) => (alone && +n === 2 ? "兩" : cn2(+n));
  return text
    // 範圍兩邊一起改：5 到 6 點、2 到 3 個小時
    .replace(/(?<![\dA-Za-z.:-])(\d{1,2})\s*([到至])\s*(?=\d{1,2}\s*(?:點(?!\d)|分鐘|個小時|小時))/g, (_, n: string, x: string) => `${say(n)}${x} `)
    .replace(/第\s*(\d{1,2})\s*點/g, (_, n: string) => `第${cn2(+n)}點`)
    .replace(/(?<=\p{Script=Han})\s?(?<![\dA-Za-z.:-])(\d{1,2})\s*點(?!\d)|(?<![\dA-Za-z.:-])(\d{1,2})\s*點(?!\d)/gu, (_, a?: string, b?: string) => `${say(a ?? b!)}點`)
    .replace(/點\s*(\d{1,2})\s*分(?!鐘)/g, (_, n: string) => `點${say(n, false)}分`)
    .replace(/(?<=\p{Script=Han})\s?(?<![\dA-Za-z.:-])(\d{1,2})\s*(分鐘|個小時|小時)|(?<![\dA-Za-z.:-])(\d{1,2})\s*(分鐘|個小時|小時)/gu, (_, a?: string, u?: string, b?: string, v?: string) => `${say(a ?? b!)}${u ?? v}`);
}

/** 中文意思行：套中文字幕的標點規則和用字表，英文照原話的大小寫 */
export function finishZhMeaning(zh: string, original: string, variants: [string, string][] = []): string {
  let t = cleanText(zh, "ccy");
  t = applyVariants(t, variants);
  t = zhTimes(trimParticles(t));
  // 原話裡的英文字照原本的大小寫，例如原話寫 bubble tea，不改成 Bubble Tea
  const words = new Map<string, string>();
  for (const w of original.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) if (!words.has(w.toLowerCase())) words.set(w.toLowerCase(), w);
  t = t.replace(/[A-Za-z][A-Za-z'-]*/g, (w) => words.get(w.toLowerCase()) ?? w);
  return t;
}

export type ZhMsLine = { zh: string; ms: string; cont: boolean; flags: TranslateFlag[] };

/**
 * 把模型回傳的結果整理成最後的雙語：
 * - 講華文的句子中文行用原文；外語句的中文行用模型寫的中文意思（套中文規則）
 * - 講馬來文的句子馬來文行用原話（只整理標點和大小寫）
 * - 組內：後半句開頭小寫（可以關掉）、非最後一行不留句尾標點；全部去掉句尾句號、句中逗號
 * - 對照表、長度檢查，回傳要修正的句子
 */
export function finishLines(cues: ZhMsCue[], raw: (ZhMsRaw | null)[], setup: ZhMsSetup, timeGap: (i: number) => number): ZhMsLine[] {
  const keepBase = new Set<string>();
  for (const [, m] of setup.pairs) for (const w of m.split(/\s+/)) if (w) keepBase.add(w.toLowerCase());
  const lines: ZhMsLine[] = cues.map((c, i) => {
    const r = raw[i];
    const flags: TranslateFlag[] = [];
    let zh = c.text;
    if (c.lang !== "zh") {
      if (r?.zh.trim()) zh = finishZhMeaning(r.zh, c.text, setup.variants);
      else flags.push({ i, kind: "zhMissing", msg: "外語句沒有中文意思，中文行先放原話" });
    }
    let ms = c.lang === "ms" ? c.text : (r?.ms ?? "");
    if (c.verbatim && c.heard && r && !c.edited) ms = faithful(c.heard, ms, c.text);
    // 模型說接著上一句，而且時間連著、上一句不是問句，才算同一句話；模型沒回就用程式的分組
    const prev = cues[i - 1];
    const modelCont = r?.cont;
    const sameGroup = c.group !== undefined && prev?.group === c.group;
    const cont = i > 0 && timeGap(i) <= 1 && !SENTENCE_END.test(prev.text) && (modelCont == null ? sameGroup : modelCont);
    if (r?.unclear) flags.push({ i, kind: "unclear", msg: `可能是轉錄錯：${r.unclear}` });
    return { zh, ms, cont, flags };
  });
  return lines.map((l, i) => {
    const c = cues[i];
    const keep = new Set(keepBase);
    for (const w of c.text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) if (/^[A-Z]/.test(w)) keep.add(w.toLowerCase());
    let ms = l.ms.trim();
    if (ms.startsWith("[")) return l; // 翻譯失敗、要確認的標記不動
    if (!ms) {
      if (l.flags.some((f) => f.kind === "unclear")) return { ...l, ms: UNCLEAR_MARKER };
      return l;
    }
    ms = cleanMalayPunct(ms, keep);
    const nextCont = lines[i + 1]?.cont ?? false;
    const zhQ = /[？?]\s*$/.test(l.zh);
    if (nextCont && !zhQ) ms = ms.replace(/[.?!,]+$/, "");
    if (zhQ && !/\?$/.test(ms)) ms = `${ms}?`;
    // 兩行要一致：中文行不是問句，馬來文也不加 ?；用詞照規則統一寫 saja。都是程式改得準的，不用問人
    if (c.lang === "zh") {
      if (!zhQ) ms = ms.replace(/\?+$/, "").trimEnd();
      ms = ms.replace(/\b(s)aha?ja\b/gi, (_, s: string) => `${s}aja`);
      // 金額照定稿寫 RM1500，不加逗號
      ms = ms.replace(/RM\d{1,3}(?:,\d{3})+/g, (m) => m.replace(/,/g, ""));
    }
    ms = l.cont && setup.contLower ? lowerFirst(ms, keep) : upperFirst(ms);
    // 講馬來文的句子是原話：只整理標點和大小寫，不換字
    if (c.lang === "ms") return { ...l, ms };
    const g = enforceGlossary(l.zh, ms, setup.pairs, setup.misheard);
    const flags = [...l.flags];
    for (const [z, m] of g.missing) flags.push({ i, kind: "glossary", msg: `「${z}」的馬來文要寫「${m}」` });
    for (const [w, right] of setup.misheard ?? []) {
      if (w && w !== right && l.zh.includes(w)) flags.push({ i, kind: "name", msg: `中文行的「${w}」可能是「${right}」聽錯，請確認` });
    }
    return { ...l, ms: g.ms, flags };
  });
}

/** 馬來文行裡的中文字（定稿一句都沒有；便宜的模型大約 1% 的句子會留著） */
const hanIn = (ms: string): string => (ms.match(/\p{Script=Han}+/gu) ?? []).join("、");

const words = (t: string) => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
/** 拼法很像的字算同一個字：hafis／hafiz、panti／pantai，是聽錯改對，不是換說法 */
const alike = (a: string, b: string) => a === b || (a.length > 1 && Math.max(a.length, b.length) >= 4 && editCount(a, b) <= 2);
function editCount(a: ArrayLike<string>, b: ArrayLike<string>, same: (x: string, y: string) => boolean = (x, y) => x === y): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (same(a[i - 1], b[j - 1]) ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/**
 * 他本來就講馬來文的句子：模型寫的和原話差超過三成，就是換了說法，改用原話。
 * 用原話時，中文行裡的英文人名（Hafiz）拿來改掉原話裡聽錯的那個字（hafis）。
 */
export function faithful(heard: string, ms: string, zh: string): string {
  const said = words(heard);
  // 一兩個字的太短，分不出是換說法還是改對聽錯的字：照模型寫的
  if (said.length < 3 || (ms.trim() && editCount(said, words(ms), alike) / said.length <= 0.3)) return ms;
  let out = heard;
  // 模型寫的那行裡也有的字是對的（marah 生氣，不是 Sarah 聽錯）
  const right = new Set(words(ms));
  for (const name of new Set(zh.match(/[A-Z][A-Za-z]{2,}/g) ?? [])) {
    if (hasTerm(out, name)) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])`, "gi"), name);
    // 三個字母的名字太容易撞到一般的字（Ian／ikan），不猜
    else if (name.length > 3) out = out.replace(/[A-Za-z]{3,}/g, (w) => (!right.has(w.toLowerCase()) && Math.abs(w.length - name.length) <= 2 && editCount(w.toLowerCase(), name.toLowerCase()) <= (name.length > 5 ? 2 : 1) ? name : w));
  }
  return out;
}

/** 要送修正的句子：超過上限、沒照對照表寫、還有中文字 */
export function fixItems(cues: ZhMsCue[], lines: ZhMsLine[]): FixItem[] {
  const out: FixItem[] = [];
  lines.forEach((l, i) => {
    const c = cues[i];
    if (c.lang === "ms" || !l.ms || l.ms === UNCLEAR_MARKER) return;
    const fix: string[] = [];
    const n = [...l.ms].length;
    if (n > c.max && !c.verbatim) fix.push(`太長：現在 ${n} 個字元，要在 ${c.max} 個以內`);
    for (const f of l.flags) if (f.kind === "glossary") fix.push(f.msg);
    const han = hanIn(l.ms);
    if (han) fix.push(`馬來文行不能有中文字：把「${han}」換成馬來文的意思`);
    if (fix.length) out.push({ id: c.id, zh: l.zh, ms: l.ms, max: c.max, fix });
  });
  return out;
}

/** 縮短過還是超過上限，多一點點就算了：定稿也有 5–10% 超過。超過兩成五才要人看 */
const LONG_OK = 1.25;

/** 修正回來之後重新整理那一行，再檢查一次；還是不行就標成要確認 */
export function applyFixes(cues: ZhMsCue[], lines: ZhMsLine[], fixed: Map<string, string>, setup: ZhMsSetup, timeGap: (i: number) => number): ZhMsLine[] {
  const raw: (ZhMsRaw | null)[] = lines.map((l, i) => {
    const f = fixed.get(cues[i].id);
    return { ms: f ?? l.ms, zh: cues[i].lang === "zh" ? "" : l.zh, cont: l.cont, unclear: "" };
  });
  // 中文意思已經整理過，重新整理時不用再套一次（finishZhMeaning 重跑結果一樣）
  const again = finishLines(cues, raw, setup, timeGap);
  return again.map((l, i) => {
    const keptFlags = lines[i].flags.filter((f) => f.kind !== "glossary");
    const glossary = l.flags.filter((f) => f.kind === "glossary");
    const n = [...l.ms].length;
    const long: TranslateFlag[] =
      cues[i].lang !== "ms" && !cues[i].verbatim && l.ms && l.ms !== UNCLEAR_MARKER && n > cues[i].max * LONG_OK
        ? [{ i, kind: "long", msg: `縮短後還是 ${n} 個字元，這句 ${cues[i].sec} 秒最多 ${cues[i].max} 個` }]
        : [];
    const han = cues[i].lang !== "ms" && l.ms !== UNCLEAR_MARKER ? hanIn(l.ms) : "";
    const left: TranslateFlag[] = han ? [{ i, kind: "unclear", msg: `馬來文行還有中文字「${han}」` }] : [];
    return { ...l, cont: lines[i].cont, flags: [...keptFlags, ...glossary, ...long, ...left].filter(dedupe()) };
  });
}

function dedupe() {
  const seen = new Set<string>();
  return (f: TranslateFlag) => {
    const k = `${f.i}|${f.kind}|${f.msg}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };
}
