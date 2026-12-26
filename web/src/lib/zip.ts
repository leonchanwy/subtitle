// 最簡單的 zip（store 模式，不壓縮），把幾個字幕檔包成一個下載。
// 檔名用 UTF-8 並設定通用旗標第 11 位，macOS 和 Windows 10 之後的內建解壓縮都看得懂中文檔名。

export type ZipEntry = { name: string; content: string | Uint8Array };

let crcTable: Uint32Array | null = null;

export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** zip 用的 MS-DOS 日期時間（當地時間，秒數只到偶數） */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function makeZip(entries: ZipEntry[], when: Date = new Date()): Uint8Array {
  const enc = new TextEncoder();
  const { time, date } = dosDateTime(when);
  const names = new Set<string>();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    if (e.name.includes("\0")) throw new Error(`zip 裡的檔名不能包含不安全字元：${e.name}`);
    const name = e.name.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!name || names.has(name)) throw new Error(`zip 裡的檔名不能空白或重複：${e.name}`);
    if (name.split("/").some((seg) => seg === "..")) throw new Error(`zip 裡的檔名不能包含上層目錄：${e.name}`);
    names.add(name);
    const nameBytes = enc.encode(name);
    const data = typeof e.content === "string" ? enc.encode(e.content) : e.content;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // 本地檔頭
    lv.setUint16(4, 20, true); // 需要的版本 2.0
    lv.setUint16(6, 0x0800, true); // 檔名是 UTF-8
    lv.setUint16(8, 0, true); // 不壓縮
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); // 中央目錄
    // 建立的版本：高位元組 3 是 Unix。寫 0（MS-DOS）的話，Mac 內建的 unzip 會把檔名當成舊的 DOS 編碼轉換，中文檔名解不開
    cv.setUint16(4, (3 << 8) | 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    // 30 額外欄位長度、32 註解長度、34 磁碟編號、36 內部屬性都是 0
    cv.setUint32(38, (0o100644 << 16) >>> 0, true); // 外部屬性：一般檔案、可讀寫（Unix 權限放在高 16 位元）
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);

    parts.push(local, data);
    central.push(cen);
    offset += local.length + data.length;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

/** 在瀏覽器裡下載 zip */
export function downloadZip(bytes: Uint8Array, fileName: string) {
  const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
