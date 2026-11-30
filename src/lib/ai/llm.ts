/**
 * OpenAI 호환 `/v1/chat/completions` 에 묻는다 (대표님 PC 의 Ollama·LM Studio 등).
 * 설정은 환경 변수: LLM_BASE_URL (예: http://192.168.0.20:11434/v1), LLM_MODEL, LLM_API_KEY(없어도 됨), LLM_TIMEOUT_MS,
 * LLM_REASONING(off 기본 / on), LLM_MAX_TOKENS(기본 500).
 * 보내는 글·받은 글은 어디에도 찍지 않는다.
 */
/**
 * reasoning: off(기본) 이면 요청에 reasoning_effort:"none" 을 붙인다 (Ollama 의 OpenAI 호환에서 Qwen3 등의 "생각"이 꺼진다.
 * REPORT-ollama: 생각하는 모델은 max_tokens 300 으로 본문이 비었고, reasoning_effort:"none" 으로 고쳐졌다. think:false 는 /v1 에서 듣지 않았다).
 * 두 값은 없어도 된다 (없으면 off·500).
 */
export type LlmConfig = { baseUrl: string; model: string; apiKey: string | null; timeoutMs: number; reasoning?: "off" | "on"; maxTokens?: number };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** TRUNCATED: 토큰이 다해(finish_reason length) 본문이 비었다 (대개 생각에 다 썼다) */
export type LlmErrorKind = "TIMEOUT" | "UNREACHABLE" | "BAD_RESPONSE" | "ABORTED" | "TRUNCATED";
export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    readonly status?: number,
  ) {
    super(`llm ${kind}${status ? ` ${status}` : ""}`);
  }
}

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_MAX_TOKENS = 500;
const MIN_MAX_TOKENS = 16;
const MAX_MAX_TOKENS = 8192;
const MAX_TIMEOUT_MS = 240000; // 한 번의 상한. 답+판정 전체는 reply.ts 의 REPLY_DEADLINE_MS(4분)로 묶는다

/** 설정이 없으면 null. 값이 이상하면 던진다 (값 자체는 메시지에 넣지 않는다). */
export function llmConfigFromEnv(env: Record<string, string | undefined>): LlmConfig | null {
  // 直し 5 T2: 생각·글자 수의 값은 주소가 없어도 먼저 본다 (이상하면 시작할 때 멈춘다)
  const r = env.LLM_REASONING?.trim().toLowerCase() ?? "";
  if (r !== "" && r !== "off" && r !== "on") throw new Error("LLM_REASONING 은 off(기본) 또는 on 입니다");
  const rawM = env.LLM_MAX_TOKENS?.trim();
  let maxTokens = DEFAULT_MAX_TOKENS;
  if (rawM) {
    maxTokens = Number(rawM);
    if (!/^\d+$/.test(rawM) || maxTokens < MIN_MAX_TOKENS || maxTokens > MAX_MAX_TOKENS) {
      throw new Error(`LLM_MAX_TOKENS 는 ${MIN_MAX_TOKENS}~${MAX_MAX_TOKENS} 사이의 숫자입니다`);
    }
  }
  const base = env.LLM_BASE_URL?.trim() ?? "";
  const model = env.LLM_MODEL?.trim() ?? "";
  if (!base || !model) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error("LLM_BASE_URL 이 주소 형식이 아닙니다 (예: http://192.168.0.20:11434/v1)");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("LLM_BASE_URL 은 http:// 또는 https:// 로 시작하고, 아이디·비밀번호를 넣지 않습니다");
  }
  const rawT = env.LLM_TIMEOUT_MS?.trim();
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (rawT) {
    timeoutMs = Number(rawT);
    if (!/^\d+$/.test(rawT) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(`LLM_TIMEOUT_MS 는 1~${MAX_TIMEOUT_MS} 사이의 밀리초 숫자입니다`);
    }
  }
  const key = env.LLM_API_KEY?.trim();
  return { baseUrl: base.replace(/\/+$/, ""), model, apiKey: key ? key : null, timeoutMs, reasoning: r === "on" ? "on" : "off", maxTokens };
}

/**
 * reasoning_effort 를 거절한(400·422, 본문에 "reasoning") 뒤 그 항목 없이 성공한 서버 (baseUrl). 프로세스가 도는 동안만 기억한다.
 * 直し 4 追記: 대표님의 3090 은 llama.cpp 의 llama-server (서버 쪽에서 --reasoning off). 모르는 항목을 거절하는 서버에서도 한 번 더 물어 답을 얻는다.
 */
const REJECTS_REASONING_EFFORT = new Set<string>();

export async function chatCompletion(
  cfg: LlmConfig,
  messages: ChatMessage[],
  opts: { signal?: AbortSignal; maxTokens?: number } = {},
): Promise<string> {
  const timeout = AbortSignal.timeout(cfg.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const post = async (withReasoningOff: boolean): Promise<Response> => {
    try {
      return await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: 0.2,
          max_tokens: opts.maxTokens ?? cfg.maxTokens ?? DEFAULT_MAX_TOKENS,
          stream: false,
          ...(withReasoningOff ? { reasoning_effort: "none" } : {}),
        }),
        signal,
        redirect: "error",
      });
    } catch {
      throw classifyAbort(timeout, opts.signal) ?? new LlmError("UNREACHABLE");
    }
  };
  const sendReasoningOff = cfg.reasoning !== "on" && !REJECTS_REASONING_EFFORT.has(cfg.baseUrl);
  let res = await post(sendReasoningOff);
  if (sendReasoningOff && (res.status === 400 || res.status === 422)) {
    // 모르는 항목으로 reasoning_effort 를 거절한 것일 때만(오류 본문에 "reasoning" 이 있을 때) 그 항목 없이 한 번만 다시 묻는다.
    // 直し 5 T1: 기억하는 것은 다시 물은 것이 성공했을 때뿐 (관계없는 400·다시 물어도 실패면 기억하지 않는다)
    const errText = (await res.text().catch(() => "")).slice(0, 2000);
    if (/reasoning/i.test(errText)) {
      res = await post(false);
      if (res.ok) REJECTS_REASONING_EFFORT.add(cfg.baseUrl);
    } else {
      throw new LlmError("BAD_RESPONSE", res.status);
    }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new LlmError("BAD_RESPONSE", res.status);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw classifyAbort(timeout, opts.signal) ?? new LlmError("BAD_RESPONSE", res.status);
  }
  const choice = (data as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] })?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== "string") throw new LlmError("BAD_RESPONSE", res.status);
  const text = stripThinking(content).trim();
  if (!text) throw new LlmError(choice?.finish_reason === "length" ? "TRUNCATED" : "BAD_RESPONSE", res.status);
  return text;
}

/**
 * 생각(reasoning)을 지운다: <think>…</think>, 여는 태그 없이 닫는 태그만 있으면 그 앞 전부, 끝나지 않은 <think> 는 그 뒤 전부.
 * 지운 뒤의 글을 검사하므로(policy.ts), 손님에게 가는 글과 검사하는 글은 같다.
 */
export function stripThinking(s: string): string {
  // 直し 5: <think>·<thinking>·<reasoning>·<thought>, 대소문자·속성·태그 안의 공백도
  const NAME = "(?:think|thinking|reasoning|thought)";
  let t = s.replace(new RegExp(`<${NAME}(?:\\s[^>]*)?\\s*>[\\s\\S]*?<\\/${NAME}\\s*>`, "gi"), "");
  const closes = [...t.matchAll(new RegExp(`<\\/${NAME}\\s*>`, "gi"))];
  if (closes.length) {
    const last = closes[closes.length - 1];
    t = t.slice((last.index ?? 0) + last[0].length);
  }
  const open = new RegExp(`<${NAME}(?:\\s[^>]*)?\\s*>`, "i").exec(t);
  if (open) t = t.slice(0, open.index);
  return t;
}

function classifyAbort(timeout: AbortSignal, outer?: AbortSignal): LlmError | null {
  if (outer?.aborted) return new LlmError("ABORTED");
  if (timeout.aborted) return new LlmError("TIMEOUT");
  return null;
}
