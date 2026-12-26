// Transcribe 下載、放回 Premiere、交給翻譯與匯出字卡包的輔助函式
import { buildRunResult } from "../lib/pipeline/runResult";
import { PASTED } from "../lib/pipeline/freeCompose";
import { type Highlight, linesIn } from "../lib/pipeline/highlights";
import { linesToSrt, lockNew } from "../lib/pipeline/lock";
import { hashString } from "../lib/pipeline/stages";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import { type OutLang, type Output, outLang } from "../lib/output";
import { type Preset, type PresetId, displayLength } from "../lib/presets";
import { buildPremiereZip } from "../lib/premiere";
import { HEARD_BY, paintSrt } from "../lib/premiereLink";
import type { ProofCue } from "../lib/proofread";
import type { Card } from "../lib/cards";
import { downloadText, handOff } from "../lib/srt";
import type { Fps } from "../lib/timecode";
import { CCY_COLOR } from "../lib/translator";
import { isBlank } from "../lib/twoRows";
import { cuesToSrt } from "../lib/transcribe";
import { staleHere, markDownloaded } from "../lib/work";
import { downloadZip } from "../lib/zip";
import { linesFor } from "./MalayPanel";
import type { Premiere } from "./PremiereBack";
import type { RunMeta } from "./transcribeParts";

export type ExportCtx = {
  file: File | null;
  name: string;
  presetId: PresetId;
  preset: Preset;
  newFlow: boolean;
  twoRows: boolean;
  bilingualFlow: boolean;
  ccyStyle: boolean;
  colored: boolean;
  mixed: boolean;
  zhMain: boolean;
  row: "zh" | "source";
  out: Output;
  to: OutLang;
  toName: string;
  cues: ProofCue[];
  clipCues: { id?: string; text: string; start: number; end: number }[];
  exportLines: LineRecord[];
  srt: string;
  episode: Episode | null;
  setEpisode: (fn: (ep: Episode | null) => Episode | null) => void;
  runMeta: RunMeta | null;
  composedBy: { model: string } | undefined;
  providerShort: string;
  model: string;
  elevenShort: string;
  premiere: Premiere | null;
  saveNow: () => void;
  setSentNow: (h: string) => void;
  setDownloaded: (v: boolean) => void;
  setGotFile: (v: boolean) => void;
  setRedo: (v: boolean) => void;
  shortCards: Card[];
  fps: Fps;
};

export function createTranscribeExporter(ctx: ExportCtx) {
  /** 到了下載（或交給翻譯）就鎖定原文：鎖定後再改字，翻譯會標成要更新 */
  function lockAll(): LineRecord[] {
    if (!ctx.newFlow) return ctx.exportLines;
    const locked = lockNew(ctx.episode!.lines);
    ctx.setEpisode((ep) => (ep ? { ...ep, lines: locked } : ep));
    return locked;
  }

  const mainBy = (ctx.runMeta?.settings.services as { main?: { provider: string } } | undefined)?.main?.provider;
  const serviceText = () =>
    ctx.premiere
      ? [mainBy === "elevenlabs" ? ctx.elevenShort : HEARD_BY[ctx.premiere.session.from ?? "timeline"], ctx.composedBy?.model === PASTED ? "訂閱的 Claude" : ctx.composedBy ? "付費 AI 邊聽邊寫" : ""].filter(Boolean).join(" ＋ ")
      : [`${ctx.providerShort} ${ctx.model}`, ctx.newFlow && (ctx.runMeta?.settings.services as { second?: unknown } | undefined)?.second ? "對照比對" : "", ctx.newFlow && ctx.runMeta?.usage.some((u) => u.stage === "relisten") ? "第三家重聽" : "", ctx.composedBy ? "邊聽邊寫" : ctx.newFlow ? "Claude 判斷" : ""]
          .filter(Boolean)
          .join(" ＋ ");

  /** 中文加另一種語言時，兩行各寫什麼 */
  const otherRows = () => ({ to: ctx.to, zhRow: ctx.zhMain || ctx.ccyStyle ? ("zh" as const) : ("source" as const), ...(ctx.out.kind === "to" && !ctx.out.withZh ? { rows: ["ms" as const] } : {}) });

  /** 三種輸出都從同一份每句一筆產生：原話版（照實際講的話）、全中文版、雙語（中文在上、馬來文在下） */
  function srtText(srtMode: "source" | "zh" | "bilingual", color: string | undefined, locked: LineRecord[]): string {
    // 雙語：第二行換成選的語言（其他格式裡的雙語版固定是馬來文）
    const lang = ctx.bilingualFlow ? ctx.to : "ms";
    const lines = srtMode === "bilingual" && ctx.newFlow ? linesFor({ ...ctx.episode!, lines: locked }, lang) : locked;
    return linesToSrt(lines, srtMode, { ...(srtMode === "bilingual" && ctx.bilingualFlow ? otherRows() : {}), ...(color ? { color } : {}) });
  }

  /** 放回 Premiere 的就是下載頁最大那顆按鈕給的那一份 */
  const mainSrt = (locked: LineRecord[]) => (ctx.twoRows ? ctx.srt : ctx.bilingualFlow ? srtText("bilingual", ctx.colored ? CCY_COLOR : undefined, locked) : srtText(ctx.zhMain && (!ctx.newFlow || ctx.out.kind === "zh") ? "zh" : "source", undefined, locked));

  /** 從 Premiere 來的，自己下載、複製的那一份：本來有上顏色的也帶著 */
  const ownSrt = (text: string) => paintSrt(text, ctx.premiere?.session.color);

  /** 拿到檔案了：關頁不用再提醒，存進「紀錄」（實際下載的內容和用的服務） */
  function tookFile(text: string) {
    ctx.setDownloaded(true);
    ctx.setGotFile(true);
    ctx.setRedo(false);
    markDownloaded({ srt: text, service: serviceText(), fileName: ctx.file?.name });
  }

  async function backToPremiere() {
    if (!ctx.premiere) return;
    // 同一份開了兩個分頁：舊的那頁不要把另一頁改好的蓋掉
    ctx.saveNow();
    if (await staleHere()) return ctx.premiere.refuse("這一份在另一個分頁改過，這一頁是舊的，所以沒有放上去。到另一個分頁按「放回 Premiere」，或按上面的「換成另一頁改好的」。");
    const text = mainSrt(lockAll());
    if (!(await ctx.premiere.send(text))) return;
    ctx.setSentNow(hashString(text));
    ctx.premiere.note({ sent: hashString(text) });
    ctx.setDownloaded(true);
    ctx.setRedo(false);
    // 一樣存進「紀錄」：之後要拿回來、要看改了什麼都有
    markDownloaded({ srt: text, service: serviceText(), fileName: ctx.file?.name });
  }

  /** 就是放回 Premiere 的那一份，自己拿去放 */
  function downloadOwn() {
    const text = mainSrt(lockAll());
    downloadText(ownSrt(text), `${ctx.name}${ctx.twoRows ? "_雙語" : ""}.srt`);
    tookFile(text);
  }

  function downloadSrt(srtMode: "source" | "zh" | "bilingual", color?: string) {
    const text = srtText(srtMode, color, lockAll());
    const suffix = srtMode === "zh" ? "_中文" : srtMode === "bilingual" ? (ctx.out.kind === "to" && !ctx.out.withZh ? `_${outLang(ctx.to).label}` : "_雙語") : "";
    downloadText(ownSrt(text), `${ctx.name}${suffix}.srt`);
    tookFile(text);
  }

  /** 挑短片：只拿留下來的那幾段，時間從 0 開始。寫什麼語言和主要的下載按鈕一樣，不帶顏色（短片的字是白的） */
  function highlightSrt(h: Highlight, whole: boolean) {
    if (ctx.twoRows) return cuesToSrt(linesIn(ctx.cues.map((c, i) => ({ ...c, i })), h, whole, (c) => ctx.clipCues[c.i]).filter((c) => !isBlank(c)));
    const said = new Map(ctx.clipCues.map((c) => [c.id, c]));
    const lines = linesIn(ctx.bilingualFlow ? linesFor({ ...ctx.episode!, lines: ctx.exportLines }, ctx.to) : ctx.exportLines, h, whole, (l) => said.get(l.id) ?? l);
    return linesToSrt(lines, ctx.bilingualFlow ? "bilingual" : ctx.zhMain && ctx.out.kind === "zh" ? "zh" : "source", ctx.bilingualFlow ? otherRows() : {});
  }

  /** 交給翻譯頁：帶 SRT（原話版）、每句的語言和每句一筆資料 */
  function handToTranslate() {
    const lines = lockAll();
    handOff(
      `${ctx.name}.srt`,
      linesToSrt(lines, "source"),
      ctx.presetId,
      ctx.mixed ? lines.filter((l) => l.source.trim()).map((l) => l.lang ?? "zh") : undefined,
      // 逐句翻譯那一頁只做中文和馬來文：CCY 或華馬混講才帶過去，其他到一般翻譯頁自己選語言
      // 選了中文但這份還是原文（Claude 分步）：接到能只補外語句的那一頁
      ctx.newFlow && ctx.episode && (ctx.mixed || ctx.ccyStyle || (ctx.out.kind === "zh" && !ctx.zhMain))
        ? { episode: { ...ctx.episode, to: undefined, other: undefined, lines: linesFor({ ...ctx.episode, lines }, "ms"), ...(ctx.zhMain ? { zhMain: true } : {}) } }
        : undefined,
    );
  }

  /** 結果檔（測試模式下載的、整集也可以下載）：各家候選、對齊、分歧、第三家、Opus 的選擇和理由、最後原文、用量。不含任何 key */
  function downloadRunResult() {
    if (!ctx.episode || !ctx.runMeta) return;
    const r = buildRunResult({ ...ctx.runMeta, episode: ctx.episode, createdAt: new Date().toISOString() });
    const tag = ctx.episode.ranges?.length ? "測試結果" : "結果";
    downloadText(JSON.stringify(r, null, 2), `${ctx.name}_${tag}.json`, "application/json");
  }

  function downloadPremiere() {
    if (!ctx.preset.look || !ctx.shortCards.length) return;
    downloadZip(buildPremiereZip(ctx.shortCards, { frameRate: { fps: ctx.fps }, baseName: ctx.name, look: ctx.preset.look, dialogMax: { chars: ctx.preset.maxChars, count: displayLength } }), `${ctx.name}_premiere.zip`);
  }

  return {
    mainSrt,
    ownSrt,
    backToPremiere,
    downloadOwn,
    downloadSrt,
    highlightSrt,
    handToTranslate,
    downloadRunResult,
    downloadPremiere,
  };
}
