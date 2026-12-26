// 短影片的「字卡」步驟：在校對之後，加黃色大字、人物標籤、花字（創作短片）或開場標題、重點字（節目短片），
// 可以請 Claude Opus 先建議，再一條一條接受或刪掉。字幕本身就是小字對白，這一步不改字。
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Advanced, Alert, Progress } from "../components";
import { errorNote } from "../errorNote";
import ShortOverlay from "../ShortOverlay";
import { type BigUse, type Card, COLORS, ROLE_COLORS, ROLE_LABELS, type Role, type VarietyType, checkCards } from "../lib/cards";
import { type CardSuggestion, acceptSuggestion, suggestCards } from "../lib/cardsAi";
import { aboutUsd, cardsAiCost } from "../lib/cost";
import { type Preset, displayLength } from "../lib/presets";
import { BIG_USE_LABELS, KIND_SHORT, type ShortCue, VARIETY_LABELS, changeKind, kindValue, kindsFor, makeCard, resolveCards } from "../lib/shortCards";
import { CANVAS } from "../lib/cards";
import { CREATIVE_LOOK } from "../lib/shortStyle";

const isVideoFile = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);
const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};
const BIG_COLORS = [
  { value: "", label: "黃色" },
  { value: COLORS.teal, label: "青綠（開場標題）" },
  { value: COLORS.white, label: "白色" },
];
const ROLES: Role[] = ["host", "second", "third", "other"];

function suggestionLabel(s: CardSuggestion, cues: ShortCue[]): string {
  if (s.roles) return `第 ${s.roles.from}${s.roles.to > s.roles.from ? `–${s.roles.to}` : ""} 句是${ROLE_LABELS[s.roles.role]}${s.roles.from <= cues.length ? `：${cues[s.roles.from - 1].text}` : ""}`;
  const c = s.card!;
  const what = c.kind === "big" ? (c.bigUse ? BIG_USE_LABELS[c.bigUse] : "重點字") : c.kind === "label" ? `人物標籤（${ROLE_LABELS[c.role ?? "host"]}）` : VARIETY_LABELS[c.varietyType ?? "reaction"];
  const hide = c.kind === "big" && c.hideDialog ? "，小字收起" : "";
  return `${what}${hide}：${c.text.replace(/\n/g, " / ")}`;
}

export default function CardsStep({
  file,
  preset,
  cues,
  onCues,
  extras,
  onExtras,
  apiKey,
  terms,
}: {
  file: File;
  preset: Preset;
  cues: ShortCue[];
  onCues: (c: ShortCue[]) => void;
  extras: Card[];
  onExtras: (c: Card[]) => void;
  apiKey: string;
  terms: string[];
}) {
  const look = preset.look ?? CREATIVE_LOOK;
  const style = look.style;
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [url, setUrl] = useState("");
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const [suggestions, setSuggestions] = useState<CardSuggestion[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const [extra, setExtra] = useState("");
  const abort = useRef<AbortController | null>(null);
  const video = isVideoFile(file);

  useEffect(() => {
    let u = "";
    try {
      u = URL.createObjectURL(file);
    } catch {
      u = "";
    }
    setUrl(u);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [file]);

  // 播放時用 requestAnimationFrame 更新時間
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setTime(el.currentTime);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onSeek = () => setTime(el.currentTime);
    el.addEventListener("play", onPlay);
    el.addEventListener("seeked", onSeek);
    el.addEventListener("timeupdate", onSeek);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("seeked", onSeek);
      el.removeEventListener("timeupdate", onSeek);
    };
  }, [url]);

  const end = Math.max(duration, cues[cues.length - 1]?.end ?? 0, ...extras.map((c) => c.end));
  const cards = useMemo(() => resolveCards(cues, extras), [cues, extras]);
  const roles = useMemo(() => new Set(cues.map((c) => c.role ?? "host")).size > 1, [cues]);
  const checks = useMemo(() => checkCards(cards, { style, dialogMax: { chars: preset.maxChars, count: displayLength }, dialogPosition: { x: CANVAS.width / 2, y: look.dialogY } }), [cards, style, preset.maxChars, look.dialogY]);
  const cost = cardsAiCost(end, cues.length);

  function seek(t: number) {
    const v = Math.max(0, t);
    if (media.current) media.current.currentTime = v;
    setTime(v);
  }
  function update(id: string, patch: Partial<Card>) {
    onExtras(extras.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }
  function replace(id: string, card: Card) {
    onExtras(extras.map((c) => (c.id === id ? card : c)));
  }
  function remove(id: string) {
    onExtras(extras.filter((c) => c.id !== id));
  }
  function add() {
    const value = kindsFor(style)[0].value;
    onExtras([...extras, makeCard(value, time, style)].sort((a, b) => a.start - b.start));
  }
  function setRole(i: number, role: Role) {
    onCues(cues.map((c, k) => (k === i ? { ...c, role } : c)));
  }

  async function ask() {
    if (!apiKey || running) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    setError(null);
    try {
      const list = await suggestCards(cues, { apiKey, style, terms, extra, signal: ctrl.signal });
      setSuggestions(list);
    } catch (e) {
      setError((e as Error)?.name === "AbortError" ? "已停止。" : <>Claude 沒有完成字卡建議：{errorNote(e, "Claude")}</>);
    } finally {
      setRunning(false);
    }
  }
  function accept(list: CardSuggestion[]) {
    let ex = extras;
    let cs = cues;
    for (const s of list) ({ extras: ex, cues: cs } = acceptSuggestion(s, ex, cs));
    if (ex !== extras) onExtras([...ex].sort((a, b) => a.start - b.start));
    if (cs !== cues) onCues(cs);
    setSuggestions((cur) => (cur ? cur.filter((s) => !list.includes(s)) : cur));
  }
  function drop(s: CardSuggestion) {
    setSuggestions((cur) => (cur ? cur.filter((x) => x !== s) : cur));
  }

  const sorted = [...extras].sort((a, b) => a.start - b.start);
  const errors = checks.filter((c) => c.severity === "error").length;

  return (
    <div className="cards-layout">
      <div>
        <div className="stage cards-stage" style={{ aspectRatio: "9 / 16" }}>
          {video && !mediaError ? (
            <video
              ref={media}
              src={url || undefined}
              controls
              playsInline
              preload="metadata"
              onError={() => setMediaError(true)}
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
            />
          ) : (
            <audio ref={media} src={url || undefined} controls preload="metadata" onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)} style={{ position: "absolute", left: 8, right: 8, top: 8, width: "calc(100% - 16px)" }} />
          )}
          <ShortOverlay look={look} cards={cards} time={time} roles={roles} />
        </div>
        <label className="cards-time">
          <span>{fmt(time)}</span>
          <input type="range" min={0} max={Math.max(1, end)} step={0.05} value={Math.min(time, Math.max(1, end))} onChange={(e) => seek(+e.target.value)} aria-label="預覽時間" />
        </label>
        {mediaError && <p className="hint">瀏覽器播不了這支影片的畫面，可以拉上面的時間軸看字卡。</p>}
      </div>

      <div>
        <p className="hint">
          {style === "show"
            ? "節目短片只有一層對白字幕，這一步可以加開場標題（約 3 秒）和少量重點字。"
            : "字幕就是小字對白。這一步加黃色大字、人物標籤和綜藝花字；大字出現時可以讓小字收起。"}
        </p>

        <div className="actions">
          <button type="button" className="btn" disabled={!apiKey || running || !cues.length} onClick={ask}>
            {suggestions ? "請 Claude Opus 再建議一次" : "請 Claude Opus 建議字卡"}
          </button>
          <small className="price">{aboutUsd(cost)}・約 {cues.length} 句，整支片送一次</small>
          {running && (
            <button type="button" className="btn small" onClick={() => abort.current?.abort()}>
              停止
            </button>
          )}
        </div>
        {!apiKey && <p className="fallback-note">要先填 Claude 的 key 才能請 Claude 建議；不填也可以自己加字卡。</p>}
        <Advanced title="給 Claude 的額外指令" summary={extra.trim() ? "有額外指令" : undefined}>
          <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="例如：這是品牌合作片，產品叫 Spritzer" aria-label="給 Claude 的字卡額外指令" />
        </Advanced>
        {running && <Progress value={0.5} label="Claude Opus 看整支短影片、挑字卡中…" />}
        {error && <Alert kind="error">{error}</Alert>}

        {suggestions && (
          <section aria-label="Claude 的建議">
            <h3 className="next-title">
              Claude 的建議（{suggestions.length} 條）
              {suggestions.some((s) => s.sure) && (
                <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={() => accept(suggestions.filter((s) => s.sure))}>
                  接受有把握的
                </button>
              )}
            </h3>
            {!suggestions.length && <p className="hint">Claude 覺得這支片不用另外加字卡，或建議都已經處理完了。</p>}
            <div className="card-list">
              {suggestions.map((s) => (
                <div key={s.id} className="card-row suggestion">
                  <div className="card-row-line">
                    {s.card && (
                      <button type="button" className="link-btn" onClick={() => seek(s.card!.start)}>
                        {fmt(s.card.start)}
                      </button>
                    )}
                    <span>{suggestionLabel(s, cues)}</span>
                    {!s.sure && <span className="pill">沒把握</span>}
                  </div>
                  <div className="card-row-line">
                    {s.reason && <small className="hint">{s.reason}</small>}
                    <span style={{ flex: 1 }} />
                    <button type="button" className="btn small primary" onClick={() => accept([s])}>
                      接受
                    </button>
                    <button type="button" className="btn small" onClick={() => drop(s)}>
                      刪掉
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <h3 className="next-title">
          字卡（{extras.length} 張）
          <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={add}>
            新增字卡（在 {fmt(time)}）
          </button>
        </h3>
        {!extras.length && <p className="hint">還沒有字卡。按「新增字卡」會加在預覽目前的時間。</p>}
        <div className="card-list">
          {sorted.map((c) => {
            const active = c.start <= time && time < c.end;
            const value = kindValue(c);
            return (
              <div key={c.id} className={`card-row ${active ? "active" : ""}`} data-testid="card-row">
                <div className="card-row-line">
                  <select value={value} onChange={(e) => replace(c.id, changeKind(c, e.target.value, style))} aria-label="字卡種類">
                    {kindsFor(style).map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                  {value === "title" ? (
                    <textarea rows={2} value={c.text} onChange={(e) => update(c.id, { text: e.target.value })} aria-label="字卡文字" />
                  ) : (
                    <input type="text" value={c.text} onChange={(e) => update(c.id, { text: e.target.value })} aria-label="字卡文字" />
                  )}
                </div>
                <div className="card-row-line">
                  <label>
                    從{" "}
                    <input type="number" step={0.1} min={0} value={c.start} onChange={(e) => update(c.id, { start: Math.max(0, +e.target.value) })} aria-label="開始秒數" />
                  </label>
                  <label>
                    到 <input type="number" step={0.1} min={0} value={c.end} onChange={(e) => update(c.id, { end: Math.max(0, +e.target.value) })} aria-label="結束秒數" />
                  </label>
                  <span>秒</span>
                  {style === "creative" && c.kind === "big" && value !== "title" && (
                    <select value={c.bigUse ?? "summary"} onChange={(e) => update(c.id, { bigUse: e.target.value as BigUse })} aria-label="大字用法">
                      {(Object.keys(BIG_USE_LABELS) as BigUse[])
                        .filter((u) => u !== "title")
                        .map((u) => (
                          <option key={u} value={u}>
                            {BIG_USE_LABELS[u]}
                          </option>
                        ))}
                    </select>
                  )}
                  {style === "creative" && c.kind === "big" && (
                    <select value={c.color ?? ""} onChange={(e) => update(c.id, { color: e.target.value || undefined })} aria-label="大字顏色">
                      {BIG_COLORS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {c.kind === "label" && (
                    <select value={c.role ?? "host"} onChange={(e) => update(c.id, { role: e.target.value as Role })} aria-label="標籤的角色">
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  )}
                  {c.kind === "variety" && c.varietyType !== "inner" && (
                    <select value={c.varietyType ?? "reaction"} onChange={(e) => update(c.id, { varietyType: e.target.value as VarietyType })} aria-label="花字類型">
                      <option value="reaction">{VARIETY_LABELS.reaction}</option>
                      <option value="aside">{VARIETY_LABELS.aside}</option>
                    </select>
                  )}
                  {style === "creative" && c.kind === "big" && (
                    <label className="check inline">
                      <input type="checkbox" checked={!!c.hideDialog} onChange={(e) => update(c.id, { hideDialog: e.target.checked })} />
                      <span>小字收起</span>
                    </label>
                  )}
                  <span style={{ flex: 1 }} />
                  <button type="button" className="btn small" onClick={() => seek(c.start + 0.01)}>
                    看這張
                  </button>
                  <button type="button" className="btn small" onClick={() => remove(c.id)} aria-label={`刪除字卡 ${c.text}`}>
                    刪除
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {style === "creative" && (
          <Advanced title="角色分色（多人對話）" summary={roles ? `${new Set(cues.map((c) => c.role ?? "host")).size} 個角色` : "只有一個人說話"}>
            <p className="hint">兩人以上輪流說話時，每人固定一種小字顏色，最多 3 色。改了馬上在預覽上看得到。</p>
            <div className="card-list">
              {cues.map((c, i) => (
                <div key={i} className="card-row-line">
                  <span className="card-swatch" style={{ background: ROLE_COLORS[c.role ?? "host"] }} />
                  <select value={c.role ?? "host"} onChange={(e) => setRole(i, e.target.value as Role)} aria-label={`第 ${i + 1} 句的角色`}>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="link-btn" onClick={() => seek(c.start + 0.01)}>
                    {fmt(c.start)}
                  </button>
                  <span>{c.text}</span>
                </div>
              ))}
            </div>
          </Advanced>
        )}

        <h3 className="next-title">
          檢查{checks.length ? `（${errors} 個要改、${checks.length - errors} 個請看一下）` : ""}
        </h3>
        {!checks.length ? (
          <p className="hint">照{preset.label}的規則檢查，沒有看到問題。有沒有蓋住人臉、大字有沒有提早露出答案，還是要自己看一遍。</p>
        ) : (
          <ul className="card-checks" aria-label="字卡檢查">
            {checks.map((v, i) => (
              <li key={i} className={v.severity}>
                <button type="button" onClick={() => seek(v.at + 0.01)}>
                  {fmt(v.at)} {v.message}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">
          {KIND_SHORT.dialog}在校對步驟改；這裡改的字卡會自動存在這台電腦的瀏覽器。
        </p>
      </div>
    </div>
  );
}
