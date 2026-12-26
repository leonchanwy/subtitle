import { type ReactNode, Suspense, lazy, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { KeyDrawer, openKeys, useBadKeys, useKeyCount, useLeaveWarning } from "./components";
import { ErrorBoundary, isStaleChunkError, reloadForUpdate } from "./ErrorScreen";
import Home, { SLOGAN } from "./pages/Home";
import { IconCheck, IconClapper, IconClock, IconFilm, IconFolder, IconGlobe, IconKey, IconMic, IconScissors, IconSpell, IconTextSize } from "./icons";
import TimeSync from "./pages/TimeSync";
import Resize from "./pages/Resize";
import { PAID_PAGES, type PaidPage, type RunState, getRunState, seenPaid, setRunState, useBusy, useListening, usePaid, useRunState } from "./lib/busy";
import { hasPendingOpen, useHistoryStatus } from "./lib/history";
import { onClaimed, saveTyped, takeTyping } from "./lib/oneTab";
import { leftPremiere, movedPremiere, premiereTabHas, premiereTabName, premiereWorking, usePremiereName, usePremierePath } from "./lib/premiereTab";
import { useRecording } from "./lib/live/recorder";
import { hasHandoff } from "./lib/srt";

// 會用到 AI SDK 的頁面等需要時才載入，首頁比較快。
// 網站更新後舊版的程式檔會不見，載入失敗就重新整理一次拿新版。
function page<T>(load: () => Promise<T>) {
  return lazy(() =>
    load().then(
      // 下面的 vite:preloadError 已經在重新整理了，這裡會拿到空的：等著就好，不要先閃一下錯誤畫面
      (m) => m ?? new Promise<T>(() => {}),
      (e) => {
        if (isStaleChunkError(e) && reloadForUpdate()) return new Promise<T>(() => {});
        throw e;
      },
    ) as Promise<{ default: React.ComponentType }>,
  );
}
const Translate = page(() => import("./pages/Translate"));
const Correct = page(() => import("./pages/Correct"));
const Transcribe = page(() => import("./pages/Transcribe"));
const History = page(() => import("./pages/History"));
const Clips = page(() => import("./pages/Clips"));
const Live = page(() => import("./pages/Live"));
const Premiere = page(() => import("./pages/Premiere"));

// Vite 預先載入相依檔案失敗時也一樣
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (e) => {
    if (reloadForUpdate()) e.preventDefault();
  });
}

export type Route = { path: string; icon: ReactNode; label: string; group: "make" | "edit" | "shoot" | "mine" };

export const ROUTES: Route[] = [
  { path: "transcribe", icon: <IconMic size={18} />, label: "影音轉字幕", group: "make" },
  { path: "clips", icon: <IconScissors size={18} />, label: "挑短片", group: "edit" },
  { path: "translate", icon: <IconGlobe size={18} />, label: "雙語字幕翻譯", group: "edit" },
  { path: "correct", icon: <IconSpell size={18} />, label: "錯字修正", group: "edit" },
  { path: "sync", icon: <IconClock size={18} />, label: "時間軸同步", group: "edit" },
  { path: "resize", icon: <IconTextSize size={18} />, label: "雙語字幕大小", group: "edit" },
  { path: "live", icon: <IconClapper size={18} />, label: "現場筆記", group: "shoot" },
  { path: "history", icon: <IconFolder size={18} />, label: "紀錄", group: "mine" },
];

export const GROUPS: { id: Route["group"]; label: string }[] = [
  { id: "make", label: "製作字幕" },
  { id: "edit", label: "處理字幕" },
  { id: "shoot", label: "拍攝現場" },
  { id: "mine", label: "我的資料" },
];

// ExactSub 已經併進影音轉字幕（AI 語意斷句），舊網址轉過去
const ALIASES: Record<string, string> = { whisper: "transcribe", exactsub: "transcribe" };

const isPaidPage = (p: string): p is PaidPage => (PAID_PAGES as string[]).includes(p);

/** 選單上的標示：在別頁也看得到那一頁還在做、沒做完、做好了 */
const RunMark = ({ state }: { state: RunState }) => (state === "off" ? null : <span className={`pill ${state === "failed" ? "warn" : "accent"}`}>{{ running: "製作中", failed: "沒做完", done: "好了" }[state]}</span>);

/** 網址像 #/transcribe/4：第一段是頁面，後面是那一頁自己的步驟 */
function currentPath() {
  const p = (window.location.hash.replace(/^#\/?/, "") || "").split(/[/?]/)[0];
  return ALIASES[p] ?? p;
}

export default function App() {
  const [path, setPath] = useState(currentPath());
  const [menuOpen, setMenuOpen] = useState(false);
  const keyCount = useKeyCount();
  const badKeys = useBadKeys().length;
  const history = useHistoryStatus();
  const runState = useRunState();
  const recording = useRecording();
  const listening = useListening();
  // 放在最外層：錄到一半切到別頁，關分頁一樣要問
  const busy = useBusy();
  useLeaveWarning(!!recording || !!listening || busy);
  const paid = usePaid();
  /** 從別頁帶了新的字幕過來：那一頁換一份新的，不要停在上一份 */
  const [fresh, setFresh] = useState<Record<PaidPage, number>>({ translate: 0, correct: 0 });
  // 做完、沒做完的標示，回去看過就拿掉
  useEffect(() => {
    if (isPaidPage(path)) seenPaid(path);
  }, [path, paid]);
  useEffect(() => {
    if (path === "transcribe" && (runState === "done" || runState === "failed")) setRunState("off");
  }, [path, runState]);
  useEffect(() => {
    const on = () => {
      const p = currentPath();
      if (isPaidPage(p) && (hasHandoff() || hasPendingOpen(p))) setFresh((n) => ({ ...n, [p]: n[p] + 1 }));
      setPath(p);
      setMenuOpen(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const route = ROUTES.find((r) => r.path === path);
  useEffect(() => {
    // 做字幕的時候標題顯示進度；人在別的分頁時顯示「好了」，回來再換
    if (runState === "running" || (runState !== "off" && document.hidden)) return;
    // 錄音的時候標題由那一頁決定
    if (recording) return void (document.title = recording === "lost" ? "⚠ 錄音斷了 · 現場筆記" : "● 錄音中 · 現場筆記");
    document.title = route ? `${route.label} · Audit 網頁版` : `${SLOGAN.replace("。", "")} · Audit 網頁版`;
  }, [route, runState, recording]);

  const premiereName = usePremiereName();
  const premierePath = usePremierePath();
  let content;
  switch (path) {
    // 這兩頁在下面，切到別頁也要留著做完
    case "translate":
    case "correct":
      content = null;
      break;
    case "sync":
      content = <TimeSync />;
      break;
    case "resize":
      content = <Resize />;
      break;
    case "transcribe":
      content = null;
      break;
    case "clips":
      content = <Clips />;
      break;
    case "live":
      content = <Live />;
      break;
    // 從 Premiere 面板打開的，選單上沒有
    case "premiere":
      content = <Premiere />;
      break;
    case "history":
      content = <History />;
      break;
    default:
      content = <Home />;
  }

  // 從 Premiere 打開的：畫面上只有這一支要做的事（Leon 2026-12-24：「太多可以選擇的東西」）。要用別的工具就按「離開」，回到平常的網站
  const solo = path === "premiere" || (path === "transcribe" && !!premiereName);
  async function leave() {
    const { askedClaude, canLeaveNow, leavePremiere } = await import("./lib/leavePremiere");
    if (getRunState() === "running") {
      // 那一頁會留在背景做完（App 下面的 Transcribe）：不能說「先停在這裡」，錢會照花
      if (!window.confirm("付費的還在做。離開不會停，會在背景做完，錢照算。\n要停的話，先按「停止」。\n要離開嗎？")) return;
    } else if (premiereWorking() || askedClaude()) {
      if (!window.confirm("AI 還沒改完，離開就先停在這裡。\n只是要去剪片的話不用離開，直接切回 Premiere。\n要離開嗎？")) return;
    } else if (!canLeaveNow() && !window.confirm("字幕還沒放回 Premiere。\n改過的字會留著：回面板按「再打開網頁」就能接著改。\n要離開嗎？")) return;
    leftPremiere(premiereName); // 換頁之前先記：首頁一打開就要說怎麼回來
    // 先把那一頁收掉（收掉的時候會再存一次），再搬進紀錄
    flushSync(() => setPath(""));
    window.location.hash = "#/";
    await leavePremiere();
  }
  // 面板又打開了一次同一份：這一頁停著等人就交給新的那一頁，關得掉就自己關掉。付費的在做，誰來要都不給
  useEffect(
    () =>
      onClaimed({
        has: premiereTabHas,
        busy: async (force) => {
          if (getRunState() === "running") return { why: "paid" };
          const { askedClaude, notSaved } = await import("./lib/leavePremiere");
          if (await notSaved()) return { why: "unsaved" };
          const what = askedClaude();
          return !force && (premiereWorking() || what) ? { why: "ai", what } : null;
        },
        give: async () => {
          const { handOver, notSaved } = await import("./lib/leavePremiere");
          // 已經走到別的工具（翻成雙語、修錯字）：那一頁的事照做，只是不再管 Premiere 這一份
          if (!["premiere", "transcribe"].includes(currentPath())) {
            await handOver();
            if (getRunState() === "failed") setRunState("off"); // 沒做成的那一頁藏在背景，不要再跟面板說話
            return null;
          }
          await takeTyping();
          saveTyped();
          if (await notSaved()) return { why: "unsaved" }; // 這一頁原封不動留著
          movedPremiere(premiereTabName());
          if (getRunState() !== "off") setRunState("off"); // 不然那一頁會留在背景
          flushSync(() => setPath("")); // 收掉的時候會記下看到哪裡
          window.history.replaceState(null, "", "#/");
          await handOver();
          (await import("./lib/work")).keepFile(null);
          setTimeout(() => window.close(), 200);
          return null;
        },
      }),
    [],
  );
  // 交出去的時候才載入會太慢；網站剛好換版的話還會載不到
  useEffect(() => {
    if (premiereName) void import("./lib/leavePremiere");
  }, [premiereName]);
  const menu = (
    <button className="icon-btn" aria-label="開啟選單" onClick={() => setMenuOpen((v) => !v)}>
      ☰
    </button>
  );
  const brand = (side: boolean) => (
    <a href="#/" className={side ? "brand brand-side" : "brand"}>
      <span className="logo" aria-hidden>
        A
      </span>
      Audit 網頁版
    </a>
  );
  return (
    <div className={solo ? "layout solo" : "layout"}>
      {solo ? (
        <header className="topbar">
          <span className="brand">
            <IconFilm size={18} /> <span>改字幕{premiereName && `「${premiereName}」`}</span>
          </span>
          {path === "transcribe" && premierePath.length > 0 && (
            <ol className="solo-path" aria-label="走到哪">
              {premierePath.map((s, i) => (
                <li key={s.label} className={s.state} aria-current={s.state === "now" ? "step" : undefined}>
                  <span aria-hidden>{s.state === "done" ? <IconCheck size={14} /> : i + 1}</span>
                  {s.label}
                  {s.note && <small>{s.note}</small>}
                </li>
              ))}
            </ol>
          )}
          <button type="button" className="btn small" onClick={() => void leave()}>
            離開，回首頁
          </button>
        </header>
      ) : (
        <header className="topbar">
          {menu}
          {brand(false)}
          <button className="icon-btn" aria-label="自己的 AI key" onClick={() => openKeys()}>
            <IconKey size={18} />
          </button>
        </header>
      )}
      {menuOpen && !solo && <div className="backdrop mobile-only" onClick={() => setMenuOpen(false)} />}
      {!solo && (
        <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
          {brand(true)}
          <nav aria-label="工具">
            {GROUPS.map((g) => (
              <div key={g.id} className="nav-group">
                <div className="nav-title">{g.label}</div>
                {ROUTES.filter((r) => r.group === g.id).map((r) => (
                  <a key={r.path} href={r.path === "transcribe" && path !== "transcribe" && runState === "done" ? "#/transcribe/2" : `#/${r.path}`} className={path === r.path ? "active" : ""} aria-current={path === r.path ? "page" : undefined}>
                    <span className="nav-icon" aria-hidden>
                      {r.icon}
                    </span>
                    {r.label}
                    {r.path === "transcribe" && path !== "transcribe" && <RunMark state={runState} />}
                    {isPaidPage(r.path) && path !== r.path && <RunMark state={paid[r.path]} />}
                    {r.path === "live" && recording && <span className="pill rec">{recording === "lost" ? "錄音斷了" : "錄音中"}</span>}
                    {r.path === "live" && !recording && listening && <span className="pill">聽寫 {listening.percent}%</span>}
                    {r.path === "history" && history && history.count > 0 && (
                      <span className={`pill ${history.over || history.diskNear ? "warn" : ""}`} title={history.over ? "超過保留上限，請清理" : undefined}>
                        {history.over ? `${history.count} 筆・請清理` : history.count}
                      </span>
                    )}
                  </a>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-foot">
            <button className="key-btn" onClick={() => openKeys()}>
              <IconKey size={18} />
              <span>自己的 AI key</span>
              <span className={`pill ${badKeys ? "warn" : keyCount ? "ok" : ""}`}>{badKeys ? `${badKeys} 把不能用` : keyCount ? `已填 ${keyCount}` : "選填"}</span>
            </button>
          </div>
        </aside>
      )}
      <main className="content">
        {/* 字幕做到一半切到別頁：那一頁留在背景跑完，付過錢的結果才不會不見 */}
        {(path === "transcribe" || runState === "running" || runState === "failed") && (
          <div hidden={path !== "transcribe"}>
            <ErrorBoundary>
              <Suspense fallback={<div className="loading">載入中…</div>}>
                <Transcribe />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}
        {content && (
          <ErrorBoundary key={path}>
            <Suspense fallback={<div className="loading">載入中…</div>}>{content}</Suspense>
          </ErrorBoundary>
        )}
        {/* 翻譯、錯字修正也一樣；做好了留到人回來看過 */}
        {PAID_PAGES.map(
          (p) =>
            (path === p || paid[p] !== "off") && (
              <div key={`${p}${fresh[p]}`} hidden={path !== p}>
                <ErrorBoundary>
                  <Suspense fallback={<div className="loading">載入中…</div>}>{p === "translate" ? <Translate /> : <Correct />}</Suspense>
                </ErrorBoundary>
              </div>
            ),
        )}
      </main>
      <KeyDrawer />
    </div>
  );
}
