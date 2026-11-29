/**
 * OpenAI 호환 `/v1/chat/completions` 에 묻는다 (대표님 PC 의 Ollama·LM Studio 등).
 * 설정은 환경 변수: LLM_BASE_URL (예: http://192.168.0.20:11434/v1), LLM_MODEL, LLM_API_KEY(없어도 됨), LLM_TIMEOUT_MS.
 * 보내는 글·받은 글은 어디에도 찍지 않는다.
 */
export type LlmConfig = { baseUrl: string; model: string; apiKey: string | null; timeoutMs: number };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type LlmErrorKind = "TIMEOUT" | "UNREACHABLE" | "BAD_RESPONSE" | "ABORTED";
export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    readonly status?: number,
  ) {
    super(`llm ${kind}${status ? ` ${status}` : ""}`);
  }
}

const DEFAULT_TIMEOUT_MS = 20000;
const MAX_TIMEOUT_MS = 240000; // 한 번의 상한. 답+판정 전체는 reply.ts 의 REPLY_DEADLINE_MS(4분)로 묶는다

/** 설정이 없으면 null. 값이 이상하면 던진다 (값 자체는 메시지에 넣지 않는다). */
export function llmConfigFromEnv(env: Record<string, string | undefined>): LlmConfig | null {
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
  return { baseUrl: base.replace(/\/+$/, ""), model, apiKey: key ? key : null, timeoutMs };
}

export async function chatCompletion(
  cfg: LlmConfig,
  messages: ChatMessage[],
  opts: { signal?: AbortSignal; maxTokens?: number } = {},
): Promise<string> {
  const timeout = AbortSignal.timeout(cfg.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: cfg.model, messages, temperature: 0.2, max_tokens: opts.maxTokens ?? 500, stream: false }),
      signal,
      redirect: "error",
    });
  } catch {
    throw classifyAbort(timeout, opts.signal) ?? new LlmError("UNREACHABLE");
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
  const content = (data as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new LlmError("BAD_RESPONSE", res.status);
  const text = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!text) throw new LlmError("BAD_RESPONSE", res.status);
  return text;
}

function classifyAbort(timeout: AbortSignal, outer?: AbortSignal): LlmError | null {
  if (outer?.aborted) return new LlmError("ABORTED");
  if (timeout.aborted) return new LlmError("TIMEOUT");
  return null;
}
