/** 和 Premiere 面板講好的格式。樣本兩個 repo 各放一份（面板那邊是 uxp-plugin/test/fixtures/web-link.json），改了這一份，面板那一份要一起改 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeReady, putTask, saidTask } from "../lib/claudeDoor";
import { usePanelFrame } from "../lib/panelFrames";
import { type PanelSay, tellPanel } from "../lib/panelSay";
import { LINK_VERSION, askPanel, fetchAudio, fetchJob, linkFromHash, macEar, panelClaude, readJob, sendBack } from "../lib/premiereLink";
import made from "./fixtures/premiere-link.json";

const LINK = { port: made.link.port, token: made.link.token };
const real = globalThis.fetch;
let asked: { path: string; body: unknown }[] = [];
let answer: (path: string) => unknown = () => ({});

beforeEach(() => {
  asked = [];
  answer = () => ({});
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    expect(u.origin + u.pathname.slice(0, u.pathname.lastIndexOf("/"))).toBe(`http://127.0.0.1:${LINK.port}/${LINK.token}`);
    const path = `${init?.method ?? "GET"} ${u.pathname.split("/").pop()}`;
    asked.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(answer(path)));
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = real;
});

it("面板打開的網址，這裡認得", () => {
  expect(linkFromHash(new URL(made.link.url).hash)).toEqual(LINK);
});

it("面板給的每一欄都收得到；最舊的面板沒有後來加的欄位，也照樣能用", () => {
  expect(made.v).toBe(LINK_VERSION);
  expect(readJob(made.job.full)).toEqual(made.job.full);
  expect(readJob(made.job.oldest)).toEqual(made.job.oldest);
});

it("不認得的新欄位不管它：面板多加東西，網頁不會壞", () => {
  expect(readJob({ ...made.job.full, 以後才有的: 1 })).toEqual(made.job.full);
});

it("放回去之後面板說的話", async () => {
  for (const said of made.done) {
    answer = () => said;
    expect(await sendBack(LINK, "x")).toEqual({ todo: false, ...said });
  }
});

it("跟面板說做到哪：照講好的樣子送", () => {
  for (const s of made.say) tellPanel(LINK, s as PanelSay);
  expect(asked.map((a) => a.body)).toEqual(made.say);
});

it("Claude 連著沒有、題目做到哪：每一種都認得", async () => {
  for (const claude of made.task.claude) {
    answer = () => ({ v: made.v, claude, state: "none", rev: 0 });
    expect(await claudeReady(LINK)).toBe(claude);
  }
  for (const state of made.task.state.filter((s) => s !== "none")) {
    answer = () => ({ v: made.v, claude: "on", state, rev: 1, task: "s1ab" });
    expect(await putTask(LINK, { id: "a", what: "改字幕", prompt: "x" })).toMatchObject({ state, task: "s1ab" });
  }
});

it("會去敲的門，都是講好的那幾個", async () => {
  answer = (path) => (path === "GET job" ? made.job.full : { ok: true, text: "好", v: 1, state: "waiting", claude: "on" });
  const job = await fetchJob(LINK);
  await fetchAudio(LINK, job);
  await sendBack(LINK, "x");
  await panelClaude(LINK);
  await askPanel(LINK, "x");
  await macEar(LINK);
  await claudeReady(LINK);
  await putTask(LINK, { id: "a", what: "改字幕", prompt: "x" });
  await saidTask(LINK, "a", { ok: true, text: "" });
  tellPanel(LINK, { stage: "listen", note: "另一句" });
  const [create, revoke] = [URL.createObjectURL, URL.revokeObjectURL];
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  const root = createRoot(document.createElement("div"));
  const Look = () => <i>{usePanelFrame(LINK, 1)}</i>;
  await act(async () => root.render(<Look />));
  await act(async () => root.unmount());
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  expect([...new Set(asked.map((a) => a.path))].sort()).toEqual([...made.paths].sort());
});
