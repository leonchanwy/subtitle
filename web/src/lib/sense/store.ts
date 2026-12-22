// 聽寫模型的下載和存放：跟網站放在一起（建置時由 scripts/fetch-model.mjs 放進 listen/），第一次用才下載，存在瀏覽器，之後不用再抓。
import model from "./model.json";

export type Manifest = { version: string; size: number; sha256: string; parts: { name: string; bytes: number }[] };
const BASE = `/listen/${model.version}/`;
const BOX = `atsub-${model.version}`;

/** 這個網站有沒有放模型；沒有就把功能收起來 */
export async function findModel(): Promise<Manifest | null> {
  try {
    const r = await fetch(`${BASE}manifest.json`, { cache: "no-cache" });
    const m = (await r.json()) as Manifest;
    return m.version === model.version && Array.isArray(m.parts) ? m : null;
  } catch {
    return null;
  }
}
const names = (m: Manifest) => m.parts.map((p) => p.name);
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
    const url = BASE + name;
    if (!(await box.match(url))) {
      // no-store：自己會存，不要瀏覽器再存一份；壞掉的回應也不會被它記住
      const r = await fetch(url, { signal, cache: "no-store" }).catch((e: unknown) => {
        if ((e as Error)?.name === "AbortError") throw e;
        throw new Error("聽寫程式下載不了，請檢查網路，再按一次會接著下載。");
      });
      if (!r.ok || !r.body) throw new Error("聽寫程式下載不了，請檢查網路，再按一次會接著下載。");
      const chunks: Uint8Array[] = [];
      let got = 0;
      const reader = r.body.getReader();
      for (;;) {
        const c = await reader.read().catch((e: unknown) => {
          if ((e as Error)?.name === "AbortError") throw e;
          throw new Error("聽寫程式下載到一半斷了，再按一次會接著下載。");
        });
        if (c.done) break;
        chunks.push(c.value);
        got += c.value.length;
        onProgress(Math.min(1, (done + Math.min(got, bytes)) / total));
      }
      if (got !== bytes) throw new Error("聽寫程式下載到一半斷了，再按一次會接著下載。");
      try {
        await box.put(url, new Response(new Blob(chunks as BlobPart[])));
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
    const get = async (name: string) => (await box.match(BASE + name))!;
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
