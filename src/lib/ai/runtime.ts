import { applyUrlFromEnv, faqPathFromEnv, fillFaq, loadFaq } from "./knowledge";
import { BOT_ID_INVALID_LOG, kakaoConfigFromEnv, WEAK_SECRET_LOG, type KakaoConfig } from "./kakao";
import { llmConfigFromEnv, type LlmConfig } from "./llm";
import { RateLimiter } from "./rate-limit";
import type { ReplyDeps } from "./reply";
import { rateSettingsFromEnv } from "../rate-settings";
import type { PriceSettings } from "../estimate";

/** 관리 화면: 대표 1명당 1분에 이만큼 */
export const DRAFT_PER_MINUTE = 10;
/** 카카오: 손님 1명당 1분에 이만큼 (기본. KAKAO_RATE_PER_USER_PER_MINUTE 로 바꾼다, src/lib/rate-settings.ts) */
export const KAKAO_PER_MINUTE = 6;

/**
 * 서버가 시작할 때 부른다 (src/lib/server.ts → instrumentation.ts). 잘못된 AI 설정이면 던져서 시작을 멈춘다.
 * KAKAO_REPLY_MODE (faq-only 만)와 LLM_* (주소·시간·생각·글자 수). 값은 메시지에 넣지 않는다.
 */
export function validateAiEnv(env: Record<string, string | undefined> = process.env): void {
  // 재검수 L5: 공개했는데 비밀이 짧으면 시작은 멈추지 않고(신청서·관리 화면은 그대로) 스킬만 503. 로그에는 이름만
  const kakao = kakaoConfigFromEnv(env);
  if (kakao.secretTooShort) console.warn(WEAK_SECRET_LOG);
  // REVIEW-kakao-fix L1: 봇 ID 의 설정 잘못은 시작은 멈추지 않고 스킬만 403. 로그에는 이름만 (값은 남기지 않는다)
  if (kakao.enabled && kakao.botIdInvalid) console.warn(BOT_ID_INVALID_LOG);
  llmConfigFromEnv(env); // 直し 5 T2: LLM_BASE_URL·LLM_TIMEOUT_MS·LLM_REASONING·LLM_MAX_TOKENS
  rateSettingsFromEnv(env); // SUBMIT_LIMIT_* · KAKAO_RATE_* · KAKAO_AUTH_FAIL_*
}

type Limiters = {
  draft: RateLimiter;
  kakao: RateLimiter;
  kakaoTotal: RateLimiter;
  kakaoAuthFail: RateLimiter;
  /** 카카오 '신청 연결'의 6자리를 틀린 횟수 (feat/kakao-flow): 사용자마다 10분에 5번, 모두 합쳐 10분에 50번 */
  linkFailUser: RateLimiter;
  linkFailTotal: RateLimiter;
  /** 카카오 전용 블록(/api/kakao/account): DB 만 보므로 AI 보다 넉넉히, 손님 1명당 1분에 20번 */
  kakaoAccount: RateLimiter;
};
const g = globalThis as unknown as { __aiLimiters?: Limiters };

/**
 * 환경 변수에서 AI 의 설정을 만든다 (부를 때마다 읽는다. 값이 작아 부담이 없다).
 * LLM 설정이 잘못되었으면(주소 형식 등) "설정 없음"으로 다루고, 이유만 로그에 남긴다 (값은 남기지 않는다).
 */
export function aiRuntime(env: Record<string, string | undefined> = process.env, cwd = process.cwd(), prices?: PriceSettings): {
  reply: ReplyDeps;
  kakao: KakaoConfig;
  limiters: Limiters;
} {
  let llm: LlmConfig | null = null;
  try {
    llm = llmConfigFromEnv(env);
  } catch (e) {
    console.error(`ai: ${(e as Error).message}`);
  }
  const faqFile = faqPathFromEnv(env, cwd);
  const applyUrl = applyUrlFromEnv(env);
  if (!g.__aiLimiters) {
    const r = rateSettingsFromEnv(env);
    g.__aiLimiters = {
      draft: new RateLimiter(DRAFT_PER_MINUTE, 60_000),
      kakao: new RateLimiter(r.kakaoPerUserPerMinute, 60_000),
      kakaoTotal: new RateLimiter(r.kakaoTotalPerMinute, 60_000),
      kakaoAuthFail: new RateLimiter(r.kakaoAuthFailPer10Minutes, 10 * 60_000),
      linkFailUser: new RateLimiter(5, 10 * 60_000),
      linkFailTotal: new RateLimiter(50, 10 * 60_000),
      kakaoAccount: new RateLimiter(20, 60_000),
    };
  }
  // REVIEW-ai-items M1: prices = 신청서·견적과 같은 가격 설정 (ai/prices.ts aiPrices). FAQ 의 금액·품목 목록·계산이 모두 이 값
  return { reply: { llm, faq: () => fillFaq(loadFaq(faqFile), applyUrl, prices), applyUrl, ...(prices ? { prices } : {}) }, kakao: kakaoConfigFromEnv(env), limiters: g.__aiLimiters };
}
