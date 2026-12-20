import type { Route } from "../App";
import { Card, PageHeader } from "../components";

const MENU_NAMES: Record<string, string> = { exactsub: "🎯 ExactSub 精準字幕", whisper: "🚀 AI 字幕生成 (Whisper)" };

export default function Fallback({ route }: { route: Route }) {
  return (
    <div>
      <PageHeader icon={route.icon} title={route.label} desc={route.desc} />
      <Card>
        <p>這個工具正在搬到新版網站。搬好之前，請先用 Streamlit 備用版，功能完全一樣：</p>
        <p>
          <a className="btn primary" href="https://subtitlex.streamlit.app" target="_blank" rel="noreferrer">
            開啟 subtitlex.streamlit.app
          </a>
        </p>
        <p className="hint">進去後在左側選單選「{MENU_NAMES[route.path] ?? route.label}」。備用版閒置太久會睡著，按一下「Yes, get this app back up!」就會醒來。</p>
      </Card>
    </div>
  );
}
