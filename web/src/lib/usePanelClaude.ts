// 從 Premiere 來的那一份，能不能直接請 Claude：能的話回那個連線，不能就 null（照舊複製貼上）
import { useEffect, useState } from "react";
import { type PremiereLink, loadSession, panelClaude } from "./premiereLink";

/** 問過可以的就記著，同一頁好幾個地方要用；不行的下次再問（可能剛剛登入） */
const known = new Set<string>();

export function usePanelClaude(): PremiereLink | null {
  const [link, setLink] = useState<PremiereLink | null>(() => {
    const s = loadSession();
    return s && known.has(s.token) ? { port: s.port, token: s.token } : null;
  });
  useEffect(() => {
    const s = loadSession();
    if (!s || known.has(s.token)) return;
    let here = true;
    void panelClaude(s).then((ok) => {
      if (!ok) return;
      known.add(s.token);
      if (here) setLink({ port: s.port, token: s.token });
    });
    return () => {
      here = false;
    };
  }, []);
  return link;
}
