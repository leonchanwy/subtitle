// 照手上有哪些 key 組出流程要用的各家服務（runPipeline 的 deps），以及跑之前的費用估算。
// 命令列版（src/cli/runCli.ts）用這個檔案；流程本身一律走網站的 runPipeline（run.ts），這裡只負責「接線」：
// 用 run.ts 的 providerTranscriber、gptThird、claudeJudge 包好各家，缺 key 時照網站的規則退回並寫一行說明。
// 這個檔案不碰瀏覽器也不碰 Node 專屬的東西，網站和命令列都能載入。key 只交給各家服務，不會寫進結果檔。
import { THIRD_SHARE, judgeCost, judgeCostFor, sttCost } from "../cost";
import { setClientOverridesForTests } from "../llm";
import { type TimeRange, rangesSeconds } from "../ranges";
import { type ProviderId, getProvider } from "../transcribe";
import { JUDGE_MODEL } from "./judge";
import { type PipelineDeps, type PipelineJudge, type PipelineThird, type PipelineTranscriber, claudeJudge, gptThird, providerTranscriber } from "./run";
import type { StageName } from "./types";

/** 手上的 key（各家一把；沒有的不放） */
export type KeySet = Partial<Record<"elevenlabs" | "google" | "openai" | "anthropic", string>>;

/** 主稿可以選的服務（命令列只開放這兩家） */
export type MainChoice = "elevenlabs" | "gemini";

export type DepsChoice = {
  /** 主稿：預設 elevenlabs */
  main?: MainChoice;
  /** 關掉對照、第三家、判斷 */
  noSecond?: boolean;
  noThird?: boolean;
  noJudge?: boolean;
  /** 轉錄語言：zh+ms 是華馬混講（預設），其他照 transcribe.ts 的 LANGUAGES */
  language?: string;
  /** 送給轉錄服務的專有名詞（只有收名詞清單的服務會送） */
  terms?: string[];
  /** 分辨說話者（服務支援時才送），預設開 */
  diarize?: boolean;
  /** 自己的 fetch（測試用假的）；沒給用全域 fetch */
  fetch?: typeof fetch;
  /** 重試時等待（測試用不等） */
  sleep?: (ms: number) => Promise<void>;
};

/** runPipeline 的 deps，加上缺 key 退回時的說明（每則一行） */
export type RunDeps = PipelineDeps & {
  main: PipelineTranscriber;
  second: PipelineTranscriber | null;
  third: PipelineThird | null;
  judge: PipelineJudge | null;
  notes: string[];
};

/** 主稿的 key 沒有，沒辦法跑 */
export class MissingKeyError extends Error {}

const KEY_OF: Record<MainChoice, keyof KeySet> = { elevenlabs: "elevenlabs", gemini: "google" };
const KEY_LABEL: Record<keyof KeySet, string> = { elevenlabs: "ElevenLabs", google: "Gemini", openai: "OpenAI", anthropic: "Claude" };
/** 各家用的模型（和網站預設一樣用服務清單的第一個模型） */
const MODEL_OF: Record<MainChoice, string> = { elevenlabs: "scribe_v3", gemini: "gemini-transcribe-1" };

function transcriber(id: MainChoice, apiKey: string, c: DepsChoice): PipelineTranscriber {
  const def = getProvider(id);
  const terms = c.terms ?? [];
  return providerTranscriber(
    def,
    {
      apiKey,
      model: MODEL_OF[id],
      language: c.language ?? "zh+ms",
      terms: def.supportsTerms && terms.length ? terms : undefined,
      temperature: def.supportsPrompt ? 0 : undefined,
      diarize: c.diarize ?? true,
    },
    { fetchImpl: c.fetch, sleep: c.sleep },
  );
}

/**
 * 照有哪些 key 組出各家服務，缺 key 時照網站（Transcribe.tsx）的規則退回並寫一行說明：
 * - 主稿的 key 沒有：不能跑（丟 MissingKeyError，說明要設哪一個）；
 * - 對照的 key 沒有：換另一家有 key 的；都沒有就只用主稿；
 * - 沒有 OpenAI key：不請第三家重聽（有對照時重聽分歧片段，只有一家時重聽人名、數字這些要看的片段）；
 * - 沒有 Claude key：不判斷。runPipeline 沒有 judge 時用主稿定案，要判斷的句子標成要確認（decideWithoutJudge）。
 */
export function createDeps(keys: KeySet, c: DepsChoice = {}): RunDeps {
  const mainId = c.main ?? "elevenlabs";
  const mainKey = keys[KEY_OF[mainId]];
  if (!mainKey) throw new MissingKeyError(`沒有 ${KEY_LABEL[KEY_OF[mainId]]} 的 key，主稿沒辦法跑。`);
  const notes: string[] = [];

  let second: PipelineTranscriber | null = null;
  if (!c.noSecond) {
    const order = (["gemini", "elevenlabs"] as const).filter((id) => id !== mainId);
    const pick = order.find((id) => !!keys[KEY_OF[id]]);
    if (pick) second = transcriber(pick, keys[KEY_OF[pick]]!, c);
    else notes.push(`還沒有第二家轉錄服務的 key（${order.map((id) => KEY_LABEL[KEY_OF[id]]).join("、")}），這次只用主稿。`);
  }

  let third: PipelineThird | null = null;
  if (!c.noThird) {
    if (keys.openai) third = gptThird(keys.openai, { fetchImpl: c.fetch, sleep: c.sleep });
    else
      notes.push(
        second
          ? "還沒有 OpenAI 的 key，這次用兩家加 Claude Opus，不請 GPT Transcribe 重聽分歧片段。"
          : "還沒有 OpenAI 的 key，這次不請 GPT Transcribe 重聽人名、數字這些要看的片段。",
      );
  }

  let judge: PipelineJudge | null = null;
  if (!c.noJudge) {
    const k = keys.anthropic;
    if (k) {
      const inner = claudeJudge(k);
      judge = {
        model: inner.model,
        run: async (lines, o) => {
          // 判斷用 Anthropic SDK；給了自己的 fetch（測試）時，暫時換掉 SDK 的 fetch，跑完換回來
          if (c.fetch) setClientOverridesForTests({ fetch: c.fetch });
          try {
            return await inner.run(lines, o);
          } finally {
            if (c.fetch) setClientOverridesForTests({});
          }
        },
      };
    } else notes.push("還沒有 Claude 的 key，這次不判斷：用主稿定案，各家不一致的句子標成要確認。");
  }

  return { main: transcriber(mainId, mainKey, c), second, third, judge, notes };
}

// ---------- 費用估算 ----------

export type RunEstimate = {
  /** 實際送出的分鐘數（只跑幾段時是那幾段加起來） */
  minutes: number;
  parts: { stage: StageName; label: string; usd: number | null }[];
  total: number;
  /** 價格查不到的項目 */
  unknown: string[];
};

/**
 * 跑之前的總預估，用的是網站畫面估算（cost.ts 的 estimate）同一組函式：
 * 主稿、對照照送出的分鐘數算（有送專有名詞的 ElevenLabs 加價，和 runPipeline 記用量的算法一樣）；
 * 第三家照 THIRD_SHARE 的比例；Opus 只判斷有疑問的句子（judgeCost）。
 */
export function estimateRun(
  input: { duration: number; ranges: TimeRange[] | null },
  deps: Pick<RunDeps, "main" | "second" | "third" | "judge">,
): RunEstimate {
  const seconds = input.ranges?.length ? Math.min(input.duration, rangesSeconds(input.ranges)) : input.duration;
  const minutes = seconds / 60;
  const stt = (t: PipelineTranscriber) => sttCost(t.provider as ProviderId, t.model, minutes, { terms: t.sendsTerms });
  const parts: RunEstimate["parts"] = [{ stage: "transcribe-main", label: `主稿 ${t(deps.main)}`, usd: stt(deps.main) }];
  if (deps.second) parts.push({ stage: "transcribe-second", label: `對照 ${t(deps.second)}`, usd: stt(deps.second) });
  if (deps.third)
    parts.push({
      stage: "relisten",
      label: `第三家 ${t(deps.third)}（假設重聽 ${Math.round(THIRD_SHARE * 100)}% 的時間）`,
      usd: sttCost(deps.third.provider as ProviderId, deps.third.model, minutes * THIRD_SHARE),
    });
  if (deps.judge) parts.push({ stage: "judge", label: `判斷 ${deps.judge.model}`, usd: judgeCost(minutes, { second: !!deps.second, third: !!deps.third }) });
  return { minutes, parts, total: parts.reduce((s, p) => s + (p.usd ?? 0), 0), unknown: parts.filter((p) => p.usd == null).map((p) => p.label) };

  function t(x: { provider: string; model: string; label?: string }) {
    return `${x.label ?? x.provider} ${x.model}`;
  }
}

/** Opus 判斷這麼多句大約要多少錢（和 runPipeline 判斷前的預算檢查用同一個算法） */
export function judgeEstimate(lines: number, o: { second?: boolean; third?: boolean; model?: string } = {}): number {
  return judgeCostFor(lines, 1 + (o.second ? 1 : 0) + (o.third ? 0.4 : 0), o.model ?? JUDGE_MODEL);
}
