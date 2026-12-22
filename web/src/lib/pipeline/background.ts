// OpenAI 的背景請求：先送出去、拿到編號，之後再來拿結果。願意等 2 小時或 8 小時，同一個模型打 7 折、6 折。
// 這裡只管送、等、取消、刪；錢只能付一次，所以每一種狀況都分清楚，不自己重送，由 compose.ts 決定。
//
// 一定要存在 OpenAI（store: true）：不存的話，做好後大約一小時內就刪掉（2026-12-22 實測），關掉分頁隔天回來會拿不到、整集白付。
// 拿回來之後馬上刪掉。

export type Sent = { id: string } | { id?: undefined; status: number; message: string };

/**
 * done：做好了（raw 是 OpenAI 的回應，被截斷的也算，裡面有寫到一半的字）。failed：對方沒做成。
 * cancelled：被取消了（別的地方按了停止）。gone：編號不見了；seen 是之前查得到過。denied：這把 key 不能讀結果。
 */
export type JobResult = { state: "done"; raw: unknown } | { state: "failed"; why: string } | { state: "cancelled" } | { state: "gone"; seen: boolean } | { state: "denied"; status: number };

const URL0 = "https://api.openai.com/v1/responses";
/** 多久問一次做完沒 */
export const POLL_MS = 10_000;
/** 剛送出去就查不到，可能只是對方還沒準備好：連續這麼多次才當成不見了 */
const GONE_AFTER = 6;

const stopped = () => new DOMException("已停止", "AbortError");

export type BackgroundOptions = { apiKey: string; fetchImpl: () => typeof fetch; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> };

export function backgroundJobs(o: BackgroundOptions) {
  const auth = { Authorization: `Bearer ${o.apiKey}` };
  const url = (id: string) => `${URL0}/${encodeURIComponent(id)}`;
  const nap = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** 等一下；按停止就馬上醒 */
  const pause = (ms: number) =>
    new Promise<void>((done) => {
      if (o.signal?.aborted) return done();
      const wake = () => {
        o.signal?.removeEventListener("abort", wake);
        done();
      };
      o.signal?.addEventListener("abort", wake);
      void nap(ms).then(wake);
    });

  /** 問一次。連不到、對方一時出錯回傳 null（之後再問） */
  async function look(id: string): Promise<JobResult | "wait" | null> {
    const res = await o.fetchImpl()(url(id), { headers: auth }).catch(() => null);
    if (!res) return null;
    if (res.status === 404) return { state: "gone", seen: false };
    if (res.status === 401 || res.status === 403) return { state: "denied", status: res.status };
    if (!res.ok) return null;
    const raw = (await res.json().catch(() => null)) as { status?: string; error?: { message?: string } | null; incomplete_details?: { reason?: string } | null } | null;
    if (!raw?.status) return null;
    if (raw.status === "queued" || raw.status === "in_progress") return "wait";
    // incomplete：寫到一半被截斷，錢已經付了，寫到的照用
    if (raw.status === "completed" || raw.status === "incomplete") return { state: "done", raw };
    if (raw.status === "cancelled") return { state: "cancelled" };
    return { state: "failed", why: raw.error?.message ?? raw.status };
  }

  /** 取消；已經做完的取消不了，也沒關係 */
  const cancel = async (id: string) => void (await o.fetchImpl()(`${url(id)}/cancel`, { method: "POST", headers: auth }).catch(() => null));

  return {
    pause,
    /**
     * 送出去。對方不收就回傳狀態和說明，不丟錯；連不到是 status 0。
     * 按停止：畫面馬上停，但已經在傳的不能中斷（對方可能收到了，中斷就不知道編號、會白付），傳完再取消。
     */
    async send(body: unknown): Promise<Sent> {
      if (o.signal?.aborted) throw stopped();
      const sending = (async (): Promise<Sent> => {
        const res = await o.fetchImpl()(URL0, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const raw = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
        return res.ok && raw.id ? { id: raw.id } : { status: res.status, message: raw.error?.message ?? "沒有說明" };
      })().catch((e): Sent => ({ status: 0, message: `連不到 OpenAI：${String((e as Error)?.message ?? e).slice(0, 160)}` }));
      const halt = new Promise<null>((done) => o.signal?.addEventListener("abort", () => done(null), { once: true }));
      const got = await Promise.race([sending, halt]);
      if (got && !o.signal?.aborted) return got;
      void sending.then((x) => x.id !== undefined && cancel(x.id));
      throw stopped();
    },

    /**
     * 等到做完。fresh：這次剛送出去的（查不到先當成還沒準備好）。
     * 按停止：剛好做完了就照樣拿回來（錢已經付了），還沒做完就取消、丟 AbortError。
     */
    async wait(id: string, hours: number, fresh: boolean): Promise<JobResult> {
      let missed = 0;
      let seen = !fresh;
      // 對方保證的時間再多給半小時
      for (let waited = 0; waited <= (hours + 0.5) * 3_600_000; waited += POLL_MS) {
        const now = await look(id);
        if (now && now !== "wait") {
          if (now.state !== "gone") return now;
          if (seen || ++missed >= GONE_AFTER) return { state: "gone", seen };
        } else if (now === "wait") seen = true;
        if (o.signal?.aborted) {
          await cancel(id);
          throw stopped();
        }
        await pause(POLL_MS);
      }
      await cancel(id);
      return { state: "failed", why: `超過 ${hours} 小時沒有做完` };
    },

    cancel,
    /** 拿回來之後從 OpenAI 刪掉（刪不掉就算了，30 天後會自己過期） */
    remove: async (id: string) => void (await o.fetchImpl()(url(id), { method: "DELETE", headers: auth }).catch(() => null)),
  };
}
