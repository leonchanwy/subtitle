// 免費草稿改準一點：這台電腦再聽一遍（第二個免費的耳朵）→ 貼給訂閱的 Claude → 貼回來。全程不用 key、不花錢。
// 三個做法都寫清楚花多少、剩多少錯：免費；付費轉錄聽、訂閱的 Claude 改（better）；全部交給付費 AI（full）。
import { useEffect, useRef, useState } from "react";
import { Alert, Progress } from "../components";
import { IconCheck, IconStop } from "../icons";
import { decodeToMono16k } from "../lib/audio";
import { checkPasted, pastedAll } from "../lib/pipeline/freeCompose";
import { type EpisodeNotes, readNotes } from "../lib/notes";
import { isMalayAnswer } from "../lib/pipeline/freeMalay";
import type { Cue } from "../lib/pipeline/highlights";
import { type Progress as Hearing, listen } from "../lib/sense/listen";
import { findModel, hasModel } from "../lib/sense/store";
import { type PremiereLink, hearOnMac, macEar } from "../lib/premiereLink";
import type { ChunkResult } from "../lib/transcribe";
import AskClaude, { forgetAsked, useOtherAsk } from "./AskClaude";
import { useClaudeReady } from "./DoorAsk";
import { dropPanelAsk, panelAsk, usePanelAsk } from "../lib/panelAsk";
import { usePanelClaude } from "../lib/usePanelClaude";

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

export default function FreeFix({ id, file, cues, second, onSecond, onStart, mac = null, better, full, notes, onNotes, ask, knows, take, edited, watching = false, done }: {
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
  /** 正在「看一遍」：收下會從頭來過，打到一半的字也會不見，先問 */
  watching?: boolean;
  /** 收好了：改了幾句、幾句要聽 */
  done: string | null;
}) {
  const [hearing, setHearing] = useState<Hearing | null>(null);
  /** 從 Premiere 來、面板接得到 Claude：不用複製貼上 */
  const direct = !!usePanelClaude();
  /** 接不到公司的，但是自己的 Claude 裝了連接器：按送出就好 */
  const hands = useClaudeReady() === "none" ? "要複製、貼上一次" : "在 Claude 按一次送出就好";
  /** 自己的 Claude 正在寫：別的做法先收起來 */
  const [waiting, setWaiting] = useState(false);
  /** Claude 正在做別的（寫馬來文）：這時候整份換掉，它寫的就對不上了 */
  const other = useOtherAsk(id);
  /** 按了一個做法、那時候聽到哪一份：聽到新的才直接請 Claude 改。只是去存 key、按了停止，不能自己開始 */
  const [chosen, setChosen] = useState<{ had: ChunkResult | null } | null>(null);
  const paying = better?.paying ?? null;
  /** of：這份指令是照哪一次聽的做的。換成花錢聽的那一刻，舊的還在，不能拿去問 */
  const [made, setMade] = useState<{ of: ChunkResult; text: string; notes: string } | null>(null);
  const prompt = made && made.of === second ? made.text : "";
  const noteText = notes?.text ?? "";
  /** 換了文字稿、新的題目還沒做好：先不能按，不然拿去問的是舊的 */
  const stale = !!made && made.notes !== noteText;
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const ear = useRef<AbortController | null>(null);
  const [three, setThree] = useState(false);
  /** 瀏覽器聽完了，只剩 Mac 那邊：可以不等 */
  const [onlyMac, setOnlyMac] = useState(false);
  const macStop = useRef<AbortController | null>(null);
  useEffect(() => {
    if (mac && !second) void macEar(mac).then((e) => alive.current && setThree(["ready", "running", "done"].includes(e.state)));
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
    return heard || three ? { missed: heard || "面板關掉了，或 Premiere 沒有回應" } : {};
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
      setChosen({ had: second }); // 不用複製貼上的：聽好了直接拿新的去問
    }
    onSecond({ ...second, missed: extra.more ? undefined : "面板關掉了，或 Premiere 沒有回應", ...extra });
  }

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
  /** 公司的 Claude 正在寫、寫好還沒收：它看的是問的時候那一份，這時候換沒有用 */
  const writing = usePanelAsk(id);
  const notesBox = onNotes && !(writing && !writing.failed) && (
    <div className="ep-notes">
      {notes ? (
        <small>
          <IconCheck size={16} /> Claude 會一起看{notes.title ? `「${notes.title}」` : "你貼的文字稿"}，人名、店名猜得比較準。{" "}
          <button type="button" className="link-btn" onClick={() => changeNotes(undefined)}>
            不要給它看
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
    better && !second?.by && {
      id: "better" as const,
      name: better.kept ? `${better.name} 聽，上次付過了` : `${better.name} 聽，${better.price}`,
      how: `${direct ? "Claude 改，不用複製貼上。" : `你訂閱的 Claude 改，${hands}。`}聲音會傳給 ${better.name}。`,
      button: better.kept ? "用聽好的那份" : better.hear ? `花${better.price}` : `先存 ${better.name} key`,
      go: better.hear ?? better.getKey,
    },
    full && {
      id: "full" as const,
      name: `全付費，${full.price}`,
      how: `${full.kept ? "已經付過的不用再付。" : ""}ElevenLabs 和 OpenAI 聽，OpenAI 邊聽邊寫。不用複製貼上，等幾分鐘就好。聲音會傳給這兩家。`,
      button: full.start ? `花${full.price}` : `先存 ${full.lack.join("、")} key`,
      go: full.start ?? full.getKey,
    },
  ].filter((w) => !!w);
  const way = (w: { id: keyof typeof LEFT; name: string; how: string; button: string; go: () => void; main?: boolean }) => (
    <li key={w.id}>
      <button
        type="button"
        className={w.main ? "btn primary" : "btn"}
        disabled={!!other}
        onClick={() => {
          // 前一個做法的錯誤不要留著，不然看不出這一次怎麼了
          setError("");
          onStart?.();
          setChosen({ had: second });
          if (panelAsk(id)?.failed) dropPanelAsk(id);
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
  );
  const note = <small className="ways-note">「錯」是會讓觀眾誤會的地方，用兩集節目量的，每一集會不一樣。不管用哪一個，用之前都要整份看過一遍。</small>;

  if (done)
    return (
      <p className="watch-helped">
        <IconCheck size={16} /> {done}
      </p>
    );
  return (
    <section className="free-fix" aria-label="請 Claude 改一遍">
      <p>
        <strong>這是免費草稿，錯字還很多。</strong>
        {!second && paidWays.length ? "選一個做法改好，再自己看：" : `先請 Claude 改一遍，再自己看。${direct ? "" : "用你訂閱的 Claude，不另外花錢。"}`}
      </p>
      {full?.running ? (
        <>
          <Progress value={full.running.value} label={full.running.label} />
          <p>寫好會整份換掉，所以下面先鎖住不能改。可以去做別的，不要關掉這一頁。</p>
          <button type="button" className="btn small" onClick={full.stop}>
            <IconStop size={16} /> 停止
          </button>
        </>
      ) : paying !== null ? (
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
          {onlyMac && <p className="hint">瀏覽器聽好了，在等 Mac 上加裝的那個。等它，錯會少大約三成。</p>}
          <button type="button" className="btn small" onClick={() => (onlyMac ? macStop.current : ear.current)?.abort()}>
            <IconStop size={16} /> {onlyMac ? "不等了，先用這份" : "停止"}
          </button>
        </>
      ) : !second ? (
        <>
          {other && <p className="hint">Claude 正在做「{other}」，做完再選。</p>}
          <ol className="ways">
            {way({ id: three ? (notes ? "notes3" : "free3") : "free", name: "免費", how: `這台電腦用${three ? "兩個" : "另一個"}程式再聽一遍，${direct ? "再請 Claude 改，不用複製貼上" : `你訂閱的 Claude 改，${hands}`}。聲音不會傳出去。`, button: "用免費的", go: () => void hear(), main: true })}
            {paidWays.map(way)}
          </ol>
          {notesBox}
          {note}
        </>
      ) : prompt ? (
        <>
          {second.by && (
            <p role="status">
              <IconCheck size={16} /> {better?.name ?? "付費的"} 聽好了，把這一份給 Claude。
            </p>
          )}
          {second.missed && !second.by && (
            <p className="hint">
              這一份沒用到 Mac 上加裝的聽寫程式（{second.missed}），錯會多一點。
              {mac && (
                <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={() => void addMac()}>
                  再試一次
                </button>
              )}
            </p>
          )}
          {!waiting && notesBox}
          <AskClaude
            key={second.by ? "paid" : "free"}
            id={id}
            cues={cues}
            what="改字幕"
            onWait={setWaiting}
            hold={edited ? "收下會整份換掉，你自己改過的字也會換掉。" : watching ? "收下會整份換掉，要從頭看。" : undefined}
            label="複製，打開 Claude"
            go="請 Claude 改"
            start={!!chosen && second !== chosen.had}
            prompt={() => prompt}
            busy={saving || stale}
            stamp={noteText}
            take={(text, _before, sure) => {
              if (isMalayAnswer(text) || onlyLatin(text, cues)) throw new Error("這是馬來文的回答，貼到下面「加馬來文」那一格。");
              checkPasted(text, prompt, knows);
              if (watching && !sure) return false;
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
        !error && <p className="hint">正在準備要給 Claude 的內容…</p>
      )}
      {second && !waiting && !full?.running && paying === null && !hearing && paidWays.length > 0 && (
        <div className="ways-more">
          <p>想更準，可以改用：</p>
          <ol className="ways">{paidWays.map(way)}</ol>
          {note}
        </div>
      )}
      {(error || better?.error || full?.error) && <Alert kind="error">{error || better?.error || full?.error}</Alert>}
    </section>
  );
}
