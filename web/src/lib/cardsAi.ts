// 短影片字卡建議：校對之後另外請 Claude Opus 看一次整支短影片的字幕，
// 建議哪裡打黃色大字、大字出現時小字留不留、多人對話怎麼分角色、哪裡放花字。
// 只回傳建議（差異式，不重寫字幕），使用者在字卡步驟一條一條接受或刪掉。
// 節目短片只建議開場標題和少量重點字。
import { anthropicClient } from "./llm";
import { type BigUse, type Card, type Role, type VarietyType, RULES } from "./cards";
import { type ShortCue, hidesDialogByDefault, newCardId } from "./shortCards";
import { SHOW_SPEC, type ShortStyleId } from "./shortStyle";

export const CARDS_MODEL = "claude-opus-5-5";

/** 節目短片的重點字最多幾個 */
export const SHOW_MAX_EMPHASIS = 3;

export function cardsSystemPrompt(style: ShortStyleId, o: { terms?: string[]; extra?: string } = {}): string {
  const head = [
    `你是${style === "show" ? "節目短片" : "短影片"}的字卡編輯。輸入是一支短影片校對好的字幕，每行是「編號|開始秒-結束秒|字幕」。`,
    "請建議要加哪些字卡。只回傳建議，不要改字幕本身，也不要重寫整份字幕。",
  ];
  const creative = [
    "可以建議四種（type）：",
    "1. big（黃色大字）：打重點，最多 7 個字，可以改寫成更短的說法，但不要和同時出現的小字一模一樣。bigUse 選一種用法：",
    "   title 開場標題：前 2 秒丟出問題，最多 11 個字，可以用 \\n 分兩段；小字收起。",
    "   emotion 情緒句：反駁、驚訝、吐槽；小字收起。",
    "   complete 補完句子：小字停在關鍵字前，大字補上那個詞；小字保留。",
    "   summary 濃縮重點：把一段話收成一個賣點；小字保留。",
    "   cta 行動呼籲：請觀眾留言、購買、追蹤；小字保留。",
    "   dialog 填 hide（大字出現時小字收起）或 keep（小字保留），照上面的用法判斷。",
    "   anchor 填大字該出現的那個詞，一字不差照抄 from 那一行裡的字；大字在講到那個詞的瞬間出現，不要提早露出答案。從那行開頭就出現時填空字串。列舉賣點時每個賣點一張，逐個出現。",
    "2. role（角色分色）：只有兩人以上輪流說話、觀眾會分不清是誰時才用。from 到 to 這幾行是同一個人說的，role 填 host（主持人或主角）、second（第二人）、third（第三人）或 other（其他人）。同一個人全片用同一個角色，最多 3 個角色；只有一個人說話時不要建議。",
    "3. label（人物標籤）：每個角色第一次說話時加一張，text 寫名字或身分，2 到 3 個字，role 填這個角色。字幕裡聽不出名字時寫身分（例如「老闆」「店員」），sure 填 false。",
    "4. variety（綜藝花字）：只給笑點，全片最多 3 次。varietyType 填 reaction（反應，例如「蛤?!」）、aside（旁白吐槽，例如「老闆崩潰中」）或 inner（內心話，要加括號，例如「(我才90後)」，內心話出現時小字收起）。最多 6 個字。anchor 填反應出現的那個詞。",
    "規則：",
    "1. 同一時間只強調一個地方：大字和花字不要同時出現。",
    "2. 只挑真正的重點，不要每句都打大字。",
    "3. 品牌合作片的賣點一律用大字，不用花字。",
    "4. 大字和花字只在有情緒時用半形 !、!!、?!、???，其他不加標點；中英文之間不加空格；用繁體字，寫「為」不寫「爲」。",
  ];
  const show = [
    "節目短片只有一層對白字幕：不加黃色大字、人物標籤、花字，也不分角色。只能建議兩種，type 都填 big：",
    "1. 開場標題（bigUse 填 title）：影片開頭約 3 秒，1 到 2 行（用 \\n 換行），把這支短片的話題丟成一個問題，例如「夜市一定要吃這個？！」。可以用全形「！」「？！」。全片最多一個，from 填 1。",
    `2. 重點字（bigUse 填 none）：偶爾把一個關鍵詞加大，最多 7 個字，全片最多 ${SHOW_MAX_EMPHASIS} 個，寧缺勿濫。anchor 填重點字該出現的那個詞，一字不差照抄 from 那一行裡的字。`,
    "dialog 一律填 keep。英文和中文之間空一個半形空格；問號、驚嘆號用全形；用繁體字。",
  ];
  const common = [
    `${style === "show" ? 3 : 5}. from 和 to 是行的編號（to 可以和 from 一樣），字卡會停到 to 那一行結束。`,
    `${style === "show" ? 4 : 6}. sure：有把握填 true；不確定的（例如名字聽不出來、不確定是不是重點或笑點）填 false，使用者會再決定。`,
    `${style === "show" ? 5 : 7}. reason 用繁體中文，十五個字以內。用不到的欄位填 none 或空字串。`,
  ];
  const lines = [...head, ...(style === "show" ? [...show, "規則：", "1. 只挑真正的重點。", "2. 標題不要劇透影片最後的答案。"] : creative), ...common];
  if (o.terms?.length) lines.push(`人名和專有名詞（人物標籤和大字裡的名字照這裡寫）：${o.terms.join("、")}`);
  if (o.extra?.trim()) lines.push(`額外指令：${o.extra.trim()}`);
  return lines.join("\n");
}

const sec = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

export function cardsUserMessage(cues: ShortCue[]): string {
  return cues.map((c, i) => `${i + 1}|${sec(c.start)}-${sec(c.end)}|${c.text.replace(/\n/g, " ")}`).join("\n");
}

const SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["big", "role", "label", "variety"] },
          from: { type: "integer" },
          to: { type: "integer" },
          text: { type: "string" },
          bigUse: { type: "string", enum: ["title", "emotion", "complete", "summary", "cta", "none"] },
          dialog: { type: "string", enum: ["hide", "keep", "none"] },
          anchor: { type: "string" },
          role: { type: "string", enum: ["host", "second", "third", "other", "none"] },
          varietyType: { type: "string", enum: ["reaction", "aside", "inner", "none"] },
          sure: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["type", "from", "to", "text", "bigUse", "dialog", "anchor", "role", "varietyType", "sure", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["suggestions"],
  additionalProperties: false,
} as const;

export type RawSuggestion = {
  type: "big" | "role" | "label" | "variety";
  from: number;
  to: number;
  text: string;
  bigUse: BigUse | "none";
  dialog: "hide" | "keep" | "none";
  anchor: string;
  role: Role | "none";
  varietyType: VarietyType | "none";
  sure: boolean;
  reason: string;
};

export function parseSuggestions(raw: string): RawSuggestion[] {
  try {
    const j = JSON.parse(raw) as { suggestions?: unknown };
    if (!Array.isArray(j.suggestions)) return [];
    return j.suggestions.filter(
      (x): x is RawSuggestion =>
        !!x &&
        typeof x === "object" &&
        ["big", "role", "label", "variety"].includes((x as RawSuggestion).type) &&
        Number.isInteger((x as RawSuggestion).from) &&
        Number.isInteger((x as RawSuggestion).to) &&
        typeof (x as RawSuggestion).text === "string",
    );
  } catch {
    return [];
  }
}

/** 一條建議：加一張字卡，或把幾句字幕標成某個角色 */
export type CardSuggestion = {
  id: string;
  sure: boolean;
  reason: string;
  card?: Card;
  roles?: { from: number; to: number; role: Role };
};

/** 在一句字幕裡找到 anchor 出現的位置，換算成時間（依字數比例） */
export function anchorTime(cue: { start: number; end: number; text: string }, anchor: string): number {
  const strip = (s: string) => s.replace(/\s+/g, "");
  const a = strip(anchor);
  const t = strip(cue.text);
  const at = a ? t.indexOf(a) : -1;
  if (at <= 0 || !t.length) return cue.start;
  return Math.round((cue.start + (cue.end - cue.start) * (at / t.length)) * 1000) / 1000;
}

function tidyText(text: string, style: ShortStyleId): string {
  const t = text.replace(/\\n/g, "\n").trim();
  if (style === "show") return t.replace(/\?/g, "？").replace(/!/g, "！");
  return t.replace(/？/g, "?").replace(/！/g, "!");
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 把 Claude 的建議換成字卡：算好時間、照風格過濾（節目短片只留開場標題和最多 3 個重點字），
 * 花字最多 3 次（有把握的先留）。編號超出字幕範圍的丟掉。
 */
export function toSuggestions(raw: RawSuggestion[], cues: ShortCue[], style: ShortStyleId): CardSuggestion[] {
  const n = cues.length;
  const valid = raw.filter((r) => r.from >= 1 && r.from <= n).map((r) => ({ ...r, to: Math.min(n, Math.max(r.from, r.to)) }));
  const out: CardSuggestion[] = [];
  let titles = 0;
  let emphasis = 0;
  const varieties: CardSuggestion[] = [];
  for (const r of valid) {
    const first = cues[r.from - 1];
    const last = cues[r.to - 1];
    const reason = (r.reason ?? "").trim().slice(0, 40);
    const sure = r.sure !== false;
    const text = tidyText(r.text, style);
    const id = newCardId();
    if (style === "show" && r.type !== "big") continue;
    if (r.type === "role") {
      if (r.role === "none") continue;
      out.push({ id, sure, reason, roles: { from: r.from, to: r.to, role: r.role } });
      continue;
    }
    if (!text) continue;
    if (r.type === "big") {
      const use: BigUse | undefined = r.bigUse === "none" ? undefined : r.bigUse;
      if (style === "show") {
        if (use === "title") {
          if (titles++) continue;
          const start = r.from === 1 ? 0 : first.start;
          out.push({ id, sure, reason, card: { id, kind: "big", bigUse: "title", text, start, end: r3(start + SHOW_SPEC.titleSeconds) } });
        } else {
          if (emphasis >= SHOW_MAX_EMPHASIS) continue;
          emphasis++;
          const start = anchorTime(first, r.anchor);
          out.push({ id, sure, reason, card: { id, kind: "big", text, start, end: r3(Math.max(last.end, start + 0.8)) } });
        }
        continue;
      }
      const bigUse: BigUse = use ?? "summary";
      const start = bigUse === "title" && r.from === 1 ? 0 : anchorTime(first, r.anchor);
      const hide = r.dialog === "hide" ? true : r.dialog === "keep" ? false : hidesDialogByDefault(bigUse, style);
      out.push({ id, sure, reason, card: { id, kind: "big", bigUse, text, start, end: r3(Math.max(last.end, start + 0.8)), hideDialog: hide } });
      continue;
    }
    if (r.type === "label") {
      const role: Role = r.role === "none" ? "host" : r.role;
      const start = first.start;
      out.push({ id, sure, reason, card: { id, kind: "label", role, text, start, end: r3(Math.max(start + 1.5, Math.min(last.end, start + 2.5))) } });
      continue;
    }
    // 花字：每次停 1.2 秒（標準 0.8–1.5 秒）
    const varietyType: VarietyType = r.varietyType === "none" ? "reaction" : r.varietyType;
    const start = anchorTime(first, r.anchor);
    const card: Card = { id, kind: "variety", varietyType, text: varietyType === "inner" && !/^\(.*\)$/.test(text) ? `(${text.replace(/^[(（]|[)）]$/g, "")})` : text, start, end: r3(start + 1.2) };
    varieties.push({ id, sure, reason, card });
  }
  const keep = [...varieties].sort((a, b) => Number(b.sure) - Number(a.sure)).slice(0, RULES.varietyMaxCount);
  out.push(...varieties.filter((v) => keep.includes(v)));
  return out.sort((a, b) => (a.card?.start ?? cues[(a.roles?.from ?? 1) - 1].start) - (b.card?.start ?? cues[(b.roles?.from ?? 1) - 1].start));
}

/** 接受一條建議：字卡加進清單，角色寫到那幾句字幕上 */
export function acceptSuggestion(s: CardSuggestion, extras: Card[], cues: ShortCue[]): { extras: Card[]; cues: ShortCue[] } {
  if (s.card) return { extras: [...extras, { ...s.card }], cues };
  if (s.roles) {
    const { from, to, role } = s.roles;
    return { extras, cues: cues.map((c, i) => (i >= from - 1 && i <= to - 1 ? { ...c, role } : c)) };
  }
  return { extras, cues };
}

export class CardsAiError extends Error {}

/** 請 Claude Opus 看整支短影片，回傳字卡建議（一次呼叫） */
export async function suggestCards(
  cues: ShortCue[],
  opts: { apiKey: string; style: ShortStyleId; terms?: string[]; extra?: string; signal?: AbortSignal },
): Promise<CardSuggestion[]> {
  if (!cues.length) return [];
  const client = anthropicClient(opts.apiKey);
  const res = await client.beta.messages.create(
    {
      model: CARDS_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
      system: cardsSystemPrompt(opts.style, { terms: opts.terms, extra: opts.extra }),
      messages: [{ role: "user", content: cardsUserMessage(cues) }],
    },
    { signal: opts.signal },
  );
  if (res.stop_reason === "refusal") throw new CardsAiError("Claude 拒絕處理這支影片的字幕，沒有產生字卡建議。");
  if (res.stop_reason === "max_tokens") throw new CardsAiError("Claude 的回答太長被截斷了，請再試一次。");
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return toSuggestions(parseSuggestions(text), cues, opts.style);
}
