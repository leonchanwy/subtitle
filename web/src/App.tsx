import { Suspense, lazy, useEffect, useState } from "react";
import { KeyDrawer, openKeys, useKeyCount } from "./components";
import Home from "./pages/Home";
import TimeSync from "./pages/TimeSync";
import Resize from "./pages/Resize";

// 會用到 AI SDK 的頁面等需要時才載入，首頁比較快
const Translate = lazy(() => import("./pages/Translate"));
const Correct = lazy(() => import("./pages/Correct"));
const Transcribe = lazy(() => import("./pages/Transcribe"));
const ExactSub = lazy(() => import("./pages/ExactSub"));

export type Route = { path: string; icon: string; label: string; desc: string; group: "make" | "edit" | "lab" };

export const ROUTES: Route[] = [
  { path: "transcribe", icon: "🎙️", label: "影音轉字幕", desc: "Groq、Gemini、ElevenLabs 等六家任選", group: "make" },
  { path: "translate", icon: "🌐", label: "雙語字幕翻譯", desc: "一次翻成兩種語言，五種下載格式", group: "edit" },
  { path: "correct", icon: "📝", label: "錯字修正", desc: "依詞彙表修正人名、地名和錯字", group: "edit" },
  { path: "sync", icon: "⏱️", label: "時間軸同步", desc: "字幕對齊到剪接 XML 的剪接點", group: "edit" },
  { path: "resize", icon: "📏", label: "雙語字幕大小", desc: "上下兩行不同字級，輸出 TTML", group: "edit" },
  { path: "exactsub", icon: "🎯", label: "ExactSub 精準字幕", desc: "ElevenLabs 逐字時間 + AI 斷句再對齊", group: "lab" },
];

export const GROUPS: { id: Route["group"]; label: string }[] = [
  { id: "make", label: "製作字幕" },
  { id: "edit", label: "處理字幕" },
  { id: "lab", label: "實驗功能" },
];

const ALIASES: Record<string, string> = { whisper: "transcribe" };

function currentPath() {
  const p = window.location.hash.replace(/^#\/?/, "") || "";
  return ALIASES[p] ?? p;
}

export default function App() {
  const [path, setPath] = useState(currentPath());
  const [menuOpen, setMenuOpen] = useState(false);
  const keyCount = useKeyCount();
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
  useEffect(() => {
    document.title = route ? `${route.label} · AT字幕神器` : "AT字幕神器 · AI 字幕工具";
  }, [route]);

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
      page = <Transcribe />;
      break;
    case "exactsub":
      page = <ExactSub />;
      break;
    default:
      page = <Home />;
  }

  return (
    <div className="layout">
      <header className="topbar">
        <button className="icon-btn" aria-label="開啟選單" onClick={() => setMenuOpen((v) => !v)}>
          ☰
        </button>
        <a href="#/" className="brand">
          <span className="logo" aria-hidden>
            AT
          </span>
          字幕神器
        </a>
        <button className="icon-btn" aria-label="API Key" onClick={() => openKeys()}>
          🔑
        </button>
      </header>
      {menuOpen && <div className="backdrop mobile-only" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <a href="#/" className="brand brand-side">
          <span className="logo" aria-hidden>
            AT
          </span>
          字幕神器
        </a>
        <nav aria-label="工具">
          {GROUPS.map((g) => (
            <div key={g.id} className="nav-group">
              <div className="nav-title">{g.label}</div>
              {ROUTES.filter((r) => r.group === g.id).map((r) => (
                <a key={r.path} href={`#/${r.path}`} className={path === r.path ? "active" : ""} aria-current={path === r.path ? "page" : undefined}>
                  <span className="nav-icon" aria-hidden>
                    {r.icon}
                  </span>
                  {r.label}
                  {r.group === "lab" && <span className="pill beta">Beta</span>}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="key-btn" onClick={() => openKeys()}>
            <span aria-hidden>🔑</span>
            <span>API Key</span>
            <span className={`pill ${keyCount ? "ok" : ""}`}>{keyCount ? `已填 ${keyCount}` : "未填"}</span>
          </button>
          <a className="side-link" href="https://subtitlex.streamlit.app" target="_blank" rel="noreferrer">
            舊版（Streamlit 備用）↗
          </a>
        </div>
      </aside>
      <main className="content">
        <Suspense fallback={<div className="loading">載入中…</div>}>{page}</Suspense>
      </main>
      <KeyDrawer />
    </div>
  );
}
