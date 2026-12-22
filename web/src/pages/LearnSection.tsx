// 紀錄頁「從定稿學」：把剪完的定稿放回每一集，列出一直重複改的詞，勾選後加進那個風格的名詞表，下一集就會照著寫。
// 都在瀏覽器裡算，不上傳、不花錢。
import { useMemo, useState } from "react";
import { Alert, Section } from "../components";
import { glossaryEntries, glossaryRules, loadGlossary, mergeEntries, saveGlossary } from "../lib/glossary";
import { type HistoryEntry, setFinalSrt } from "../lib/history";
import { type LearnPair, type Learned, isSafe, learnFrom, learnedGroup } from "../lib/learn";
import { type PresetId, getPreset, normalizePresetId, variantPairs } from "../lib/presets";
import { type PrSequence, ProjectError, matchSequences, readProject, sequenceSrt } from "../lib/prproj";
import { formatClock } from "../lib/ranges";
import { parseCues } from "../lib/score";

/** 讀 SRT 的文字；不是 UTF-8、UTF-16 的（舊的 Windows 工具存的 Big5、GBK）不硬讀，免得整份亂碼還當成定稿 */
const readText = async (f: File): Promise<string | null> => {
  const b = new Uint8Array(await f.arrayBuffer());
  const code = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(code, { fatal: true }).decode(b);
  } catch {
    return null;
  }
};

/** 放這一集剪完的定稿：Premiere 專案檔（.prproj）直接讀字幕軌，或匯出的 SRT。都在瀏覽器裡讀，不上傳 */
export function FinalButton({ entry: e }: { entry: HistoryEntry }) {
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  // 專案裡同一集有好幾個版本：讓人選一個
  const [choices, setChoices] = useState<PrSequence[]>([]);

  async function pick(f: File) {
    setError(null);
    setChoices([]);
    if (/\.prproj$/i.test(f.name)) {
      setReading(0);
      try {
        const all = await readProject(f, { onProgress: (p) => setReading(Math.floor(p * 100)) });
        if (!all.length) return setError("這個專案裡沒有字幕軌。字幕如果是用圖形做的，請匯出 SRT 再放。");
        const same = matchSequences(all, parseCues(e.aiSrt ?? e.editedSrt ?? "").map((c) => c.text).join(""));
        if (!same.length) return setError("這個專案裡沒有和這一集一樣的字幕，看看是不是放錯專案。");
        if (same.length > 1) return setChoices(same);
        await setFinalSrt(e.id, sequenceSrt(same[0]));
      } catch (x) {
        setError(x instanceof ProjectError ? x.message : "讀不了這個專案檔，請匯出 SRT 再放。");
      } finally {
        setReading(null);
      }
      return;
    }
    const text = await readText(f);
    if (text === null) return setError("這個檔案的文字編碼讀不出來，請另存成 UTF-8 的 SRT 再放。");
    if (!parseCues(text).length) return setError("這個檔案讀不到字幕，請放 Premiere 專案檔或 SRT 檔。");
    await setFinalSrt(e.id, text);
  }

  return (
    <>
      <label className={`btn small${reading !== null ? " disabled" : ""}`}>
        {reading !== null ? `讀專案檔 ${reading}%` : e.finalSrt ? "換一份定稿" : "放剪完的定稿"}
        <input
          type="file"
          hidden
          accept=".prproj,.srt"
          disabled={reading !== null}
          aria-label={`${e.title} 的定稿`}
          onChange={(ev) => {
            const f = ev.target.files?.[0];
            ev.target.value = "";
            if (f) void pick(f);
          }}
        />
      </label>
      {e.finalSrt && !choices.length && (
        <button className="btn small" onClick={() => void setFinalSrt(e.id, null)}>
          拿掉定稿
        </button>
      )}
      {e.finalSrt && !choices.length && <span className="pill accent">有定稿</span>}
      {!!choices.length && (
        <span className="final-pick" role="group" aria-label="選一個版本">
          專案裡有 {choices.length} 個版本，用哪一個？
          {choices.map((s, i) => (
            <button
              key={i}
              className="btn small"
              onClick={async () => {
                setChoices([]);
                await setFinalSrt(e.id, sequenceSrt(s));
              }}
            >
              {s.name || `版本 ${i + 1}`}（{s.cues.length} 句）
            </button>
          ))}
        </span>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}

/** 這一集拿什麼比：有放定稿就用定稿，沒有就用在網站上校對過的。沒有 AI 原稿（舊紀錄、依停頓斷句）的不比 */
export function learnPairOf(e: HistoryEntry): LearnPair | null {
  const final = e.finalSrt ?? e.editedSrt;
  if (e.tool !== "transcribe" || !e.aiSrt || !final || e.aiSrt === final) return null;
  return { name: e.title, ai: parseCues(e.aiSrt), final: parseCues(final) };
}

export function LearnSection({ entries }: { entries: HistoryEntry[] }) {
  const styles = useMemo(() => {
    const m = new Map<PresetId, LearnPair[]>();
    for (const e of entries) {
      const id = normalizePresetId(e.preset);
      const p = learnPairOf(e);
      if (id && p) m.set(id, [...(m.get(id) ?? []), p]);
    }
    return [...m];
  }, [entries]);
  return (
    <Section title="從定稿學">
      <p className="hint">
        在上面每一集按「放剪完的定稿」，放 Premiere 專案檔（.prproj）或 SRT，不會上傳。這裡會比對 AI 寫的和定稿，列出一直重複改的詞；加進名詞表後，下一集就會照著寫。預設只勾英文人名和品牌，其他請自己看過再勾。在瀏覽器裡算，不上傳、不花錢。
      </p>
      {!styles.length ? <p className="hint">還沒有可以比的。先放一集定稿。</p> : styles.map(([id, pairs]) => <StyleLearn key={id} id={id} pairs={pairs} />)}
    </Section>
  );
}

const keyOf = (x: Learned) => `${x.from}→${x.to}`;

function StyleLearn({ id, pairs }: { id: PresetId; pairs: LearnPair[] }) {
  const [saved, setSaved] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  // 預設只勾有把握的（見 isSafe），其他讓人自己決定
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const report = useMemo(() => {
    const g = glossaryRules(loadGlossary(id));
    return learnFrom(pairs, { known: [...g.replacements, ...variantPairs(getPreset(id).variants)], terms: g.terms });
  }, [id, pairs, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = (x: Learned) => picked[keyOf(x)] ?? isSafe(x);
  const chosen = report.learned.filter(on);

  function add() {
    const g = loadGlossary(id);
    const groups = new Map(glossaryEntries(g).map((e) => [e.zh.toLowerCase(), e.group]));
    const r = mergeEntries(g, chosen.map((x) => ({ group: groups.get(x.to.toLowerCase()) ?? learnedGroup(x), zh: x.to, ms: "", misheard: [x.from] })), "merge");
    saveGlossary(id, r.glossary);
    setNote(`已加進「${getPreset(id).label}」的名詞表 ${r.added + r.updated} 個，下一集開始就會照著寫。要改或刪，在影音轉字幕的「進階設定」。`);
    setSaved((n) => n + 1);
  }

  return (
    <div className="learn">
      <h3 className="adv-title">
        {getPreset(id).label}（比了 {pairs.length} 集）
      </h3>
      {note && <Alert kind="success">{note}</Alert>}
      {!report.learned.length ? (
        <p className="hint">沒有新的重複改法。</p>
      ) : (
        <>
          <ul className="learn-list">
            {report.learned.map((x) => (
              <li key={keyOf(x)}>
                <label>
                  <input type="checkbox" checked={on(x)} onChange={(e) => setPicked((p) => ({ ...p, [keyOf(x)]: e.target.checked }))} />
                  <span>
                    <strong>
                      {x.from} → {x.to}
                    </strong>
                    <small>
                      改了 {x.count} 次{x.episodes > 1 ? `、${x.episodes} 集都有` : ""}
                      {x.kept ? `；但定稿也有 ${x.kept} 處照樣寫「${x.from}」，加了會全部換掉` : ""}
                    </small>
                    <small>
                      例：{formatClock(x.examples[0].start)} {x.examples[0].ai} ⇒ {x.examples[0].final}
                    </small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button className="btn primary" disabled={!chosen.length} onClick={add}>
            把勾選的 {chosen.length} 個加進名詞表
          </button>
        </>
      )}
    </div>
  );
}
