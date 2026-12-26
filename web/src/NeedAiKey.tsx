import { NeedKeys } from "./components";
import { panelInstead, useKeys } from "./lib/keys";

/** 翻譯、錯字修正缺 key：一把都沒有的人才說哪幾家都可以、不用 key 要去哪裡做 */
export function NeedAiKey({ id, what }: { id: "anthropic" | "openai" | "google"; what?: string }) {
  const { keys } = useKeys();
  const none = !keys.anthropic && !keys.openai && !keys.google;
  return (
    <NeedKeys ids={[id]}>
      {none && (
        <>
          這一步還不能在這台電腦上做，要用自己的 AI key。Claude、OpenAI、Google AI Studio 有一把就能用，在上面的「AI 服務」換。
          <br />
          {panelInstead(what)}
        </>
      )}
    </NeedKeys>
  );
}
