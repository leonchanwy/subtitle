import { useEffect, useState } from "react";
import { Alert } from "../components";
import { useRunState } from "../lib/busy";
import { leftPremiere, movedPremiere } from "../lib/premiereTab";
import { IconDownload, IconEye, IconPlay, IconUpload } from "../icons";

/** 首頁的大標題，也是首頁分頁的標題（Leon 2026-12-22 定的） */
export const SLOGAN = "影片進得來，字幕出得去，剪輯發大財。";

const STEPS = [
  { icon: <IconUpload size={30} />, title: "放影片", desc: "填來賓的名字，按開始" },
  { icon: <IconEye size={30} />, title: "看一遍", desc: "邊播邊看，聽錯的直接改" },
  { icon: <IconDownload size={30} />, title: "下載", desc: "拿字幕檔（SRT）放進 Premiere" },
];

export default function Home() {
  // 剛從 Premiere 那一頁離開的：說一次怎麼回去，換頁就不見
  const [left] = useState(() => leftPremiere());
  const going = useRunState() === "running";
  const [moved] = useState(() => movedPremiere());
  useEffect(() => () => void (leftPremiere(""), movedPremiere("")), []);
  return (
    <div>
      {moved && <Alert kind="info">「{moved}」在新的分頁打開了，去那一頁接著改。這一頁可以關掉。</Alert>}
      {left && (
        <Alert kind="success">
          {going ? `「${left}」付費的還在背景做，這一頁先不要關。做好了，左邊的「影音轉字幕」看得到。` : `「${left}」收好了。要接著改，回 Premiere 的面板按「再打開網頁」。`}
        </Alert>
      )}
      <section className="hero">
        <h1>
          {SLOGAN.split(/(?<=，)/).map((s) => (
            <span key={s}>{s}</span>
          ))}
        </h1>
        <ol className="hero-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="hero-icon">{s.icon}</span>
              <strong>
                {i + 1}. {s.title}
              </strong>
              <small>{s.desc}</small>
            </li>
          ))}
        </ol>
        <a className="btn primary big hero-go" href="#/transcribe">
          <IconPlay size={20} />
          開始做字幕
        </a>
        <p className="hint">免安裝、免費，不用 API key：字幕在你的電腦上做，影片和聲音不會上傳。想更準或要翻譯，再用自己的 AI key。</p>
      </section>
    </div>
  );
}
