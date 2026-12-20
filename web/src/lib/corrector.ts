// 字幕錯字修正：逐條請模型依詞彙表校正（對應 SubtitleX 的 subtitle_corrector）
import { type ApiProvider, claudeText, geminiText, openaiClient } from "./llm";

// gpt-4o 2027/1/14 停用，改用 OpenAI 目前的便宜模型
export const DEFAULT_CORRECTOR_MODEL = "gpt-6-luna";
export { DEFAULT_CORRECT_MODEL } from "./llm";
export const DEFAULT_TERMS = [
  "Bidayuh", "Iban", "Melanau", "Kayan", "Kenyah", "Lun Bawang", "Long Sukang",
  "Dusun", "Rungus", "Orang Sungai", "Bajau", "Sarawak", "Kuching", "Sibu",
  "Bintulu", "Niah", "Miri", "Limbang", "Long San", "Sarikei", "Telok Melano",
  "Sabah", "Kota Kinabalu", "Kudat", "Sandakan", "Tawau", "Semporna", "Kundasang",
  "Uma Belor", "CCY", "種族奇事", "Gunung Kinabalu", "東馬", "沙巴", "沙拉越",
];
const TERMS_KEY = "atsub.correctionTerms";
const MAX_WORKERS = 5;

export function loadTerms(): string[] {
  try {
    const v = localStorage.getItem(TERMS_KEY);
    if (v) {
      const t = JSON.parse(v);
      if (Array.isArray(t) && t.length) return t;
    }
  } catch {
    // 用預設值
  }
  return DEFAULT_TERMS;
}

export function saveTerms(terms: string[]) {
  localStorage.setItem(TERMS_KEY, JSON.stringify(terms));
}

export type Cue = { index: string; start: string; end: string; content: string };

export function parseCues(srt: string): Cue[] {
  const re = /(\d+)\s*\n([0-9:,.]+)\s*-->\s*([0-9:,.]+)\s*\n([\s\S]*?)\n\s*\n/g;
  const text = srt.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return Array.from(text.matchAll(re), (m) => ({ index: m[1], start: m[2], end: m[3], content: m[4] }));
}

export function validateSrt(srt: string): { ok: boolean; message: string } {
  const cues = parseCues(srt);
  if (!cues.length) return { ok: false, message: "檔案裡找不到字幕。（最後一條字幕後面需要一個空行）" };
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (!/^\d+$/.test(c.index.trim())) return { ok: false, message: `第 ${i + 1} 條的編號不正確：「${c.index.trim()}」` };
    const ts = /\d{1,2}:\d{2}:\d{2}[,.]\d{3}/;
    if (!ts.test(c.start) || !ts.test(c.end)) return { ok: false, message: `第 ${i + 1} 條的時間格式不正確：「${c.start} --> ${c.end}」` };
    if (!c.content.trim()) return { ok: false, message: `第 ${i + 1} 條沒有內容` };
  }
  return { ok: true, message: `共 ${cues.length} 條字幕` };
}

function parseTime(t: string): number {
  const parts = t.replace(",", ".").split(":");
  const [h, m, s] = parts.length === 3 ? parts : ["0", ...parts];
  const [sec, ms] = s.split(".");
  return +h * 3600 + +m * 60 + +sec + +(ms ?? 0) / 1000;
}

export function systemPrompt(terms: string[]): string {
  return `
                你是一個精確的字幕校對系統。你的唯一任務是根據以下規則校正給定的字幕文本：

                1. 僅更正以下類型的錯誤：
                   - 地名、人名和民族名的錯誤拼寫
                   - 使用提供的修正術語列表中的英文詞彙進行更正
                   - 明顯的錯別字

                2. 關於使用修正術語列表的重要說明：
                   - 修正術語列表中的詞彙主要是英文
                   - 即使這些英文詞彙有對應的中文版本，也必須使用英文版本進行更正
                   - 例如，如果列表中有 "New York"，即使原文中出現 "紐約"，也應更正為 "New York"

                3. 嚴格遵守以下規則：
                   - 中文要轉換成為的繁體
                   - 不改變原文的語氣、語調或風格
                   - 不添加、刪除或重組句子結構
                   - 不更改標點符號

                4. 輸出要求：
                   - 如果沒有需要更正的內容，原樣返回輸入的文本
                   - 只返回更正後的文本，不包含任何解釋、評論或其他額外內容
                   - 不要以任何形式回應或回答輸入的文本

                修正術語列表：${terms.join(", ")}

                請嚴格按照這些規則進行校對，確保只進行必要且符合規則的更正，並優先使用英文術語。
                `;
}

export type CorrectedCue = Cue & { original: string };

export async function correctAll(
  provider: ApiProvider,
  apiKey: string,
  model: string,
  srt: string,
  terms: string[],
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<{ cues: CorrectedCue[]; changes: { index: string; original: string; corrected: string }[] }> {
  const client = provider === "OpenAI" ? openaiClient(apiKey) : null;
  const cues = parseCues(srt);
  const system = systemPrompt(terms);
  const out: CorrectedCue[] = new Array(cues.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < cues.length) {
      const i = next++;
      const c = cues[i];
      const original = c.content.trim();
      const user = `以下是一段需要校正的字幕文本：\n\n${original}`;
      let text: string;
      if (client) {
        const params: Record<string, unknown> = {
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        };
        // 推理模型（gpt-5、gpt-6、o 系列）不接受自訂 temperature；gpt-6 用低推理強度就夠
        if (!/^(gpt-5|gpt-6|o1|o3)/.test(model.toLowerCase())) params.temperature = 0.1;
        if (/^gpt-6/.test(model.toLowerCase())) params.reasoning_effort = "low";
        const res = (await client.chat.completions.create(params as never, { signal })) as { choices: { message: { content: string | null } }[] };
        text = res.choices[0]?.message?.content ?? "";
      } else if (provider === "Gemini") {
        text = await geminiText(apiKey, { model, system, messages: [{ role: "user", content: user }] }, signal);
      } else {
        // 每句很短，用低思考強度就夠，也比較快
        text = await claudeText(apiKey, { model, system, messages: [{ role: "user", content: user }], maxTokens: 4000, effort: "low" }, signal);
      }
      out[i] = { ...c, original, content: text.trim() || original };
      done++;
      onProgress?.(done / cues.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_WORKERS, cues.length) }, worker));
  const sorted = [...out].sort((a, b) => parseTime(a.start) - parseTime(b.start));
  const changes = sorted.filter((c) => c.original !== c.content).map((c) => ({ index: c.index, original: c.original, corrected: c.content }));
  return { cues: sorted, changes };
}

export function buildSrt(cues: { start: string; end: string; content: string }[]): string {
  return cues.map((c, i) => `${i + 1}\n${c.start} --> ${c.end}\n${c.content}\n`).join("\n");
}
