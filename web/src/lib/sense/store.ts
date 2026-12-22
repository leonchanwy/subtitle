// 聽寫模型的下載和存放：跟網站放在一起（建置時由 scripts/fetch-model.mjs 放進 listen/），第一次用才下載，存在瀏覽器，之後不用再抓。
import model from "./model.json";

export type Manifest = { version: string; size: number; sha256: string; parts: { name: string; bytes: number }[] };
const BASE = `/listen/${model.version}/`;
const BOX = `atsub-${model.version}`;

/** 這個網站有沒有放模型；沒有就把功能收起來 */
export async function findModel(): Promise<Manifest | null> {
  try {
    const r = await fetch(`${BASE}manifest.json`);
    const m = (await r.json()) as Manifest;
    return m.version === model.version && Array.isArray(m.parts) ? m : null;
  } catch {
    return null;
  }
}
const names = (m: Manifest) => [...m.parts.map((p) => p.name), "tokens.json"];
export const totalBytes = (m: Manifest) => m.parts.reduce((n, p) => n + p.bytes, 0);

/** 已經在這台電腦了嗎 */
export async function hasModel(m: Manifest): Promise<boolean> {
  try {
    const box = await caches.open(BOX);
    const have = new Set((await box.keys()).map((r) => new URL(r.url).pathname));
    return names(m).every((n) => have.has(BASE + n));
  } catch {
    return false;
  }
}

/** 下載還沒有的部分；斷線了再按一次會接著下載 */
export async function fetchModel(m: Manifest, onProgress: (f: number) => void, signal?: AbortSignal): Promise<void> {
  const box = await caches.open(BOX);
  const total = totalBytes(m);
  let done = 0;
  for (const name of names(m)) {
    const url = BASE + name;
    const size = m.parts.find((p) => p.name === name)?.bytes ?? 0;
    if (!(await box.match(url))) {
      const r = await fetch(url, { signal });
      if (!r.ok || !r.body) throw new Error("聽寫模型下載不了，請檢查網路，再按一次會接著下載。");
      const chunks: Uint8Array[] = [];
      let got = 0;
      const reader = r.body.getReader();
      for (;;) {
        const c = await reader.read();
        if (c.done) break;
        chunks.push(c.value);
        got += c.value.length;
        onProgress(Math.min(1, (done + Math.min(got, size)) / total));
      }
      if (size && got !== size) throw new Error("聽寫模型下載到一半斷了，再按一次會接著下載。");
      await box.put(url, new Response(new Blob(chunks as BlobPart[])));
    }
    done += size;
    onProgress(Math.min(1, done / total));
  }
}

/** 從這台電腦拿出來，解壓、接成一個檔 */
export async function readModel(m: Manifest): Promise<{ model: Uint8Array; tokens: string[] }> {
  const box = await caches.open(BOX);
  const get = async (name: string) => {
    const r = await box.match(BASE + name);
    if (!r) throw new Error("這台電腦的聽寫模型不見了，請再按一次重新下載。");
    return r;
  };
  const out = new Uint8Array(m.size);
  let at = 0;
  for (const p of m.parts) {
    const plain = new Uint8Array(await new Response((await get(p.name)).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
    out.set(plain, at);
    at += plain.length;
  }
  if (at !== m.size) throw new Error("聽寫模型壞了，請再按一次重新下載。");
  return { model: out, tokens: (await (await get("tokens.json")).json()) as string[] };
}

export async function dropModel(): Promise<void> {
  await caches.delete(BOX).catch(() => false);
}
