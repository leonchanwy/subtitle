// 貼回 Claude 的回答時，先看是不是貼對地方：三個地方的按鈕長得一樣，貼錯格要說是哪一格的，不要叫人重問一次。
type Box = "clips" | "teaser" | "look";
const NAME: Record<Box, string> = { clips: "挑短片", teaser: "片頭預告", look: "看一遍（找怪怪的句子）" };
/** 每種指令開頭那一行裡的字 */
const ASK: Record<Box, string> = { clips: "「挑短片」複製的", teaser: "「片頭預告」複製的", look: "「看一遍」複製的" };

export function checkBox(text: string, mine: Box): void {
  if (!text.trim()) throw new Error("還沒有複製到東西。到 Claude 按回答右上角的複製，再回來貼上。");
  if (Object.values(ASK).some((x) => text.includes(x))) throw new Error("這是要給 Claude 的指令，不是它的回答。先貼到 Claude 送出，等它答完再複製。");
  const has = (b: Box) => new RegExp(`"${b}"\\s*:`).test(text);
  const other = (Object.keys(NAME) as Box[]).find((b) => b !== mine && has(b));
  if (other && !has(mine)) throw new Error(`這是「${NAME[other]}」的回答，請貼到那一格。`);
}
