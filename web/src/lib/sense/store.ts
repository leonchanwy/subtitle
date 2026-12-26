// 聽寫模型的下載和存放：預設跟網站放在一起（建置時由 scripts/fetch-model.mjs 放進 listen/），
// 也可透過建置期 VITE_MODEL_BASE_URL 指定 HTTPS 鏡像來源（失敗自動退回同源 /listen/）；
// 瀏覽器快取鍵統一正規化為本地路徑 LOCAL_BASE + name，跨來源重試或續傳不會重複下載。
import model from "./model.json";

export type Manifest = { version: string; size: number; sha256: string; parts: { name: string; bytes: number }[] };
const LOCAL_BASE = `/listen/${model.version}/`;
const BOX = `atsub-${model.version}`;

const isAbort = (e: unknown, signal?: AbortSignal) =>
  Boolean(signal?.aborted) || (e instanceof Error ? e.name === "AbortError" : false);

function validHttpsPrefix(raw: string | undefined): string | null {
  const rawStr = typeof raw === "string" ? raw : "";
  const s = rawStr.trim();
  if (!s || /[?#@\\\x00-\x1f\x7f]/.test(rawStr)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, "");
}

/** 回傳依序嘗試的模型基底路徑：合法 VITE_MODEL_BASE_URL 優先，最後退回同源 LOCAL_BASE */
export function modelBases(raw: string | undefined = import.meta.env?.VITE_MODEL_BASE_URL): string[] {
  const base = validHttpsPrefix(raw);
  return [...new Set([...(base ? [`${base}/${model.version}/`] : []), LOCAL_BASE])];
}

const cacheKey = (name: string) => LOCAL_BASE + name;

/** 這個網站（或設定的鏡像）有沒有放模型；沒有就把功能收起來 */
export async function findModel(bases: string[] = modelBases(), signal?: AbortSignal): Promise<Manifest | null> {
  for (const base of bases) {
    signal?.throwIfAborted?.();
    try {
      const r = await fetch(`${base}manifest.json`, { cache: "no-cache", signal });
      if (!r.ok) continue;
      const m = (await r.json()) as Manifest;
      if (m.version === model.version && Array.isArray(m.parts)) return m;
    } catch (e: unknown) {
      if (isAbort(e, signal)) throw e;
      // 試下一個來源
    }
  }
  signal?.throwIfAborted?.();
  return null;
}
const names = (m: Manifest) => m.parts.map((p) => p.name);
export const totalBytes = (m: Manifest) => m.parts.reduce((n, p) => n + p.bytes, 0);

/** 已經在這台電腦了嗎 */
export async function hasModel(m: Manifest): Promise<boolean> {
  try {
    const box = await caches.open(BOX);
    const have = new Set((await box.keys()).map((r) => new URL(r.url, "https://local.invalid").pathname));
    return names(m).every((n) => have.has(cacheKey(n)));
  } catch {
    return false;
  }
}

/** 從候選來源依序下載單一分片，回傳完整位元組；使用者取消時立刻丟出中止原因 */
async function downloadPart(
  name: string,
  bytes: number,
  bases: string[],
  onPartProgress: (got: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  let truncated = false;
  for (const base of bases) {
    signal?.throwIfAborted?.();
    try {
      // no-store：自己會存，不要瀏覽器再存一份；壞掉的回應也不會被它記住
      const r = await fetch(base + name, { signal, cache: "no-store" });
      if (!r.ok || !r.body) continue;
      const chunks: Uint8Array[] = [];
      let got = 0;
      const reader = r.body.getReader();
      for (;;) {
        signal?.throwIfAborted?.();
        const c = await reader.read();
        if (c.done) break;
        chunks.push(c.value);
        got += c.value.length;
        onPartProgress(Math.min(got, bytes));
      }
      if (got === bytes) return chunks;
      truncated = true;
    } catch (e: unknown) {
      if (isAbort(e, signal)) throw e;
      // 網路錯誤：繼續試下一個來源
    }
  }
  signal?.throwIfAborted?.();
  throw new Error(truncated ? "聽寫程式下載到一半斷了，再按一次會接著下載。" : "聽寫程式下載不了，請檢查網路，再按一次會接著下載。");
}

/** 下載還沒有的部分；斷線了再按一次會接著下載 */
export async function fetchModel(m: Manifest, onProgress: (f: number) => void, signal?: AbortSignal, bases: string[] = modelBases()): Promise<void> {
  signal?.throwIfAborted?.();
  let box: Cache;
  try {
    box = await caches.open(BOX);
  } catch {
    throw new Error("這個瀏覽器不能存聽寫程式。無痕視窗請改用一般視窗，或換成 Chrome。");
  }
  // 換過版本的話，舊的那份不會再用到，讓出空間
  await caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith("atsub-sensevoice") && k !== BOX).map((k) => caches.delete(k))), () => {});
  const total = totalBytes(m);
  let done = 0;
  for (const { name, bytes } of m.parts) {
    signal?.throwIfAborted?.();
    const key = cacheKey(name);
    const cached = await box.match(key);
    signal?.throwIfAborted?.();
    if (!cached) {
      const chunks = await downloadPart(name, bytes, bases, (got) => onProgress(Math.min(1, (done + got) / total)), signal);
      signal?.throwIfAborted?.();
      try {
        await box.put(key, new Response(new Blob(chunks as BlobPart[])));
      } catch {
        throw new Error(`這台電腦給瀏覽器的空間不夠，聽寫程式要 ${Math.ceil(total / 1048576)} MB。清出空間後再按一次，會接著下載。`);
      }
    }
    done += bytes;
    onProgress(Math.min(1, done / total));
  }
}

/** 從這台電腦拿出來，解壓、接成一個檔。壞掉就整份丟掉，下次按會重新下載 */
export async function readModel(m: Manifest): Promise<{ model: Uint8Array; tokens: string[] }> {
  try {
    const box = await caches.open(BOX);
    const get = async (name: string) => (await box.match(cacheKey(name)))!;
    const model = new Uint8Array(m.size);
    let at = 0;
    for (const { name } of m.parts) {
      if (name === "tokens.json") continue;
      const plain = new Uint8Array(await new Response((await get(name)).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
      model.set(plain, at);
      at += plain.length;
    }
    if (at !== m.size) throw new Error("大小不對");
    return { model, tokens: (await (await get("tokens.json")).json()) as string[] };
  } catch (e) {
    // 記憶體不夠也會走到這裡，那不是檔案壞掉，不要叫人重新下載
    if (e instanceof RangeError) throw e;
    await dropModel();
    throw new Error("這台電腦存的聽寫程式壞了，已經清掉。請再按一次，會重新下載。");
  }
}

export async function dropModel(): Promise<void> {
  await caches.delete(BOX).catch(() => false);
}
