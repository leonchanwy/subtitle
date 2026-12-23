// 免費草稿改準一點：這台電腦再聽一遍（第二個免費的耳朵）→ 貼給訂閱的 Claude → 貼回來。全程不用 key、不花錢。
// 想更準：那一遍改請付費轉錄聽（better），按之前寫清楚多少錢。
import { useEffect, useRef, useState } from "react";
import { Alert, Progress } from "../components";
import { IconCheck, IconSparkle, IconStop } from "../icons";
import { decodeToMono16k } from "../lib/audio";
import { checkPasted, pastedAll } from "../lib/pipeline/freeCompose";
import { isMalayAnswer } from "../lib/pipeline/freeMalay";
import type { Cue } from "../lib/pipeline/highlights";
import { type Progress as Hearing, listen } from "../lib/sense/listen";
import { findModel, hasModel } from "../lib/sense/store";
import type { ChunkResult } from "../lib/transcribe";
import AskClaude, { forgetAsked } from "./AskClaude";

const HAN = /\p{Script=Han}/u;
/** 字幕是中文的，回答卻幾乎沒有中文：是「加馬來文」的回答貼錯格 */
function onlyLatin(text: string, cues: Cue[]): boolean {
  const rows = text.split("\n").filter((l) => /^\s*\d+\s*[?？]?\s*[|｜]/.test(l));
  const share = (list: string[]) => list.filter((x) => HAN.test(x)).length / Math.max(1, list.length);
  return rows.length > 1 && share(rows) < 0.1 && share(cues.map((c) => c.text)) > 0.5;
}
const minutes = (sec: number) => `${Math.max(1, Math.round(sec / 60))} 分鐘`;

export default function FreeFix({ id, file, cues, second, onSecond, better, ask, take, edited, done }: {
  id: string;
  file: File;
  cues: Cue[];
  /** 第二個耳朵聽到的；聽過就存起來，重新整理不用再聽 */
  second: ChunkResult | null;
  onSecond: (r: ChunkResult) => void;
  /**
   * 花錢請好一點的耳朵聽；沒給就不顯示。沒有 key 時 hear 是 null，按了去存 key。
   * 聽到幾成（paying）由那一頁記著：走到別步、別頁再回來都還在，才不會付兩次。
   */
  better?: { name: string; price: string; hear: (() => void) | null; getKey: () => void; paying: number | null; stop: () => void; error: string };
  ask: () => Promise<string>;
  /** 收下 Claude 的回答；all 是它有沒有寫完 */
  take: (text: string, all: boolean) => Promise<void>;
  /** 已經自己改過字：收下之後會整份換掉，先問 */
  edited: boolean;
  /** 收好了：改了幾句、幾句要聽 */
  done: string | null;
}) {
  const [hearing, setHearing] = useState<Hearing | null>(null);
  const paying = better?.paying ?? null;
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const ear = useRef<AbortController | null>(null);
  useEffect(() => () => ear.current?.abort(), []);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // 聽好了就把要給 Claude 的先準備好：按下去才準備，瀏覽器會不讓複製
  useEffect(() => {
    if (!second || done) return;
    setPrompt("");
    void ask().then(
      (p) => alive.current && setPrompt(p),
      (e: unknown) => alive.current && setError((e as Error)?.message ?? String(e)),
    );
  }, [second, done]); // eslint-disable-line react-hooks/exhaustive-deps

  async function hear() {
    if (ear.current) return;
    const me = (ear.current = new AbortController());
    setError("");
    setHearing({ step: "open", value: 0 });
    try {
      const model = await findModel();
      if (!model) throw new Error("第二個聽寫程式載不到，請檢查網路再試一次。");
      if (!(await hasModel(model))) setHearing({ step: "model", value: 0 });
      const pcm = await decodeToMono16k(file);
      const r = await listen(pcm, model, { signal: me.signal, onProgress: (p) => alive.current && setHearing(p) });
      if (!r.words.length) throw new Error("沒有聽到有人講話。");
      onSecond({ words: r.words, segments: r.cues, text: r.cues.map((c) => c.text).join("") });
    } catch (e) {
      if (!me.signal.aborted && alive.current) setError((e as Error)?.message ?? String(e));
    } finally {
      if (ear.current === me) ear.current = null;
      if (alive.current) setHearing(null);
    }
  }

  const upgrade = better && !second?.by && (
    <p className="free-better">
      想更準：
      <button type="button" className="btn small" onClick={better.hear ?? better.getKey}>
        {better.hear ? `請 ${better.name} 聽，${better.price}` : `存 ${better.name} 的 key`}
      </button>{" "}
      {better.hear ? "" : `請它聽這支${better.price}，`}錯少將近一半。聲音會傳給 {better.name}。
    </p>
  );

  if (done)
    return (
      <p className="watch-helped">
        <IconCheck size={16} /> {done}
      </p>
    );
  return (
    <section className="free-fix" aria-label="請 Claude 改一遍">
      <p>
        <strong>這是免費草稿，錯字還很多。</strong>先請 Claude 改一遍，再自己看。用你訂閱的 Claude，不另外花錢。
      </p>
      {paying !== null ? (
        <>
          <Progress value={paying} label={`${better?.name ?? ""} 正在聽，大約一分鐘。可以先改別的，不要關掉這一頁`} />
          <button type="button" className="btn small" onClick={better!.stop}>
            <IconStop size={16} /> 停止
          </button>
        </>
      ) : hearing ? (
        <>
          <Progress
            value={hearing.value}
            label={hearing.step === "model" ? "第一次用，正在下載聽寫程式（只要一次）" : hearing.step === "open" ? "正在準備…" : `這台電腦再聽一遍${hearing.left ? `，還要約 ${minutes(hearing.left)}` : ""}`}
          />
          <button type="button" className="btn small" onClick={() => ear.current?.abort()}>
            <IconStop size={16} /> 停止
          </button>
        </>
      ) : !second ? (
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => void hear()}>
            <IconSparkle size={18} /> 開始
          </button>
          <small>先讓這台電腦用另一個程式再聽一遍，兩份給 Claude 對著改。聲音不會傳出去；可以先改別的，不要關掉這一頁。</small>
        </div>
      ) : prompt ? (
        <>
          {second.by && (
            <p role="status">
              <IconCheck size={16} /> {better?.name ?? "付費的"} 聽好了，把這一份給 Claude。
            </p>
          )}
          <AskClaude
            key={second.by ? "paid" : "free"}
            id={id}
            cues={cues}
            label="複製，打開 Claude"
            prompt={() => prompt}
            busy={saving}
            take={(text) => {
              if (isMalayAnswer(text) || onlyLatin(text, cues)) throw new Error("這是馬來文的回答，貼到下面「加馬來文」那一格。");
              checkPasted(text, prompt);
              if (edited && !window.confirm("收下 Claude 改的會整份換掉，你剛才自己改過的字也會換掉。要換嗎？")) return false;
              setSaving(true);
              void take(text, pastedAll(text)).then(
                () => forgetAsked(id),
                (e: unknown) => alive.current && setError((e as Error)?.message ?? String(e)),
              ).finally(() => alive.current && setSaving(false));
              return true;
            }}
          />
        </>
      ) : (
        !error && <p className="hint">正在準備要給 Claude 的內容…</p>
      )}
      {paying === null && !hearing && upgrade}
      {(error || better?.error) && <Alert kind="error">{error || better?.error}</Alert>}
    </section>
  );
}
