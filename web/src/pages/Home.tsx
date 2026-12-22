import { ROUTES } from "../App";
import { IconArrowRight, IconDownload, IconEye, IconPlay, IconUpload } from "../icons";

const STEPS = [
  { icon: <IconUpload size={30} />, title: "放影片", desc: "填來賓的名字，按開始" },
  { icon: <IconEye size={30} />, title: "看一遍", desc: "AI 沒把握的句子會自動停下來問你" },
  { icon: <IconDownload size={30} />, title: "下載", desc: "拿雙語 SRT 放進 Premiere" },
];

export default function Home() {
  return (
    <div>
      <section className="hero">
        <h1>影片放進來，字幕帶走</h1>
        <ol className="hero-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="hero-icon">{s.icon}</span>
              <strong>
                {i + 1}. {s.title}
              </strong>
              <small>{s.desc}</small>
            </li>
          ))}
        </ol>
        <a className="btn primary big hero-go" href="#/transcribe">
          <IconPlay size={20} />
          開始做字幕
        </a>
        <p className="hint">免安裝，用你自己的 API key。檔案和 key 只會送到你選的 AI 服務，不經過我們的伺服器。</p>
      </section>
      <h2 className="group-title">已經有字幕檔？</h2>
      <div className="tool-grid">
        {ROUTES.filter((r) => r.path !== "transcribe").map((r) => (
          <a key={r.path} href={`#/${r.path}`} className="tool">
            <span className="tool-icon" aria-hidden>
              {r.icon}
            </span>
            <strong>{r.label}</strong>
            <span>{r.desc}</span>
            <span className="arrow" aria-hidden>
              <IconArrowRight size={16} />
            </span>
          </a>
        ))}
      </div>
      <p className="footnote">
        原始碼在 <a href="https://github.com/leonchanwy/subtitle">GitHub</a>。舊版 Streamlit 工具暫時保留在{" "}
        <a href="https://subtitlex.streamlit.app">subtitlex.streamlit.app</a>，之後會關閉。
      </p>
    </div>
  );
}
