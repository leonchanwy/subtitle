// 「看一遍」的畫面：每一句跟 Premiere 要一格，不用等輸出影片。字卡、特效都在上面，看得到誰在講話、有沒有擋到字。
// Leon 2026-12-24：「有機會在網頁螢幕看到影片的嗎…如果還要等他 ren 影片真的很慢」。
// 面板那半：小門的 GET frame?t=秒，用時間軸現成的「匯出影格」。舊的面板 404：問一次就不再問，畫面照舊只有聲音。
import { useEffect, useState } from "react";
import type { PremiereLink } from "./premiereLink";

/** 留幾格：一格一兩 MB，看過的往前翻還在就好 */
const KEEP = 40;
const kept = new Map<string, string>();
let blind = "";
let busy = false;
/** 最想看的那一格排第一，接下來兩句先拿好；換了句就整份換掉，不要排一長串舊的 */
let wanted: { l: PremiereLink; t: number }[] = [];
const watchers = new Set<() => void>();
/** 同一句的時間調過一點點，不用重拿 */
const keyOf = (l: PremiereLink, t: number) => `${l.token}/${(Math.round(t * 4) / 4).toFixed(2)}`;

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (let next = wanted.shift(); next; next = wanted.shift()) {
      const { l, t } = next;
      const key = keyOf(l, t);
      if (kept.has(key) || blind === l.token) continue;
      const r = await fetch(`http://127.0.0.1:${l.port}/${l.token}/frame?t=${t.toFixed(2)}`, { cache: "no-store", credentials: "omit" }).catch(() => null);
      if (r?.status === 404) blind = l.token;
      if (!r?.ok) {
        // 剪輯師正在剪別條、面板在忙：這一格不要了，下一句再問
        if (!r) return;
        continue;
      }
      const blob = await r.blob().catch(() => null);
      if (!blob) continue;
      kept.set(key, URL.createObjectURL(blob));
      for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - KEEP))) {
        URL.revokeObjectURL(kept.get(old)!);
        kept.delete(old);
      }
      for (const f of watchers) f();
    }
  } finally {
    busy = false;
  }
}

/** at 是現在這一句，next 是接下來幾句。還沒拿到新的就先留著上一格，不要閃黑 */
export function usePanelFrame(l: PremiereLink | null, at: number | null, next: number[] = []): string {
  const [shown, setShown] = useState("");
  const key = l && at !== null ? keyOf(l, at) : "";
  useEffect(() => {
    if (!l || at === null) return setShown("");
    const look = () => {
      const url = kept.get(key);
      if (url) {
        // 最近看到的搬到尾端，往回翻時不會把正在看的這格清掉
        kept.delete(key);
        kept.set(key, url);
        setShown(url);
      }
    };
    look();
    watchers.add(look);
    wanted = [at, ...next].map((t) => ({ l, t }));
    void pump();
    return () => void watchers.delete(look);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return shown;
}
