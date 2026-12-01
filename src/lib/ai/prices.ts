import type { Db } from "../db";
import { DEFAULT_PRICES, loadPrices, type PriceSettings } from "../estimate";

/**
 * REVIEW-ai-items M1: 카카오 AI 의 값 = 신청서·견적·관리 화면과 같은 가격 설정 (loadPrices(db) = /admin/prices 의 값).
 * - 질문마다 DB 를 읽지 않게 짧게 기억한다 (AI_PRICES_TTL_MS). 대표가 /admin/prices 에서 저장하면 바로 잊는다 (forgetAiPrices)
 * - DB 를 못 읽으면 처음 값(DEFAULT_PRICES)으로 답하고 로그에 한 줄 (값·오류의 글은 남기지 않는다. 1분에 한 줄까지). 실패는 기억하지 않는다 (다음 질문에 다시 읽는다)
 * 기억은 globalThis 에 둔다 (Next 의 라우트와 서버 액션이 모듈을 따로 읽어도 같은 것을 보게)
 */
export const AI_PRICES_TTL_MS = 30_000;
export const AI_PRICES_FALLBACK_LOG = "ai: prices unavailable, using defaults";
const LOG_EVERY_MS = 60_000;

type Cache = { at: number; value: PriceSettings } | null;
const g = globalThis as unknown as { __aiPrices?: Cache; __aiPricesLoggedAt?: number };

export function forgetAiPrices(): void {
  g.__aiPrices = null;
}

/** db: DB 를 돌려주는 함수 (DB 를 여는 것이 실패해도 처음 값으로). now: 시험용 */
export async function aiPrices(db: () => Promise<Db>, now: () => number = Date.now): Promise<PriceSettings> {
  const c = g.__aiPrices;
  if (c && now() - c.at < AI_PRICES_TTL_MS) return c.value;
  try {
    const value = await loadPrices(await db());
    g.__aiPrices = { at: now(), value };
    return value;
  } catch {
    const t = now();
    if (g.__aiPricesLoggedAt === undefined || t - g.__aiPricesLoggedAt >= LOG_EVERY_MS) {
      g.__aiPricesLoggedAt = t;
      console.warn(AI_PRICES_FALLBACK_LOG);
    }
    return structuredClone(DEFAULT_PRICES);
  }
}
