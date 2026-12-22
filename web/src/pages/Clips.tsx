// 「挑短片」獨立頁：放字幕（SRT 或 Premiere 專案檔）和影片，直接挑，不用重新轉錄。
// 挑選、預覽、交給 Claude 和下載頁用的是同一個面板（HighlightsPanel）。
import { useEffect, useMemo, useState } from "react";
import { Advanced, Alert, FileDrop, PageHeader, Section, Segmented } from "../components";
import { IconScissors } from "../icons";
import { type ClipLine, type ClipSource, clipsId, linesFromSequence, linesFromSrt, loadClips, longSequences, mainRow, saveClips } from "../lib/clipSource";
import { type HistoryEntry, listHistory } from "../lib/history";
import { useKeys } from "../lib/keys";
import { HIGHLIGHTS_FROM, type Highlight, linesIn } from "../lib/pipeline/highlights";
import { DEFAULT_PRESET, isCcy } from "../lib/presets";
import { parsePastShorts, savePastShorts, usePastShorts } from "../lib/pastShorts";
import { type PrSequence, ProjectError, readProject } from "../lib/prproj";
import { formatClock } from "../lib/ranges";
import { baseName, readFileText } from "../lib/srt";
import { cuesToSrt } from "../lib/transcribe";
import { getKeptFile } from "../lib/work";
import HighlightsPanel, { useHighlightJob } from "./HighlightsPanel";

/** 換頁再回來還在（檔案只能留在這個分頁裡） */
type Kept = { media: File | null; seconds: number | null; subName: string | null; source: ClipSource | null; found: Highlight[] | null; ccy: boolean | null };
const EMPTY: Kept = { media: null, seconds: null, subName: null, source: null, found: null, ccy: null };
let kept: Kept = EMPTY;

const endOf = (lines: ClipLine[]) => lines.reduce((n, l) => Math.max(n, l.end), 0);

/** 影片多長；讀不到回傳 null */
const lengthOf = (f: File) =>
  new Promise<number | null>((resolve) => {
    const el = document.createElement("video");
    const url = URL.createObjectURL(f);
    const done = (n: number | null) => (URL.revokeObjectURL(url), resolve(n));
    el.preload = "metadata";
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });

export default function Clips() {
  const { keys } = useKeys();
  const [state, setState] = useState<Kept>(kept);
  const set = (patch: Partial<Kept>) => setState((kept = { ...kept, ...patch }));
  const { media, seconds, subName, source, found } = state;
  /** 沒選過就照影音轉字幕上次用的片種 */
  const ccy = state.ccy ?? isCcy(localStorage.getItem("atsub.preset") ?? DEFAULT_PRESET);
  const [reading, setReading] = useState<number | null>(null);
  const [choices, setChoices] = useState<PrSequence[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [past, setPast] = useState<HistoryEntry[]>([]);
  const scores = usePastShorts();
  useEffect(() => {
    void listHistory()
      .then((all) => setPast(all.filter((e) => e.data?.kind === "transcribe" && endOf(e.data.cues.map((c) => ({ ...c, rows: [] }))) >= HIGHLIGHTS_FROM).slice(0, 5)))
      .catch(() => {});
  }, []);

  const id = useMemo(() => (source ? clipsId(source) : ""), [source]);
  useHighlightJob(id, (list) => set({ found: list }));
  const cues = useMemo(() => source?.lines.map((l) => ({ start: l.start, end: l.end, text: mainRow(l.rows) })) ?? [], [source]);

  function use(next: ClipSource, picked?: Highlight[]) {
    if (!next.lines.length) return setError("這個檔案裡沒有字幕。");
    setChoices([]);
    set({ source: next, found: loadClips(clipsId(next)) ?? picked ?? null });
  }
  async function take(f: File | null) {
    if (!f) return;
    setError(null);
    if (/\.json$/i.test(f.name)) {
      try {
        await savePastShorts(parsePastShorts(await f.text()));
      } catch (e) {
        setError((e as Error).message);
      }
      return;
    }
    if (!/\.(srt|prproj)$/i.test(f.name)) {
      set({ media: f, seconds: null });
      const n = await lengthOf(f);
      if (kept.media === f) set({ seconds: n });
      return;
    }
    setChoices([]);
    set({ subName: f.name, source: null, found: null });
    try {
      if (/\.srt$/i.test(f.name)) return use({ name: baseName(f.name), lines: linesFromSrt(await readFileText(f)) });
      setReading(0);
      const seqs = longSequences(await readProject(f, { onProgress: (p) => setReading(Math.floor(p * 100)) }), kept.seconds);
      if (kept.subName !== f.name) return;
      if (!seqs.length) setError("這個專案裡沒有字幕軌。字幕如果是用圖形做的，請匯出 SRT 再放。");
      else if (seqs.length === 1) pick(seqs[0]);
      else setChoices(seqs.slice(0, 6));
    } catch (e) {
      setError(e instanceof ProjectError || /SRT/.test((e as Error)?.message ?? "") ? (e as Error).message : "讀不了這個檔案，請匯出 SRT 再放。");
    } finally {
      setReading(null);
    }
  }
  const pick = (s: PrSequence) => use({ name: s.name, lines: linesFromSequence(s), sequence: s.name });
  function reuse(e: HistoryEntry) {
    if (e.data?.kind !== "transcribe") return;
    setError(null);
    const d = e.data;
    const f = getKeptFile();
    set({ subName: e.title, ...(f && f.name === d.fileName && f.size === d.fileSize ? { media: f, seconds: null } : {}) });
    if (kept.media === f && f) void lengthOf(f).then((n) => kept.media === f && set({ seconds: n }));
    try {
      use({ name: baseName(d.fileName), lines: linesFromSrt(e.finalSrt ?? e.files[0]?.content ?? cuesToSrt(d.cues)) }, d.highlights);
    } catch {
      setError("這一筆紀錄讀不到字幕。");
    }
  }

  const over = source && seconds ? endOf(source.lines) - seconds : 0;
  return (
    <div>
      <PageHeader icon={<IconScissors size={24} />} title="挑短片" desc="放做好的字幕和影片，Claude 挑出適合剪短片的段落，也能挑片頭預告。不用重新轉錄，也不用 key。" />
      <Section step={1} title="放檔案">
        <div className="drop-row">
          <FileDrop compact accept=".srt,.prproj" label={subName ?? "字幕"} hint="定稿 SRT，或剪好的 Premiere 專案檔" file={null} onFile={(f) => void take(f)} />
          <FileDrop compact accept="video/*,audio/*,.mp4,.mov,.mp3,.m4a,.wav" label={media?.name ?? "影片"} hint={media ? (seconds ? formatClock(seconds) : "") : "用來預覽；聲音檔也可以"} file={null} onFile={(f) => void take(f)} />
        </div>
        {reading !== null && <p className="hint">正在讀專案檔 {reading}%…</p>}
        {error && <Alert kind="error">{error}</Alert>}
        {choices.length > 0 && (
          <div className="clip-pick" role="group" aria-label="哪一條是長片">
            <p>這個專案有 {choices.length} 條時間軸有字幕，哪一條是輸出這支影片的？</p>
            {choices.map((s, i) => (
              <button key={i} className="btn small" onClick={() => pick(s)}>
                {s.name}（{formatClock(Math.max(...s.cues.map((c) => c.end)))}，{s.cues.length} 句）
              </button>
            ))}
          </div>
        )}
        {!source && !choices.length && past.length > 0 && (
          <div className="clip-pick" role="group" aria-label="用做過的字幕">
            <p>或用以前在這裡做好的：</p>
            {past.map((e) => (
              <button key={e.id} className="btn small" onClick={() => reuse(e)}>
                {e.title}
              </button>
            ))}
          </div>
        )}
        {/* 找類似的要用 OpenAI 算；在瀏覽器裡照字面比對試過，差很多（研究 001） */}
        {keys.openai && (
          <Advanced title="頻道成績" summary={scores ? `${scores.name} ${scores.list.length} 支短片，到 ${scores.until}` : "放一次，會列出以前類似的短片成績怎樣，給人參考"}>
            <FileDrop compact accept=".json" label={scores ? "換新的成績檔" : "頻道成績檔"} hint="只存在這個瀏覽器" file={null} onFile={(f) => void take(f)} />
            {scores && (
              <button className="link-btn" onClick={() => void savePastShorts(null)}>
                拿掉
              </button>
            )}
          </Advanced>
        )}
      </Section>
      {source && (
        <Section step={2} title="看過再選">
          <div className="clip-info">
            <p className="hint">
              {source.name}・{source.lines.length} 句・{formatClock(endOf(source.lines))}
            </p>
            <Segmented label="什麼節目" value={ccy ? "ccy" : "other"} options={[{ value: "ccy", label: "CCY 節目" }, { value: "other", label: "其他影片" }]} onChange={(v) => set({ ccy: v === "ccy" })} />
          </div>
          {over > 2 && <Alert kind="warn">字幕比影片長 {Math.round(over)} 秒，可能不是同一支影片，時間會對不上。</Alert>}
          <HighlightsPanel
            key={id}
            id={id}
            name={source.name}
            file={media}
            cues={cues}
            ccy={ccy}
            keys={{ anthropic: keys.anthropic, openai: keys.openai, google: keys.google }}
            found={found}
            wait={null}
            note={null}
            video={{ name: media?.name ?? source.name, seconds, sequence: source.sequence }}
            srtOf={(h, whole) => cuesToSrt(linesIn(source.lines, h, whole).map((l) => ({ start: l.start, end: l.end, text: l.rows.join("\n") })))}
            onChange={(list) => set({ found: list })}
            save={(list) => saveClips(id, list)}
          />
        </Section>
      )}
    </div>
  );
}
