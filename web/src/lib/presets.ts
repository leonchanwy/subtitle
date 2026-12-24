// 字幕斷句風格（preset）和依停頓、語意切句的規則斷句。
// CCY 長影片照 Leon 的「長影片字幕標準」（2026-12-20，整理自《種族奇事》國慶特輯 1,233 句）。
// 短影片分成「創作短片」（照 Leon 的《短影片字幕標準》）和「節目短片」（Leon 量的最近 10 支節目短片）。
import type { Cue, Word } from "./transcribe";
import { isMostlyCjk } from "./transcribe";
import { hasRows, joinSub, splitSub } from "./twoRows";
import { CREATIVE_LOOK, SHOW_LOOK, type ShortLook, type ShortStyleId } from "./shortStyle";

export type VideoKind = "long" | "short";
export type PresetId = "ccy-long" | "long" | "short-creative" | "short-show";
/**
 * 標點規則：
 * ccy：逗號換空格、問句留全形？、英文和中文之間空一格（CCY 長影片、節目短片）
 * none：全部拿掉、中英文之間不空格（創作短片的小字）
 * basic：只拿掉句尾標點；keep：保留
 */
export type PunctMode = "ccy" | "none" | "basic" | "keep";

export const PRESET_IDS: PresetId[] = ["ccy-long", "long", "short-creative", "short-show"];

/**
 * 舊的存檔用的 id。舊版只有一個「短影片」（short），它的標點規則是全形問號、中英文之間空一格，
 * 和節目短片一樣，所以沿用成節目短片。
 */
export const LEGACY_PRESET_IDS: Record<string, PresetId> = { short: "short-show" };

/** 沒選過風格的人用的：這個網站開放給所有人，預設不套任何節目的規則 */
export const DEFAULT_PRESET: PresetId = "long";
export const PRESET_KEY = "atsub.preset";
/** 長片、短片各記上次用的風格 */
export const kindKey = (k: VideoKind) => `atsub.preset.${k}`;

/**
 * 自己按過「風格」的人才有，長片、短片分開記。沒有的話，記著的那個是網站替他決定的（settlePreset）。
 * 2026-12-23 才開始記，以前選過的人分不出來，一律當沒選過。
 */
export const pickedKey = (k: VideoKind) => `atsub.preset.picked.${k}`;

/** 這個瀏覽器裡已經有我們存的設定嗎；要在網站開始寫東西之前看 */
export function hasSettings(): boolean {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "").some((k) => k.startsWith("atsub."));
  } catch {
    return false;
  }
}

/**
 * 打開網站時跑一次（main.tsx）。以前沒選過風格就是 CCY 長影片，現在預設是一般長影片；
 * 以前用過這個網站的人維持 CCY，不會突然變成別的風格。
 * used：瀏覽器的資料庫裡有沒有存檔或紀錄（key 沒勾「記住」的人，localStorage 可能是空的）。
 * 讀不到（null）就先不決定，下次打開再說，免得把老用戶永久記成新用戶。
 */
export function settlePreset(used: boolean | null = false, before = hasSettings()): void {
  try {
    if (!before && used === null) return;
    const long: PresetId = before || used ? "ccy-long" : DEFAULT_PRESET;
    if (localStorage.getItem(kindKey("long")) === null) {
      const now = normalizePresetId(localStorage.getItem(PRESET_KEY));
      localStorage.setItem(kindKey("long"), now === "long" || now === "ccy-long" ? now : long);
    }
    if (localStorage.getItem(PRESET_KEY) === null) localStorage.setItem(PRESET_KEY, localStorage.getItem(kindKey("long"))!);
  } catch {
    // 瀏覽器不給存就用預設
  }
}

/** 上次長片是做 CCY 的人：別的頁面打開時也直接用 CCY 的設定 */
export function doesCcy(): boolean {
  try {
    return localStorage.getItem(kindKey("long")) === "ccy-long";
  } catch {
    return false;
  }
}

/** 從存檔讀到的 id：新的照用，舊的換成新的，認不得的回傳 null */
export function normalizePresetId(v: unknown): PresetId | null {
  if (typeof v !== "string") return null;
  if ((PRESET_IDS as string[]).includes(v)) return v as PresetId;
  return LEGACY_PRESET_IDS[v] ?? null;
}

/** 舊 id 底下存的東西（斷句規則、名詞表）搬到新 id：新 id 還沒有存過才搬，搬完刪掉舊的 */
export function migrateLegacyKey(id: PresetId, keyOf: (id: string) => string) {
  try {
    for (const [old, now] of Object.entries(LEGACY_PRESET_IDS)) {
      if (now !== id) continue;
      const v = localStorage.getItem(keyOf(old));
      if (v === null) continue;
      if (localStorage.getItem(keyOf(id)) === null) localStorage.setItem(keyOf(id), v);
      localStorage.removeItem(keyOf(old));
    }
  } catch {
    // 讀不了瀏覽器的存檔就算了
  }
}

export type Preset = {
  id: PresetId;
  kind: VideoKind;
  label: string;
  desc: string;
  /** 中文每句最多字數（英文等拼音文字會自動乘上倍數） */
  maxChars: number;
  /** 每句理想字數，切句時往這個長度靠 */
  idealChars: number;
  maxDuration: number;
  minDuration: number;
  /** 停頓超過這麼久一定斷句（秒） */
  hardGap: number;
  /** 下一句在這麼短的時間內開始，就把上一句延長到下一句開始（秒），0 = 不延長 */
  fillGap: number;
  punct: PunctMode;
  /** 給 AI 斷句的風格說明 */
  aiRules: string[];
  /** 新流程定案原文時的寫法規則（給 Opus 判斷用）：只放和「照原話寫」不衝突的，翻成中文、斷句這些不放 */
  judgeRules?: string[];
  /** 斷句照 CCY 定稿的習慣：看哪些字後面、前面常斷或不斷，整段一起找最好的切法 */
  houseBreaks?: boolean;
  /** 先請便宜的模型看整段、建議在哪裡換行（pipeline/breaks.ts，一分鐘不到 US$0.001）。沒有節目定稿習慣可以照的風格用 */
  aiBreaks?: boolean;
  /** 收尾時由程式把連講兩三次的詞留一次（「對對對」→「對」） */
  collapseRepeats?: boolean;
  aiExample: { input: string; output: string[] };
  aiStyle: "youtube" | "tiktok";
  rules: string[];
  /** 雙語字幕的馬來文規則（CCY 長影片） */
  malay?: MalayRules;
  /** 用字表：一行一組「錯的寫法=對的寫法」，例如 什麽=什麼 */
  variants?: string;
  /**
   * 一次寫定稿（compose.ts）照哪一套寫法：ccy 是 CCY 定稿（全部寫成中文、價錢寫 RM、中文數字的規則）；
   * 沒給就是一般寫法：照講的語言寫，不翻譯、不套任何節目的規則。
   */
  writing?: "ccy" | "zh" | "general";
  /** 只有這些語助詞的短句會在交片前檢查裡列出來（沒有反應作用就刪掉） */
  fillers?: string[];
  /** 第 2 步「斷句風格」切換鈕上的短名稱 */
  pickLabel?: string;
  /** 短影片的畫面風格：字幕大小、位置、底框（預覽和匯出 Premiere 用） */
  look?: ShortLook;
  /** 說明數字從哪裡來（顯示在斷句規則面板） */
  source?: string;
  /** 自動把字幕貼齊鏡頭切換；沒設定就是開（見 autoCutAlignOf） */
  autoCutAlign?: boolean;
};

/** 這個風格要不要自動對齊鏡頭：長片、短片都預設開（Leon 2026-12-22：自動分析、自動套用），可以在規則裡關掉 */
export const autoCutAlignOf = (p: Pick<Preset, "autoCutAlign">): boolean => p.autoCutAlign ?? true;

export type MalayRules = {
  /** 最多幾個字元（含空格） */
  maxChars: number;
  /** 每秒字元數：目標和上限 */
  cpsTarget: number;
  cpsMax: number;
  /** 停留很短的句子至少給幾個字元（照每秒上限算會短到寫不下意思） */
  minChars?: number;
  /** 給翻譯模型的馬來文規則，一行一條 */
  rules: string[];
  /** 馬來文的人稱和語體，沒設定就用正式（saya／awak／kamu semua） */
  register?: MalayRegister;
  /** 一句話被切成好幾句字幕時，後半句的馬來文開頭用小寫（專有名詞除外） */
  contLower?: boolean;
};

/** 馬來文人稱和語體：正式用 saya／awak／kamu semua，口語用 aku／kau／korang */
export type MalayRegister = "formal" | "casual";
export const MALAY_REGISTERS: { value: MalayRegister; label: string; prompt: string }[] = [
  {
    value: "formal",
    label: "正式：saya／awak／kamu semua",
    prompt:
      "人稱和語體用正式說法：「我」寫 saya，「我們」寫 kami（包含聽的人時寫 kita），對一個人說「你」寫 awak，對一群人說「你們」寫 kamu semua，「他／她」寫 dia，「他們」寫 mereka。不要用 aku、kau、korang、kitorang、diorang、dorang 這些很口語的人稱，也不要用 gila 當「很」。句子還是要自然好懂，不用寫得像公文。",
  },
  {
    value: "casual",
    label: "口語：aku／kau／korang",
    prompt:
      "人稱和語體用馬來西亞年輕人平常講話的口語：「我」寫 aku，「你」寫 kau，「你們」寫 korang，「我們」寫 kitorang，「他們」寫 diorang。不要罵人的字眼。",
  },
];
export const registerOf = (m?: Pick<MalayRules, "register">): MalayRegister => (m?.register === "casual" ? "casual" : "formal");

export const CCY_MALAY_RULES: string[] = [
  "寫意思，不逐字翻譯；用馬來西亞人平常講話的自然說法。",
  "每句開頭大寫（一句話被切成好幾句字幕時，後半句照句子中間的寫法），句尾不加句號，也不留空格。",
  "句子中間不用逗號、句號，停頓用一個空格。",
  "中文是問句，馬來文也用半形問號 ?，兩行要一致。",
  "引用別人的話用 “ ”，例如 “Tak apa”。",
  "統一用 saja，不用 sahaja 或 saje。",
  "金額寫 RM8（RM 和數字之間不加空格），範圍寫 RM5 hingga RM8；時間「四點」寫 pukul empat。",
  "太長時依序縮短：先刪不影響意思的字（Saya rasa、Lepas itu、juga），再換成較短的說法。",
];

/** CCY 的寫法和斷句：長片、從長片剪出來的節目短片共用 */
const CCY_STYLE = {
  maxChars: 14,
  idealChars: 7,
  maxDuration: 3.5,
  minDuration: 0.8,
  hardGap: 0.6,
  fillGap: 0.6,
  punct: "ccy",
  aiRules: [
    "每句一行，中文 5 到 10 字為主，最多 14 個字；一個英文單字或一組數字算一個字。",
    "跟著說話的停頓切，一句只講一個意思；不要把一個詞、人名或金額拆開。",
    "換人說話就換一句，不把兩個人的話放在同一句。",
    "照說話的方式寫，保留口語和語助詞，例如「啦、耶、叻、咩、咯」。",
    "停頓用一個半形空格，例如「對 而且很熱」；問句一律用全形？，陳述句不加標點。",
    "中文和英文、數字之間加一個空格，例如「搭 LRT 可以嗎？」；金額寫 RM8，RM 和數字之間不加空格，範圍寫「RM5 到 RM8」。",
    "用繁體字，寫「什麼」「那麼」「禮券」，不寫「什麽」「那麽」「禮劵」。",
    "只有「嗯、哦、對」的句子，沒有笑點或反應作用就刪掉（delete）；有反應作用的（例如「蛤？」）保留。",
    "同一個詞或短語連講兩三次（例如「好吃 好吃」「快點快點快點」「對對對」），只寫一次。",
    "中文的行裡夾的英文或馬來文一般詞語，寫成中文意思（例如 weekend 寫「週末」、parking 寫「停車場」）；人名、品牌、節目名、LRT、OK 和 RM 金額照原文。",
  ],
  judgeRules: [
    "同一個詞或短語連講兩三次（例如「好吃 好吃」「快點快點快點」「對對對」），只寫一次。",
    "口吃、講到一半改口再重講的（例如「因為我的 我的朋友」「其實有 我有 我有試過」），只寫最後講完整的那一次。",
    "保留口語和語助詞，例如「啦、耶、叻、咩、咯」，不要改成書面語。",
  ],
  collapseRepeats: true,
  houseBreaks: true,
  aiExample: {
    input: "對而且好熱我們馬來人就不介意曬黑又怎樣你最喜歡哪一站我們一起搭LRT過去好不好",
    output: ["對 而且好熱", "我們馬來人就不介意", "曬黑又怎樣", "你最喜歡哪一站？", "我們一起搭 LRT 過去", "好不好？"],
  },
  rules: ["中文 5–10 字為主，最多 14 字", "每句最短 0.8 秒", "停頓用空格，問句用全形？", "中英數之間空一格，RM8 不空格", "馬來文最多 50 字元、每秒 24（上限 35）"],
  // 2026-12-22 量過兩集定稿 2,524 句：長度 95% 在 49 字元內、每秒 90–95% 在 33–39 字元內。
  // 以前照一般標準設 42 字元、每秒 20，定稿有一半超過，AI 為了縮短把意思刪掉；放寬後和定稿的字元差異從約 42% 降到 33%
  malay: { maxChars: 50, cpsTarget: 24, cpsMax: 35, minChars: 24, rules: CCY_MALAY_RULES, register: "formal", contLower: false },
  // 「網路」以後是剪輯組《SRT SOP》的統一用詞（2026-12-09 版）。中間是 CCY 定稿的固定寫法（2026-12-21 對過兩集、2,500 多句）：語助詞寫「哦、咯、呢」。
  // 「您、妳」一律寫「你」：審片的人講過，101 份定稿「您」一次都沒有、「妳」只有 2 份（2026-12-23）
  // 「他、她、它」不統一：原本照那兩集一律換成「他」，2026-12-22 對過 11 集長片、82 支短片的定稿，女生寫「她」、東西寫「它」才是多數，那兩集是例外（規則寫在 compose.ts 第 8 條）
  variants: ["什麽=什麼", "那麽=那麼", "禮劵=禮券", "无聊=無聊", "甚麼=什麼", "牠=它", "喔=哦", "囉=咯", "咧=呢", "豔=艷", "嚐=嘗", "叁巴=參巴", "叁峇=參巴", "參峇=參巴", "網路=網絡", "視頻=影片", "青色=綠色", "身分=身份", "幼稚園=幼兒園", "姊=姐", "兇=凶", "觀衆=觀眾", "抽煙=抽菸", "發布=發佈", "咖喱=咖哩", "榴蓮=榴槤", "您=你", "妳=你"].join("\n"),
  fillers: ["嗯", "哦", "對", "喔", "噢"],
} satisfies Partial<Preset>;

export const PRESETS: Preset[] = [
  {
    id: "ccy-long",
    writing: "ccy",
    kind: "long",
    label: "CCY 長影片",
    desc: "中文在上、馬來文在下；中文最多 14 字、停頓用空格、問句用全形？",
    ...CCY_STYLE,
    aiStyle: "youtube",
  },
  {
    id: "long",
    kind: "long",
    label: "一般長影片",
    desc: "YouTube、課程：句子完整、保留標點",
    maxChars: 16,
    idealChars: 11,
    maxDuration: 6,
    minDuration: 0.6,
    hardGap: 0.8,
    fillGap: 0.3,
    punct: "keep",
    aiBreaks: true,
    aiStyle: "youtube",
    aiRules: ["每行字幕不超過 16 個中文字。", "請依照語氣和語意進行換行。"],
    aiExample: {
      input: "今天我想跟大家聊一下關於人工智慧的發展其實最近這幾年AI的進步真的非常快從語音辨識到圖像生成每一個領域都有突破性的變化",
      output: ["今天我想跟大家聊一下", "關於人工智慧的發展", "其實最近這幾年", "AI的進步真的非常快", "從語音辨識到圖像生成", "每一個領域都有突破性的變化"],
    },
    rules: ["每句最多 16 個字", "每句最長 6 秒", "保留標點"],
  },
  {
    id: "short-creative",
    kind: "short",
    label: "創作短片",
    pickLabel: "創作短片",
    desc: "小字寫對白加黃色大字打重點；小字一行最多 12 字、不加標點、中英文之間不空格",
    source: "照《短影片字幕標準》（2026-12-20）。小字 54 px（畫面寬 5%）、中心 y 1400；大字 120–170 px 先取 140 px、中心 y 1250。全部可以改。",
    maxChars: 12,
    idealChars: 7,
    maxDuration: 3,
    minDuration: 0.6,
    hardGap: 0.4,
    fillGap: 0.3,
    punct: "none",
    houseBreaks: true,
    aiBreaks: true,
    aiStyle: "tiktok",
    aiRules: [
      "小字一行，5 到 10 字為主，最多 12 個字；超過就拆成兩句。",
      "跟著說話的停頓切，不等整句講完；不要把一個詞拆開，例如「氣泡水」不能斷成「氣泡／水」。",
      "小字不加任何標點，停頓靠換下一句。",
      "照說話的方式寫，保留「啊、哦、呢、吧」和馬來西亞華語的說法，例如「你給多一個機會」。",
      "中英文之間不加空格，例如「很OK」；品牌名照官方大小寫；年代和數字用阿拉伯數字，例如「00後」「0糖」。",
      "全片用繁體字，統一寫「為」，不用「爲」。",
    ],
    aiExample: {
      input: "其實我覺得它喝起來就有一點海鹽的味道然後喝了過後就是很解渴啊你們覺得呢",
      output: ["其實我覺得", "它喝起來就有一點海鹽的味道", "然後喝了過後", "就是很解渴啊", "你們覺得呢"],
    },
    rules: ["小字一行最多 12 字", "每句最短 0.6 秒", "不加標點", "中英文之間不空格"],
    variants: ["爲=為", "你们=你們", "们=們", "个=個", "员=員", "够=夠", "没=沒", "盐=鹽", "過后=過後", "什麽=什麼"].join("\n"),
    look: CREATIVE_LOOK,
  },
  {
    id: "short-show",
    writing: "ccy",
    kind: "short",
    label: "節目短片",
    pickLabel: "節目短片",
    desc: "從 CCY 長片剪出來的：寫法、斷句、馬來文都照 CCY 長影片，字的大小和位置照短片",
    source:
      "寫法和斷句照兩集 CCY 定稿：從兩集各剪三段一分鐘來比，和定稿的字差從 18.8% 降到 11.6%（2026-12-22）。字級和位置量自最近 10 支節目短片的截圖，數字會有幾 px 誤差：字約佔畫面寬 4.3%（46 px）；中心在由上往下約 64%（y 1229）；底框不固定。全部可以改。",
    ...CCY_STYLE,
    aiStyle: "tiktok",
    look: SHOW_LOOK,
  },
];

/** 內建的預設值（沒有使用者的修改） */
export function basePreset(id: PresetId): Preset {
  const nid = normalizePresetId(id) ?? DEFAULT_PRESET;
  return PRESETS.find((p) => p.id === nid) ?? PRESETS[0];
}

/** 這個風格的短影片畫面風格；長影片回傳 null */
export const shortStyleOf = (p: Preset): ShortStyleId | null => p.look?.style ?? null;

/** 使用者可以在網頁上改的斷句規則 */
export type PresetEdits = Partial<Pick<Preset, "maxChars" | "maxDuration" | "minDuration" | "hardGap" | "fillGap" | "punct" | "aiRules" | "variants" | "fillers" | "autoCutAlign">> & {
  malay?: Partial<MalayRules>;
  /** 短影片的畫面數字（字級、位置、底框） */
  look?: Partial<Omit<ShortLook, "style">>;
};

const editKey = (id: string) => `atsub.presetEdits.${id}`;

export function loadPresetEdits(id: PresetId): PresetEdits {
  migrateLegacyKey(id, editKey);
  try {
    const v = JSON.parse(localStorage.getItem(editKey(id)) ?? "null") as PresetEdits | null;
    if (v && typeof v === "object") return dropOldPronouns(id, v);
  } catch {
    // 用預設值
  }
  return {};
}

/**
 * 改過用字表的人，存的是整張舊表，裡面有「她=他、它=他、牠=他」（2026-12-22 拿掉的預設）。
 * 三條都在就是舊的預設，拿掉一次；之後自己再加回來的照留。
 */
function dropOldPronouns(id: PresetId, e: PresetEdits): PresetEdits {
  const done = `${editKey(id)}.pronouns`;
  const old = ["她=他", "它=他", "牠=他"];
  const lines = e.variants?.split("\n") ?? [];
  if (localStorage.getItem(done) || !old.every((o) => lines.some((l) => l.replace(/\s/g, "") === o))) return e;
  const next = { ...e, variants: lines.filter((l) => !old.includes(l.replace(/\s/g, ""))).join("\n") };
  localStorage.setItem(done, "1");
  localStorage.setItem(editKey(id), JSON.stringify(next));
  return next;
}

export function savePresetEdits(id: PresetId, e: PresetEdits | null) {
  try {
    if (e && Object.keys(e).length) localStorage.setItem(editKey(id), JSON.stringify(e));
    else localStorage.removeItem(editKey(id));
  } catch {
    // 存不了就算了
  }
}

/** 斷句風格：內建的預設值加上使用者的修改 */
export function getPreset(id: PresetId): Preset {
  const base = basePreset(id);
  const e = loadPresetEdits(id);
  if (!Object.keys(e).length) return base;
  const maxChars = e.maxChars ?? base.maxChars;
  const malay = base.malay && { ...base.malay, ...e.malay };
  const look = base.look && { ...base.look, ...e.look, style: base.look.style };
  if (malay) malay.rules = e.malay?.rules?.some((r) => r.trim()) ? e.malay.rules.map((r) => r.trim()).filter(Boolean) : base.malay!.rules;
  const p: Preset = {
    ...base,
    ...e,
    malay,
    look,
    aiRules: e.aiRules?.some((r) => r.trim()) ? e.aiRules.map((r) => r.trim()).filter(Boolean) : base.aiRules,
    idealChars: e.maxChars ? Math.max(3, Math.round(maxChars * (base.idealChars / base.maxChars))) : base.idealChars,
  };
  p.rules = [
    `每句最多 ${p.maxChars} 字`,
    `每句 ${p.minDuration}–${p.maxDuration} 秒`,
    PUNCT_RULE[p.punct],
    p.fillGap > 0 ? `停頓不到 ${p.fillGap} 秒就一句接一句` : "句子之間保留停頓",
    ...(p.malay ? [`馬來文最多 ${p.malay.maxChars} 字元、每秒 ${p.malay.cpsTarget}（上限 ${p.malay.cpsMax}）`] : []),
  ];
  return p;
}

const PUNCT_RULE: Record<PunctMode, string> = {
  ccy: "停頓用空格，問句用全形？",
  none: "不加標點，中英文之間不空格",
  basic: "拿掉句尾標點",
  keep: "保留標點",
};

/** 風格說明裡只管斷句、長短的規則：寫字幕時句子已經切好，不用送 */
const BREAK_RULE = /每行|每句|每個畫面|一行|換行|斷句|斷開|字以內|個字|個中文字/;
/** 寫字幕、判斷時要照的寫法規則：有專用的用專用的，沒有就用風格說明裡和斷句無關的那幾條 */
export function wordingRules(p: Preset): string[] {
  const builtIn = new Set(basePreset(p.id).aiRules);
  const own = p.aiRules.filter((r) => !builtIn.has(r));
  // 使用者自己加的、改過的一律送
  return [...(p.judgeRules ?? p.aiRules.filter((r) => builtIn.has(r) && !BREAK_RULE.test(r))), ...own];
}

/** 一次寫定稿照哪一套寫法 */
/** 照 CCY 定稿寫的風格：CCY 長影片，和從長片剪出來的節目短片 */
export const isCcy = (id: PresetId | string | null | undefined): boolean => PRESETS.some((p) => p.id === id && p.writing === "ccy");
export const writingOf = (p: Pick<Preset, "writing">) => p.writing ?? ("general" as const);

export const presetsFor = (kind: VideoKind) => PRESETS.filter((p) => p.kind === kind);

/** 使用者可以在預覽時調的斷句參數 */
export type SegmentOptions = {
  maxChars: number;
  idealChars: number;
  maxDuration: number;
  minDuration: number;
  hardGap: number;
  fillGap: number;
  punct: PunctMode;
  /** 照 CCY 定稿的斷句習慣（Preset.houseBreaks；不是中文的影片不用） */
  houseBreaks?: boolean;
  /** AI 看過整段後建議的斷點：斷點後面那個字的開始時間（見 pipeline/breaks.ts）。只是加分，停頓、字數上限、不切開詞照舊 */
  aiBreaks?: ReadonlySet<number>;
  /** 沒問成的那幾段（秒）：裡面沒有建議不代表不用斷，照停頓和字數 */
  aiSkip?: [number, number][];
};

export function optionsFromPreset(p: Preset, sampleText = ""): SegmentOptions {
  const scale = sampleText && !isMostlyCjk(sampleText) ? 2.6 : 1;
  return {
    maxChars: Math.round(p.maxChars * scale),
    idealChars: Math.round(p.idealChars * scale),
    maxDuration: p.maxDuration,
    minDuration: p.minDuration,
    hardGap: p.hardGap,
    fillGap: p.fillGap,
    punct: p.punct,
    ...(p.houseBreaks && scale === 1 ? { houseBreaks: true } : {}),
  };
}

// ---------- 文字 ----------

const CJK_CLASS = "[\\u3400-\\u9fff\\uf900-\\ufaff]";

const LATIN_END = /[A-Za-z0-9'’]$/;
const LATIN_START = /^[A-Za-z0-9]/;

export function joinWords(a: string, b: string): string {
  if (!a) return b;
  if (LATIN_END.test(a) && LATIN_START.test(b)) return `${a} ${b}`;
  if (/[,.!?;:]$/.test(a) && LATIN_START.test(b)) return `${a} ${b}`;
  return a + b;
}

/** 字幕長度：中文一字算 1，英文等拼音文字約 2.6 個字母算 1，在中文字幕裡比較接近看起來的寬度 */
export function displayLength(s: string): number {
  const t = s.trim();
  // 中文字幕：一個英文單字或一組數字算一個字（長影片字幕標準）
  if (new RegExp(CJK_CLASS, "u").test(t)) {
    let n = 0;
    let inWord = false;
    for (const ch of t) {
      if (/[A-Za-z0-9'’.\-]/.test(ch)) {
        if (!inWord) n++;
        inWord = true;
        continue;
      }
      inWord = false;
      if (/[\s\p{P}\p{S}]/u.test(ch)) continue;
      n++;
    }
    return n;
  }
  // 純拼音文字的字幕：約 2.6 個字母算一個中文字的寬度
  let latin = 0;
  for (const ch of t) if (!/[\s\p{P}]/u.test(ch)) latin++;
  return Math.ceil(latin / 2.6);
}

/** 用字表：「錯=對」一行一組 */
export function variantPairs(text = ""): [string, string][] {
  return text
    .split("\n")
    .map((l) => l.split("="))
    .filter((p) => p.length === 2 && p[0].trim() && p[1].trim())
    .map((p) => [p[0].trim(), p[1].trim()] as [string, string]);
}

/** 用字表裡屬於「習慣寫法」的左邊：自動套用就好，人自己打的不算錯，交片前檢查不列出來 */
export const HABIT_VARIANTS = new Set(["牠", "喔", "囉", "咧"]);

export function applyVariants(text: string, pairs: [string, string][]): string {
  let t = text;
  for (const [from, to] of pairs) t = t.split(from).join(to);
  return t;
}

/** 依 preset 清理標點 */
export function cleanText(text: string, mode: PunctMode): string {
  // 數字裡的逗號和冒號（12,000、2:30）不是標點，先換成代號，清完再放回來
  return keepNumberMarks(text, (t) => cleanMarks(t, mode));
}

/** 清標點時保住數字裡的逗號和冒號（只有 12,000 和 2:30 這兩種） */
export function keepNumberMarks(text: string, clean: (t: string) => string): string {
  const held = text.replace(/(\d),(?=\d{3}(?!\d))/g, "$1\ue001").replace(/(\d):(?=\d{2}(?!\d))/g, "$1\ue002");
  return clean(held).replace(/\ue001/g, ",").replace(/\ue002/g, ":");
}

function cleanMarks(text: string, mode: PunctMode): string {
  let t = text.replace(/\s+/g, " ").trim();
  if (mode === "keep") return t;
  // 英文引號換成中文引號
  t = t.replace(/"([^"]*)"/g, "“$1”").replace(/「([^」]*)」/g, "“$1”");
  if (mode === "basic") {
    t = t.replace(/^[—–-]+\s*/, "").replace(/[，。,.、；;]+$/, "");
    return t.trim();
  }
  if (mode === "none") {
    // 全部拿掉：句中的停頓先換成空格，中文和英文、數字之間不留空格
    // 先拿掉原本中英文之間的空格，再把標點換成空格（標點的位置是說話的停頓，空格留著）
    t = t
      .replace(/^[—–\-]+\s*/, "")
      .replace(new RegExp(`(${CJK_CLASS})\\s+(?=[A-Za-z0-9])`, "gu"), "$1")
      .replace(new RegExp(`([A-Za-z0-9])\\s+(?=${CJK_CLASS})`, "gu"), "$1")
      .replace(/[，、；：,;:。！!…～~？?]+|\.(?:\s*\.)+|[—–]{2,}/g, " ")
      .replace(/(\D)\.(?=\s|$|[^\d])/g, "$1 ")
      .replace(/[“”"「」『』（）()【】《》]/g, "");
    return t.replace(/\s+/g, " ").trim();
  }
  // ccy：逗號、頓號換成空格，句號、驚嘆號、刪節號拿掉，問號統一成全形「？」，英文詞和中文之間空一格
  t = t
    .replace(/[，、；：,;:]+/g, " ")
    .replace(/[。！!…～~]+/g, " ")
    .replace(/(\D)\.(?=\s|$|[^\d])/g, "$1 ")
    .replace(/\s*[？?]+/g, "？")
    .replace(/？(?=\s*\S)/g, "？ ")
    .replace(/^[—–\-]+\s*/, "")
    .replace(/[（）()【】《》]/g, "")
    .replace(new RegExp(`(${CJK_CLASS})([A-Za-z])`, "gu"), "$1 $2")
    .replace(new RegExp(`([A-Za-z][A-Za-z0-9.]*)(${CJK_CLASS})`, "gu"), "$1 $2")
    // 金額：RM 和數字之間不加空格
    .replace(/\bRM\s+(?=\d)/g, "RM")
    // 數字和中文之間空一格
    .replace(new RegExp(`(${CJK_CLASS})(\\d)`, "gu"), "$1 $2")
    .replace(new RegExp(`(\\d)(${CJK_CLASS})`, "gu"), "$1 $2");
  return t.replace(/\s+/g, " ").trim();
}

// ---------- 規則斷句 ----------

const SENTENCE_END = /[。！？!?…]$/;
const COMMA_END = /[，、；：,;:]$/;
const PARTICLE_END = /[了嗎吧啊嘛呢啦喔哦呀耶唷]$/;
// 沒有停頓時的小提示：介系詞前面、「覺得」「知道」後面比較適合斷
const BEFORE_WORDS = /^(在|跟|和|從|把|被|給|讓|像|來到)/;
const AFTER_WORDS = ["覺得", "知道", "以為", "發現", "認為", "希望", "就是說"];
const STARTERS = ["然後", "所以", "因為", "可是", "但是", "就是", "其實", "如果", "而且", "那", "還是", "不過", "像是", "結果", "後來"];

type Tok = { text: string; start: number; end: number; lineStart?: true };

function tokText(toks: Tok[]): string {
  return toks.reduce((s, t) => joinWords(s, t.text), "");
}

/** 句子裡有明顯停頓（沒有標點）時補一個空格，和 CCY 用空格代替逗號的習慣一樣 */
function spokenText(toks: Tok[]): string {
  let out = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (i > 0 && t.start - toks[i - 1].end >= 0.3 && !/[\s\p{P}]$/u.test(out) && !/^[\p{P}]/u.test(t.text)) out += " ";
    out = out.endsWith(" ") ? out + t.text : joinWords(out, t.text);
  }
  return out;
}

/** 斷在 i（toks[i-1] 和 toks[i] 之間）的分數，越高越適合斷 */
function boundaryScore(toks: Tok[], i: number): number {
  const prev = toks[i - 1];
  const next = toks[i];
  const gap = Math.max(0, next.start - prev.end);
  let s = Math.min(gap, 1) * 12;
  if (SENTENCE_END.test(prev.text)) s += 6;
  else if (COMMA_END.test(prev.text)) s += 4;
  if (PARTICLE_END.test(prev.text.replace(/[\p{P}\s]+$/u, ""))) s += 1.5;
  const rest = toks[i].text + (toks[i + 1]?.text ?? "");
  if (STARTERS.some((w) => rest.startsWith(w))) s += 2;
  else if (BEFORE_WORDS.test(rest)) s += 0.6;
  const before = (toks[i - 2]?.text ?? "") + prev.text;
  if (AFTER_WORDS.some((w) => before.endsWith(w))) s += 0.6;
  // 英文詞和中文的交界是自然的斷點（「Amy｜你最喜歡哪一家」）
  if ((LATIN_END.test(prev.text) && !LATIN_START.test(next.text)) || (!LATIN_END.test(prev.text) && LATIN_START.test(next.text))) s += 1;
  // 不要把英文單字或數字切開
  if (LATIN_END.test(prev.text) && LATIN_START.test(next.text) && gap < 0.15) s -= 3;
  if (/\d$/.test(prev.text) && /^\d/.test(next.text)) s -= 5;
  return s;
}

/** 兩個拉丁字母單字之間停頓不到這麼久，算同一個英文或馬來文片語，不在中間斷 */
const LATIN_PHRASE_GAP = 1;

let segmenter: Intl.Segmenter | null | undefined;
/** 哪些位置（第 i 個和前一個之間）在中文詞的中間 */
function insideWords(texts: string[]): number[] {
  if (segmenter === undefined) segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh-Hant", { granularity: "word" }) : null;
  if (!segmenter) return [];
  const startOf = new Map<number, number>();
  let joined = "";
  texts.forEach((t, i) => {
    startOf.set(joined.length, i);
    joined += t;
  });
  const out: number[] = [];
  for (const w of segmenter.segment(joined)) {
    if (w.segment.length < 2 || !/^[\u3400-\u9fff]+$/.test(w.segment)) continue;
    for (let k = 1; k < w.segment.length; k++) {
      const i = startOf.get(w.index + k);
      if (i !== undefined && i > 0) out.push(i);
    }
  }
  return out;
}

/**
 * 每個斷點不該斷的程度（扣分）：中文詞的中間、兩個英文或馬來文單字之間（例如 "where should we" ／ "go for dinner"）、
 * 或專有名詞（人名、站名、節目名）的中間。0 是可以斷。
 */
export function lockedBoundaries(toks: { text: string; start: number; end: number; speaker?: string }[], protect: string[] = []): number[] {
  const lock = toks.map(() => 0);
  lock.push(0);
  // 兩個字的說話者不同：一定不是同一個片語或名字，這裡不鎖
  const speakerChange = (i: number) => !!toks[i].speaker && !!toks[i - 1].speaker && toks[i].speaker !== toks[i - 1].speaker;
  for (let i = 1; i < toks.length; i++) {
    const gap = toks[i].start - toks[i - 1].end;
    if (LATIN_END.test(toks[i - 1].text) && LATIN_START.test(toks[i].text) && gap < LATIN_PHRASE_GAP && !speakerChange(i)) lock[i] = 8;
  }
  // 中文詞的中間（「馬來｜人」「你｜們」「不回｜來」）：用瀏覽器內建的斷詞找；沒有這個功能的環境就不鎖
  for (const i of insideWords(toks.map((t) => t.text))) if (!speakerChange(i)) lock[i] = Math.max(lock[i], 6);
  const norm = (t: string) => t.replace(/\s+/g, "").toLowerCase();
  const offs: number[] = [];
  let joined = "";
  for (const t of toks) {
    offs.push(joined.length);
    joined += norm(t.text);
  }
  for (const term of new Set(protect.map(norm).filter((t) => t.length >= 2))) {
    for (let at = joined.indexOf(term); at !== -1; at = joined.indexOf(term, at + 1)) {
      for (let i = 1; i < toks.length; i++) if (offs[i] > at && offs[i] < at + term.length && !speakerChange(i)) lock[i] = Math.max(lock[i], 10);
    }
  }
  return lock;
}

// CCY 定稿的斷句習慣（2026-12-21 從兩集定稿、2,500 多句數出來的）：正的是常斷，負的是幾乎不斷，數字是程度。
// 用一集數出來的習慣去斷另一集，兩個方向都比只看停頓準（F 分數 77 → 84、89 → 92）。
const BREAK_AFTER: [number, string][] = [
  [-3, "一不也什但你其參可喜因如己很我所朋東椰沒然知自這那馬"],
  [-2, "且之五今們全兩前剛加十印又只哪四地大太女媽它完就帶怎感應才拿接放更最本每江海漿為特現男當直真第等約而華蠻認跟較還部都魷"],
  [-1, "上中乾仁介他任何借像價再原另各同和回國在基夜夠夯婆學安實專希常幫平幾待後從想成或找承把披拉整新明普有果比活清準炒炸燒爆牛用發確神禮答給統經罷聚能蕹要覺請讓購超軟送進遊長開關雜難預願高黃默"],
  [1, "下仔份備包千友奇婚少巴思戲拜方日服樣法生種菜薩說貴車辣道間集飯餐香鹹麽"],
  [2, "了係候劵動受叻喂喔嘛子對杯格水瓜蛤西話誰諾講轉錢門面"],
  [3, "吧呢咯哇哦啊啦嗎嗯噢欸耶誒"],
];
const BREAK_BEFORE: [number, string][] = [
  [-3, "下了以個們出友啦嗎子家實己巴後得朋東果樣漿的種覺話較道麼"],
  [-2, "上且些人仔便候做備分前加受叻吃吧呢咯哪問嘛回地多天媽定少常度心意才於早時次煮物生用知禮程算經能蠻行裡西解該認說講起辣送邊部錢門間面食飯餐魚點"],
  [-1, "之事什介件份何係借價再冷別到劵動又合名味啊在外夜奇始婆婚存完專希平年底廟思情感懂戲找承把拜排接方族日會月服望杯格椰檔歡氣法泡活清為爆特理瓜甜發皮目神答節給統罷者聚肉茶著蕹薩蜜表要見試諾象貴購車軟進遊過重集雜難預願香體高鮮麽黃黑默"],
  [1, "他印原只可各大就帶或明沒真確第豬這還那長馬"],
  [2, "你其哦喂噢如它我欸而蛤"],
  [3, "但哇嗯因對所然等誒"],
  // 數字前面不斷：「花了五十塊」「有三個」
  [-3, "一二兩三四五六七八九十百千幾半"],
];
const habitTable = (t: [number, string][]) => new Map(t.flatMap(([n, chars]) => [...chars].map((c) => [c, n] as [string, number])));
const AFTER_HABIT = habitTable(BREAK_AFTER);
const BEFORE_HABIT = habitTable(BREAK_BEFORE);
/** 習慣的比重、多一句的代價、離理想字數每差一個字的代價 */
const HABIT = { weight: 0.6, perCue: 4, perChar: 0.3, tooShort: 4 };
/**
 * AI 建議的斷點加多少分、沒建議的扣多少分；閃過去的短句扣多少分。
 * pause：AI 沒說要斷的地方，停頓要這麼久才硬切（「這條裙子很…美」是一句話，中間想了一下）
 */
const AI_BREAK = { hit: 4, miss: 2, flash: 4, pause: 0.9 };
const HANGING = /(?:[的地得把被比跟和與很]|(?<![現正實存不])在|(?<![就但還可也不])是)$/;
const NEW_LINE = /^[我你他她它這那就也還都但所因然其如而不]/;
/**
 * 第 i 個字前面斷開有多怪（要扣幾分），講話有停就不算：
 * 下一行用「的、了、嗎」開頭最怪；上一行停在「的、在、跟」這些後面還有東西的字，下一個字又不像新的一句，也怪。
 */
export function hangs(ws: { text: string; start: number; end: number }[], i: number): number {
  if (ws[i].start - ws[i - 1].end >= 0.18) return 0;
  const next = ws[i].text.trim();
  if (/^[的了嗎吧呢啦喔哦耶]/.test(next)) return 4;
  return HANGING.test((ws[i - 2]?.text.trim() ?? "") + ws[i - 1].text.trim()) && !NEW_LINE.test(next) ? 1.5 : 0;
}

function habitScore(prev: string, next: string): number {
  const a = [...prev.replace(/[\p{P}\s]+$/u, "")].pop() ?? "";
  const b = [...next.replace(/^[\p{P}\s]+/u, "")][0] ?? "";
  return HABIT.weight * ((AFTER_HABIT.get(a) ?? 0) + (/[A-Za-z]/.test(b) ? 2 : /\d/.test(b) ? -3 : (BEFORE_HABIT.get(b) ?? 0)));
}

/** 照定稿的習慣斷句：整段一起算，找總分最高的切法（不像 splitSpan 從左到右一刀一刀切） */
const skipped = (o: SegmentOptions, t: number) => !!o.aiSkip?.some(([a, b]) => t >= a && t <= b);
/**
 * 轉錄自己分好一句一句的（Whisper，Word.lineStart）：逐字時間看不出停頓，靠它知道哪裡是一句的開頭。
 * CCY 這種短句風格直接照它切，裡面不再多切（miss）；一行比較長的風格只加分（hit），可以把兩句併成一行。
 * 兩集整集和定稿比，斷點 F 56／52 → 76／78（ElevenLabs 約 76）。
 */
const OWN_LINE = { hit: 4, miss: 4 };
/** 這份逐字稿有沒有分好的句子；平均一句比兩行還長的（不是照字幕的長度分的）只拿來加分 */
function ownLines(toks: Tok[], o: SegmentOptions): "cut" | "hint" | null {
  const n = toks.filter((t) => t.lineStart).length;
  if (!n) return null;
  const all = toks.reduce((s, t) => s + displayLength(t.text), 0);
  return o.houseBreaks && all / (n + 1) <= o.maxChars ? "cut" : "hint";
}
function splitByHabit(toks: Tok[], o: SegmentOptions, out: Tok[][], lock: number[], own: "cut" | "hint" | null = null) {
  const n = toks.length;
  const pre = [0];
  for (const t of toks) pre.push(pre[pre.length - 1] + displayLength(t.text));
  const best: number[] = new Array(n + 1).fill(-Infinity);
  const from: number[] = new Array(n + 1).fill(0);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    const ai = !o.aiBreaks || j === n || skipped(o, toks[j].start) ? 0 : (o.aiBreaks.has(toks[j].start) ? AI_BREAK.hit : -AI_BREAK.miss) - hangs(toks, j);
    const habit = o.houseBreaks && j < n ? habitScore(toks[j - 1].text, toks[j].text) : 0;
    const line = !own || j === n ? 0 : toks[j].lineStart ? OWN_LINE.hit : own === "cut" ? -OWN_LINE.miss : 0;
    const cut = j < n ? boundaryScore(toks, j) + habit + ai + line - lock[j] : 0;
    for (let i = j - 1; i >= 0; i--) {
      const len = pre[j] - pre[i];
      if (j - i > 1 && (len > o.maxChars || toks[j - 1].end - toks[i].start > o.maxDuration)) break;
      // AI 會把「快點快點快點」一個一個拆開：停留不到最短時間的，併回去
      const flash = o.aiBreaks && j - i < n && (j < n ? toks[j].start : toks[j - 1].end) - toks[i].start < o.minDuration ? AI_BREAK.flash : 0;
      const v = best[i] + cut - HABIT.perCue - Math.abs(len - o.idealChars) * HABIT.perChar - (len < 2 && n > 1 ? HABIT.tooShort : 0) - flash;
      if (v > best[j]) {
        best[j] = v;
        from[j] = i;
      }
    }
  }
  const cuts: number[] = [];
  for (let j = n; j > 0; j = from[j]) cuts.unshift(j);
  let a = 0;
  for (const j of cuts) {
    out.push(toks.slice(a, j));
    a = j;
  }
}

/** 找一個兩邊都至少 3 個字、而且有停頓或標點的斷點；沒有就回傳 -1 */
function softBreak(toks: Tok[], a: number, pre: number[], lock: number[]): number {
  const n = toks.length;
  let best = -1;
  let bestScore = 2.5;
  for (let i = a + 1; i < n; i++) {
    if (pre[i] - pre[a] < 3 || pre[n] - pre[i] < 3 || lock[i] > 0) continue;
    const score = boundaryScore(toks, i) - (STARTERS.some((w) => (toks[i].text + (toks[i + 1]?.text ?? "")).startsWith(w)) ? 2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * 在一個段落裡從左到右切句：每次在「不超過上限」的範圍內，找分數最高的斷點。
 * 分數看停頓、標點、虛詞、連接詞，也看長度是否接近理想字數、剩下的會不會太短。
 */
function splitSpan(toks: Tok[], o: SegmentOptions, out: Tok[][], lock: number[] = lockedBoundaries(toks)) {
  const n = toks.length;
  const pre = [0];
  for (const t of toks) pre.push(pre[pre.length - 1] + displayLength(t.text));
  let a = 0;
  while (a < n) {
    const total = pre[n] - pre[a];
    const dur = toks[n - 1].end - toks[a].start;
    if (total <= o.maxChars && dur <= o.maxDuration) {
      // 放得下，但偏長、中間又有明顯的停頓或逗號，就照停頓再切一次（CCY 字幕大多 4–11 字）
      const soft = total >= o.idealChars * 1.7 ? softBreak(toks, a, pre, lock) : -1;
      if (soft === -1) {
        out.push(toks.slice(a));
        return;
      }
      out.push(toks.slice(a, soft));
      a = soft;
      continue;
    }
    let best = -1;
    let bestScore = -Infinity;
    for (let i = a + 1; i < n; i++) {
      const left = pre[i] - pre[a];
      const leftDur = toks[i - 1].end - toks[a].start;
      if ((left > o.maxChars || leftDur > o.maxDuration) && best !== -1) break;
      const right = pre[n] - pre[i];
      let score = boundaryScore(toks, i) - lock[i];
      if (left < 2) score -= 6;
      if (right < 2) score -= 6;
      else if (right < o.idealChars * 0.5) score -= 3;
      score -= Math.abs(left - o.idealChars) * 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best === -1) best = a + 1;
    out.push(toks.slice(a, best));
    a = best;
  }
}

/**
 * 把逐字時間切成字幕句：先在長停頓和句號切成段落，再在段落裡找最好的斷點。
 * protect：不要從中間切開的詞（專有名詞表、這集人名）。
 */
export function segmentWords(words: Word[], o: SegmentOptions, protect: string[] = []): Cue[] {
  return segmentSpans(words, o, protect).map(({ from: _, to: __, ...c }) => c);
}

/** 和 segmentWords 一樣，另外寫明每句是第幾個字到第幾個字（空白的字不算）。不能用時間回推：幾個人搶話時，好幾個字的時間會一樣 */
export function segmentSpans(words: Word[], o: SegmentOptions, protect: string[] = []): (Cue & { from: number; to: number })[] {
  const toks: Tok[] = words.map((w) => ({ text: w.text.trim(), start: w.start, end: Math.max(w.end, w.start), ...(w.lineStart ? { lineStart: w.lineStart } : {}) })).filter((w) => w.text);
  const own = ownLines(toks, o);
  // 說話者只拿來決定哪裡不鎖（換人的地方一定可以斷），斷句本身照舊看停頓和文字
  const spk = words.map((w) => ({ text: w.text.trim(), start: w.start, end: Math.max(w.end, w.start), speaker: (w as { speaker?: string }).speaker })).filter((w) => w.text);
  const lock = lockedBoundaries(spk, protect);
  const phrases: { toks: Tok[]; lock: number[] }[] = [];
  let cur: Tok[] = [];
  let curLock: number[] = [0];
  toks.forEach((t, k) => {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const gap = t.start - prev.end;
      // 英文片語、專有名詞中間的小停頓不算段落；停很久（一秒以上）還是要斷
      const thinking = !!o.aiBreaks && !o.aiBreaks.has(t.start) && gap < AI_BREAK.pause && !skipped(o, t.start);
      const hard = gap >= o.hardGap && !thinking && (lock[k] === 0 || gap >= LATIN_PHRASE_GAP);
      // 名字、專有名詞中間（lock 10）還是不切
      if (hard || (own === "cut" && t.lineStart && lock[k] < 10) || SENTENCE_END.test(prev.text)) {
        phrases.push({ toks: cur, lock: [...curLock, 0] });
        cur = [];
        curLock = [0];
      }
    }
    if (cur.length) curLock.push(lock[k]);
    cur.push(t);
  });
  if (cur.length) phrases.push({ toks: cur, lock: [...curLock, 0] });

  const spans: Tok[][] = [];
  for (const p of phrases) {
    if (o.houseBreaks || o.aiBreaks || own) splitByHabit(p.toks, o, spans, p.lock, own);
    else splitSpan(p.toks, o, spans, p.lock);
  }
  let at = 0;
  const cues = spans
    .map((s) => ({ start: s[0].start, end: s[s.length - 1].end, text: cleanText(o.punct === "ccy" ? spokenText(s) : tokText(s), o.punct), from: at, to: (at += s.length) }))
    .filter((c) => c.text);
  return finishTimes(cues, o);
}

/** 整句時間（沒有逐字時間的服務）：只清理文字和時間 */
export function segmentSegments(segs: { text: string; start: number; end: number }[], o: SegmentOptions): Cue[] {
  return finishTimes(
    segs.map((s) => ({ start: s.start, end: s.end, text: cleanText(s.text, o.punct) })).filter((c) => c.text),
    o,
  );
}

/** 最短時間、補空檔、不重疊 */
export function finishTimes<T extends Cue>(cues: T[], o: Pick<SegmentOptions, "minDuration" | "fillGap"> & { maxDuration?: number }): T[] {
  const out = [...cues].sort((a, b) => a.start - b.start).map((c) => ({ ...c }));
  // 搶話的時候，轉錄服務會給前後兩句同一個開始時間：這句只會閃一下，還和下一句疊在一起。從前一句的尾巴讓半秒給它
  for (let i = 1; i + 1 < out.length; i++) {
    const [prev, c, next] = [out[i - 1], out[i], out[i + 1]];
    if (next.start - c.start < 0.1) c.start = Math.min(c.start, Math.max(prev.start + 0.5, next.start - 0.5));
  }
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const next = out[i + 1];
    let end = Math.max(c.end, c.start + o.minDuration);
    if (next) {
      if (o.fillGap > 0 && next.start - end <= o.fillGap) end = Math.max(end, Math.min(next.start, c.start + (o.maxDuration ?? Infinity)));
      end = Math.min(end, next.start);
    }
    if (end <= c.start) end = c.start + 0.05;
    // 前一句太短、讓不出時間：下一句晚一點點開始，不要疊著
    if (next && next.start < end) next.start = end;
    c.end = Math.round(end * 1000) / 1000;
    c.start = Math.round(c.start * 1000) / 1000;
  }
  return out;
}

// ---------- 給 AI 斷句的提示詞 ----------

export function presetAiPrompt(p: Preset, maxChars: number, extra: string): string {
  const rules = [...p.aiRules.map((r) => r.replace(/最多 \d+ 個字|不超過 \d+ 個(中文)?字/, (m) => m.replace(/\d+/, String(maxChars))))];
  let s =
    "你是一個專業的字幕編輯員。你的任務是將輸入的逐字稿重新斷句，使其符合字幕閱讀習慣。\n" +
    "規則：\n" +
    rules.map((r, i) => `${i + 1}. ${r}`).join("\n") +
    "\n" +
    `${rules.length + 1}. 重要：請嚴格保持輸入文本的原始字元（包括繁簡體），不要進行繁簡轉換，僅進行斷句。絕對不要改寫文字內容，不要刪減字，不要增加字（除了標點符號）。\n` +
    `${rules.length + 2}. 如果遇到語氣詞（如：啦、喔、耶），請保留。\n` +
    "5. 請以 JSON 格式輸出，將每行字幕放入 lines 陣列中。\n".replace(/^5/, String(rules.length + 3)) +
    "\n--- 範例 ---\n" +
    `輸入：${p.aiExample.input}\n` +
    `輸出：${JSON.stringify({ lines: p.aiExample.output }).replace(/,/g, ", ").replace(/:/g, ": ")}\n` +
    "--- 範例結束 ---";
  if (extra.trim()) s += `\n額外指令: ${extra.trim()}`;
  return s;
}

// ---------- 把轉錄結果變成字幕句 ----------

/** 只有整句時間時，把每句的字平均分到時間上，讓同一套斷句規則也能用 */
export function wordsFromSegments(segs: { text: string; start: number; end: number }[]): Word[] {
  const out: Word[] = [];
  for (const s of segs) {
    const toks = s.text.match(/[A-Za-z0-9'’.\-]+|\S/gu) ?? [];
    if (!toks.length) continue;
    const per = Math.max(0, s.end - s.start) / toks.length;
    toks.forEach((t, i) => out.push({ text: t, start: s.start + i * per, end: s.start + (i + 1) * per }));
  }
  return out;
}

export function buildPresetCues(result: { words: Word[]; segments: { text: string; start: number; end: number }[] }, o: SegmentOptions, protect: string[] = []): Cue[] {
  const words = result.words.length ? result.words : wordsFromSegments(result.segments);
  return segmentWords(words, o, protect);
}

export function parseSrtTime(t: string): number {
  const m = t.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0").slice(0, 3) / 1000;
}

/** 把 AI 斷好的句子（SrtItem）套上 preset 的標點和時間規則 */
export function finishAlignedCues(items: { start: string; end: string; text: string }[], o: SegmentOptions): Cue[] {
  return finishTimes(
    items.map((i) => ({ start: parseSrtTime(i.start), end: parseSrtTime(i.end), text: cleanText(i.text, o.punct) })).filter((c) => c.text),
    o,
  );
}

/** 把轉錄結果轉成 ExactSub 對齊用的格式 */
export function toAlignRaw(result: { words: Word[]; segments: { text: string; start: number; end: number }[]; text: string }): Record<string, unknown> {
  const words = result.words.length ? result.words : wordsFromSegments(result.segments);
  const last = words[words.length - 1];
  return { text: result.text || words.map((w) => w.text).join(""), words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), audio_duration: last ? last.end : null };
}

/** 合併兩句。all 是整份字幕：第二行接起來時看大小寫用 */
export function mergeCues(a: Cue, b: Cue, all?: Cue[]): Cue {
  const m: Cue = { start: a.start, end: Math.max(a.end, b.end), text: joinWords(a.text, b.text) };
  if (hasRows([a, b])) m.sub = joinSub(a.sub ?? "", b.sub ?? "", all);
  // 華馬混講：語言一樣就沿用；不一樣就跟比較長的那句，並標成要確認
  if (a.lang || b.lang) {
    if (a.lang === b.lang) Object.assign(m, { lang: a.lang, langUnsure: !!(a.langUnsure || b.langUnsure) });
    else Object.assign(m, { lang: a.text.length >= b.text.length ? (a.lang ?? b.lang) : (b.lang ?? a.lang), langUnsure: true });
  }
  return m;
}

/** 在第 at 個字的位置把一句拆成兩句，時間依字數比例分；有第二行的一起分 */
export function splitCue(c: Cue, at: number): [Cue, Cue] | null {
  const ch = [...c.text];
  if (at <= 0 || at >= ch.length) return null;
  const left = ch.slice(0, at).join("").trim();
  const right = ch.slice(at).join("").trim();
  if (!left || !right) return null;
  const part = displayLength(left) / Math.max(1, displayLength(left) + displayLength(right));
  const mid = Math.round((c.start + (c.end - c.start) * part) * 1000) / 1000;
  const lang = c.lang ? { lang: c.lang, langUnsure: c.langUnsure } : {};
  const sub = c.sub === undefined ? null : splitSub(c.sub, part);
  return [
    { start: c.start, end: mid, text: left, ...lang, ...(sub && { sub: sub[0] }) },
    { start: mid, end: c.end, text: right, ...lang, ...(sub && { sub: sub[1] }) },
  ];
}
