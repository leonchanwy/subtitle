// 雙語字幕大小調整：SRT 轉 TTML，上下兩行用不同字級（對應 SubtitleX 的 bilingual_subtitle_resizer）

function formatTime(t: string): string {
  const [h, m, s] = t.trim().replace(",", ".").split(":");
  return `${String(parseInt(h, 10)).padStart(2, "0")}:${String(parseInt(m, 10)).padStart(2, "0")}:${parseFloat(s).toFixed(3).padStart(6, "0")}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

export function srtToTtml(srt: string, fontSize1: number, fontSize2: number): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
  <head>
    <styling>
      <style xml:id="style1" tts:fontSize="${fontSize1}px" tts:fontFamily="Noto Sans CJK TC" tts:fontWeight="bold" tts:textShadow="2px 2px 2px black" tts:textAlign="center" tts:displayAlign="after"/>
      <style xml:id="style2" tts:fontSize="${fontSize2}px" tts:fontFamily="Noto Sans CJK TC" tts:fontWeight="bold" tts:textShadow="2px 2px 2px black" tts:textAlign="center" tts:displayAlign="after"/>
    </styling>
  </head>
  <body>
    <div>`;
  let made = 0;
  // CCY 雙語 SRT 每行包著字色標籤，不先拿掉會整段變成畫面上的字
  for (const entry of srt.replace(/<\/?font\b[^>]*>/gi, "").replace(/\r\n/g, "\n").trim().split(/\n\s*\n/)) {
    const lines = entry.trim().split("\n");
    if (lines.length < 3 || !lines[1].includes(" --> ")) continue;
    made++;
    const index = lines[0];
    const [start, end] = lines[1].split(" --> ").map(formatTime);
    lines.slice(2).forEach((line, i) => {
      xml += `
      <p xml:id="caption${index}_${i + 1}" begin="${start}" end="${end}" style="${i === 0 ? "style1" : "style2"}">${escapeHtml(line)}</p>`;
    });
  }
  if (!made) throw new Error("SRT 裡找不到字幕。");
  xml += `
    </div>
  </body>
</tt>`;
  return xml;
}
