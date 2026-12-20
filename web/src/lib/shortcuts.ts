// 字幕校對的鍵盤快捷鍵：預設照 Premiere Pro 的預設鍵，也可以讀使用者匯出的 Premiere 快捷鍵檔（.kys）。

export type Action =
  | "togglePlay"
  | "shuttleLeft"
  | "stop"
  | "shuttleRight"
  | "stepBack"
  | "stepBack5"
  | "stepForward"
  | "stepForward5"
  | "prevCue"
  | "nextCue"
  | "split"
  | "merge"
  | "setStart"
  | "setEnd"
  | "deleteCue"
  | "editText"
  | "playCue"
  | "undo"
  | "redo"
  | "prevFlag"
  | "nextFlag"
  | "acceptSuggestion"
  | "keepOriginal"
  | "prevCuePlay"
  | "nextCuePlay"
  | "toggleMark"
  | "prevMark"
  | "nextMark"
  | "speedDown"
  | "speedUp"
  | "playAround"
  | "pick1"
  | "pick2"
  | "pick3";

/** mod：Mac 是 ⌘，Windows 是 Ctrl；ctrl 只在 Mac 上另外算（Mac 的 Control 鍵） */
export type Binding = { code: string; mod?: boolean; alt?: boolean; shift?: boolean; ctrl?: boolean };
export type Bindings = Record<Action, Binding[]>;

export const ACTION_LABELS: Record<Action, string> = {
  togglePlay: "播放／暫停",
  shuttleLeft: "倒退",
  stop: "停止",
  shuttleRight: "播放／加速",
  stepBack: "往前一格",
  stepBack5: "往前五格",
  stepForward: "往後一格",
  stepForward5: "往後五格",
  prevCue: "上一句",
  nextCue: "下一句",
  split: "在播放點切開",
  merge: "和下一句合併",
  setStart: "把起點設到播放點",
  setEnd: "把終點設到播放點",
  deleteCue: "刪掉這句",
  editText: "改字",
  playCue: "播放這一句",
  undo: "復原",
  redo: "重做",
  prevFlag: "上一個要確認的",
  nextFlag: "下一個要確認的",
  acceptSuggestion: "用 AI 的建議",
  keepOriginal: "保留原文",
  prevCuePlay: "上一句並播放",
  nextCuePlay: "下一句並播放",
  toggleMark: "標記之後回來看／取消標記",
  prevMark: "上一個標記",
  nextMark: "下一個標記",
  speedDown: "放慢",
  speedUp: "加快",
  playAround: "播放這句前後 2 秒",
  pick1: "用第 1 個版本（主稿）",
  pick2: "用第 2 個版本（對照）",
  pick3: "用第 3 個版本",
};

/** 面板上顯示的順序和分組 */
export const ACTION_GROUPS: { title: string; actions: Action[] }[] = [
  { title: "快速校對", actions: ["prevCuePlay", "nextCuePlay", "toggleMark", "prevMark", "nextMark", "playAround"] },
  { title: "播放", actions: ["togglePlay", "speedDown", "speedUp", "shuttleLeft", "stop", "shuttleRight", "stepBack", "stepForward", "playCue"] },
  { title: "移動", actions: ["prevCue", "nextCue", "prevFlag", "nextFlag"] },
  { title: "編輯", actions: ["editText", "split", "merge", "setStart", "setEnd", "deleteCue", "undo", "redo"] },
  { title: "選版本、AI 校對", actions: ["pick1", "pick2", "pick3", "acceptSuggestion", "keepOriginal"] },
];

const k = (code: string, m: Omit<Binding, "code"> = {}): Binding => ({ code, ...m });

/** Premiere Pro 的預設鍵（Mac 的 ⌘ 在 Windows 是 Ctrl） */
export const DEFAULT_BINDINGS: Bindings = {
  togglePlay: [k("Space")],
  shuttleLeft: [k("KeyJ")],
  stop: [k("KeyK")],
  shuttleRight: [k("KeyL")],
  stepBack: [k("ArrowLeft")],
  stepBack5: [k("ArrowLeft", { shift: true })],
  stepForward: [k("ArrowRight")],
  stepForward5: [k("ArrowRight", { shift: true })],
  prevCue: [k("ArrowUp")],
  nextCue: [k("ArrowDown")],
  split: [k("KeyK", { mod: true })],
  merge: [k("KeyM", { alt: true })],
  setStart: [k("KeyI"), k("KeyQ")],
  setEnd: [k("KeyO"), k("KeyW")],
  deleteCue: [k("Backspace"), k("Delete")],
  editText: [k("Enter")],
  playCue: [k("Space", { shift: true })],
  undo: [k("KeyZ", { mod: true })],
  redo: [k("KeyZ", { mod: true, shift: true })],
  prevFlag: [k("KeyM", { mod: true, shift: true })],
  nextFlag: [k("KeyM", { shift: true })],
  acceptSuggestion: [k("Enter", { mod: true })],
  keepOriginal: [k("Backspace", { mod: true })],
  // 以下不是 Premiere 的鍵：給左手快速看字幕用（A 上一句、S 下一句、D 聽前後、M 標記）
  prevCuePlay: [k("KeyA")],
  nextCuePlay: [k("KeyS")],
  toggleMark: [k("KeyM")],
  prevMark: [k("KeyA", { shift: true })],
  nextMark: [k("KeyS", { shift: true })],
  // 和 YouTube 一樣：Shift+, 放慢、Shift+. 加快（就是 < 和 >）
  speedDown: [k("Comma", { shift: true })],
  speedUp: [k("Period", { shift: true })],
  playAround: [k("KeyD")],
  pick1: [k("Digit1")],
  pick2: [k("Digit2")],
  pick3: [k("Digit3")],
};

// Premiere 指令名稱 → 這裡的動作
const COMMANDS: Record<string, Action> = {
  "cmd.transport.toggleplay": "togglePlay",
  "cmd.transport.shuttle.left": "shuttleLeft",
  "cmd.transport.shuttle.right": "shuttleRight",
  "cmd.transport.shuttle.stop": "stop",
  "cmd.transport.stop": "stop",
  "cmd.transport.step.back": "stepBack",
  "cmd.transport.step.back.five": "stepBack5",
  "cmd.transport.step.forward": "stepForward",
  "cmd.transport.step.forward.five": "stepForward5",
  // 上一個／下一個剪輯點（Premiere 預設 ↑↓，很多人改成 A／S）：這裡是跳到上一句、下一句並從句首播放
  "cmd.tlnav.prev.edit": "prevCuePlay",
  "cmd.tlnav.next.edit": "nextCuePlay",
  "cmd.timeline.goto.prev.caption.trackitem": "prevCue",
  "cmd.timeline.goto.next.caption.trackitem": "nextCue",
  "cmd.sequence.razorateditline": "split",
  "cmd.caption.edit.split": "split",
  "cmd.caption.edit.merge": "merge",
  "cmd.common.setin": "setStart",
  "cmd.sequence.rippletrimpreviousedittoplayhead": "setStart",
  "cmd.sequence.extendpreviousedittoplayhead": "setStart",
  "cmd.tlnav.trim.in.to.cti": "setStart",
  "cmd.common.setout": "setEnd",
  "cmd.sequence.rippletrimnextedittoplayhead": "setEnd",
  "cmd.sequence.extendnextedittoplayhead": "setEnd",
  "cmd.tlnav.trim.out.to.cti": "setEnd",
  "cmd.edit.rippledelete": "deleteCue",
  "cmd.edit.clear": "deleteCue",
  "cmd.text.edit.segment": "editText",
  "cmd.transport.playintoout": "playCue",
  "cmd.edit.undo": "undo",
  "cmd.edit.redo": "redo",
  // Premiere 的「加標記」（預設 M）：這裡是標記之後回來看。實際的 .kys 裡叫 cmd.set.marker；其他寫法也一起認
  "cmd.set.marker": "toggleMark",
  "cmd.marker.add": "toggleMark",
  "cmd.marker.addmarker": "toggleMark",
  "cmd.marker.set": "toggleMark",
  "cmd.marker.setmarker": "toggleMark",
  // 多機位「選第 N 台攝影機」：選各家的第 N 個版本，和剪多機位一樣的手感
  "cmd.multicam.choose.camera.1": "pick1",
  "cmd.multicam.choose.camera.2": "pick2",
  "cmd.multicam.choose.camera.3": "pick3",
  // 跳到上一個／下一個標記：這裡的標記就是 M 標的句子（AI 的「要確認」用另外的鍵）
  "cmd.marker.gotomarker.previous": "prevMark",
  "cmd.marker.gotomarker.next": "nextMark",
};

// 只讀這幾個面板的設定，順序代表同一個鍵衝突時誰優先
const CONTEXTS = ["context.global", "context.timeline", "context.com.adobe.dva.text", "context.program.monitor"];

const SPECIAL: Record<number, string> = {
  1: "Space",
  2: "Backspace",
  4: "Enter",
  35: "Delete",
  36: "Home",
  37: "End",
  38: "PageUp",
  39: "PageDown",
  42: "ArrowLeft",
  43: "ArrowRight",
  44: "ArrowUp",
  45: "ArrowDown",
};
const PUNCT: Record<string, string> = {
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  ";": "Semicolon",
  "'": "Quote",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  "-": "Minus",
  "=": "Equal",
  "`": "Backquote",
};

/** Premiere 的 virtualkey 換成瀏覽器的 KeyboardEvent.code；認不得的回傳 null */
export function virtualKeyToCode(vk: number): string | null {
  if (vk >= 0x80000000) {
    const ch = String.fromCharCode(vk - 0x80000000).toUpperCase();
    if (/^[A-Z]$/.test(ch)) return `Key${ch}`;
    if (/^[0-9]$/.test(ch)) return `Digit${ch}`;
    return PUNCT[ch] ?? null;
  }
  return SPECIAL[vk] ?? null;
}

export type ParsedKys = { bindings: Bindings; found: Action[]; platform: string };

/** 讀 Premiere 匯出的 .kys（XML）。檔案裡沒設定的動作沿用預設鍵。 */
export function parseKys(xml: string): ParsedKys {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length || !doc.querySelector("PremiereData shortcuts")) throw new Error("這不是 Premiere 的快捷鍵檔（.kys）。");
  const shortcuts = doc.querySelector("PremiereData shortcuts")!;
  const platform = shortcuts.querySelector(":scope > platform")?.textContent?.trim() ?? "";
  const mac = platform === "macintosh";
  const fromFile: Partial<Record<Action, Binding[]>> = {};
  const used = new Set<string>();
  for (const ctxName of CONTEXTS) {
    const ctx = shortcuts.querySelector(`:scope > ${ctxName.replace(/\./g, "\\.")}`);
    if (!ctx) continue;
    for (const item of Array.from(ctx.children)) {
      if (!item.tagName.startsWith("item.")) continue;
      const cmd = item.querySelector(":scope > commandname")?.textContent?.trim() ?? "";
      const vkText = item.querySelector(":scope > virtualkey")?.textContent?.trim();
      const action = COMMANDS[cmd];
      if (!action || !vkText) continue;
      const code = virtualKeyToCode(Number(vkText));
      if (!code) continue;
      const flag = (n: string) => item.querySelector(`:scope > modifier\\.${n}`)?.textContent?.trim() === "true";
      const b: Binding = mac
        ? { code, mod: flag("command"), alt: flag("opt"), shift: flag("shift"), ctrl: flag("ctrl") }
        : { code, mod: flag("ctrl"), alt: flag("alt") || flag("opt"), shift: flag("shift") };
      const sig = bindingKey(b);
      if (used.has(sig)) continue; // 同一個鍵只給第一個動作
      used.add(sig);
      (fromFile[action] ??= []).push(b);
    }
  }
  const found = Object.keys(fromFile) as Action[];
  const bindings = { ...DEFAULT_BINDINGS } as Bindings;
  for (const a of found) bindings[a] = fromFile[a]!;
  // 檔案沒提到的動作用預設鍵，但不能和檔案裡已經用掉的鍵衝突
  for (const a of Object.keys(DEFAULT_BINDINGS) as Action[]) {
    if (found.includes(a)) continue;
    bindings[a] = DEFAULT_BINDINGS[a].filter((b) => !used.has(bindingKey(b)));
  }
  return { bindings, found, platform };
}

export function bindingKey(b: Binding): string {
  return [b.mod ? "M" : "", b.alt ? "A" : "", b.shift ? "S" : "", b.ctrl ? "C" : "", b.code].join("-");
}

export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function matches(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, b: Binding, mac = isMacPlatform()): boolean {
  if (e.code !== b.code) return false;
  if (!!e.altKey !== !!b.alt || !!e.shiftKey !== !!b.shift) return false;
  if (mac) return !!e.metaKey === !!b.mod && !!e.ctrlKey === !!b.ctrl;
  return !!e.ctrlKey === !!(b.mod || b.ctrl) && !e.metaKey;
}

export function actionFor(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, bindings: Bindings, mac = isMacPlatform()): Action | null {
  for (const a of Object.keys(bindings) as Action[]) if (bindings[a].some((b) => matches(e, b, mac))) return a;
  return null;
}

const CODE_LABEL: Record<string, string> = {
  Space: "空白鍵",
  Backspace: "⌫",
  Delete: "Del",
  Enter: "↩",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Home: "Home",
  End: "End",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

export function formatBinding(b: Binding, mac = isMacPlatform()): string {
  const key = CODE_LABEL[b.code] ?? b.code.replace(/^Key|^Digit/, "");
  const parts: string[] = [];
  if (mac) {
    if (b.ctrl) parts.push("⌃");
    if (b.alt) parts.push("⌥");
    if (b.shift) parts.push("⇧");
    if (b.mod) parts.push("⌘");
    return parts.join("") + key;
  }
  if (b.mod || b.ctrl) parts.push("Ctrl");
  if (b.alt) parts.push("Alt");
  if (b.shift) parts.push("Shift");
  return [...parts, key].join("+");
}

const STORE_KEY = "atsub.shortcuts";
export type StoredShortcuts = { name: string; bindings: Bindings; found: Action[] };

export function loadShortcuts(): StoredShortcuts | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as StoredShortcuts | null;
    if (v && v.bindings && typeof v.name === "string") {
      // 舊的存檔沒有後來新增的動作：補上預設鍵，但不能和存檔裡已經用掉的鍵衝突
      const bindings = { ...v.bindings } as Bindings;
      const found = [...(v.found ?? [])];
      // 舊版把 Premiere 的上一個／下一個剪輯點讀成「上一句」（不播放）；現在讀成「上一句並播放」，把檔案裡的鍵搬過去
      const moves: [Action, Action][] = [
        ["prevCue", "prevCuePlay"],
        ["nextCue", "nextCuePlay"],
      ];
      for (const [from, to] of moves) {
        if (bindings[to]?.length || !found.includes(from) || !bindings[from]) continue;
        const defaults = new Set(DEFAULT_BINDINGS[from].map(bindingKey));
        const fromFile = bindings[from].filter((b) => !defaults.has(bindingKey(b)));
        if (!fromFile.length) continue;
        bindings[to] = fromFile;
        bindings[from] = DEFAULT_BINDINGS[from];
        found.push(to);
      }
      const used = new Set(Object.values(bindings).flatMap((bs) => (bs ?? []).map(bindingKey)));
      for (const a of Object.keys(DEFAULT_BINDINGS) as Action[]) if (!bindings[a]) bindings[a] = DEFAULT_BINDINGS[a].filter((b) => !used.has(bindingKey(b)));
      return { ...v, bindings, found };
    }
  } catch {
    /* ignore */
  }
  return null;
}
export function saveShortcuts(s: StoredShortcuts | null) {
  try {
    if (s) localStorage.setItem(STORE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}
