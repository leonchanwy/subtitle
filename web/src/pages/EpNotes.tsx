// 這一集的剪輯腳本或現場文字稿：貼一次，寫字幕的 AI 照它猜聽錯的人名、店名。「準備」頁和從 Premiere 來的草稿都用這一塊。
import { IconCheck } from "../icons";
import { type EpisodeNotes, readNotes } from "../lib/notes";

export default function EpNotes({ who, notes, onNotes, pasting, setPasting }: { who: string; notes?: EpisodeNotes; onNotes: (n: EpisodeNotes | undefined) => void; /** 貼到一半的字；null 是還沒打開 */ pasting: string | null; setPasting: (v: string | null) => void }) {
  const use = (n: EpisodeNotes | undefined) => {
    setPasting(null);
    onNotes(n);
  };
  return (
    <div className="ep-notes">
      {notes ? (
        <small>
          <IconCheck size={16} /> {who} 會一起看{notes.title ? `「${notes.title}」` : "你貼的文字稿"}，人名、店名猜得比較準。{" "}
          <button type="button" className="link-btn" onClick={() => use(undefined)}>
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
              // 貼上就用，不用再按一次：「用這份」沒按到，AI 就沒看到
              onPaste={(e) => {
                const text = e.clipboardData.getData("text");
                if (!text.trim()) return;
                e.preventDefault();
                use(readNotes({ title: "", text: `${pasting}\n${text}` }));
              }}
              autoFocus
            />
          </label>
          <button
            type="button"
            className="btn small"
            disabled={!pasting.trim()}
            onClick={() => use(readNotes({ title: "", text: pasting }))}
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
}
