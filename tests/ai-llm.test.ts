import { afterEach, describe, expect, it } from "vitest";
import { chatCompletion, LlmError, llmConfigFromEnv } from "../src/lib/ai/llm";
import { validateAiEnv } from "../src/lib/ai/runtime";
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
      reasoning: "off",
      maxTokens: 500,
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

describe("直し 4: 생각(reasoning)을 끄기·max_tokens (REPORT-ollama: 생각하는 모델은 300 토큰으로 본문이 비었다)", () => {
  it("LLM_REASONING 은 off(기본)/on, LLM_MAX_TOKENS 는 16~8192 (기본 500). 이상한 값은 시작할 때 멈춘다", () => {
    const base = { LLM_BASE_URL: "http://192.0.2.10:11434/v1", LLM_MODEL: "m" };
    expect(llmConfigFromEnv(base)).toMatchObject({ reasoning: "off", maxTokens: 500 });
    expect(llmConfigFromEnv({ ...base, LLM_REASONING: " ON " })).toMatchObject({ reasoning: "on" });
    expect(llmConfigFromEnv({ ...base, LLM_REASONING: "off" })).toMatchObject({ reasoning: "off" });
    expect(llmConfigFromEnv({ ...base, LLM_MAX_TOKENS: "2000" })).toMatchObject({ maxTokens: 2000 });
    expect(() => llmConfigFromEnv({ ...base, LLM_REASONING: "maybe" })).toThrow(/LLM_REASONING/);
    for (const v of ["0", "15", "8193", "abc", "1.5"]) expect(() => llmConfigFromEnv({ ...base, LLM_MAX_TOKENS: v })).toThrow(/LLM_MAX_TOKENS/);
  });

  it("off(또는 설정 없음)면 reasoning_effort:\"none\" 을 보내고, on 이면 보내지 않는다. max_tokens 는 설정값", async () => {
    const fake = await startFakeLlm(() => ({ content: "ok" }));
    closers.push(fake.close);
    const cfg = { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 };
    await chatCompletion(cfg, [{ role: "user", content: "x" }]);
    await chatCompletion({ ...cfg, reasoning: "off", maxTokens: 1234 }, [{ role: "user", content: "x" }]);
    await chatCompletion({ ...cfg, reasoning: "on" }, [{ role: "user", content: "x" }]);
    expect(fake.requests[0].body).toMatchObject({ reasoning_effort: "none", max_tokens: 500 });
    expect(fake.requests[1].body).toMatchObject({ reasoning_effort: "none", max_tokens: 1234 });
    expect("reasoning_effort" in fake.requests[2].body).toBe(false);
  });

  it("생각으로 토큰이 다해 본문이 비면 (finish_reason length) TRUNCATED", async () => {
    for (const content of ["", "<think>아주 긴 생각이 끝나지 않고", "  "]) {
      const fake = await startFakeLlm(() => ({ content, finish_reason: "length" }));
      closers.push(fake.close);
      const err = await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }]).catch((e) => e);
      expect(err).toBeInstanceOf(LlmError);
      expect(err.kind).toBe("TRUNCATED");
    }
  });

  it("<think>…</think> 는 지우고, 닫는 태그만 있거나 끝나지 않은 생각도 지운다", async () => {
    const cases: [string, string][] = [
      ["<think>생각</think>\n답입니다", "답입니다"],
      ["<think>a</think>앞<think>b</think>뒤", "앞뒤"],
      ["생각만 길게 쓰고</think>답입니다", "답입니다"],
      ["답입니다<think>끝나지 않은 생각", "답입니다"],
      ["<THINK>대문자</THINK>답", "답"],
    ];
    for (const [content, want] of cases) {
      const fake = await startFakeLlm(() => ({ content }));
      closers.push(fake.close);
      expect(await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }])).toBe(want);
    }
  });
});

describe("直し 4 追記: llama.cpp 등 reasoning_effort 를 모르는 서버", () => {
  const rejectsField = () =>
    startFakeLlm((q) => ("reasoning_effort" in (q.body ?? {}) ? { status: 400, body: '{"error":{"message":"Unrecognized request argument: reasoning_effort"}}' } : { content: "답" }));

  it("400 으로 거절되면 그 항목 없이 한 번만 다시 묻는다. 같은 서버는 그 뒤로 처음부터 빼고 보낸다", async () => {
    const fake = await rejectsField();
    closers.push(fake.close);
    const cfg = { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 };
    expect(await chatCompletion(cfg, [{ role: "user", content: "x" }])).toBe("답");
    expect(fake.requests.map((q) => "reasoning_effort" in q.body)).toEqual([true, false]);
    expect(await chatCompletion(cfg, [{ role: "user", content: "y" }])).toBe("답");
    expect(fake.requests.map((q) => "reasoning_effort" in q.body)).toEqual([true, false, false]);
  });

  it("그 항목 없이도 400 이면 BAD_RESPONSE (다시 묻는 것은 한 번뿐), 그리고 기억하지 않는다 (直し 5 T1)", async () => {
    const fake = await startFakeLlm(() => ({ status: 400, body: '{"error":"unknown field: reasoning_effort"}' }));
    closers.push(fake.close);
    const cfg = { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 };
    const err = await chatCompletion(cfg, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err.kind).toBe("BAD_RESPONSE");
    expect(err.status).toBe(400);
    expect(fake.requests).toHaveLength(2);
    await chatCompletion(cfg, [{ role: "user", content: "y" }]).catch(() => {});
    expect(fake.requests.map((q) => "reasoning_effort" in q.body)).toEqual([true, false, true, false]);
  });

  it("直し 5 T1: 관계없는 400 (본문에 reasoning 이 없음) 은 다시 묻지도, 기억하지도 않는다", async () => {
    let n = 0;
    const fake = await startFakeLlm(() => (n++ === 0 ? { status: 400, body: '{"error":"context too long"}' } : { content: "답" }));
    closers.push(fake.close);
    const cfg = { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 };
    const err = await chatCompletion(cfg, [{ role: "user", content: "x" }]).catch((e) => e);
    expect(err.kind).toBe("BAD_RESPONSE");
    expect(await chatCompletion(cfg, [{ role: "user", content: "y" }])).toBe("답");
    expect(fake.requests.map((q) => "reasoning_effort" in q.body)).toEqual([true, true]);
  });

  it("on(항목을 보내지 않음)이면 다시 묻지 않는다, 400 이 아닌 오류(500)도 다시 묻지 않는다", async () => {
    const a = await startFakeLlm(() => ({ status: 400 }));
    closers.push(a.close);
    await chatCompletion({ baseUrl: a.baseUrl, model: "m", apiKey: null, timeoutMs: 2000, reasoning: "on" }, [{ role: "user", content: "x" }]).catch(() => {});
    expect(a.requests).toHaveLength(1);
    const b = await startFakeLlm(() => ({ status: 500 }));
    closers.push(b.close);
    await chatCompletion({ baseUrl: b.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }]).catch(() => {});
    expect(b.requests).toHaveLength(1);
  });
});

describe("直し 5 T2: LLM_* 의 이상한 값은 시작할 때 멈춘다 (validateAiEnv → src/lib/server.ts → instrumentation)", () => {
  const base = { LLM_BASE_URL: "http://192.0.2.10:11434/v1", LLM_MODEL: "m" };
  it.each([
    [{ LLM_REASONING: "maybe" }],
    [{ LLM_MAX_TOKENS: "99999" }],
    [{ ...base, LLM_REASONING: "maybe" }],
    [{ ...base, LLM_MAX_TOKENS: "abc" }],
    [{ ...base, LLM_TIMEOUT_MS: "0" }],
    [{ LLM_BASE_URL: "file:///etc/passwd", LLM_MODEL: "m" }],
  ])("%j → 멈춤", (env) => {
    expect(() => validateAiEnv(env)).toThrow(/LLM_/);
  });
  it("비어 있거나 맞는 값이면 그대로 시작", () => {
    expect(() => validateAiEnv({})).not.toThrow();
    expect(() => validateAiEnv({ ...base, LLM_REASONING: "on", LLM_MAX_TOKENS: "2000", LLM_TIMEOUT_MS: "30000" })).not.toThrow();
  });
});

describe("直し 5: 모양이 다른 생각 태그도 지운다 (<thinking>·대소문자·속성·공백)", () => {
  it.each([
    ["<think >생각</think >답", "답"],
    ["<thinking>생각</thinking>답", "답"],
    ["<THINKING>생각</Thinking>답", "답"],
    ['<think type="r">생각</think>답', "답"],
    ["<reasoning>생각</reasoning>답", "답"],
    ["<thought>생각</thought>답", "답"],
    ["생각만</thinking >답", "답"],
    ["답<thinking mode=x>끝나지 않은 생각", "답"],
    ["<thinking>a</think>답", "답"],
  ])("%s → %s", async (content, want) => {
    const fake = await startFakeLlm(() => ({ content }));
    closers.push(fake.close);
    expect(await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }])).toBe(want);
  });
  it("<thinker>·<thinkpad> 같은 다른 낱말은 지우지 않는다", async () => {
    const fake = await startFakeLlm(() => ({ content: "<thinkpad>노트북</thinkpad>" }));
    closers.push(fake.close);
    expect(await chatCompletion({ baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, [{ role: "user", content: "x" }])).toBe("<thinkpad>노트북</thinkpad>");
  });
});
