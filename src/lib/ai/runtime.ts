import { faqPathFromEnv, loadFaq } from "./knowledge";
import { kakaoConfigFromEnv, type KakaoConfig } from "./kakao";
import { llmConfigFromEnv, type LlmConfig } from "./llm";
import { RateLimiter } from "./rate-limit";
import type { ReplyDeps } from "./reply";

/** 관리 화면: 대표 1명당 1분에 이만큼 */
export const DRAFT_PER_MINUTE = 10;
/** 카카오: 손님 1명당 1분에 이만큼 */
export const KAKAO_PER_MINUTE = 6;

const g = globalThis as unknown as { __aiLimiters?: { draft: RateLimiter; kakao: RateLimiter } };

/**
 * 환경 변수에서 AI 의 설정을 만든다 (부를 때마다 읽는다. 값이 작아 부담이 없다).
 * LLM 설정이 잘못되었으면(주소 형식 등) "설정 없음"으로 다루고, 이유만 로그에 남긴다 (값은 남기지 않는다).
 */
export function aiRuntime(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): {
  reply: ReplyDeps;
  kakao: KakaoConfig;
  limiters: { draft: RateLimiter; kakao: RateLimiter };
} {
  let llm: LlmConfig | null = null;
  try {
    llm = llmConfigFromEnv(env);
  } catch (e) {
    console.error(`ai: ${(e as Error).message}`);
  }
  const faqFile = faqPathFromEnv(env, cwd);
  g.__aiLimiters ??= { draft: new RateLimiter(DRAFT_PER_MINUTE, 60_000), kakao: new RateLimiter(KAKAO_PER_MINUTE, 60_000) };
  return { reply: { llm, faq: () => loadFaq(faqFile) }, kakao: kakaoConfigFromEnv(env), limiters: g.__aiLimiters };
}
