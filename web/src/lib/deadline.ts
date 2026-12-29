// 對方接了卻一直不回：到時間就放掉，說清楚，不要讓人對著不動的進度條等
/** work 要把拿到的 signal 交給 fetch，並且在裡面把回應讀完（只回了一半也算沒回完） */
export async function withDeadline<T>(ms: number, signal: AbortSignal | undefined, late: () => Error, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, ms);
  try {
    return await work(ctrl.signal);
  } catch (e) {
    // 人按停止的照原樣丟；到時間的才換成看得懂的話
    if (ctrl.signal.aborted && !signal?.aborted) throw late();
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** 文字類的請求（翻譯、找錯字）最多等這麼久，和 compose 一樣 */
export const TEXT_WAIT_MS = 300_000;

/** 送聲音最多等多久：10 分鐘，加上用很慢的網路（每秒 60 KB）送完這一段要的時間 */
export const uploadWaitMs = (bytes: number) => 600_000 + (bytes / 60_000) * 1000;
