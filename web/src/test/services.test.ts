// 這次轉錄用哪幾家：照選的服務和有哪些 key 決定
import { expect, it } from "vitest";
import type { Keys } from "../lib/keys";
import { type ServiceChoice, chooseServices } from "../lib/services";
import type { ProviderId } from "../lib/transcribe";

const BEFORE = Date.parse("2026-12-25");
const AFTER = Date.parse("2027-03-01");
const keys = (k: Partial<Keys>): Keys => ({ openai: "", anthropic: "", elevenlabs: "", groq: "", google: "", xai: "", azure: "", azureEndpoint: "", ...k });
const pick = (k: Partial<Keys>, o: { main?: ProviderId; second?: ProviderId; thirdOn?: boolean; now?: number } = {}) => {
  const r: ServiceChoice = chooseServices({ keys: keys(k), main: o.main ?? "elevenlabs", second: o.second ?? "gemini", thirdOn: o.thirdOn ?? true, now: o.now ?? BEFORE });
  return [r.mainId, r.autoSecondId ?? null];
};

it("選的那家有 key 就用它；沒有就照準不準的順序換", () => {
  expect(pick({ elevenlabs: "x", google: "x" })).toEqual(["elevenlabs", "gemini"]);
  expect(pick({ groq: "x", google: "x" })).toEqual(["gemini", "groq"]);
  expect(pick({ groq: "x", xai: "x" })).toEqual(["xai", "groq"]);
  // 一把都沒有：停在選的那家，畫面才說得出缺哪把
  expect(pick({})).toEqual(["elevenlabs", null]);
});

it("第二家不會和主稿同一家；選的那家沒有 key 就換", () => {
  expect(pick({ elevenlabs: "x" }, { second: "elevenlabs" })).toEqual(["elevenlabs", null]);
  expect(pick({ elevenlabs: "x", groq: "x" })).toEqual(["elevenlabs", "groq"]);
});

it("Azure 要 key 和網址都有才算", () => {
  expect(pick({ azure: "x" }, { main: "azure" })).toEqual(["azure", null]);
  expect(pick({ azure: "x", groq: "x" }, { main: "azure" })).toEqual(["groq", null]);
  expect(pick({ azure: "x", azureEndpoint: "https://x", groq: "x" }, { main: "azure" })).toEqual(["azure", "groq"]);
});

it("OpenAI 已經請 GPT Transcribe 聽了，就不當第二家；停用後主稿、第二家都不選它", () => {
  expect(pick({ elevenlabs: "x", openai: "x" })).toEqual(["elevenlabs", null]);
  expect(pick({ elevenlabs: "x", openai: "x" }, { thirdOn: false })).toEqual(["elevenlabs", "openai"]);
  expect(pick({ elevenlabs: "x", openai: "x" }, { thirdOn: false, now: AFTER })).toEqual(["elevenlabs", null]);
  expect(pick({ openai: "x" })).toEqual(["openai", null]);
  expect(pick({ openai: "x" }, { now: AFTER })).toEqual(["elevenlabs", null]);
  expect(pick({ openai: "x", groq: "x" }, { main: "openai", now: AFTER })).toEqual(["groq", null]);
});
