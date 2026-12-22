// 做好時跳瀏覽器通知：等的時候人多半在別的分頁或別的軟體。只在這台電腦上跳，不經過任何伺服器。
export type NotifyState = "on" | "ask" | "blocked" | "none";

const api = () => (typeof window !== "undefined" && "Notification" in window ? window.Notification : null);

export function notifyState(): NotifyState {
  const n = api();
  if (!n) return "none";
  return n.permission === "granted" ? "on" : n.permission === "denied" ? "blocked" : "ask";
}

/** 問一次能不能跳通知；要在按鈕的點擊裡呼叫，瀏覽器才會問 */
export async function askNotify(): Promise<NotifyState> {
  const n = api();
  if (n && n.permission === "default") {
    try {
      await n.requestPermission();
    } catch {
      // 舊瀏覽器或無痕模式不給問：就只靠分頁標題
    }
  }
  return notifyState();
}

/** 人正在看這一頁就不跳 */
export function notify(title: string, body: string, hash?: string): boolean {
  const n = api();
  if (!n || n.permission !== "granted") return false;
  if (!document.hidden && document.hasFocus()) return false;
  try {
    const x = new n(title, { body, icon: "/favicon.svg", tag: "atsub-done" });
    x.onclick = () => {
      window.focus();
      if (hash) window.location.hash = hash;
      x.close();
    };
    return true;
  } catch {
    // Android Chrome 不能直接建立通知
    return false;
  }
}
