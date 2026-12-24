// 從 Premiere 來的草稿，打開就自己改：這台電腦再聽一遍（第二個免費的耳朵）→ 請 Claude 改 → 收下。人不用選、不用等在前面。
// Leon 2026-12-24：「太多可以選擇的東西…確定一個明確的道路」。預設只走免費的；付費的兩個做法收在「想更準？」，人按了才花錢。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Advanced, Alert, Progress } from "../components";
import { IconCheck, IconSparkle, IconStop } from "../icons";
import { decodeToMono16k } from "../lib/audio";
import { checkPasted, pastedAll } from "../lib/pipeline/freeCompose";
import { type EpisodeNotes, readNotes } from "../lib/notes";
import { isMalayAnswer } from "../lib/pipeline/freeMalay";
import type { Cue } from "../lib/pipeline/highlights";
import { type Progress as Hearing, listen } from "../lib/sense/listen";
import { findModel, hasModel } from "../lib/sense/store";
import { type PremiereLink, hearOnMac, macEar, spentOn, spentText } from "../lib/premiereLink";
import type { ChunkResult } from "../lib/transcribe";
import AskClaude, { type AskState, forgetAsked, useOtherAsk } from "./AskClaude";
import { useClaudeReady } from "./DoorAsk";
import { useClaudePace, usePanelAsk } from "../lib/panelAsk";
import { premiereWorking } from "../lib/premiereTab";
import { type PanelSay, usePanelListens, usePanelSay } from "../lib/panelSay";
import { usePanelClaude } from "../lib/usePanelClaude";
import { NotifyLine, useRunSignals } from "./RunSteps";

const HAN = /\p{Script=Han}/u;
/** 字幕是中文的，回答卻幾乎沒有中文：是「加馬來文」的回答貼錯格 */
function onlyLatin(text: string, cues: Cue[]): boolean {
  const rows = text.split("\n").filter((l) => /^\s*\d+\s*[?？]?\s*[|｜]/.test(l));
  const share = (list: string[]) => list.filter((x) => HAN.test(x)).length / Math.max(1, list.length);
  return rows.length > 1 && share(rows) < 0.1 && share(cues.map((c) => c.text)) > 0.5;
}
/** 每分鐘還剩幾處會讓觀眾誤會的錯，兩集節目各量 24 分鐘（sweetice-research 035 第五、六段；free3 是 Mac 裝了 Whisper，第九段；notes3 是再給它看這集的文字稿，第十一、十二段）。改了流程要重量，不要自己估 */
const LEFT = { free: "約 3 處", free3: "約 2.3 處", notes3: "約 1.9 處", better: "約 1.7 處", full: "約 0.8 處" };
const minutes = (sec: number) => `${Math.max(1, Math.round(sec / 60))} 分鐘`;

export default function FreeFix({ id, file, cues, second, onSecond, onStart, mac = null, panel = null, better, full, notes, onNotes, ask, knows, take, edited, paidFirst = false, onPaidFirst, tried = false, on, onTurn, extra, offer = true, warn, done }: {
  id: string;
  file: File;
  cues: Cue[];
  /** 第二個耳朵聽到的；聽過就存起來，重新整理不用再聽 */
  second: ChunkResult | null;
  onSecond: (r: ChunkResult) => void;
  /** 按了任何一個做法：前一個做法留下的錯誤可以拿掉了 */
  onStart?: () => void;
  /** 面板那台 Mac：裝了 Whisper 就請它一起聽 */
  mac?: PremiereLink | null;
  /** 面板：做到哪裡跟它說一聲 */
  panel?: PremiereLink | null;
  /**
   * 花錢請好一點的耳朵聽；沒給就不顯示。沒有 key 時 hear 是 null，按了去存 key。
   * 聽到幾成（paying）由那一頁記著：走到別步、別頁再回來都還在，才不會付兩次。
   */
  better?: { name: string; price: string; /** 已經付過、聽好留著的 */ kept: boolean; hear: (() => void) | null; getKey: () => void; paying: number | null; stop: () => void; error: string };
  /** 全部交給付費 AI；沒給就不顯示。沒有 key 時 start 是 null，按了去存 key */
  full?: { price: string; /** 聽的部分已經付過了 */ kept: boolean; start: (() => void) | null; /** 還缺哪幾家的 key */ lack: string[]; getKey: () => void; running: { label: string; value: number } | null; stop: () => void; error: string };
  /** 這一集的剪輯腳本或現場文字稿：放在題目裡一起給 Claude 看 */
  notes?: EpisodeNotes;
  onNotes?: (n: EpisodeNotes | undefined) => void;
  ask: () => Promise<string>;
  /** 這個代碼是這一份問過的：等的時候加了名詞表，題目重做過，照樣收得下 */
  knows?: (code: string) => boolean;
  /** 收下 Claude 的回答；all 是它有沒有寫完 */
  take: (text: string, all: boolean) => Promise<void>;
  /** 已經自己改過字：收下之後會整份換掉，先問 */
  edited: boolean;
  /** 在面板按的是付費的：直接開始，不走免費的 */
  paidFirst?: boolean;
  /** 付費的開始了，或改用免費的：這一次的選擇用掉了 */
  onPaidFirst?: (how: "paid" | "free") => void;
  /** 上一頁付費的停掉了、沒做完：停下來讓人選 */
  tried?: boolean;
  /** 正在自動改：整個畫面只有這一塊。不是的話，只留一顆「請 Claude 改一遍」 */
  on: boolean;
  /** 開始改（true）、不改了自己來（false） */
  onTurn: (on: boolean) => void;
  /** 改好了還想再找一次的（請 Claude 找怪怪的句子）：和付費的放在一起 */
  extra?: ReactNode;
  /** 改好了，可是有一段沒寫完：要放在看得到的地方 */
  warn?: string;
  /** 「想更準？」要不要給人看 */
  offer?: boolean;
  /** 收好了：改了幾句、幾句要聽。重新整理過就只剩空的；null 是還沒改 */
  done: string | null;
}) {
  const [hearing, setHearing] = useState<Hearing | null>(null);
  /** 從 Premiere 來、面板接得到 Claude：不用複製貼上 */
  const direct = !!usePanelClaude();
  /** 接不到公司的，但是自己的 Claude 裝了連接器：按送出就好 */
  const hands = useClaudeReady() === "none" ? "要複製、貼上一次" : "在 Claude 按一次送出就好";
  /** Claude 正在做別的（寫馬來文）：這時候整份換掉，它寫的就對不上了 */
  const other = useOtherAsk(id);
  /** 請 Claude 那一塊現在在等誰 */
  const [asking, setAsking] = useState<AskState>("writing");
  /** 自己的 Claude 正在寫 */
  const [waiting, setWaiting] = useState(false);
  const paying = better?.paying ?? null;
  /** of：這份指令是照哪一次聽的做的。換成花錢聽的那一刻，舊的還在，不能拿去問 */
  const [made, setMade] = useState<{ of: ChunkResult; text: string; notes: string } | null>(null);
  /** 付費的開始過、還沒做完：在這一頁停掉的、從面板再打開的都算 */
  const [stopped, setStopped] = useState(tried);
  const halted = stopped && !!full && done === null;
  const prompt = made && made.of === second && !halted ? made.text : "";
  const noteText = notes?.text ?? "";
  /** 換了文字稿、新的題目還沒做好：先不能按，不然拿去問的是舊的 */
  const stale = !!made && made.notes !== noteText;
  const [error, setError] = useState("");
  /** 公司的 Claude 正在寫、寫好還沒收：它看的是問的時候那一份，這時候換沒有用 */
  const writing = usePanelAsk(id);
  const [saving, setSaving] = useState(false);
  const pace = useClaudePace(writing, cues.length);
  const ear = useRef<AbortController | null>(null);
  const [three, setThree] = useState(false);
  /** 同一件事，給跑到一半的看：一打開就開始聽，那時候還不知道有沒有裝 */
  const installed = useRef(false);
  /** 瀏覽器聽完了，只剩 Mac 那邊：可以不等 */
  const [onlyMac, setOnlyMac] = useState(false);
  const macStop = useRef<AbortController | null>(null);
  useEffect(() => {
    if (mac && !second)
      void macEar(mac).then((e) => {
        installed.current = ["ready", "running", "done"].includes(e.state);
        if (alive.current) setThree(installed.current);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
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
    const of = second;
    let late = false;
    // 只是換文字稿：請 Claude 那一塊留在畫面上，不然它會忘記走哪一條路、自己又開始問
    setMade((m) => (m && m.of === of && m.notes !== noteText ? m : null));
    void ask().then(
      (text) => !late && setMade({ of, text, notes: noteText }),
      (e: unknown) => !late && setError((e as Error)?.message ?? String(e)),
    );
    return () => {
      late = true; // 換了一份文字稿：慢到的舊題目不要蓋過新的
    };
  }, [second, done, noteText]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 請 Mac 上加裝的那個聽。沒裝就什麼都不加；有裝但沒用到，把原因留在這一份裡 */
  async function askMac(signal: AbortSignal, onProgress: (v: number) => void): Promise<Pick<ChunkResult, "more" | "missed">> {
    if (!mac) return {};
    const stop = (macStop.current = new AbortController());
    const both = AbortSignal.any([signal, stop.signal]);
    const heard = await hearOnMac(mac, { signal: both, onProgress }).catch(() => "沒有回應");
    if (Array.isArray(heard)) return { more: [{ name: "whisper", parts: heard }] };
    if (stop.signal.aborted && !signal.aborted) return { missed: "你沒有等它聽完" };
    // 剛打開的時候它說有裝，按下去卻問不到：不是沒裝，是面板不在了
    return heard || installed.current ? { missed: heard || "面板關掉了，或 Premiere 沒有回應" } : {};
  }
  /** 上次少了 Mac 那個：只補它，瀏覽器那份不用重聽 */
  async function addMac() {
    if (ear.current || !second) return;
    const me = (ear.current = new AbortController());
    setHearing({ step: "listen", value: 0 });
    const t0 = performance.now();
    const extra = await askMac(me.signal, (v) => alive.current && setHearing({ step: "listen", value: v, ...(v > 0.05 ? { left: ((performance.now() - t0) / 1000 / v) * (1 - v) } : {}) }));
    if (ear.current === me) ear.current = null;
    if (alive.current) setHearing(null);
    if (me.signal.aborted) return;
    if (extra.more) {
      forgetAsked(id); // 剛才複製過的、正在問的都是舊的指令
    }
    onSecond({ ...second, missed: extra.more ? undefined : "面板關掉了，或 Premiere 沒有回應", ...extra });
  }

  // 打開就自己開始；聽過的（重新整理回來）直接接著請 Claude。沒聽成就停下來等人按，不要一直重來
  const paid = paying !== null || !!full?.running;
  const waitPaid = paidFirst && !!full;
  useEffect(() => {
    if (on && !second && !paid && !other && !waitPaid && !halted && !ear.current) void hear();
  }, [on, !other, waitPaid]); // eslint-disable-line react-hooks/exhaustive-deps
  const startPaid = on && waitPaid ? full?.start : null;
  useEffect(() => {
    if (!startPaid) return;
    startPaid();
  }, [!startPaid]); // eslint-disable-line react-hooks/exhaustive-deps
  const paidOn = !!full?.running;
  useEffect(() => {
    if (!paidOn) return;
    setStopped(true);
    onPaidFirst?.("paid"); // 面板選的、在這裡按的都算：開始過了
  }, [paidOn]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 改用別的做法了：面板選的付費、付費停在一半，都不算數了 */
  const notPaid = () => {
    if (tried || stopped || paidFirst) onPaidFirst?.("free");
  };
  /** 不等了，自己改：聽到一半的、Claude 寫到一半的都停 */
  const leave = () => {
    ear.current?.abort();
    forgetAsked(id);
    setError("");
    setStopped(false);
    onTurn(false);
    notPaid(); // 不然之後按「請 Claude 改一遍」，會照面板那時候選的直接開始付費
  };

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
      // 兩邊同時聽。Mac 那邊比較久：瀏覽器聽完還沒好就等它
      let onMac = 0;
      let here: Hearing = { step: "open", value: 0 };
      let waiting = !!mac;
      const t0 = performance.now();
      const show = () => {
        if (!alive.current) return;
        if (here.step !== "listen" || !waiting) return setHearing(here);
        // 進度和還要多久都看比較慢的那一邊；Mac 剛開始在載入模型，算不準先不說
        const spent = (performance.now() - t0) / 1000;
        const left = onMac > 0.05 ? Math.max(here.value < 1 ? (here.left ?? 0) : 0, (spent / onMac) * (1 - onMac)) : 0;
        setHearing({ step: "listen", value: Math.min(here.value, onMac), ...(left ? { left } : {}) });
      };
      const other = askMac(me.signal, (v) => ((onMac = Math.max(onMac, v)), show())).finally(() => (waiting = false));
      const r = await listen(pcm, model, { signal: me.signal, onProgress: (p) => ((here = p), show()) });
      if (!r.words.length) throw new Error("沒有聽到有人講話。");
      here = { step: "listen", value: 1 };
      if (waiting && alive.current) setOnlyMac(true);
      show();
      const extra = await other;
      if (me.signal.aborted) return;
      onSecond({ words: r.words, segments: r.cues, text: r.cues.map((c) => c.text).join(""), ...extra });
    } catch (e) {
      if (!me.signal.aborted && alive.current) setError((e as Error)?.message ?? String(e));
    } finally {
      if (ear.current === me) ear.current = null;
      if (alive.current) setOnlyMac(false);
      me.abort(); // 這邊出錯了，就不要再問 Mac 聽到哪
      if (alive.current) setHearing(null);
    }
  }

  const [pasting, setPasting] = useState<string | null>(null);
  /** 看過這一集文字稿的 Claude 猜得出電腦聽錯的人名、店名：錯少四分之一（sweetice-research 035 第十一、十二段） */
  const changeNotes = (n: EpisodeNotes | undefined) => {
    forgetAsked(id); // 複製過的是舊的題目
    setPasting(null);
    onNotes?.(n);
  };
  const notesBox = onNotes && !(writing && !writing.failed) && (
    <div className="ep-notes">
      {notes ? (
        <small>
          <IconCheck size={16} /> Claude 會一起看{notes.title ? `「${notes.title}」` : "你貼的文字稿"}，人名、店名猜得比較準。{" "}
          <button type="button" className="link-btn" onClick={() => changeNotes(undefined)}>
            不是這一集？拿掉
          </button>
        </small>
      ) : pasting === null ? (
        <small>
          有這一集的剪輯腳本或現場文字稿？{" "}
          <button type="button" className="link-btn" onClick={() => setPasting("")}>
            貼上來
          </button>
          ，人名、店名會更準。
        </small>
      ) : (
        <>
          <label>
            在 Google 文件全選、複製，貼在這裡
            <textarea
              rows={4}
              value={pasting}
              onChange={(e) => setPasting(e.target.value)}
              // 貼上就用，不用再按一次：「用這份」沒按到，Claude 就沒看到
              onPaste={(e) => {
                const text = e.clipboardData.getData("text");
                if (!text.trim()) return;
                e.preventDefault();
                changeNotes(readNotes({ title: "", text: `${pasting}\n${text}` }));
              }}
              autoFocus
            />
          </label>
          <button
            type="button"
            className="btn small"
            disabled={!pasting.trim()}
            onClick={() => changeNotes(readNotes({ title: "", text: pasting }))}
          >
            用這份
          </button>{" "}
          <button type="button" className="link-btn" onClick={() => setPasting(null)}>
            不貼了
          </button>
        </>
      )}
    </div>
  );

  /** 花錢的那兩個；已經付過的不再列 */
  const paidWays = [
    better && (!second?.by || done !== null) && {
      id: "better" as const,
      ready: !!better.hear || !!second?.by,
      name: better.kept || second?.by ? `${better.name} 聽，上次付過了` : `${better.name} 聽，${better.price}`,
      how: `${direct ? "Claude 改，不用複製貼上。" : `你訂閱的 Claude 改，${hands}。`}聲音會傳給 ${better.name}。`,
      button: better.kept || second?.by ? "用聽好的那份" : better.hear ? `花${better.price}` : `先存 ${better.name} key`,
      go: second?.by ? () => {} : (better.hear ?? better.getKey),
    },
    full && {
      id: "full" as const,
      ready: !!full.start,
      name: `全付費，${full.price}`,
      how: `${full.kept ? "已經付過的不用再付。" : ""}ElevenLabs 和 OpenAI 聽，OpenAI 邊聽邊寫。不用複製貼上，等幾分鐘就好。聲音會傳給這兩家。`,
      button: full.start ? `花${full.price}` : `先存 ${full.lack.join("、")} key`,
      go: full.start ?? full.getKey,
    },
  ].filter((w) => !!w);
  const freeWay = three ? (notes ? "notes3" : "free3") : "free";
  /** 按了「想更準？」 */
  const [redo, setRedo] = useState(false);
  useEffect(() => setRedo(false), [on, done]); // 換了一份就收起來
  const more = (paidWays.length > 0 || notesBox || extra) && !paid && (on || redo) && (
    <Advanced key={String(on)} open={!on} title="想更準？" summary={on ? (paidWays.length ? "付費的做法" : "貼這一集的文字稿") : undefined}>
      {done !== null && extra}
      {done === null && (!notes || !on) && notesBox}
      {paidWays.length > 0 && (
        <>
          <p>免費的每分鐘剩{LEFT[freeWay]}錯。付費的：</p>
          <ol className="ways">
            {paidWays.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  className="btn"
                  disabled={!!other && !on}
                  onClick={() => {
                    // 前一個做法的錯誤不要留著，不然看不出這一次怎麼了
                    setError("");
                    onStart?.();
                    // 只是去存 key：免費的照樣做，不要停
                    if (w.ready) {
                      ear.current?.abort();
                      forgetAsked(id);
                      if (w.id === "better") {
                        setStopped(false); // 不接著做全付費的了
                        onTurn(true); // 聽好了接著請 Claude 改
                        notPaid();
                      }
                    }
                    w.go();
                  }}
                >
                  {w.button}
                </button>
                <div>
                  <strong>{w.name}</strong>
                  <span className="way-left">每分鐘剩{LEFT[w.id]}錯</span>
                  <small>{w.how}</small>
                </div>
              </li>
            ))}
          </ol>
          <small className="ways-note">「錯」是會讓觀眾誤會的地方，用兩集節目量的，每一集會不一樣。不管用哪一個，用之前都要整份看過一遍。</small>
        </>
      )}
    </Advanced>
  );
  const problem = error || better?.error || full?.error;

  // 走開也知道：分頁標題寫做到哪、好了或要按一下的時候說
  /** 停下來等人：沒有公司的 Claude 可以直接問、要按「收下」 */
  const yourTurn = (!!second && !!prompt && asking === "turn") || (waitPaid && !full?.start);
  const stuck = (halted && !paid) || (!!second && !!prompt && asking === "stuck");
  const busy = on && done === null && !paid && !problem && !yourTurn && !stuck;
  const doing = hearing?.step === "model" ? "第一次用，先準備一下" : hearing ? "電腦再聽一遍" : "Claude 正在改";
  useRunSignals(busy, hearing ? hearing.value : null, doing, !!problem || stuck, "#/transcribe/2", on && yourTurn && !problem ? { mark: "👉 要你按一下", note: "回到這一頁按一下，就會接著做" } : undefined);

  const say: PanelSay | null = !on && !paid
    ? null
    : problem
      ? { stage: "stuck", note: problem }
      : full?.running
        ? { stage: "paid", value: full.running.value }
        : paying !== null
          ? { stage: "paid", value: paying }
          : hearing
            ? { stage: "listen", ...(hearing.step === "listen" ? { value: hearing.value, ...(hearing.left ? { left: hearing.left } : {}) } : { note: hearing.step === "model" ? "第一次用，先準備一下" : "正在準備" }) }
            : stuck
              ? { stage: "stuck", note: halted ? "付費的沒有做完，回網頁選要接著做，還是改用免費的" : "Claude 這次沒有做成，回網頁看要怎麼接著做" }
            : yourTurn
              ? { stage: "turn", note: "回網頁按一下，就會接著做" }
              : second
                ? { stage: "claude", ...pace, ...(pace.value === undefined ? { note: "整集大約幾分鐘" } : {}) }
                : null;
  usePanelSay(panel, say);
  useEffect(() => {
    premiereWorking(busy || paid);
    return () => void premiereWorking(false);
  }, [busy, paid]);
  /** 新的面板會跟著顯示進度、好了會叫人；舊的才要靠瀏覽器的通知 */
  const listens = usePanelListens(panel);

  if (!on && !paid) {
    const ways = (paidWays.length > 0 || extra || (done === null && notesBox)) && !redo && (offer || done === null);
    const say = done === null ? "這是電腦轉的草稿，AI 沒有改過。" : done;
    if (!say && !ways && !redo && !problem) return null;
    return (
      <section className="free-fix quiet" aria-label="請 Claude 改一遍">
        <p className="fix-line">
          {done && <IconCheck size={16} />}
          {say && <span>{say}</span>}
          {done && panel && spentOn(panel.token) > 0 && <small>{spentText(spentOn(panel.token))}</small>}
          {done === null && (
            <button type="button" className="link-btn" disabled={!!other} onClick={() => (setError(""), onStart?.(), onTurn(true))}>
              請 Claude 改一遍
            </button>
          )}
          {ways && (
            <button type="button" className="link-btn" onClick={() => setRedo(true)}>
              想更準？
            </button>
          )}
          {done === null && (other || edited) && <small>{other ? `Claude 正在做「${other}」，做完再按。` : "會整份換掉，你改過的字也會換掉，換之前會再問你。"}</small>}
        </p>
        {done !== null && warn && <Alert kind="warn">{warn}</Alert>}
        {problem && <Alert kind="error">{problem}</Alert>}
        {more}
      </section>
    );
  }

  /** 正在改：一條路走到哪，一眼看得到。做完的打勾，正在做的才展開 */
  const step = (state: "done" | "now" | "next", title: string, body?: ReactNode) => (
    <li className={state} aria-current={state === "now" ? "step" : undefined}>
      <span className="making-dot" aria-hidden="true">
        {state === "done" && <IconCheck size={16} />}
      </span>
      <div>
        <strong>{title}</strong>
        {state === "now" && body}
      </div>
    </li>
  );
  const heard = !!second && !hearing && paying === null;
  /** 停住的時候，另一條走得通的路：和「用我自己的 Claude 改」放在一起 */
  const meWay = (
    <button type="button" className="btn making-leave" onClick={leave}>
      我自己改
    </button>
  );
  return (
    <section className="free-fix making" aria-label="請 Claude 改一遍">
      <h3>{stuck || problem ? "停住了，要你選一個" : yourTurn ? "要你按一下" : "AI 正在改字幕"}</h3>
      <ol className="making-steps">
        {step("done", `草稿轉好了，${cues.length} 句`)}
        {halted && !paid ? (
          step(
            "now",
            "付費的 AI 聽和寫",
            <div className="free-again">
              <small>停掉了，或沒有做完。聽好的、寫好的會留著，不用再付；停的時候正在聽、正在寫的那一段，可能會再算一次錢。</small>
              <button type="button" className="btn primary" onClick={full!.start ?? full!.getKey}>
                {full!.start ? `接著做（${full!.price}）` : `先存 ${full!.lack.join("、")} key`}
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setStopped(false);
                  onPaidFirst?.("free");
                  onStart?.();
                  if (!second) void hear();
                }}
              >
                改用免費的
              </button>
              {meWay}
            </div>,
          )
        ) : waitPaid && !full?.running ? (
          step(
            "now",
            "付費的 AI 聽和寫",
            <div className="free-again">
              <button type="button" className="btn primary" onClick={full!.getKey}>
                先存 {full!.lack.join("、")} key
              </button>
              <button type="button" className="link-btn" onClick={() => onPaidFirst?.("free")}>
                改用免費的
              </button>
              <small>存好就會自己開始，{full!.price}。</small>
            </div>,
          )
        ) : full?.running ? (
          step(
            "now",
            "付費的 AI 聽和寫",
            <>
              <Progress value={full.running.value} label={full.running.label} />
              <button type="button" className="btn small" onClick={full.stop}>
                <IconStop size={16} /> 停止
              </button>
            </>,
          )
        ) : (
          <>
            {step(
              heard ? "done" : "now",
              paying !== null || second?.by ? `${better?.name ?? "付費的"} ${heard ? "聽好了" : "再聽一遍"}` : heard ? "電腦又聽了一遍，對照聽錯的字" : "電腦再聽一遍，找聽錯的字",
              paying !== null ? (
                <>
                  <Progress value={paying} label="大約一分鐘" />
                  <button type="button" className="btn small" onClick={better!.stop}>
                    <IconStop size={16} /> 停止
                  </button>
                </>
              ) : hearing ? (
                <>
                  <Progress
                    value={hearing.value}
                    label={hearing.step === "model" ? "第一次用，先準備一下（只有這次）" : hearing.step === "open" ? "正在準備…" : hearing.left ? `還要約 ${minutes(hearing.left)}` : "正在聽"}
                  />
                  {onlyMac && (
                    <small>
                      在等 Mac 上加裝的那個聽完，錯會少大約三成。{" "}
                      <button type="button" className="link-btn" onClick={() => macStop.current?.abort()}>
                        不等它，先用聽好的
                      </button>
                    </small>
                  )}
                </>
              ) : (
                <div className="free-again">
                  {other ? (
                    <small>Claude 正在做「{other}」，做完會自己開始。</small>
                  ) : (
                    <button type="button" className="btn primary" onClick={() => (setError(""), onStart?.(), void hear())}>
                      <IconSparkle size={18} />
                      {problem ? "再試一次" : "開始"}
                    </button>
                  )}
                </div>
              ),
            )}
            {step(
              heard ? "now" : "next",
              direct && !stuck ? "Claude 改錯字、斷句（用公司的額度，不另外花錢）" : "Claude 改錯字、斷句",
              prompt ? (
                <>
                  {second?.missed && !second.by && !direct && (
                    <small>
                      這一份沒用到 Mac 上加裝的聽寫程式（{second.missed}），錯會多一點。
                      {mac && (
                        <button type="button" className="link-btn" onClick={() => void addMac()}>
                          再試一次
                        </button>
                      )}
                    </small>
                  )}
                  <AskClaude
                    key={second?.by ? "paid" : "free"}
                    id={id}
                    cues={cues}
                    what="改字幕"
                    onWait={setWaiting}
                    onState={setAsking}
                    hold={edited ? "收下會整份換掉，你自己改過的字也會換掉。" : undefined}
                    label="複製，打開 Claude"
                    go="請 Claude 改"
                    start={on}
                    quiet
                    anytime={!edited}
                    prompt={() => prompt}
                    busy={saving || stale}
                    stamp={noteText}
                    children={stuck && meWay}
                    take={(text, _before, sure) => {
                      if (isMalayAnswer(text) || onlyLatin(text, cues)) throw new Error("這是馬來文的回答，貼到「加馬來文」那一格。");
                      checkPasted(text, prompt, knows);
                      if (edited && !sure && !window.confirm("收下 Claude 改的會整份換掉，你剛才自己改過的字也會換掉。要換嗎？")) return false;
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
                !error && <small>正在準備要給 Claude 的內容…</small>
              ),
            )}
          </>
        )}
      </ol>
      {problem && <Alert kind="error">{problem}</Alert>}
      {/* 一開始就看得到給它看哪一份：面板可能抓錯集 */}
      {notes && !waiting && !paid && notesBox}
      {(busy || paid) && <p className="making-note">可以回 Premiere 剪別條，{listens ? "好了面板會說。" : ""}這一頁和 Premiere 先不要關。</p>}
      {(busy || paid) && !listens && <NotifyLine short />}
      {!paid && !stuck && (problem ? meWay : (
        <button type="button" className="link-btn making-leave" onClick={leave}>
          不等了，我自己改
        </button>
      ))}
      {more}
    </section>
  );
}
