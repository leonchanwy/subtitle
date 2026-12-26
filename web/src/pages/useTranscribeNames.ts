// Transcribe 校對改字、人名統一檢查與整集改名復原 hook
import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef, useState } from "react";
import { type Glossary, glossaryEntries, episodeNames, mergeEntries, saveGlossary } from "../lib/glossary";
import { type CueRow, syncLinesFromCues } from "../lib/lineCues";
import { type NameGroup, isChineseName, namesIn, renameLines, renameText } from "../lib/nameCheck";
import { type Suspect, loadSuspects, renameSuspects, saveSuspects } from "../lib/pipeline/suspect";
import type { Episode, LineRecord } from "../lib/pipeline/types";
import type { PresetId } from "../lib/presets";
import type { ProofCue } from "../lib/proofread";
import { moveOk } from "../lib/watch";
import { fileKey } from "./HighlightsPanel";
import type { Rename } from "./NamesPanel";
import { PROOF } from "./transcribeParts";

type Snap = { cues: ProofCue[]; edits: ProofCue[] | null; episode: Episode | null; glossary: Glossary };

export function useTranscribeNames({
  step,
  running,
  file,
  cues,
  edits,
  setEdits,
  episode,
  setEpisode,
  glossary,
  setGlossaryState,
  presetId,
  names,
  newFlow,
  row,
  removed,
  setOkCues,
  setHandEdited,
}: {
  step: number;
  running: boolean;
  file: File | null;
  cues: ProofCue[];
  edits: ProofCue[] | null;
  setEdits: Dispatch<SetStateAction<ProofCue[] | null>>;
  episode: Episode | null;
  setEpisode: Dispatch<SetStateAction<Episode | null>>;
  glossary: Glossary;
  setGlossaryState: Dispatch<SetStateAction<Glossary>>;
  presetId: PresetId;
  names: string;
  newFlow: boolean;
  row: CueRow;
  removed: MutableRefObject<Map<string, LineRecord>>;
  setOkCues: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setHandEdited: Dispatch<SetStateAction<boolean>>;
}) {
  /** 請訂閱的 Claude 先看過，覺得怪的句子（看一遍會停下來） */
  const [suspects, setSuspects] = useState<Suspect[]>([]);
  useEffect(() => setSuspects(file ? loadSuspects(fileKey(file)) : []), [file]);
  function keepSuspects(list: Suspect[]) {
    setSuspects(list);
    if (file) saveSuspects(fileKey(file), list);
  }

  /** 名字整集改寫前後的樣子（復原用）。之後又改了別的就不能整份復原，免得把後來改的一起弄丟 */
  const renames = useRef<{ before: Snap; after: Snap }[]>([]);
  const [renamed, setRenamed] = useState<{ cues: ProofCue[] } | undefined>(undefined);
  function clearRename() {
    renames.current = [];
    setRenamed(undefined);
  }
  // 離開校對頁（例如去寫馬來文）之後，之前的樣子就不能拿來整份復原了
  useEffect(() => {
    if (step !== PROOF) clearRename();
  }, [step]);

  // 名字檢查等停下來再算，打字打到一半不要跳
  const [nameGroups, setNameGroups] = useState<NameGroup[]>([]);
  useEffect(() => {
    if (step !== PROOF || running) return setNameGroups([]);
    const t = setTimeout(() => {
      const all = glossaryEntries(glossary);
      const people = [...episodeNames(names), ...all.filter((e) => e.group === "people").flatMap((e) => [e.zh, e.ms])].filter(Boolean);
      setNameGroups(namesIn(cues.map((c) => c.text), people, all.filter((e) => e.group !== "people").flatMap((e) => [e.zh, e.ms]).filter(Boolean)));
    }, 400);
    return () => clearTimeout(t);
  }, [step, running, cues, names, glossary]);

  function renameOne({ from, to, remember }: Rename, curCues: ProofCue[], curEp: Episode | null, curG: Glossary): { next: ProofCue[]; lines: Episode | null; g: Glossary } {
    const known = glossaryEntries(curG).find((e) => e.zh === to);
    // 換成中文名：馬來文、英文的句子用馬來文寫法，沒有就照原本的
    const ms = known?.ms || undefined;
    const next = curCues.map((c) => {
      const name = row === "source" && (c.lang ?? "zh") !== "zh" && isChineseName(to) ? ms : to;
      // 雙語字幕的第二行：外文行用外文寫法，沒有就不動
      const second = isChineseName(to) && !/\p{Script=Han}/u.test(c.sub ?? "") ? ms : to;
      return { ...c, ...(name && { text: renameText(c.text, from, name) }), ...(c.sub && second && { sub: renameText(c.sub, from, second) }) };
    });
    const lines = newFlow && curEp ? { ...curEp, lines: renameLines(curEp.lines, from, to, ms).lines } : curEp;
    let g = curG;
    if (remember) {
      g = mergeEntries(curG, [{ group: known?.group ?? "people", zh: to, ms: isChineseName(to) && !ms ? from[0] : "", misheard: from }], "merge").glossary;
    }
    return { next, lines, g };
  }

  /** 名字整集換成正確寫法（不花錢）；要記的話順便加進這個風格的名詞表。一次改好幾個，復原也是一次 */
  function renameEverywhere(list: Rename[]): number {
    let next = cues;
    let lines = episode;
    let g = glossary;
    for (const r of list) ({ next, lines, g } = renameOne(r, next, lines, g));
    if (g !== glossary) {
      setGlossaryState(g);
      saveGlossary(presetId, g);
    }
    renames.current.push({ before: { cues, edits, episode, glossary }, after: { cues: next, edits: next, episode: lines, glossary: g } });
    const moved = renameSuspects(suspects, cues, next);
    if (moved !== suspects) keepSuspects(moved);
    setEpisode(lines);
    // 人改過的字、角色、對齊過的時間都在 edits 裡，要留著
    setEdits(next);
    setHandEdited(true); // 整份換新之前要先問，不然改好的名字會悄悄換回去
    setRenamed({ cues });
    return next.filter((c, i) => c.text !== cues[i].text || c.sub !== cues[i].sub).length;
  }

  const canUndoRename = edits !== null && edits === renames.current.at(-1)?.after.cues;
  function undoRename(n = renames.current.at(-1)) {
    if (!n) return;
    setEpisode(n.before.episode);
    setEdits(n.before.edits ?? n.before.cues);
    // 名詞表後來又加了別的就不動，只留給人自己改
    if (glossary === n.after.glossary && glossary !== n.before.glossary) {
      setGlossaryState(n.before.glossary);
      saveGlossary(presetId, n.before.glossary);
    }
  }

  /** 校對頁改了字幕：存下來，新流程同時寫回 LineRecord（改字記成人改的、標記、說話者名字、切開合併） */
  function onCues(next: ProofCue[]) {
    setHandEdited(true);
    // 貼齊鏡頭只移時間：說過沒問題的不要又問一次
    setOkCues((ok) => moveOk(ok, cues, next));
    // 按 Ctrl+Z 退回到某一次改名字之前、或再重做：中文行、原話、馬來文行、名詞表要一起換，不能只換畫面上這一行
    const undo = renames.current.find((n) => next === n.before.cues);
    if (undo) return undoRename(undo);
    const redo = renames.current.find((n) => next === n.after.cues);
    if (redo) {
      setEdits(next);
      setEpisode(redo.after.episode);
      return;
    }
    setEdits(next);
    if (newFlow)
      setEpisode((ep) => {
        if (!ep) return ep;
        const lines = syncLinesFromCues(ep.lines, next, { row, gone: removed.current });
        // 拿掉的句子先收著，按復原時才回得來
        const left = new Set(lines.map((l) => l.id));
        for (const l of ep.lines) if (!left.has(l.id) && l.source.trim()) removed.current.set(l.id, l);
        return { ...ep, lines };
      });
  }

  return {
    suspects,
    setSuspects,
    keepSuspects,
    nameGroups,
    renamed,
    setRenamed,
    clearRename,
    renameEverywhere,
    canUndoRename,
    undoRename,
    onCues,
  };
}
