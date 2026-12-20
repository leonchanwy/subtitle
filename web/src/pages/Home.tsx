import { ROUTES } from "../App";

export default function Home() {
  return (
    <div>
      <div className="hero">
        <h1>🎬 AT字幕神器</h1>
        <p>AI 字幕工具箱：雙語翻譯、時間軸同步、字幕大小調整、錯字修正。全部在你的瀏覽器裡執行，API key 不會經過我們的伺服器。</p>
      </div>
      <div className="grid">
        {ROUTES.map((r) => (
          <a key={r.path} href={`#/${r.path}`} className={`tile ${r.ready ? "" : "muted"}`}>
            <span className="tile-icon">{r.icon}</span>
            <strong>
              {r.label}
              {!r.ready && <span className="badge">搬遷中</span>}
            </strong>
            <span>{r.desc}</span>
          </a>
        ))}
      </div>
      <p className="footnote">
        舊版 Streamlit 工具暫時保留在 <a href="https://subtitlex.streamlit.app">subtitlex.streamlit.app</a>。原始碼：
        <a href="https://github.com/leonchanwy/subtitle">github.com/leonchanwy/subtitle</a>
      </p>
    </div>
  );
}
