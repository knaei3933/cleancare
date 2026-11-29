import { afterEach, describe, expect, it } from "vitest";
import { chatCompletion, LlmError, llmConfigFromEnv } from "../src/lib/ai/llm";
import { closedLocalUrl, startFakeLlm } from "./fake-llm";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe("llmConfigFromEnv", () => {
  it("LLM_BASE_URL·LLM_MODEL 이 없으면 null (설정 안 됨)", () => {
    expect(llmConfigFromEnv({})).toBeNull();
    expect(llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10:11434/v1" })).toBeNull();
    expect(llmConfigFromEnv({ LLM_MODEL: "m" })).toBeNull();
    expect(llmConfigFromEnv({ LLM_BASE_URL: " ", LLM_MODEL: " " })).toBeNull();
  });

  it("값을 읽고, 키는 없어도 되며, 시간 초과의 기본은 20초", () => {
    expect(llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10:11434/v1/", LLM_MODEL: "qwen-test" })).toEqual({
      baseUrl: "http://192.0.2.10:11434/v1",
      model: "qwen-test",
      apiKey: null,
      timeoutMs: 20000,
    });
    expect(llmConfigFromEnv({ LLM_BASE_URL: "https://llm.example.invalid/v1", LLM_MODEL: "m", LLM_API_KEY: "k-test", LLM_TIMEOUT_MS: "5000" })).toMatchObject({
      apiKey: "k-test",
      timeoutMs: 5000,
    });
  });

  it("주소가 http(s) 가 아니거나 시간 값이 이상하면 시작할 때 멈춘다 (값은 메시지에 넣지 않는다)", () => {
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "file:///etc/passwd", LLM_MODEL: "m" })).toThrow(/LLM_BASE_URL/);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "not a url", LLM_MODEL: "m" })).toThrow(/LLM_BASE_URL/);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "http://u:p@192.0.2.10/v1", LLM_MODEL: "m" })).toThrow(/LLM_BASE_URL/);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10/v1", LLM_MODEL: "m", LLM_TIMEOUT_MS: "abc" })).toThrow(/LLM_TIMEOUT_MS/);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "http://192.0.2.10/v1", LLM_MODEL: "m", LLM_TIMEOUT_MS: "0" })).toThrow(/LLM_TIMEOUT_MS/);
    try {
      llmConfigFromEnv({ LLM_BASE_URL: "http://u:secretpw@192.0.2.10/v1", LLM_MODEL: "m" });
    } catch (e) {
      expect(String(e)).not.toContain("secretpw");
    }
  });
});

describe("chatCompletion (가짜 서버)", () => {
  it("/chat/completions 로 모델·메시지를 보내고 답의 본문을 돌려준다. 키가 없으면 Authorization 을 보내지 않는다", async () => {
    const fake = await startFakeLlm(() => ({ content: "  안녕하세요  " }));
    closers.push(fake.close);
    const out = await chatCompletion({ baseUrl: fake.baseUrl, model: "test-model", apiKey: null, timeoutMs: 2000 }, [
      { role: "system", content: "S" },
      { role: "user", content: "U" },
    ]);
    expect(out).toBe("안녕하세요");
    expect(fake.requests).toHaveLength(1);
    const r = fake.requests[0];
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/v1/chat/completions");
    expect(r.headers.authorization).toBeUndefined();
    expect(r.body).toMatchObject({ model: "test-model", stream: false, messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }] });
  });

  it("키가 있으면 Bearer 로 보낸다", async () => {
    const fake = await startFakeLlm(() => ({ content: "ok" }));
    closers.push(fake.close);
    await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: "k-test-123", timeoutMs: 2000 }, [{ role: "user", content: "x" }]);
    expect(fake.requests[0].headers.authorization).toBe("Bearer k-test-123");
  });

  it("생각하는 모델의 <think>…</think> 는 지운다", async () => {
    const fake = await startFakeLlm(() => ({ content: "<think>속으로 생각</think>\n답입니다" }));
    closers.push(fake.close);
    expect(await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }])).toBe("답입니다");
  });

  it("HTTP 오류는 BAD_RESPONSE (상태 코드만 담는다)", async () => {
    const fake = await startFakeLlm(() => ({ status: 404, body: '{"error":"model not found"}' }));
    closers.push(fake.close);
    const err = await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.kind).toBe("BAD_RESPONSE");
    expect(err.status).toBe(404);
  });

  it("형식이 맞지 않는 답·빈 답은 BAD_RESPONSE", async () => {
    const fake = await startFakeLlm(() => ({ status: 200, body: '{"choices":[]}' }));
    closers.push(fake.close);
    const err = await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err.kind).toBe("BAD_RESPONSE");
  });

  it("답이 늦으면 TIMEOUT", async () => {
    const fake = await startFakeLlm(() => ({ hang: true }));
    closers.push(fake.close);
    const t0 = Date.now();
    const err = await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 300 }, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err.kind).toBe("TIMEOUT");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("밖에서 중단(signal)하면 ABORTED", async () => {
    const fake = await startFakeLlm(() => ({ hang: true }));
    closers.push(fake.close);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const err = await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 5000 }, [{ role: "user", content: "x" }], { signal: ac.signal }).catch((e) => e);
    expect(err.kind).toBe("ABORTED");
  });

  it("아무도 듣지 않는 주소는 UNREACHABLE", async () => {
    const url = await closedLocalUrl();
    const err = await chatCompletion({ baseUrl: url, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.kind).toBe("UNREACHABLE");
  });
});
