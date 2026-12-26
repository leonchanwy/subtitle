// 片頭預告：請訂閱的 Claude 從整集挑幾段爆點，人勾、排、聽過，再交給 Claude 在 Premiere 接好。
import { useMemo, useState } from "react";
import { CopyButton, openApp } from "../components";
import { IconPlay, IconSparkle } from "../icons";
import { claudeLink, teaserPromptFor } from "../lib/claudeClips";
import { type Cue, type Highlight, timecode } from "../lib/pipeline/highlights";
import { type TeaserClip, loadTeaser, readTeaser, saveTeaser, teaserAsk, teaserSeconds } from "../lib/pipeline/teaser";
import { formatClock } from "../lib/ranges";
import AskClaude, { hasAsked } from "./AskClaude";
import ClipCut from "./ClipCut";

export default function TeaserPanel({ id, file, cues, ccy, video, wait }: { id: string; file: File | null; cues: Cue[]; ccy: boolean; video: { name: string; seconds: number | null; sequence?: string }; wait: string | null }) {
  const [list, setList] = useState<TeaserClip[] | null>(() => loadTeaser(id));
  const [again, setAgain] = useState(() => hasAsked(`teaser:${id}`));
  /** 按了幾次預覽；0 是沒打開 */
  const [playing, setPlaying] = useState(0);
  const [sent, setSent] = useState<string | null>(null);
  const change = (next: TeaserClip[]) => {
    setList(next);
    saveTeaser(id, next);
    setSent(null);
  };
  const on = useMemo(() => list?.filter((c) => c.on) ?? [], [list]);
  /** 預覽用同一個播放器：照順序一段接一段 */
  const joined = useMemo<Highlight | null>(
    () => (on.length ? { title: "片頭預告", why: "", start: Math.min(...on.map((c) => c.start)), end: Math.max(...on.map((c) => c.end)), parts: on.map(({ start, end }) => ({ start, end })) } : null),
    [on],
  );
  const move = (k: number, to: number) => {
    if (!list?.[to]) return;
    const next = [...list];
    [next[k], next[to]] = [next[to], next[k]];
    change(next);
  };
  // 挑好之後可能又改過字、改過名字：照時間拿現在的字
  const say = (c: TeaserClip) => cues.filter((x) => (x.start + x.end) / 2 > c.start && (x.start + x.end) / 2 < c.end).map((x) => x.text.replace(/\s*\n\s*/g, " ")).join(" / ") || c.text;
  // 開頭往前取整秒、結尾往後取：照著剪不會切掉第一個字（和挑短片的清單一樣，可以直接貼進 Premiere）
  const text = on.map((c, i) => `${i + 1}. ${timecode(c.start)} – ${timecode(Math.ceil(c.end))}　${say(c)}`).join("\n");

  async function handOver() {
    const prompt = teaserPromptFor((list ?? []).map((c) => ({ ...c, text: say(c) })), video);
    const { href, filled } = claudeLink(prompt, /Windows/.test(navigator.userAgent));
    const copied = await Promise.resolve(navigator.clipboard?.writeText(prompt)).then(() => !!navigator.clipboard, () => false);
    openApp(href);
    setSent(filled ? "Claude 打開後，指令已經填好，看過按送出。沒有打開就自己開 Claude 桌面版貼上。" : copied ? "指令已經複製好了：Claude 打開後貼上，看過按送出。" : "這個瀏覽器不讓網頁複製，請換 Chrome 或 Edge。");
  }

  return (
    <div className="highlights teaser">
      {(!list?.length || again) && (
        <AskClaude
          id={`teaser:${id}`}
          cues={cues}
          what="挑片頭預告"
          label="請 Claude 挑預告"
          hold={list?.length ? "收下會換掉現在這幾段，你排好的順序也會不見。" : undefined}
          prompt={() => teaserAsk(cues, ccy)}
          take={(answer, before, sure) => {
            const next = readTeaser(answer, cues, before);
            if (list?.length && !sure && !window.confirm("收下會換掉現在這幾段，你排好的順序也會不見。要換嗎？")) return false;
            change(next);
            setAgain(false);
            setPlaying(0);
            return true;
          }}
        />
      )}
      {!!list?.length && (
        <>
          <p className="hint">
            Claude 挑了 {list.length} 段。拿以前的 26 集試過：「最看好」的大約一半剪輯也會挑，其他的少很多。沒中的不一定不好，頭尾也可能要自己修。
            <button className="link-btn" onClick={() => setAgain(!again)}>
              {again ? "不重新挑了" : "重新挑"}
            </button>
          </p>
          <ol>
            {list.map((c, k) => (
              <li key={`${c.start}`} className={c.on ? undefined : "off"}>
                <label className="pick">
                  <input type="checkbox" checked={c.on} onChange={() => change(list.map((x, i) => (i === k ? { ...x, on: !x.on } : x)))} aria-label={`放「${c.text.slice(0, 20)}」`} />
                </label>
                <div>
                  <strong>
                    {say(c)}
                    {c.rank <= 3 && <span className="guess hot">最看好</span>}
                  </strong>
                  <small>
                    {formatClock(c.start)}（{Math.round(c.end - c.start)} 秒）{c.why && ` · ${c.why}`}
                  </small>
                </div>
                <span className="teaser-move">
                  <button className="ghost small" disabled={k === 0} onClick={() => move(k, k - 1)} aria-label="往前移">
                    ↑
                  </button>
                  <button className="ghost small" disabled={k === list.length - 1} onClick={() => move(k, k + 1)} aria-label="往後移">
                    ↓
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <div className="actions">
            <button className="btn" disabled={!on.length} onClick={() => setPlaying(playing + 1)}>
              <IconPlay size={18} />
              從頭播一次（{Math.round(teaserSeconds(list))} 秒）
            </button>
            {ccy && (
              <button className="btn primary" disabled={!on.length || !!wait} onClick={() => void handOver()}>
                <IconSparkle size={18} />
                交給 Claude 接好
              </button>
            )}
            <CopyButton text={text} label="複製時間，自己接" />
          </div>
          {playing > 0 && joined && <ClipCut plain key={playing} file={file} cues={cues} h={joined} onChange={() => {}} />}
          {ccy && (
            <p className="hint how" role="status">
              {wait ?? sent ?? "先打開 Premiere 的長片專案、Premiere 面板、Claude 桌面版。會另外做一條「片頭預告」時間軸，花字、音效、字幕一起帶；長片時間軸不會動。"}
            </p>
          )}
        </>
      )}
    </div>
  );
}
