// 從 Premiere 來的字幕：請 Claude 做事不用複製貼上。題目經過面板的小門給 Claude 桌面版的 Sweetice 連接器，寫好交回來，這裡自己收下。
// 一樣是人自己開的 Claude、自己按送出，用的是人自己的訂閱；網站只把題目放在這台電腦的面板裡，不經過網路。
// 面板那半在 sweetice-premiere 的 uxp-plugin/src/core/web-tasks.ts 和 cep-plugin/src/web-edit.ts（task、said），兩邊的格式要一起改。
import { type PremiereLink, knock } from "./premiereLink";

/** on 現在就拿得到；off 連接器裝了、Claude 還沒打開；none 拿不到（舊的面板、沒裝連接器），照舊複製貼上 */
export type ClaudeReady = "on" | "off" | "none";
export type TaskView = {
  claude: ClaudeReady;
  /** waiting 還沒來拿、reading 在看、writing 在寫、handed 交完了、taken 收下了；none 面板不記得（重開過） */
  state: "none" | "waiting" | "reading" | "writing" | "handed" | "taken";
  rev: number;
  part?: number;
  parts?: number;
  /** 寫到第幾句 */
  line?: number;
  text?: string;
  /** 代號：兩集同時請，Claude 才不會拿錯 */
  task?: string;
  /** 退回去的時候 Claude 已經收工了 */
  idle?: boolean;
};
const STATES = ["waiting", "reading", "writing", "handed", "taken"] as const;

function readView(v: unknown): TaskView | null {
  const x = v as (Partial<TaskView> & { v?: number }) | null;
  if (x?.v !== 1) return null;
  const n = (k: "part" | "parts" | "line") => (typeof x[k] === "number" ? { [k]: x[k] } : {});
  return {
    claude: x.claude === "on" || x.claude === "off" ? x.claude : "none",
    state: STATES.find((s) => s === x.state) ?? "none",
    rev: typeof x.rev === "number" ? x.rev : 0,
    ...n("part"),
    ...n("parts"),
    ...n("line"),
    ...(typeof x.text === "string" ? { text: x.text } : {}),
    ...(typeof x.task === "string" && /^\w{1,40}$/.test(x.task) ? { task: x.task } : {}),
    ...(x.idle === true ? { idle: true } : {}),
  };
}

/** 能不能直接請 Claude。舊的面板沒有這條路（404），當成不行 */
export async function claudeReady(l: PremiereLink): Promise<ClaudeReady> {
  return knock(l, "task")
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => readView(v)?.claude ?? "none")
    .catch(() => "none");
}
const post = (l: PremiereLink, path: string, body: unknown) => knock(l, path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 這一份現在在做什麼（別的分頁請的也看得到） */
export const taskState = (l: PremiereLink, id: string): Promise<TaskView["state"]> =>
  knock(l, `task?id=${encodeURIComponent(id)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => readView(v)?.state ?? "none")
    .catch(() => "none");
/** 把題目放到面板；放不了就丟錯 */
export async function putTask(l: PremiereLink, t: { id: string; what: string; prompt: string; /** 面板重開過，再放同一份：用原本的代號，打開的那個 Claude 才拿得到 */ task?: string }): Promise<TaskView> {
  const v = readView(await (await post(l, "task", t)).json().catch(() => null));
  if (!v || v.state === "none") throw new Error("面板沒有收下");
  return v;
}
export const dropTask = (l: PremiereLink, id: string) => post(l, "task", { id, drop: true }).then(() => {}, () => {});
/** 告訴 Claude 收了沒有；回 false＝它已經收工，聽不到了。more：前面的留著，叫它接著寫；stop：用不了，不要再寫 */
export const saidTask = (l: PremiereLink, id: string, v: { ok: boolean; more?: boolean; stop?: boolean; text: string }) => post(l, "said", { id, ...v })
    .then((r) => r.json())
    .then((r) => (r as { heard?: unknown } | null)?.heard !== false, () => true);

/**
 * 等消息：有變面板才回，所以網頁放在背景也馬上知道（計時器在背景會變成一分鐘一次）。
 * onView 收到 null＝連不到面板（會一直再試）。
 */
export async function watchTask(l: PremiereLink, id: string, { signal, onView, retryMs = 3000 }: { signal: AbortSignal; onView: (v: TaskView | null) => void | Promise<void>; retryMs?: number }): Promise<void> {
  let have = 0;
  while (!signal.aborted) {
    const v = await knock(l, `task?id=${encodeURIComponent(id)}&have=${have}`, { signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(readView)
      .catch(() => null);
    if (signal.aborted) return;
    await onView(v);
    // 不記得了、連不到：等一下再問，不要一直敲
    if (!v || v.state === "none") {
      have = 0;
      await new Promise<void>((r) => {
        const t = setTimeout(r, retryMs);
        signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
      });
    } else have = v.rev;
    if (v?.state === "taken") return;
  }
}

/** 在 Claude 的輸入框先填好的那一句：人自己按送出，Claude 才會去拿 */
export const doorLine = (what: string, task = "") => `用 Sweetice Premiere 連接器的 get_subtitle_task 拿字幕網站交代的工作（${what}${task && `，task：${task}`}），照裡面寫的做完，用 send_subtitle_answer 交回去。`;

/**
 * 複製貼上用的題目 → 交給連接器用的：拿掉「整段貼給 Claude」「在對話裡回答」，改成用工具交。
 * 有認不得的寫法就回 null，照舊複製貼上：叫它「不要用工具」又要它用工具交，它會不知道聽哪一句。
 */
export function doorPrompt(prompt: string): { prompt: string; /** 對得上是哪一份 */ code: string; /** 寫完要有「完」 */ whole: boolean } | null {
  const text = prompt
    .replace(/^（從字幕網站「[^」]*」複製的，整段貼給 Claude）\n+/, "")
    .replace(/第一行寫「代碼 \w+」，接著(?![\s\S]*第一行寫「代碼 )/, "")
    .replace(/直接在對話裡回答，放在一個程式碼區塊裡[：，]/, "")
    .replace("直接在對話裡回答，只給一個 JSON 程式碼區塊", "只給一個 JSON")
    .replace("不要用工具、不要另外做檔案", "用 send_subtitle_answer 交，不要用別的工具、不要另外做檔案");
  // 文字稿裡剛好有這幾個字不算
  if (text === prompt || /在對話裡回答|程式碼區塊|不要用工具|整段貼給 Claude/.test(text.replace(/\n<notes>\n[\s\S]*\n<\/notes>\n/, "\n"))) return null;
  return { prompt: text, code: [...prompt.matchAll(/第一行寫「代碼 (\w+)」/g)].at(-1)?.[1] ?? "", whole: /最後一行寫「完」/.test(text) };
}
const ROW = /^[\s*_>`|｜-]*\d+[\s+?？*_`]*[|｜]/;
/**
 * 一句一行的那種（改字幕、寫馬來文）：交來的對不對。null＝可以收。
 * 沒有「完」就是還沒寫完；寫了一堆卻不是「編號|字」，收下會被當成「沒有要改的」，要退回去。
 */
export function wrongRows(text: string): { more: boolean; text: string } | null {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^```/.test(l));
  const end = lines.map((l) => /^[*_]*完[。.*_]*$/.test(l)).lastIndexOf(true);
  const body = (end < 0 ? lines : lines.slice(0, end)).filter((l) => !/^代碼/.test(l));
  const rows = body.filter((l) => ROW.test(l)).length;
  if (body.length && rows * 2 < body.length) return { more: false, text: "一行要是「編號|字」，前後不要寫別的。" };
  if (end >= 0) return null;
  const n = lastLineOf(text);
  return { more: true, text: `${n ? `收到第 ${n} 句，` : ""}還沒看到最後一行的「完」。接著寫後面的，全部寫完再寫「完」。` };
}
/** 要一個 JSON 的：讀不出來就馬上退回去，人不在那一頁也一樣 */
export function wrongJson(text: string): { more: boolean; text: string } | null {
  try {
    JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    return null;
  } catch {
    return { more: false, text: NOT_JSON };
  }
}
export const NOT_JSON = "看不懂。只要交題目要的那一個 JSON，前後不要寫別的。";
/** 收下之後告訴 Claude 收到多少：它看不到網頁，不說的話它沒辦法核對 */
export function countRows(text: string): string {
  const rows = text.split("\n").filter((l) => ROW.test(l));
  const unsure = rows.filter((l) => /^[\s*_>`|｜-]*\d+[\s+*_`]*[?？]/.test(l)).length;
  return rows.length ? `收到 ${rows.length} 行${unsure ? `，其中 ${unsure} 行沒把握` : ""}。` : "";
}
/** 寫到第幾句了：沒寫完的時候告訴它 */
export const lastLineOf = (text: string): number => Number([...text.matchAll(/^[\s*_>`-]*(\d+)[\s+?？*_`]*[|｜]/gm)].at(-1)?.[1] ?? 0);
