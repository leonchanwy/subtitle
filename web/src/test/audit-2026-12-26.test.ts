// 2026-12-26 健檢修補測試：安全性、邊界條件與錯誤恢復
import { afterEach, describe, expect, it } from "vitest";
import { decodeWav } from "../cli/runCli";
import { checkKey } from "../lib/keycheck";
import { friendlyError, setClientOverridesForTests } from "../lib/llm";
import { parsePastShorts, safeHttpUrl } from "../lib/pastShorts";
import { parseJudge } from "../lib/pipeline/judge";
import { stripSecrets } from "../lib/pipeline/runResult";
import { loadLink, loadSession } from "../lib/premiereLink";
import { PREMIERE_TAB } from "../lib/premiereTab";
import { parseFcpXml } from "../lib/premiereXml";
import { ScriptReadError, docxXmlToText, unzipEntry } from "../lib/script";
import { msToSrtTime, parseEditXml, syncSubtitles } from "../lib/timesync";
import { azureUrl } from "../lib/transcribe";
import { SubtitleTranslator, parseTranslationResponse } from "../lib/translator";
import { srtToTtml } from "../lib/ttml";
import { parseFix, parseZhMs } from "../lib/zhms";
import { makeZip } from "../lib/zip";

afterEach(() => {
  setClientOverridesForTests({});
  sessionStorage.clear();
});

async function makeDeflatedZip(entryName: string, raw: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({ start: (c) => (c.enqueue(raw as BufferSource), c.close()) }).pipeThrough(new CompressionStream("deflate-raw"));
  const comp = new Uint8Array(await new Response(stream).arrayBuffer());
  const name = new TextEncoder().encode(entryName);
  const local = new Uint8Array(30 + name.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(8, 8, true);
  lv.setUint32(18, comp.length, true);
  lv.setUint32(22, raw.length, true);
  lv.setUint16(26, name.length, true);
  local.set(name, 30);
  const cen = new Uint8Array(46 + name.length);
  const cv = new DataView(cen.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(20, comp.length, true);
  cv.setUint32(24, raw.length, true);
  cv.setUint16(28, name.length, true);
  cv.setUint32(42, 0, true);
  cen.set(name, 46);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cen.length, true);
  ev.setUint32(16, local.length + comp.length, true);
  const out = new Uint8Array(local.length + comp.length + cen.length + end.length);
  out.set(local, 0);
  out.set(comp, local.length);
  out.set(cen, local.length + comp.length);
  out.set(end, local.length + comp.length + cen.length);
  return out;
}

describe("頻道成績連結與格式檢查", () => {
  const payload = (rows: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: "atsub-past-shorts",
      version: 1,
      name: "測試頻道",
      until: "2026-12-01",
      model: "m",
      dims: 2,
      rows,
      vectors: btoa(String.fromCharCode(...Array(rows.length * 2).fill(1))),
      ...extra,
    });

  it("只允許 http/https 連結，過濾 javascript: 與 data: 協定", () => {
    expect(safeHttpUrl("https://example.com/v/1")).toBe("https://example.com/v/1");
    expect(safeHttpUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl("data:text/html,hi")).toBeUndefined();
    expect(safeHttpUrl("not-a-url")).toBeUndefined();

    const parsed = parsePastShorts(
      payload([
        ["正常片", "2026-01-01", 80, "https://example.com/ok"],
        ["惡意連結", "2026-01-02", 70, "javascript:alert(1)"],
      ]),
    );
    expect(parsed.list[0].url).toBe("https://example.com/ok");
    expect(parsed.list[1]).not.toHaveProperty("url");
  });

  it("異常 dims、非陣列列或壞掉的 base64 給出清楚錯誤", () => {
    expect(() => parsePastShorts(payload([["片", "2026-01-01", 50]], { dims: 0 }))).toThrow("不完整");
    expect(() => parsePastShorts(payload([["片", "2026-01-01", 50]], { dims: -2 }))).toThrow("不完整");
    expect(() => parsePastShorts(payload(["不是陣列"]))).toThrow("不是頻道成績檔");
    expect(() => parsePastShorts(payload([["片", "2026-01-01", 50]], { vectors: "%%%bad%%%" }))).toThrow("不完整");
  });
});

describe("ZIP 與 Word 腳本解壓保護", () => {
  it("unzipEntry 擋住超過上限的 deflate 壓縮內容", async () => {
    const zip = await makeDeflatedZip("word/document.xml", new Uint8Array(4096).fill(65));
    await expect(unzipEntry(zip, "word/document.xml", 1024)).rejects.toThrow(ScriptReadError);
    const ok = await unzipEntry(zip, "word/document.xml", 8192);
    expect(ok?.length).toBe(4096);
  });

  it("unzipEntry 遇到越界本地檔頭會拋出 ScriptReadError 而非 RangeError", async () => {
    const zip = makeZip([{ name: "word/document.xml", content: "ok" }]);
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // 把中央目錄裡的 localOffset 改成越界位置
    const cdOffset = dv.getUint32(zip.length - 6, true);
    dv.setUint32(cdOffset + 42, zip.length + 500, true);
    await expect(unzipEntry(zip, "word/document.xml")).rejects.toThrow(ScriptReadError);
  });

  it("docxXmlToText 遇到超出 Unicode 範圍的數字實體不當機", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>&#65;&#99999999;&#x110000;</w:t></w:r></w:p></w:body></w:document>`;
    expect(docxXmlToText(xml)).toBe("A&#99999999;&#x110000;");
  });

  it("makeZip 拒絕上層目錄遍歷與 NUL 字元", () => {
    expect(() => makeZip([{ name: "../escape.srt", content: "x" }])).toThrow("上層目錄");
    expect(() => makeZip([{ name: "a/../../b.srt", content: "x" }])).toThrow("上層目錄");
    expect(() => makeZip([{ name: "bad\0.srt", content: "x" }])).toThrow("不安全字元");
  });
});

describe("TTML 輸出安全與容錯", () => {
  it("濾掉 xml:id 特殊字元與開頭 BOM，並略過壞掉的時間碼", () => {
    const srt = `\uFEFF1" onclick="x\n00:00:01,000 --> 00:00:02,000\n你好\n\n2\nbad --> time\n壞掉\n`;
    const xml = srtToTtml(srt, 71, 45);
    expect(xml).not.toContain('onclick="x');
    expect(xml).not.toContain("NaN");
    expect(xml).toContain('xml:id="caption1onclickx_1"');
    expect(xml).toContain(">你好</p>");
    expect(xml).not.toContain("壞掉");
  });

  it("字級為 0、負數或 NaN 時直接報錯", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\n你好\n";
    expect(() => srtToTtml(srt, 0, 45)).toThrow("字級");
    expect(() => srtToTtml(srt, 71, -1)).toThrow("字級");
    expect(() => srtToTtml(srt, Number.NaN, 45)).toThrow("字級");
  });
});

describe("Azure 網址與 Premiere 本機連線驗證", () => {
  it("azureUrl 與 checkKey 拒絕偽造後綴、帳密、自訂埠號與查詢字串繞過", async () => {
    const badEndpoints = [
      "https://demo.cognitiveservices.azure.com.evil.example/",
      "https://user:pass@demo.cognitiveservices.azure.com/",
      "https://demo.cognitiveservices.azure.com:8443/",
      "http://demo.cognitiveservices.azure.com/",
    ];
    for (const ep of badEndpoints) {
      expect(() => azureUrl(ep)).toThrow();
      const r = await checkKey("azure", "k", { endpoint: ep, fetchImpl: (async () => new Response("ok")) as unknown as typeof fetch });
      expect(r.state).toBe("unknown");
    }
    // /speechtotext/ 只出現在查詢字串時不直接原樣回傳
    expect(azureUrl("https://demo.cognitiveservices.azure.com/?q=/speechtotext/")).toBe(
      "https://demo.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
    );
  });

  it("loadSession 與 loadLink 驗證埠號範圍與 16 進位密碼格式", () => {
    const validToken = "a1".repeat(24);
    sessionStorage.setItem(PREMIERE_TAB, JSON.stringify({ port: 80, token: validToken, name: "n", video: "v", cuts: [] }));
    expect(loadSession()).toBeNull();
    sessionStorage.setItem(PREMIERE_TAB, JSON.stringify({ port: 51234, token: "../bad", name: "n", video: "v", cuts: [] }));
    expect(loadSession()).toBeNull();
    sessionStorage.setItem(PREMIERE_TAB, JSON.stringify({ port: 51234, token: validToken, name: "n", video: "v", cuts: [] }));
    expect(loadSession()?.port).toBe(51234);

    sessionStorage.setItem("atsub.premiere.link", JSON.stringify({ port: 70000, token: validToken }));
    expect(loadLink()).toBeNull();
  });
});

describe("錯誤訊息與結果檔不外洩金鑰", () => {
  it("friendlyError 與 stripSecrets 都會遮蔽混在長字串中的金鑰格式", () => {
    const fakeOpenAi = ["sk", "proj", "example123456789"].join("-");
    const fakeGoogle = ["AIza", "ExampleValue123456"].join("");
    const msg = friendlyError(new Error(`上游回報錯誤：${fakeOpenAi} 與 ${fakeGoogle}`));
    expect(msg).not.toContain(fakeOpenAi);
    expect(msg).not.toContain(fakeGoogle);
    expect(msg).toContain("〔已隱藏〕");

    const cleaned = stripSecrets({ warnings: [`失敗：${fakeOpenAi}`, "正常警告"] });
    expect(cleaned.removed).toEqual(["warnings[0]"]);
    expect(cleaned.value.warnings).toEqual(["正常警告"]);
  });
});

describe("翻譯取消與異常 JSON 防護", () => {
  it("parseTranslationResponse、parseZhMs、parseFix、parseJudge 遇到 null 或非陣列不丟 TypeError", () => {
    const batch = [{ id: "1", timestamp: "00:00:00,000 --> 00:00:01,000", text: "你好" }];
    expect(() => parseTranslationResponse("null", batch, "中文", "英文")).toThrow("有效的 JSON");
    expect(() => parseTranslationResponse('{"translations":"bad"}', batch, "中文", "英文")).toThrow("有效的 JSON");
    expect(parseTranslationResponse('{"translations":[null,{"id":"1","中文":"好","英文":"hi"}]}', batch, "中文", "英文")[0]["英文"]).toBe("hi");

    expect(parseZhMs("null").size).toBe(0);
    expect(parseZhMs('{"items":[null,{"id":"1","ms":"hai"}]}').get("1")?.ms).toBe("hai");
    expect(parseFix("null").size).toBe(0);
    expect(parseFix('{"items":[null,{"id":"1","ms":"ok"}]}').get("1")).toBe("ok");
    expect(parseJudge("null", ["l1"])).toEqual([]);
  });

  it("中止訊號觸發時立刻停止，不重試也不等待", async () => {
    const ctrl = new AbortController();
    let calls = 0;
    let slept = 0;
    setClientOverridesForTests({
      baseURL: "https://fake.test",
      fetch: async () => {
        calls++;
        ctrl.abort();
        throw new DOMException("aborted", "AbortError");
      },
    });
    const t = new SubtitleTranslator({
      provider: "Gemini",
      apiKey: "k",
      model: "gemini-3.8-flash",
      lang1: "繁體中文",
      lang2: "英文",
      prompt1: "",
      prompt2: "",
      continuous: true,
      signal: ctrl.signal,
      sleep: async () => {
        slept++;
      },
    });
    const subs = Array.from({ length: 45 }, (_, i) => ({ id: String(i + 1), timestamp: "00:00:00,000 --> 00:00:01,000", text: "好" }));
    const res = await t.translateAll(subs);
    expect(calls).toBe(1);
    expect(slept).toBe(0);
    expect(res.fatalError).toBe("已取消");
  });
});

describe("時間軸同步、Premiere XML 與 WAV 邊界條件", () => {
  it("timebase 為 0 或負數時退回預設影格率，不產生 Infinity/NaN", () => {
    const xml = `<xmeml><sequence><rate><timebase>0</timebase></rate><media><video><track><clipitem><start>abc</start><end>-5</end></clipitem><clipitem><start>30</start><end>90</end></clipitem></track></video></media></sequence></xmeml>`;
    const parsed = parseEditXml(xml);
    expect(parsed.frameRate).toBe(29.97);
    expect(parsed.cutPoints.every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
    expect(msToSrtTime(-500)).toBe("00:00:00,000");
  });

  it("相鄰兩句修剪重疊時不把前一句反轉成負長度", () => {
    // 25fps: 46f=1.84s, 48f=1.92s
    const xml = `<xmeml><sequence><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate><media><video><track><clipitem><start>46</start><end>48</end></clipitem></track></video></media></sequence></xmeml>`;
    const srt = "1\n00:00:01,900 --> 00:00:02,000\n一\n\n2\n00:00:02,000 --> 00:00:02,500\n二\n";
    const { srt: out } = syncSubtitles(xml, srt, 0.2);
    const lines = out.split("\n").filter((l) => l.includes("-->"));
    for (const l of lines) {
      const [a, b] = l.split(" --> ");
      expect(a <= b).toBe(true);
    }
  });

  it("Premiere XML 極小變速比不除以 0", () => {
    const xml = `<?xml version="1.0"?><xmeml version="4">
      <sequence id="inner"><name>內層</name><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>
        <media><audio><track><clipitem id="c1"><name>c1</name><enabled>TRUE</enabled><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate><start>0</start><end>100</end><in>0</in><out>100</out><file id="f1"><name>a.wav</name><pathurl>file://localhost/a.wav</pathurl><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate></file></clipitem></track></audio></media>
      </sequence>
      <sequence id="outer"><name>外層</name><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>
        <media><audio><track><clipitem id="n1"><name>n1</name><enabled>TRUE</enabled><rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate><start>0</start><end>100000</end><in>0</in><out>1</out><sequence id="inner"/></clipitem></track></audio></media>
      </sequence>
    </xmeml>`;
    const parsed = parseFcpXml(xml, { sequenceName: "外層" });
    expect(parsed.clips).toHaveLength(1);
    expect(Number.isFinite(parsed.clips[0].timelineStart)).toBe(true);
    expect(Number.isFinite(parsed.clips[0].timelineEnd)).toBe(true);
  });

  it("decodeWav 遇到截斷的 fmt 或 0 聲道／0 取樣率時拋出清楚錯誤", () => {
    const makeBadWav = (fmtSize: number, channels: number, rate: number) => {
      const buf = new ArrayBuffer(12 + 8 + fmtSize + 8);
      const dv = new DataView(buf);
      const w = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
      w(0, "RIFF");
      dv.setUint32(4, buf.byteLength - 8, true);
      w(8, "WAVE");
      w(12, "fmt ");
      dv.setUint32(16, fmtSize, true);
      if (fmtSize >= 16) {
        dv.setUint16(20, 1, true);
        dv.setUint16(22, channels, true);
        dv.setUint32(24, rate, true);
        dv.setUint16(34, 16, true);
      }
      w(20 + fmtSize, "data");
      dv.setUint32(24 + fmtSize, 0, true);
      return new Uint8Array(buf);
    };
    expect(() => decodeWav(makeBadWav(8, 1, 16000))).toThrow("格式不完整");
    expect(() => decodeWav(makeBadWav(16, 0, 16000))).toThrow("聲道數或取樣率");
    expect(() => decodeWav(makeBadWav(16, 1, 0))).toThrow("聲道數或取樣率");
  });
});
