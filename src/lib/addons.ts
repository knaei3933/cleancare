import type { IntakeOptions } from "./config";
import type { ApplicationData } from "./validation";

/**
 * 추가 렌탈·렌탈 가구 (feat/addon-prices). 고객이 신청서의 체크박스로 고르고, 견적 초안에 품목마다의 금액 줄이 들어간다.
 * 품목(이름·수량 상한·겹침)은 config/intake-options.json 의 addonGroups, 금액은 DB 설정(/admin/prices)의 addons.
 * 고른 값은 data.addons 에 [{ id, qty }] 로 둔다. 이 칸이 생기기 전의 신청은 [] (jsonb 에 키가 없다).
 */

/**
 * 겹침: 기본 가전·희망 가전의 무료 칸에도 있는 품목 (예: 희망 가전의 청소기, 기본 가전의 '전자레인지 or 오븐').
 * 추가 렌탈에서 또 고르면 2개째(추가 요금)로 본다. 다만 고객이 착각했을 수 있으므로 견적 초안은 금액을 넣고 확인 필요 (대표가 확인한 뒤 보낸다).
 * 희망 가전과의 겹침은 고객이 희망 가전에서도 그 품목을 고른 때만. 기본 가전은 늘 모두 포함이므로 늘.
 */
export type AddonOverlap = { list: "basicAppliances" | "desiredAppliances"; id: string; note: string };
/** 함께 고를 품목 (예: 전기담요 → 침대). ids 중 하나도 고르지 않았으면 견적 초안은 금액을 넣고 확인 필요 */
export type AddonRequires = { ids: string[]; note: string };
export type AddonItem = {
  id: string;
  label: string;
  qtyMax?: number;
  overlap?: AddonOverlap;
  requires?: AddonRequires;
  /** 화면용: 서버가 DB 설정의 1개 값을 붙인다 (null = 상담·미정). 설정 파일에는 적지 않는다 */
  price?: number | null;
  /** 화면용: 렌탈 기간 id → 그 기간의 1개 값 (addonPriceForTerm. 2년 = 1년 × 1.5) */
  priceByTerm?: Record<string, number | null>;
};
/** textField: 같은 무리의 글 칸 (그 밖의 것은 고객이 글로 적는다 → 견적 초안은 지금처럼 확인 필요) */
export type AddonGroup = { id: string; label: string; textField: "extraAppliances" | "rentalFurniture"; notes?: string[]; items: AddonItem[] };
export type AddonPick = { id: string; qty: number };

export const ADDON_FIELD = "addons";
/** 수량 select 의 이름: addonQty_<id> */
export const addonQtyField = (id: string) => `addonQty_${id}`;
/** 품목 id: 영문 소문자로 시작, 30자 이내. 물건의 특별한 이름(__proto__ 등)은 받지 않는다 (REVIEW-addon-prices L3) */
export const ADDON_ID = /^(?!(?:constructor|prototype)$)[a-z][a-z0-9_]{0,29}$/;
export const QTY_MAX_LIMIT = 10;

export const qtyMaxOf = (it: AddonItem) => Math.max(1, Math.min(QTY_MAX_LIMIT, it.qtyMax ?? 1));

export function allAddonItems(opts: Pick<IntakeOptions, "addonGroups">): { group: AddonGroup; item: AddonItem }[] {
  return opts.addonGroups.flatMap((group) => group.items.map((item) => ({ group, item })));
}

export function findAddon(opts: Pick<IntakeOptions, "addonGroups">, id: string): { group: AddonGroup; item: AddonItem } | undefined {
  return allAddonItems(opts).find((x) => x.item.id === id);
}

/** 고른 품목을 글로 (관리 화면·시트·카카오 알림). 예: "서큘레이터 ×2, 공유기" */
export function addonsText(picks: AddonPick[], opts: Pick<IntakeOptions, "addonGroups">, groupId?: string): string {
  return picks
    .map((p) => ({ p, hit: findAddon(opts, p.id) }))
    .filter(({ hit }) => !groupId || hit?.group.id === groupId)
    .map(({ p, hit }) => `${hit?.item.label ?? p.id}${p.qty > 1 ? ` ×${p.qty}` : ""}`)
    .join(", ");
}

/** 무리 하나의 칸: 고른 품목 + 고객이 적은 글 (시트·관리 화면에서 한 칸에 함께) */
export function groupCellText(d: Pick<ApplicationData, "addons" | "extraAppliances" | "rentalFurniture">, opts: Pick<IntakeOptions, "addonGroups">, textField: AddonGroup["textField"]): string {
  const g = opts.addonGroups.find((x) => x.textField === textField);
  const picked = g ? addonsText(d.addons, opts, g.id) : "";
  const text = d[textField];
  return [picked, text ? (picked ? `(글) ${text}` : text) : ""].filter(Boolean).join(" / ");
}

/** 2개째 확인: 추가 렌탈의 품목이 고객이 받는 무료 칸과 겹치는가 */
export function overlapHit(ov: AddonOverlap | undefined, d: Pick<ApplicationData, "desiredAppliances">): boolean {
  if (!ov) return false;
  return ov.list === "basicAppliances" || d.desiredAppliances.includes(ov.id);
}

/** 함께 고를 품목이 빠졌는가 */
export function requiresMissing(rq: AddonRequires | undefined, picks: AddonPick[]): boolean {
  return !!rq && !picks.some((p) => rq.ids.includes(p.id));
}

/**
 * 대표의 결정 (2026-12-02. 같은 날 아침의 결정을 바꿈): 1년 값을 100% 로 하여 처음부터 2년으로 신청하면 150% (1년 값 × 1.5).
 * 추가 렌탈·렌탈 가구의 2년 값 (신청서·견적·관리·/my·챗봇·FAQ 모두). 에어컨 등 상담(null)은 2년도 상담.
 * 1년 값은 가격 설정 (/admin/prices, loadPrices). 기간마다의 비율(%)은 여기 한 곳에만 둔다. 설정에 없는 기간·기간이 없는 예전 신청은 100%.
 * 대표의 답 (같은 날): 기본 가전렌탈·용량 업(estimate.ts termPrices)·바닥 보호 시트·자전거(termExtraPrice)의 2년도 이 % 로 계산한다.
 * 계산은 정수의 % 로 (소수의 곱셈 오차 없음). 1엔 미만은 버린다 (소비세와 같은 방향. 지금의 값은 모두 500엔 단위라 나오지 않는다).
 */
export const ADDON_TERM_PERCENT: Readonly<Record<string, number>> = { "1y": 100, "2y": 150 };
export function addonTermPercent(termId: string | null | undefined): number {
  return termId && Object.hasOwn(ADDON_TERM_PERCENT, termId) ? ADDON_TERM_PERCENT[termId] : 100;
}
/** 배수 (보여 주기·견주기용: 150% → 1.5). 금액의 계산은 percentOfYen 으로 */
export function addonTermMultiplier(termId: string | null | undefined): number {
  return addonTermPercent(termId) / 100;
}
/** 엔 × 퍼센트 (정수), 1엔 미만 버림 */
export function percentOfYen(yen: number, percent: number): number {
  return Math.floor((yen * percent) / 100);
}
/** 1년의 1개 값 → 그 기간의 1개 값 (상담 null 은 null) */
export function addonPriceForTerm(unit1y: number | null, termId: string | null | undefined): number | null {
  return unit1y === null ? null : percentOfYen(unit1y, addonTermPercent(termId));
}
/** 「1.5배(150%)」 (글에 쓰는 비율) */
export function percentRateText(percent: number): string {
  return `${percent / 100}배(${percent}%)`;
}

/**
 * 대표의 결정 (2026-12-02): 렌탈 연장의 값. 1년 값(처음 1년 렌탈 요금)을 100% 로 하여
 * 1년 연장 80% (1년 + 연장 1년 = 합계 180%), 6개월 연장 50%, 1개월씩의 연장은 1개월에 10%.
 * 시외 배송료·계단 요금은 처음에 한 번만 내는 것이라 연장의 % 에 넣지 않는다.
 * 지금은 챗봇·FAQ 의 안내만 (연장의 신청 화면·견적 기능은 없다).
 */
export type ExtensionRule = { id: "1y" | "6m" | "1m"; label: string; percent: number };
export const EXTENSION_RULES: readonly ExtensionRule[] = [
  { id: "1y", label: "1년 연장", percent: 80 },
  { id: "6m", label: "6개월 연장", percent: 50 },
  { id: "1m", label: "1개월 연장", percent: 10 },
];
export function extensionPercent(id: ExtensionRule["id"]): number {
  return EXTENSION_RULES.find((r) => r.id === id)!.percent;
}
/** 1년 값 → 연장의 값 (1개월은 1개월마다의 값). 상담 null 은 null */
export function extensionPrice(unit1y: number | null, id: ExtensionRule["id"]): number | null {
  return unit1y === null ? null : percentOfYen(unit1y, extensionPercent(id));
}

/**
 * 신청의 표시 (data.addonPricing). "term" = 2년의 값을 따로 보여 준 신청서로 고객이 보낸·고친 신청 (fix/ai-items2 에서 생김).
 * 없음 = 그 전의 신청 (신청서가 2년에도 1년 값을 보여 주던 때). 대표의 결정 (2026-12-02): 그 전의 신청도 지금의 규칙(× 1.5)으로 계산하고,
 * 견적에 「2년 렌탈의 … 1년 가격의 1.5배(150%)로 안내드립니다」 의 0엔 줄을 붙여 알린다 (estimate.ts termNoticeLine). 값의 계산은 표시와 상관없다
 */
export const ADDON_PRICING_TERM = "term" as const;

/** 신청서에 보여 줄 1개 값을 품목에 붙인다 (price = 1년, priceByTerm = 설정의 기간마다) */
export function withAddonPrices<T extends { addonGroups: AddonGroup[]; rentalTerms?: { id: string }[] }>(opts: T, prices: Record<string, number | null>): T {
  const terms = (opts.rentalTerms ?? []).map((t) => t.id);
  return {
    ...opts,
    addonGroups: opts.addonGroups.map((g) => ({
      ...g,
      items: g.items.map((it) => {
        const price = prices[it.id] ?? null;
        return { ...it, price, priceByTerm: Object.fromEntries(terms.map((t) => [t, addonPriceForTerm(price, t)])) };
      }),
    })),
  };
}

export function assertAddonGroups(groups: unknown): AddonGroup[] {
  if (!Array.isArray(groups)) throw new Error("intake-options.json: addonGroups 가 없습니다");
  const seen = new Set<string>();
  for (const g of groups as AddonGroup[]) {
    if (!g || !ADDON_ID.test(g.id) || typeof g.label !== "string" || !["extraAppliances", "rentalFurniture"].includes(g.textField) || !Array.isArray(g.items)) {
      throw new Error("intake-options.json: addonGroups 의 모양이 잘못되었습니다");
    }
    for (const it of g.items) {
      if (!it || !ADDON_ID.test(it.id) || typeof it.label !== "string" || !it.label || seen.has(it.id)) {
        throw new Error("intake-options.json: addonGroups 의 품목 id 가 비었거나 겹칩니다 (영문 소문자·숫자·_ 30자 이내)");
      }
      if (it.qtyMax !== undefined && !(Number.isInteger(it.qtyMax) && it.qtyMax >= 1 && it.qtyMax <= QTY_MAX_LIMIT)) {
        throw new Error(`intake-options.json: ${it.id} 의 qtyMax 는 1~${QTY_MAX_LIMIT} 입니다`);
      }
      seen.add(it.id);
    }
  }
  return groups as AddonGroup[];
}
