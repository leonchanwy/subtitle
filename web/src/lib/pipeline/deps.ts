// 照手上有哪些 key 組出流程要用的各家服務（runPipeline 的 deps），以及跑之前的費用估算。
// 命令列版（src/cli/runCli.ts）用這個檔案；流程本身一律走網站的 runPipeline（run.ts），這裡只負責「接線」：
// 用 run.ts 的 providerTranscriber、gptThird、claudeJudge 包好各家，缺 key 時照網站的規則退回並寫一行說明。
// 這個檔案不碰瀏覽器也不碰 Node 專屬的東西，網站和命令列都能載入。key 只交給各家服務，不會寫進結果檔。
import { LINES_PER_MINUTE, THIRD_SHARE, judgeCost, judgeCostFor, listenCost, sttCost } from "../cost";
import { setClientOverridesForTests } from "../llm";
import { type TimeRange, rangesSeconds } from "../ranges";
import { type ProviderId, getProvider } from "../transcribe";
import { type PipelineBreaker, breakerFor } from "./breaks";
import type { RelistenProvider } from "../relisten";
import { COMPOSE_PLANS, type ComposePlan, type PipelineComposer, createComposer } from "./compose";
import { JUDGE_MODEL } from "./judge";
import { type PipelineListener, audioListener, listenerFor } from "./listen";
import { type PipelineDeps, type PipelineJudge, type PipelineThird, type PipelineTranscriber, claudeJudge, gptThird, providerTranscriber } from "./run";
import type { StageName } from "./types";

/** 手上的 key（各家一把；沒有的不放） */
export type KeySet = Partial<Record<"elevenlabs" | "google" | "openai" | "anthropic", string>>;

/** 主稿可以選的服務（命令列只開放這兩家） */
export type MainChoice = "elevenlabs" | "gemini";

/**
 * 怎麼定案：best 最準確、saver 平衡（準確度和價錢兼顧）（都是一次寫定稿，見 compose.ts）；
 * steps 是分步的舊流程（重聽 → Claude 判斷 → 通讀），只寫原話版，全中文版要另外翻。
 */
export type FlowPlan = ComposePlan | "steps";

const PLAN_KEY: Record<ComposePlan, "openai" | "google"> = { best: "openai", saver: "google" };

/**
 * 這次用哪個方案。每個風格都能用；怎麼寫照風格的 writing（見 compose.ts）。
 * want 沒有對應的 key 時換有 key 的那個方案，兩把都沒有就退回分步；note 是換掉時的說明。
 */
export function pickPlan(keys: { openai?: string; google?: string }, o: { want?: FlowPlan | null } = {}): { plan: FlowPlan; note?: string } {
  if (o.want === "steps") return { plan: "steps" };
  const want = o.want ?? "best";
  if (keys[PLAN_KEY[want]]) return { plan: want };
  const other: ComposePlan = want === "best" ? "saver" : "best";
  const lack = `還沒有 ${KEY_LABEL[PLAN_KEY[want]]} 的 key`;
  if (keys[PLAN_KEY[other]]) return { plan: other, note: `${lack}，這次改用「${PLAN_LABEL[other]}」（${COMPOSE_PLANS[other].label}）。` };
  return { plan: "steps", note: `${lack}，也沒有 ${KEY_LABEL[PLAN_KEY[other]]} 的，這次用分步的流程。` };
}

export const PLAN_LABEL: Record<FlowPlan, string> = { best: "最準確", saver: "平衡", steps: "分步" };

export type DepsChoice = {
  /** 定案的方案；沒給就是 steps。saver 只用主稿，不請對照和第三家 */
  plan?: FlowPlan;
  /** 主稿：預設 elevenlabs */
  main?: MainChoice;
  /** 關掉對照、第三家、判斷 */
  noSecond?: boolean;
  noThird?: boolean;
  noJudge?: boolean;
  /** 第三家只聽有分歧的片段；沒開就整段都聽（當獨立的一家交叉比對，準很多，一小時多不到 US$0.3） */
  thirdDiverge?: boolean;
  /** 關掉重聽（看過各家寫法再聽一次） */
  noListen?: boolean;
  /** 重聽用哪一家；沒給就照有哪把 key，OpenAI（GPT-6.3 Astra）優先 */
  listener?: RelistenProvider;
  /** 重聽、Opus 判斷的思考程度 */
  listenThinking?: "low" | "medium" | "high";
  judgeEffort?: "low" | "medium" | "high";
  /** 先請便宜的模型建議在哪裡換行（Preset.aiBreaks） */
  aiBreaks?: boolean;
  /** 平衡：Gemini 走半價慢速通道（要付費額度；通道滿了自動改走原價） */
  flex?: boolean;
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
  listener: PipelineListener | null;
  judge: PipelineJudge | null;
  composer: PipelineComposer | null;
  breaker: PipelineBreaker | null;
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
 * - 沒有 OpenAI key：沒有第三家；重聽改用 Gemini，也沒有 Gemini 的 key 就不重聽；
 * - 沒有 Claude key：不判斷。runPipeline 沒有 judge 時用主稿定案，要判斷的句子標成要確認（decideWithoutJudge）。
 */
export function createDeps(keys: KeySet, c: DepsChoice = {}): RunDeps {
  const mainId = c.main ?? "elevenlabs";
  const mainKey = keys[KEY_OF[mainId]];
  if (!mainKey) throw new MissingKeyError(`沒有 ${KEY_LABEL[KEY_OF[mainId]]} 的 key，主稿沒辦法跑。`);
  const notes: string[] = [];
  const plan = c.plan ?? "steps";
  const composing = plan !== "steps";
  const single = plan === "saver";

  let second: PipelineTranscriber | null = null;
  // 一次寫定稿不看對照（見 COMPOSE_PLANS）：只有分步的流程才請第二家
  if (!c.noSecond && !composing) {
    const order = (["gemini", "elevenlabs"] as const).filter((id) => id !== mainId);
    const pick = order.find((id) => !!keys[KEY_OF[id]]);
    if (pick) second = transcriber(pick, keys[KEY_OF[pick]]!, c);
    else notes.push(`還沒有第二家轉錄服務的 key（${order.map((id) => KEY_LABEL[KEY_OF[id]]).join("、")}），這次只用主稿。`);
  }

  let third: PipelineThird | null = null;
  if (!c.noThird && !single) {
    if (keys.openai) third = gptThird(keys.openai, { fetchImpl: c.fetch, sleep: c.sleep, coverage: c.thirdDiverge ? "diverge" : "all" });
    else
      notes.push(
        second
          ? "還沒有 OpenAI 的 key，這次用兩家加 Claude Opus，不請 GPT Transcribe 當第三家。"
          : "還沒有 OpenAI 的 key，這次不請 GPT Transcribe 當第三家。",
      );
  }

  let listener: PipelineListener | null = null;
  const listenBy = listenerFor(keys, c.listener);
  if (!c.noListen && !composing && listenBy) {
    const inner = audioListener(listenBy, keys[listenBy === "openai" ? "openai" : "google"]!, { thinkingLevel: c.listenThinking, sleep: c.sleep });
    listener = {
      ...inner,
      listen: async (q, hooks) => {
        // relisten.ts 用 llm.ts 的 fetch 設定；給了自己的 fetch（測試）時暫時換掉，跑完換回來
        if (c.fetch) setClientOverridesForTests({ fetch: c.fetch });
        try {
          return await inner.listen(q, hooks);
        } finally {
          if (c.fetch) setClientOverridesForTests({});
        }
      },
    };
  }

  let judge: PipelineJudge | null = null;
  if (!c.noJudge && !composing) {
    const k = keys.anthropic;
    if (k) {
      const inner = claudeJudge(k, { effort: c.judgeEffort });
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

  let composer: PipelineComposer | null = null;
  if (composing) {
    const id = PLAN_KEY[plan];
    const k = keys[id];
    if (!k) throw new MissingKeyError(`沒有 ${KEY_LABEL[id]} 的 key，「${PLAN_LABEL[plan]}」的方案沒辦法跑。`);
    const inner = createComposer(plan, k, { effort: c.listenThinking, flex: c.flex && plan === "saver", sleep: c.sleep });
    composer = {
      ...inner,
      run: async (lines, o) => {
        // 和重聽、判斷一樣：給了自己的 fetch（測試）時暫時換掉，跑完換回來
        if (c.fetch) setClientOverridesForTests({ fetch: c.fetch });
        try {
          return await inner.run(lines, o);
        } finally {
          if (c.fetch) setClientOverridesForTests({});
        }
      },
    };
  }

  let breaker = c.aiBreaks ? breakerFor(keys, { sleep: c.sleep }) : null;
  if (breaker && c.fetch) {
    const inner = breaker;
    breaker = {
      ...inner,
      run: async (words, o) => {
        setClientOverridesForTests({ fetch: c.fetch });
        try {
          return await inner.run(words, o);
        } finally {
          setClientOverridesForTests({});
        }
      },
    };
  }

  return { main: transcriber(mainId, mainKey, c), second, third, listener, judge, composer, breaker, notes };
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
 * 第三家整段聽就照全部時間，只聽分歧片段照 THIRD_SHARE 的比例；重聽和 Opus 只處理有疑問的句子（listenCost、judgeCost）。
 */
export function estimateRun(
  input: { duration: number; ranges: TimeRange[] | null; /** 重用已經有的結果：那一步不算錢；third 是第三家，heard 是重聽 */ reuse?: { main?: boolean; second?: boolean; third?: boolean; heard?: boolean }; /** 文字稿幾個字 */ notesChars?: number },
  deps: Pick<RunDeps, "main" | "second" | "third" | "judge"> & { listener?: PipelineListener | null; composer?: PipelineComposer | null; breaker?: PipelineBreaker | null },
): RunEstimate {
  const seconds = input.ranges?.length ? Math.min(input.duration, rangesSeconds(input.ranges)) : input.duration;
  const minutes = seconds / 60;
  const stt = (t: PipelineTranscriber) => sttCost(t.provider as ProviderId, t.model, minutes, { terms: t.sendsTerms });
  const parts: RunEstimate["parts"] = [{ stage: "transcribe-main", label: `主稿 ${t(deps.main)}`, usd: input.reuse?.main ? 0 : stt(deps.main) }];
  if (deps.second) parts.push({ stage: "transcribe-second", label: `對照 ${t(deps.second)}`, usd: input.reuse?.second ? 0 : stt(deps.second) });
  const all = deps.third?.coverage === "all";
  if (deps.third)
    parts.push({
      stage: "relisten",
      label: `第三家 ${t(deps.third)}${all ? "" : `（假設重聽 ${Math.round(THIRD_SHARE * 100)}% 的時間）`}`,
      usd: input.reuse?.third ? 0 : sttCost(deps.third.provider as ProviderId, deps.third.model, minutes * (all ? 1 : THIRD_SHARE)),
    });
  if (deps.breaker) parts.push({ stage: "align", label: `斷句 ${t(deps.breaker)}`, usd: deps.breaker.estimate(minutes) });
  if (deps.listener) parts.push({ stage: "relisten", label: `重聽 ${t(deps.listener)}`, usd: input.reuse?.heard ? 0 : listenCost(minutes, deps.listener.model) });
  if (deps.judge) parts.push({ stage: "judge", label: `判斷 ${deps.judge.model}`, usd: judgeCost(minutes, { second: !!deps.second, third: !!deps.third, thirdAll: all, listener: !!deps.listener }) });
  if (deps.composer) parts.push({ stage: "judge", label: `邊聽邊寫 ${t(deps.composer)}`, usd: deps.composer.estimate(Math.round(minutes * LINES_PER_MINUTE), minutes, false, input.notesChars) });
  return { minutes, parts, total: parts.reduce((s, p) => s + (p.usd ?? 0), 0), unknown: parts.filter((p) => p.usd == null).map((p) => p.label) };

  function t(x: { provider: string; model: string; label?: string }) {
    return `${x.label ?? x.provider} ${x.model}`;
  }
}

/** Opus 判斷這麼多句大約要多少錢（和 runPipeline 判斷前的預算檢查用同一個算法） */
export function judgeEstimate(lines: number, o: { second?: boolean; third?: boolean; model?: string } = {}): number {
  return judgeCostFor(lines, 1 + (o.second ? 1 : 0) + (o.third ? 0.4 : 0), o.model ?? JUDGE_MODEL);
}
