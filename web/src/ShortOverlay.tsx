// 短影片預覽：照 preset 的畫面風格，把這個時間點的字卡畫在 9:16 的框上
import type { Card } from "./lib/cards";
import { dialogPositions } from "./lib/premiere";
import { type ShortLook, cardLook, cardsAt, lookCss } from "./lib/shortStyle";

export default function ShortOverlay({ look, cards, time, roles = false }: { look: ShortLook; cards: Card[]; time: number; roles?: boolean }) {
  const shown = cardsAt(cards, time);
  if (!shown.length) return null;
  // 創作短片兩人同時說話：先說的放上行
  const twoLine = look.style === "creative" ? dialogPositions(shown) : new Map();
  return (
    <div className="short-canvas" data-testid="short-overlay" aria-hidden>
      {shown.map((c) => {
        const pos = twoLine.get(c.id);
        const l = cardLook(pos ? { ...c, position: pos } : c, look, { roles });
        return (
          <span key={c.id} className={`short-card kind-${c.kind}`} data-kind={c.kind} style={lookCss(l)}>
            {c.text}
          </span>
        );
      })}
    </div>
  );
}
