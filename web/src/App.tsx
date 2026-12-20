import { Suspense, lazy, useEffect, useState } from "react";
import { KeyPanel } from "./components";
import Home from "./pages/Home";
import TimeSync from "./pages/TimeSync";
import Resize from "./pages/Resize";
import Fallback from "./pages/Fallback";

// 會用到 OpenAI / Claude SDK 的頁面等需要時才載入，首頁比較快
const Translate = lazy(() => import("./pages/Translate"));
const Correct = lazy(() => import("./pages/Correct"));
const Transcribe = lazy(() => import("./pages/Transcribe"));

export type Route = { path: string; icon: string; label: string; desc: string; ready: boolean };

export const ROUTES: Route[] = [
  { path: "transcribe", icon: "🎙️", label: "影音轉字幕", desc: "Groq、ElevenLabs、Gemini、Grok、Microsoft 任選一家，產生 SRT", ready: true },
  { path: "translate", icon: "🌐", label: "雙語字幕翻譯", desc: "用 OpenAI 或 Claude 把 SRT 翻成兩種語言", ready: true },
  { path: "sync", icon: "⏱️", label: "時間軸同步", desc: "把字幕時間對齊到剪接 XML 的剪接點", ready: true },
  { path: "resize", icon: "📏", label: "雙語字幕大小", desc: "上下兩行不同字級，轉成 TTML/XML", ready: true },
  { path: "correct", icon: "📝", label: "錯字修正", desc: "依自訂詞彙表修正地名、人名與錯字", ready: true },
  { path: "exactsub", icon: "🎯", label: "ExactSub 精準字幕", desc: "ElevenLabs 時間戳 + GPT 斷句（搬遷中）", ready: false },
];

function currentPath() {
  return window.location.hash.replace(/^#\/?/, "") || "";
}

export default function App() {
  const [path, setPath] = useState(currentPath());
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const on = () => {
      setPath(currentPath());
      setMenuOpen(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const route = ROUTES.find((r) => r.path === path);
  let page;
  switch (path) {
    case "translate":
      page = <Translate />;
      break;
    case "sync":
      page = <TimeSync />;
      break;
    case "resize":
      page = <Resize />;
      break;
    case "correct":
      page = <Correct />;
      break;
    case "transcribe":
    case "whisper":
      page = <Transcribe />;
      break;
    case "exactsub":
      page = <Fallback route={route!} />;
      break;
    default:
      page = <Home />;
  }

  return (
    <div className="layout">
      <header className="topbar">
        <button className="menu-btn" aria-label="開啟選單" onClick={() => setMenuOpen((v) => !v)}>
          ☰
        </button>
        <a href="#/" className="brand">
          🎬 AT字幕神器
        </a>
      </header>
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <a href="#/" className="brand brand-side">
          🎬 AT字幕神器
        </a>
        <nav>
          <a href="#/" className={path === "" ? "active" : ""}>
            🏠 首頁
          </a>
          {ROUTES.map((r) => (
            <a key={r.path} href={`#/${r.path}`} className={path === r.path ? "active" : ""}>
              {r.icon} {r.label}
              {!r.ready && <span className="badge">搬遷中</span>}
            </a>
          ))}
        </nav>
        <KeyPanel />
      </aside>
      <main className="content">
        <Suspense fallback={<p className="hint">載入中…</p>}>{page}</Suspense>
      </main>
    </div>
  );
}
