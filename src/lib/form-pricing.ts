import type { IntakeOptions } from "./config";
import type { Agency } from "./agencies";
import { termPrices, type PriceSettings, type Tier } from "./estimate";

/**
 * 신청서(/apply·/my)에 보내는 기본 요금의 안내 (fix/partner-agents, 대표의 결정 2026-12-02).
 * - partners: 제휴 표시가 있는 부동산의 이름 (드롭다운의 묶음과 요금 종류)
 * - base: 렌탈 기간마다 기본 요금 (세금 별도, 가격 설정의 값 → termPrices. 2년의 계산은 termPrices 가 한다)
 * 견적 초안(draftEstimate)과 같은 값·같은 종류(baseTierOf)를 쓴다. 금액을 여기서 따로 적지 않는다.
 */
export type FormPricing = {
  partners: string[];
  base: Record<string, Record<Tier, number | null>>;
};

export function formPricingOf(agencies: Agency[], prices: PriceSettings, opts: IntakeOptions): FormPricing {
  return {
    partners: agencies.filter((a) => a.partner).map((a) => a.name),
    base: Object.fromEntries(opts.rentalTerms.map((t) => [t.id, { ...termPrices(prices, t.id).base }])),
  };
}
