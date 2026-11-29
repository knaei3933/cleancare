import { afterEach, describe, expect, it } from "vitest";
import { generateReply, REPLY_DEADLINE_MS } from "../src/lib/ai/reply";
import { CALLBACK_POST_TIMEOUT_MS } from "../src/lib/ai/kakao";
import { llmConfigFromEnv } from "../src/lib/ai/llm";
import { HANDOFF_TEXT, JUDGE_MARKER } from "../src/lib/ai/policy";
import { startFakeLlm, withJudge } from "./fake-llm";

/** 재검수 R2: 답 + 판정 두 번을 합친 시간에 하나의 마감 (카카오 콜백 5분 안, 여유를 두고 4분) */
const FAQ = "## 서비스\n- 하는 일: 입주 전 청소, 가전 설치 도움\n";
const OK = "입주 전 청소와 가전 설치를 도와드려요.";
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe("R2: 전체 마감", () => {
  it("기본 마감은 4분, 콜백 보내기까지 더해도 5분 안", () => {
    expect(REPLY_DEADLINE_MS).toBe(240_000);
    expect(REPLY_DEADLINE_MS + CALLBACK_POST_TIMEOUT_MS).toBeLessThan(300_000);
  });

  it("LLM_TIMEOUT_MS 한 번의 상한도 4분 (240000 초과는 시작할 때 멈춘다)", () => {
    expect(llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10/v1", LLM_MODEL: "m", LLM_TIMEOUT_MS: "240000" })?.timeoutMs).toBe(240000);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10/v1", LLM_MODEL: "m", LLM_TIMEOUT_MS: "280000" })).toThrow(/LLM_TIMEOUT_MS/);
  });

  it("답 300ms + 판정 300ms 인데 전체 마감이 450ms → 넘기는 글 (DEADLINE), 한 번의 상한(1초)이 남아 있어도", async () => {
    const fake = await startFakeLlm(withJudge({ content: OK, delayMs: 300 }, { content: "아니요", delayMs: 300 }, JUDGE_MARKER));
    closers.push(fake.close);
    const t0 = Date.now();
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 1000 }, faq: () => FAQ, deadlineMs: 450 });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "DEADLINE" });
    expect(Date.now() - t0).toBeLessThan(800);
  });

  it("답을 만드는 중에 마감 → 오류가 아니라 넘기는 글 (DEADLINE)", async () => {
    const fake = await startFakeLlm(withJudge({ content: OK, delayMs: 600 }, { content: "아니요" }, JUDGE_MARKER));
    closers.push(fake.close);
    const t0 = Date.now();
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 5000 }, faq: () => FAQ, deadlineMs: 300 });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "DEADLINE" });
    expect(Date.now() - t0).toBeLessThan(550);
  });

  it("마감 안이면 그대로 답", async () => {
    const fake = await startFakeLlm(withJudge({ content: OK, delayMs: 50 }, { content: "아니요", delayMs: 50 }, JUDGE_MARKER));
    closers.push(fake.close);
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 1000 }, faq: () => FAQ, deadlineMs: 1000 });
    expect(r).toEqual({ kind: "answer", text: OK });
  });
});
