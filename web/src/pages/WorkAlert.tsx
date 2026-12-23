// 自動存檔出事時說清楚：存不進去、或同一集在另一個分頁改過。平常什麼都不顯示。
import { useSyncExternalStore } from "react";
import { Alert } from "../components";
import { downloadText } from "../lib/srt";
import { keepMine, loadWork, onWorkState, savedSrt, workName, workState } from "../lib/work";

export default function WorkAlert() {
  const { failed, newer } = useSyncExternalStore(onWorkState, workState);
  if (newer)
    return (
      <Alert kind="error">
        這一集在另一個分頁改過，這一頁是比較舊的，先停止自動存檔，免得蓋掉。
        <span className="actions">
          <button type="button" className="btn small primary" onClick={() => window.location.reload()}>
            換成另一頁改好的
          </button>
          <button type="button" className="btn small" onClick={() => void keepMine()}>
            用這一頁的（另一頁那份放進紀錄）
          </button>
        </span>
      </Alert>
    );
  if (!failed) return null;
  return (
    <Alert kind="error">
      剛才改的<strong>存不進這個瀏覽器</strong>，多半是電腦的硬碟滿了。先不要關掉或重新整理這一頁：把字幕下載下來，再清出空間；之後改一句就會重新存。
      <span className="actions">
        <button
          type="button"
          className="btn small primary"
          onClick={() => {
            const w = loadWork();
            if (w) downloadText(savedSrt(w), `${workName(w)}.srt`);
          }}
        >
          下載現在的字幕
        </button>
      </span>
    </Alert>
  );
}
