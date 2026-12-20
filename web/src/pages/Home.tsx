import { GROUPS, ROUTES } from "../App";

export default function Home() {
  return (
    <div>
      <section className="hero">
        <span className="hero-kicker">免安裝 · 用你自己的 API key</span>
        <h1>做字幕、翻字幕，一個網頁搞定</h1>
        <p>上傳影片或 SRT，選好語言就能開始。所有處理都在你的瀏覽器裡進行，檔案和 key 只會送到你選的 AI 服務。</p>
      </section>
      {GROUPS.map((g) => (
        <section key={g.id}>
          <h2 className="group-title">{g.label}</h2>
          {g.id === "lab" && <p className="group-note">還在測試中的工具，結果可能不穩定，介面也可能會改。</p>}
          <div className="tool-grid">
            {ROUTES.filter((r) => r.group === g.id).map((r) => (
              <a key={r.path} href={`#/${r.path}`} className="tool">
                <span className="tool-icon" aria-hidden>
                  {r.icon}
                </span>
                <strong>
                  {r.label} {r.group === "lab" && <span className="pill beta">Beta</span>}
                </strong>
                <span>{r.desc}</span>
                <span className="arrow" aria-hidden>
                  →
                </span>
              </a>
            ))}
          </div>
        </section>
      ))}
      <div className="features">
        <div className="feature">
          <strong>🔒 不經過我們的伺服器</strong>
          Key 只存在你的瀏覽器，直接連到 OpenAI、Claude、ElevenLabs 等服務。
        </div>
        <div className="feature">
          <strong>💸 網站免費</strong>
          只付你自己 AI 服務的用量，網站本身不收錢。
        </div>
        <div className="feature">
          <strong>🎬 為剪接流程設計</strong>
          輸出 SRT、TTML，能對齊 Premiere／Final Cut 的剪接點。
        </div>
      </div>
      <p className="footnote">
        原始碼在 <a href="https://github.com/leonchanwy/subtitle">GitHub</a>。舊版 Streamlit 工具暫時保留在{" "}
        <a href="https://subtitlex.streamlit.app">subtitlex.streamlit.app</a>，之後會關閉。
      </p>
    </div>
  );
}
