// 把挑好、看過的短片交給 Claude：組一段像 skill 的指令，Claude 用 Sweetice Premiere 連接器（MCP）在 Premiere 裡剪。
// 做法和 Premiere 面板的「交給 Claude」一樣：打開 Claude 桌面版、指令先填好，人看過再按送出。
// 用到的工具和參數名稱以 sweetice-premiere 的 mcp-bridge/server.mjs 為準。
// 2026-12-22 用真的連接器、真的面板程式、假的 Premiere 試過：不知情的 Claude 只拿這段指令，剪出來的段落和字幕一模一樣。真的 Premiere 還沒試。
import { type Highlight, cutsOf, lengthOf } from "./pipeline/highlights";
import { type TeaserClip, teaserSeconds } from "./pipeline/teaser";

const nice = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, " ").trim().slice(0, 60);

/** 每一段的中間（剪好之後的秒數），最多看四格 */
function middles(h: Highlight): number[] {
  let at = 0;
  const all = cutsOf(h).map((c) => {
    const mid = Math.round((at + (c.end - c.start) / 2) * 10) / 10;
    at += c.end - c.start;
    return mid;
  });
  return all.length <= 4 ? all : [0, 1, 2, 3].map((i) => all[Math.round((i * (all.length - 1)) / 3)]);
}

type Video = { name: string; seconds: number | null; sequence?: string };
/** 外掛用名字找時間軸：同一支改過再剪一次，名字要不一樣，不然會拿到舊的那條 */
function stampOf(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
const longText = (video: Video) => (video.seconds ? `，全長 ${video.seconds.toFixed(1)} 秒` : "");
const findSequence = (video: Video) =>
  video.sequence
    ? `2. 長片序列就是「${video.sequence}」，ranges 是照它的字幕挑的。list_sequences 看有沒有這條；沒有、或不只一條同名，先問我，不要猜。`
    : `2. 找輸出這支影片的長片序列：list_sequences 先挑名字像長片的（例如有 full）${video.seconds ? "，再用 get_sequence_tracks（trackType video、trackIndex 0、startSeconds 0、endSeconds 1）看 durationSeconds，和上面的全長差 1 秒以內才是" : ""}。不只一條對得上就先問我。都對不上也先問我，說每條差幾秒：輸出之後在前面或中間剪過的話，ranges 會整個偏掉，要用輸出當時的那一版；我確認只差在結尾才照剪。`;

/** 片頭預告：用外掛的 build_teaser 把勾好的幾段接成一條新序列（花字、音效、字幕一起帶） */
export function teaserPromptFor(clips: TeaserClip[], video: Video, now = new Date()): string {
  const cents = (n: number) => Math.round(n * 100) / 100;
  const segments = clips.filter((c) => c.on).map((c) => ({ start: cents(c.start), end: cents(c.end), label: nice(c.text).slice(0, 24) }));
  return [
    "先用 Sweetice Premiere 連接器的 sweetice_skills 讀「sweetice-premiere」，照著做。",
    "",
    `幫我把長片的 ${segments.length} 段接成片頭預告（約 ${Math.round(teaserSeconds(clips))} 秒）。留哪幾段、什麼順序，我在網頁上看過決定了：照下面的 segments 做，不要自己加減、不要換順序。`,
    `長片：${video.name}${longText(video)}。segments 是這條長片時間軸上的秒數。`,
    "",
    "1. premiere_status 確認連線。這件事不用綁定 Notion。",
    findSequence(video).replaceAll("ranges", "segments"),
    `3. build_teaser：sequence 填長片序列，segments 照抄，name 填「片頭預告 ${stampOf(now)}」，不要加 includeMain。原本的序列不會動。`,
    "4. view_frame 看新序列的開頭、中間、最後各一格。圖片出不來不用一直試，告訴我就好。",
    "5. 告訴我新序列的名稱、長度、工具回的警告。提醒我：接點的背景音樂會不會跳、要不要加轉場、音效，還有預告要自己放到正片最前面，記得存檔。",
    "不要刪東西，不要動長片序列，不要輸出、不要送審。哪一步失敗就停下來，告訴我做到哪裡、錯誤寫什麼。",
    "",
    `segments：${JSON.stringify(segments)}`,
  ].join("\n");
}

export function clipsPrompt(clips: { h: Highlight; srt: string }[], video: Video, now = new Date()): string {
  const stamp = stampOf(now);
  const names = clips.map(({ h }, i) => `短片 ${i + 1} ${nice(h.title)} ${stamp}`);
  return [
    "先用 Sweetice Premiere 連接器的 sweetice_skills 讀「sweetice-premiere」，照著做。",
    "",
    `幫我從長片剪出 ${clips.length} 支直式短片。每一支留哪幾段、什麼順序，我在網頁上看過決定了：照下面的 ranges 剪，不要自己加減。`,
    `長片：${video.name}${longText(video)}。ranges 是這條長片時間軸上的秒數。`,
    "",
    "1. premiere_status 確認連線。這件事不用綁定 Notion。",
    findSequence(video),
    "3. 每一支照這個順序做：",
    "   a. assemble_from_ranges：sequence 填長片序列，name、ranges 照抄，bin 填「AI 短片」，markers 填 false。所有鏡位都會一起帶過去。",
    "   b. auto_reframe：sequence 填剛組好的那條，aspect 填 9:16，newName 填原本的名字加「 直式」。",
    "   c. import_captions：sequence 填直式那條，srt 照抄。",
    "   d. view_frame 看直式那條，秒數照下面的「看畫面」，人有沒有被切掉（截圖不會有字幕，正常）。圖片出不來不用一直試，告訴我就好。",
    `   e. 告訴我序列名稱、長度、工具回的警告、畫面哪裡要調。${clips.length > 1 ? "第 1 支做完先停下來，我說好再一次做完其他的。" : ""}`,
    "   面板沒有 auto_reframe 或 import_captions（25.6 的 UXP 面板）就做到有的為止，告訴我差哪一步。",
    "4. 會做成新序列，長片序列不要動、也不用先複製。不要刪東西，不要輸出、不要送審。a、b、c 哪一步失敗就停下來，告訴我做到哪裡、錯誤寫什麼。",
    "5. 全部做完提醒我：聽接點的背景音樂會不會跳、長片的橫式花字要換成直式的、字幕樣式要套、記得存檔；要送審用直式那條，橫式那條面板會當成長片。",
    ...clips.flatMap(({ h, srt }, i) => [
      "",
      `## 短片 ${i + 1} ${nice(h.title)}（${Math.round(lengthOf(h))} 秒）`,
      `name：${names[i]}`,
      `ranges：${JSON.stringify(cutsOf(h))}`,
      `看畫面：${middles(h).join("、")} 秒`,
      "srt：",
      "```",
      srt.replace(/^\uFEFF/, "").replace(/\r/g, "").trim(),
      "```",
    ]),
  ].join("\n");
}

/** 和面板的 claude-link.ts 一樣：官方上限約 14,000 字，超過會被截掉，指令不完整比不打開更糟 */
const MAX_PROMPT = 12_000;
/** Windows 上瀏覽器交給別的程式的連結大約 2,000 字就會失敗 */
const MAX_WINDOWS_LINK = 2_000;
const NEW_CHAT = "claude://claude.ai/new";

/** 打開 Claude 桌面版的連結。指令太長就只開新對話，由人貼上（指令一定也會先複製好） */
export function claudeLink(prompt: string, windows = false): { href: string; filled: boolean } {
  const href = `${NEW_CHAT}?q=${encodeURIComponent(prompt)}`;
  const filled = prompt.length <= MAX_PROMPT && !(windows && href.length > MAX_WINDOWS_LINK);
  return { href: filled ? href : NEW_CHAT, filled };
}
