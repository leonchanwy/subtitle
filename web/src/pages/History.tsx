// 紀錄頁：做過的字幕都列在這裡，可以搜尋、重新下載、打開回原本的工具接著改、改名、刪除，
// 也可以把全部紀錄匯出成一個檔案備份、再匯入。
import { useEffect, useMemo, useState } from "react";
import { Alert, Field, PageHeader, Section } from "../components";
import { IconFolder } from "../icons";
import {
  DEFAULT_LIMIT,
  type HistoryEntry,
  type HistoryFile,
  type HistoryStatus,
  TOOL_LABELS,
  clearHistory,
  entrySize,
  episodeFiles,
  exportAll,
  historyStatus,
  importAll,
  listHistory,
  onHistoryChange,
  recordTranscribe,
  removeEntry,
  renameEntry,
  searchHistory,
  setLimit,
  setPendingOpen,
  stripExt,
} from "../lib/history";
import { FinalButton, LearnSection } from "./LearnSection";
import { downloadText, formatSrt } from "../lib/srt";
import { type BackendKind, formatBytes } from "../lib/store";
import { getRunState, setRunState, useRunState } from "../lib/busy";
import { downloadFileName, downloadFormats } from "../lib/translator";
import { watchSays } from "../lib/watchLog";
import { formatTime, loadWork, saveWork, savedSrt, savedTime, workName, workSaved } from "../lib/work";

/** 這一筆可以下載的檔案（翻譯的各種格式從翻譯結果產生） */
export function downloadsFor(e: HistoryEntry): HistoryFile[] {
  if (e.data?.kind === "translate") {
    const d = e.data;
    const base = stripExt(e.title);
    if (d.episode) return episodeFiles(base, d.episode, d.zhRow);
    return downloadFormats(d.lang1, d.lang2, d.mixed).map((f) => ({
      label: f.label,
      name: `${base}_${downloadFileName(f).replace(/^subtitle_/, "")}`,
      content: formatSrt(d.subs, d.trans, f.type, f.l1, f.l2, f.color),
    }));
  }
  return e.files;
}

const canOpen = (e: HistoryEntry) => !!e.data && (e.tool === "transcribe" || e.tool === "translate" || e.tool === "correct");

/**
 * 打開繼續：
 * 影音轉字幕放回自動存檔，到影音轉字幕頁重新選同一支影片就回到校對步驟（同一個分頁裡影片還在就直接回去）；
 * 翻譯和錯字修正把結果帶到那一頁。
 */
export async function openEntry(e: HistoryEntry): Promise<string> {
  if (e.data?.kind === "transcribe") {
    const d = e.data;
    const workId = e.id.replace(/^transcribe-/, "");
    const now = loadWork();
    // 下載後紀錄比自動存檔晚寫不到一秒，內容一樣：自動存檔比較完整（有逐字時間），用自動存檔的
    if (now && now.id === workId && now.savedAt + 5000 >= e.updatedAt) {
      // 同一份工作，自動存檔比紀錄新：用自動存檔的，不要蓋掉後來改的
    } else {
      // 現在的自動存檔是別份工作：先存進紀錄，不會不見
      if (now && now.id !== workId) await recordTranscribe(now).catch(() => {});
      saveWork({ id: workId, fileName: d.fileName, fileSize: d.fileSize, fileModified: d.fileModified, step: 4, presetId: d.presetId, language: d.language, mode: d.mode, cues: d.cues, result: null, second: null, downloaded: true, ...(d.script ? { script: d.script } : {}), ...(d.highlights?.length ? { highlights: d.highlights } : {}), ...(d.episode ? { episode: d.episode } : {}), ...(d.runMeta ? { runMeta: d.runMeta } : {}), ...(d.output ? { output: d.output } : {}), ...(e.watched ? { watched: e.watched } : {}) });
      await workSaved();
    }
    return "#/transcribe/4";
  }
  setPendingOpen(e);
  return e.tool === "translate" ? "#/translate" : "#/correct";
}

const KIND_NOTE: Record<BackendKind, string> = {
  indexeddb: "",
  localstorage: "這個瀏覽器不能用資料庫，紀錄改存在 localStorage，空間只有大約 5 MB，存不下時會存不進去。",
  memory: "這個瀏覽器現在不能存資料（可能是無痕模式），紀錄只留在這個分頁，關掉就不見，請記得下載或匯出。",
};

function today() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export default function History() {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [status, setStatus] = useState<HistoryStatus | null>(null);
  const [q, setQ] = useState("");
  const [limitInput, setLimitInput] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const work = loadWork();

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [list, st] = await Promise.all([listHistory(), historyStatus()]);
      if (!alive) return;
      setEntries(list);
      setStatus(st);
      setLimitInput((v) => v || String(st.limit));
    };
    load().catch(() => alive && setEntries([]));
    const off = onHistoryChange(() => void load().catch(() => {}));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const shown = useMemo(() => searchHistory(entries ?? [], q), [entries, q]);

  async function doExport() {
    const data = await exportAll();
    downloadText(JSON.stringify(data, null, 1), `Audit網頁版紀錄_${today()}.json`, "application/json");
    setMessage({ kind: "success", text: `已經匯出 ${data.entries.length} 筆紀錄。這個檔案可以放到雲端硬碟備份，之後在任何電腦的 Audit 網頁版按「匯入」就能拿回來。` });
  }

  async function doImport(f: File) {
    try {
      const r = await importAll(await f.text());
      const parts = [`新增 ${r.added} 筆`, r.updated ? `更新 ${r.updated} 筆（備份裡的比較新）` : "", r.skipped ? `跳過 ${r.skipped} 筆（這裡已經有，而且一樣新或比較新）` : "", r.invalid ? `${r.invalid} 筆格式不對，沒有匯入` : ""];
      setMessage({ kind: "success", text: `匯入完成：${parts.filter(Boolean).join("，")}。` });
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message });
    }
  }

  async function doClear() {
    if (!window.confirm(`確定要刪掉全部 ${entries?.length ?? 0} 筆紀錄嗎？刪掉就找不回來，建議先按「匯出全部紀錄」備份。`)) return;
    await clearHistory();
    setMessage({ kind: "info", text: "已經清除全部紀錄。" });
  }

  async function saveLimit() {
    const n = Math.floor(Number(limitInput));
    if (!(n >= 1)) {
      setMessage({ kind: "error", text: "上限要是 1 以上的整數。" });
      return;
    }
    await setLimit(n);
    setMessage({ kind: "success", text: `保留上限改成 ${n} 筆。` });
  }

  const usage = status?.usage;
  return (
    <div>
      <PageHeader icon={<IconFolder size={24} />} title="紀錄" desc="做好的字幕會自動存在這裡，之後可以重新下載，或打開回原本的工具接著改。" />

      <Section>
        <p className="history-where" role="note">
          紀錄只存在<strong>這台電腦的這個瀏覽器</strong>，不會上傳。清除瀏覽資料、用無痕模式或換一台電腦就看不到，重要的請下載，或用下面的「匯出全部紀錄」備份。影片檔不會存，只存字幕和設定。
        </p>
        {status && usage && (
          <p className="hint">
            目前 {status.count} 筆，大約佔 {formatBytes(usage.bytes)}
            {usage.quota ? `（瀏覽器給這個網站大約 ${formatBytes(usage.quota)}）` : ""}・保留上限 {status.limit} 筆
          </p>
        )}
        {usage && KIND_NOTE[usage.kind] && <Alert kind="warn">{KIND_NOTE[usage.kind]}</Alert>}
        {status?.over && (
          <Alert kind="warn">
            已經有 {status.count} 筆，超過保留上限 {status.limit} 筆。新的紀錄還是會照存，不會自動刪掉舊的；請刪掉用不到的，或把上限調高。
          </Alert>
        )}
        {status?.near && (
          <Alert kind="info">
            快到保留上限了（{status.count}／{status.limit} 筆）。到了上限新的還是會存，只是會提醒你清理。
          </Alert>
        )}
        {status?.diskNear && <Alert kind="warn">瀏覽器給這個網站的空間快用完了，存不進去時新的紀錄會遺失。請刪掉用不到的紀錄，或先匯出備份再清除。</Alert>}
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </Section>

      {work && (
        <Section title="還在做的影音轉字幕">
          <p>
            {work.fileName}・{work.cues.length} 句・{savedTime(work)} 自動存的{work.downloaded ? "" : "（還沒下載）"}
          </p>
          <div className="actions">
            <a className="btn primary" href="#/transcribe">
              接著做
            </a>
            <button className="btn" onClick={() => downloadText(savedSrt(work), `${workName(work)}.srt`)}>
              下載這份字幕
            </button>
          </div>
        </Section>
      )}

      <Section title="全部紀錄">
        <Field label="搜尋">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="檔名、名稱、工具" aria-label="搜尋紀錄" />
        </Field>
        {entries === null ? (
          <p className="hint">讀取中…</p>
        ) : !entries.length ? (
          <p className="hint">還沒有紀錄。轉好、翻好或修正好的字幕下載後就會出現在這裡。</p>
        ) : !shown.length ? (
          <p className="hint">找不到「{q}」。</p>
        ) : (
          <ul className="history-list">
            {shown.map((e) => (
              <Item key={e.id} entry={e} />
            ))}
          </ul>
        )}
      </Section>

      {!!entries?.length && <LearnSection entries={entries} />}

      <Section title="備份和清理">
        <div className="actions">
          <button className="btn" onClick={() => void doExport()} disabled={!entries?.length}>
            匯出全部紀錄
          </button>
          <label className="btn">
            匯入紀錄備份
            <input
              type="file"
              hidden
              accept=".json,application/json"
              aria-label="匯入紀錄備份"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (f) void doImport(f);
              }}
            />
          </label>
          <button className="btn danger" onClick={() => void doClear()} disabled={!entries?.length}>
            全部清除
          </button>
        </div>
        <p className="hint">匯出的是一個 JSON 檔。匯入時會和這裡的紀錄合併：同一筆紀錄只留比較新的那份，不會重複。</p>
        <div className="row history-limit">
          <Field label="保留上限（筆）" hint={`預設 ${DEFAULT_LIMIT} 筆。超過時不會自動刪除，只會提醒你清理。`}>
            <input type="number" min={1} value={limitInput} onChange={(e) => setLimitInput(e.target.value)} aria-label="保留上限" />
          </Field>
          <div className="history-limit-save">
            <button className="btn small" onClick={() => void saveLimit()}>
              儲存上限
            </button>
          </div>
        </div>
      </Section>
    </div>
  );
}

function Item({ entry: e }: { entry: HistoryEntry }) {
  const files = useMemo(() => downloadsFor(e), [e]);
  const [fileIdx, setFileIdx] = useState(0);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [peek, setPeek] = useState(false);
  const busy = useRunState() === "running" && e.tool === "transcribe";
  const file = files[Math.min(fileIdx, files.length - 1)];

  async function open() {
    const hash = await openEntry(e);
    // 背景沒做完的那一頁先收掉，才會打開選的這一筆；付過錢的部分還在「接著做」卡片
    if (getRunState() !== "running") setRunState("off");
    window.location.hash = hash;
  }

  return (
    <li className="history-item">
      <div className="history-head">
        {renaming === null ? (
          <strong className="history-title">{e.title}</strong>
        ) : (
          <form
            className="history-rename"
            onSubmit={(ev) => {
              ev.preventDefault();
              void renameEntry(e.id, renaming).then(() => setRenaming(null));
            }}
          >
            <input value={renaming} onChange={(ev) => setRenaming(ev.target.value)} aria-label="新的名稱" autoFocus />
            <button className="btn small primary" type="submit" disabled={!renaming.trim()}>
              儲存
            </button>
            <button className="btn small" type="button" onClick={() => setRenaming(null)}>
              取消
            </button>
          </form>
        )}
        <span className="pill accent">{TOOL_LABELS[e.tool]}</span>
      </div>
      <div className="history-meta">
        {[formatTime(e.updatedAt), `${e.lines} 句`, e.service, e.sourceName !== e.title ? `來源：${e.sourceName}` : "", formatBytes(entrySize(e))].filter(Boolean).join("・")}
        {watchSays(e.watched) && <div>看一遍：{watchSays(e.watched, true)}</div>}
      </div>
      <div className="actions">
        {files.length > 1 && (
          <select className="inline-select" aria-label="下載格式" value={fileIdx} onChange={(ev) => setFileIdx(+ev.target.value)}>
            {files.map((f, i) => (
              <option key={f.label} value={i}>
                {f.label}
              </option>
            ))}
          </select>
        )}
        {file && (
          <button className="btn primary small" onClick={() => downloadText(file.content, file.name, file.mime)}>
            下載{files.length === 1 ? ` ${file.label}` : ""}
          </button>
        )}
        {canOpen(e) && (
          <button className="btn small" onClick={() => void open()} disabled={busy} title={busy ? "有一支影片正在製作，做完再打開" : undefined}>
            打開繼續
          </button>
        )}
        {e.tool === "transcribe" && !!e.aiSrt && <FinalButton entry={e} />}
        <button className="btn small" onClick={() => setPeek((v) => !v)} aria-expanded={peek}>
          {peek ? "收起內容" : "看內容"}
        </button>
        <button className="btn small" onClick={() => setRenaming(e.title)}>
          改名
        </button>
        <button
          className="btn small"
          onClick={() => {
            if (window.confirm(`確定要刪掉「${e.title}」這筆紀錄嗎？刪掉就找不回來。`)) void removeEntry(e.id);
          }}
        >
          刪除
        </button>
      </div>
      {e.tool === "transcribe" && <p className="hint">打開繼續後，選同一支影片就能回到校對步驟、在影片上預覽。影片檔沒有存。</p>}
      {peek && file && <textarea className="preview" readOnly value={file.content} rows={10} aria-label={`${e.title} 的內容`} />}
    </li>
  );
}
