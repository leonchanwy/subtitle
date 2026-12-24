// 從 Premiere 打開的那一頁按「離開，回首頁」：改過的字先放進「紀錄」，這個分頁就變回平常的網站。
// 之後從面板按「再打開網頁」，會從紀錄接回來（premiereLink.ts 的 resumeWork）。
import { getRunState } from "./busy";
import { doorGoing } from "./doorAsk";
import { panelGoing } from "./panelAsk";
import { forgetLink, loadSession, saveSession } from "./premiereLink";
import { archiveWork, clearWork, keepFile, loadWork, saveWork, videoKey, workSaved, workState } from "./work";

/** 開著的存檔是不是這一份：別支影片的不要動 */
const mine = () => {
  const s = loadSession();
  const w = loadWork();
  return s && w && videoKey(w) === s.video ? w : null;
};
/** 放回去了、之後沒有再改；或根本還沒拿到字幕：不用問就能走 */
export const canLeaveNow = (): boolean => {
  const w = mine();
  return !w || !!w.downloaded;
};

/** 那一頁已經收掉了才叫。付費的還在做：那一頁留在背景做完，這裡什麼都不動 */
export async function leavePremiere(): Promise<void> {
  if (getRunState() === "running") return;
  const w = mine();
  saveSession(null);
  forgetLink();
  if (!w) return;
  await workSaved();
  // 放不進紀錄（空間滿了）就留在自動存檔：打開「影音轉字幕」還拿得到
  const kept = await archiveWork(loadWork() ?? w, { all: true, copy: workState().newer }).then(() => true, () => false);
  if (kept) clearWork();
  keepFile(null);
}

/** 有改過的字存不進去、或另一頁也改過還沒選要用哪一份：這時候收掉，那些字就不見了 */
export async function notSaved(): Promise<boolean> {
  await workSaved();
  const w = loadWork();
  if (workState().failed && w) {
    saveWork(w); // 空間可能已經清出來了：再存一次
    await workSaved();
  }
  return workState().failed || workState().newer;
}
/** 這一份還有請了 Claude、沒收回來的（寫馬來文、找怪怪的句子）：叫什麼。人走到別的工具也算 */
export const askedClaude = (): string => {
  const token = loadSession()?.token;
  return [...doorGoing(), ...panelGoing()].find((a) => a.token === token && !a.failed)?.name ?? "";
};
/** 同一份在新的分頁打開了：放手，字留在自動存檔，新的那一頁直接接著用 */
export async function handOver(): Promise<void> {
  await workSaved();
  saveSession(null);
  forgetLink();
}
