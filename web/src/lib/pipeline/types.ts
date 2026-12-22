// Audit 網頁版的核心資料：每句一筆。轉錄、對齊、找分歧、定案、翻譯、檢查都讀寫這份資料，SRT 只是最後的輸出。
// 自動存檔、紀錄、測試結果檔、評分工具都用這裡的型別，不要在別處另外定義一份。
// 這個檔案只放型別和不依賴瀏覽器的小工具，Node 命令列也能直接 import。

import type { OutLang } from "../output";

/** 一句講的是什麼語言 */
export type Lang = "zh" | "ms" | "en";

/** 各家在這份資料裡的代號（main 主稿、second 對照、third 第三家轉錄、fourth 看過前面幾家再重聽的模型，見 listen.ts） */
export type CandidateSource = "main" | "second" | "third" | "fourth";

/** 某一家在這句時間範圍內聽到的內容（按時間放進來，不按文字） */
export type Candidate = {
  source: CandidateSource;
  /** 服務代號，例如 elevenlabs、gemini、openai */
  provider: string;
  /** 模型名稱，例如 scribe_v3 */
  model: string;
  /** 原始文字（未統一繁簡、數字、標點） */
  text: string;
  /** 統一繁簡、數字、標點後用來比對的文字 */
  norm?: string;
  /** 服務給的語言（有的話） */
  lang?: Lang;
  /** 服務給的說話者編號（有的話） */
  speaker?: string;
  /**
   * 這份候選是怎麼放進這句的：word 用逐字時間、segment 用片段時間平均分給每個字、
   * text-match 用文字比對分配（只有整段文字時）、proportional 照時間比例硬分（文字比對不起來時，最不可靠）、
   * line 是模型聽這段聲音、照句子編號回答的（listen.ts）
   */
  timing?: "word" | "segment" | "text-match" | "proportional" | "line";
  /** 第三家整段都聽（不是只聽分歧片段） */
  full?: boolean;
  /** 這份候選裡只出現在給它的提示（名詞、背景）、其他家都沒有的詞（統一後的寫法） */
  hintOnly?: string[];
};

/** 這句為什麼要特別注意 */
export type LineFlag =
  | "diverge" // 各家說法差很多
  | "name" // 含人名
  | "number" // 含數字、金額、時間
  | "brand" // 含品牌、節目名
  | "punchline" // 可能是笑點、關鍵句
  | "foreign" // 講馬來文或英文
  | "novel" // 定案的字不在任何一家的候選裡
  | "hint-only" // 第三家寫出前兩家都沒有、只在提示裡出現的詞
  | "glossary" // 照名詞表改過
  | "short" // 太短
  | "long" // 太長
  | "speaker-change" // 句子中間換人說話
  | "lang-unsure"; // 分不出語言

/** 一句的狀態 */
export type LineStatus =
  | "auto" // 自動定案，沒有疑問
  | "needs_review" // 有疑問，預設套用定案但建議人看一下
  | "reviewed" // 人看過了
  | "marked"; // 人標記了「之後回來看」

export type Confidence = "high" | "medium" | "low";

/** 定案原文是誰決定的 */
export type Decision = {
  by: "main" | "opus" | "glossary" | "human";
  /** Opus 選的是哪一家的候選（選了合併或改寫時為 null） */
  picked?: CandidateSource | null;
  confidence: Confidence;
  reason?: string;
  /** Opus 建議、但程式沒有直接套用的寫法（例如只靠提示裡的詞才寫得出來），留給人決定 */
  proposed?: string;
};

/** 翻譯的一行 */
export type TranslatedLine = {
  text: string;
  /** 原文鎖定後又改過，這行需要更新 */
  stale?: boolean;
  /** 翻譯時有疑問（例如原文語意不通） */
  unsure?: string;
  /** 由哪個模型翻的 */
  model?: string;
};

/** 每句一筆資料 */
export type LineRecord = {
  /** 穩定的編號，例如 l0001；切開、合併時產生新編號 */
  id: string;
  start: number;
  end: number;
  /** 說話者編號（轉錄服務給的，例如 S1） */
  speaker?: string;
  /** 使用者指定的說話者名字 */
  speakerName?: string;
  candidates: Candidate[];
  /** 定案原文：照實際講的話（原話版，可能是華文、馬來文、英文混著） */
  source: string;
  lang?: Lang;
  decision?: Decision;
  flags: LineFlag[];
  status: LineStatus;
  /** 原文鎖定了才能翻譯 */
  locked?: boolean;
  /** 中文行（全中文版用）：講華文的句子等於原文；外語句是中文意思 */
  zh?: TranslatedLine | null;
  /** 馬來文行：講馬來文的句子等於原文；其他是翻譯 */
  ms?: TranslatedLine | null;
  /** 改原文前的版本（復原用） */
  before?: string;
  /** 人手標記的備註 */
  note?: string;
  /** 各家統一後的差異，0 一樣、1 完全不同（沒有第二家時不填） */
  diverge?: number;
  /** 每個旗標的白話原因，例如 name：「Dayana」只有一家寫出來 */
  flagNotes?: Partial<Record<LineFlag, string>>;
};

/** 一份工作（一集）的全部資料 */
export type Episode = {
  v: 1;
  /** 跑過哪些時間範圍（整集時為 null） */
  ranges: { start: number; end: number }[] | null;
  lines: LineRecord[];
  /** 中文行就是全中文版的定稿、人校對的是中文行（CCY 一次寫定稿）：翻譯從中文行翻，不從沒校對過的原話翻 */
  zhMain?: boolean;
  /** 第二行（LineRecord.ms）是哪種語言；沒有就是馬來文 */
  to?: OutLang;
  /** 翻過的其他語言：換語言時收起來，換回來不用重翻，人改過的也還在。每句的 id → 那句 */
  other?: Partial<Record<OutLang, Record<string, TranslatedLine & { from: string }>>>;
  /** 這集的名詞（名詞表加這集人名加腳本抽出的），送給轉錄和 Opus 的就是這份 */
  terms: string[];
  /** 腳本濃縮後的摘要（不是整份腳本） */
  scriptSummary?: string;
  /** 每個階段的輸入雜湊，改了名詞表只重跑受影響的階段 */
  stages?: Partial<Record<StageName, { hash: string; at: number }>>;
};

/** glossary 是名詞表的規則層（純程式，很快）；relisten 是第三家重聽分歧片段 */
export type StageName = "transcribe-main" | "transcribe-second" | "align" | "glossary" | "relisten" | "judge" | "lock" | "translate-zh" | "translate-ms" | "qc";

/** 用量清單的步驟：流程的各階段，加上開始前的腳本整理（不是流程階段，不算進階段紀錄） */
export type UsageStage = StageName | "script" | "breaks";

// ---------- 轉錄結果交給核心模組的格式 ----------

/** 一個字（或一個英文、馬來文單字）和它的時間 */
export type TimedWord = { text: string; start: number; end: number; speaker?: string; /** 轉錄自己分的一句從這裡開始（見 transcribe.ts 的 Word） */ lineStart?: true };
/** 一段話和它的時間（沒有逐字時間的服務） */
export type TimedSegment = { text: string; start: number; end: number; speaker?: string };

/**
 * 一家轉錄服務的結果。words 有就用逐字時間；沒有就用 segments；兩個都沒有只有 text 時，
 * 用文字比對分配到句子（見 align.ts）。
 */
export type SourceTranscript = {
  source: CandidateSource;
  provider: string;
  model: string;
  words: TimedWord[];
  segments: TimedSegment[];
  text: string;
};

/** 第三家只聽一小段（例如 5–10 秒）的結果：words 可以是空的，只有整段文字 */
export type ClipTranscript = {
  start: number;
  end: number;
  text: string;
  words?: TimedWord[];
  /** 送給第三家的提示詞（名詞、背景）；用來找只出現在提示裡的詞 */
  hints?: string[];
};

/** 結果檔（測試模式下載、命令列輸出、評分工具讀的都是這個） */
export type RunResult = {
  format: "subtitle-run";
  version: 1;
  appVersion: string;
  createdAt: string;
  sourceName: string;
  duration?: number;
  episode: Episode;
  /** 各服務實際用量和估算費用（不含任何 key）。script 是開始前用 AI 整理腳本（命令列的 --organize-script） */
  usage: { provider: string; model: string; stage: UsageStage; seconds?: number; inputTokens?: number; outputTokens?: number; costUsd?: number | null }[];
  settings: Record<string, unknown>;
};

export const emptyLine = (id: string, start: number, end: number): LineRecord => ({ id, start, end, candidates: [], source: "", flags: [], status: "auto" });

export const hasFlag = (l: LineRecord, f: LineFlag) => l.flags.includes(f);

export function addFlag(l: LineRecord, f: LineFlag): LineRecord {
  return l.flags.includes(f) ? l : { ...l, flags: [...l.flags, f] };
}

export const lineId = (n: number) => `l${String(n).padStart(4, "0")}`;
