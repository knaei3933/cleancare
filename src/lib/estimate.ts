import { baseTierOf } from "./partner-agencies";
import type { Db } from "./db";
import type { IntakeOptions } from "./config";
import type { ApplicationData } from "./validation";
import { stripControl } from "./text";
import { ADDON_ID, ADDON_PRICING_TERM, QTY_MAX_LIMIT, addonPriceForTerm, addonTermMultiplier, addonTermPercent, allAddonItems, percentOfYen, percentRateText, findAddon, overlapHit, requiresMissing } from "./addons";

/**
 * 견적 (대표가 관리 화면에서 넣고, 고객이 /my 에서 동의한 뒤 대표가 승인한다).
 *
 * 금액은 모두 엔, 정수, 0 이상. 줄의 금액은 **세금 별도**로 적고, 합계에서 소비세를 더한다 (가격표가 세금 별도 기준이므로).
 * 할인은 음수 줄로 빼지 않고 기본 요금의 종류(비제휴 / 제휴 / 제휴＋후기)로 고른다 (가격표: "제휴＋후기는 38,000엔을 직접 적용, 다시 빼지 않는다").
 *
 * 가격표 전문은 저장소에 넣지 않는다. 앱이 자동으로 채우는 데 쓰는 값(아래 PriceSettings)만 DB 설정으로 두고,
 * 대표가 /admin/prices 에서 고친다. 처음 값(DEFAULT_PRICES)은 대표가 확정한 가격표(서비스·가격 CS 가이드)의 그 칸들뿐이다.
 */

export const TIERS = ["non_affiliate", "affiliate", "affiliate_review"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_LABEL: Record<Tier, string> = {
  non_affiliate: "비제휴",
  affiliate: "제휴 부동산",
  affiliate_review: "제휴 부동산＋후기",
};

/**
 * 렌탈 기간 하나의 요금 (세금 별도). null = 가격표에 없는 값 → 견적 초안은 0엔 + 확인 필요 (대표가 금액을 넣는다).
 * 대표의 결정 (2026-12-02): 2년은 따로 적지 않고 1년 값 × 1.5 (termPrices 가 계산. addons.ts addonTermPercent).
 */
export type TermPrices = {
  /** 기본 가전렌탈. 기본 가전·희망 가전·배송·설치·회수 포함 */
  base: Record<Tier, number | null>;
  /** 용량 업 (유료. 기본품 대체 추가금) */
  upgradeWasher: number | null;
  upgradeFridge: number | null;
};

export type PriceSettings = {
  /** 소비세 (%) */
  taxRatePercent: number;
  /** 렌탈 기간(설정 rentalTerms 의 id) → 그 기간의 요금 */
  terms: Record<string, TermPrices>;
  /** 바닥 보호 시트(카펫) 6~10조 — 가격표는 조 수마다 다르다. 처음 값은 6조 (1년) */
  floorSheet: number;
  /** 자전거 — 가격표는 인치마다 다르다. 처음 값은 20인치 (1년) */
  bicycle: number;
  /**
   * 추가 렌탈·렌탈 가구의 1년 1개(1세트) 값 (세금 별도). 품목 id(설정 addonGroups) → 금액. null·없음 = 상담 / 미정 → 견적 초안은 0엔 + 확인 필요.
   * 2년은 1년 값 × 1.5 (150%, 대표의 결정 2026-12-02, addons.ts addonTermPercent). 2년 값을 따로 두지 않는다 (1년 값에서 계산).
   */
  addons: Record<string, number | null>;
};

/** 예전 신청(렌탈 기간이 없음)의 견적 초안이 쓰는 기간. 고객의 data 에는 넣지 않는다 */
export const LEGACY_TERM = "1y";

export const DEFAULT_PRICES: PriceSettings = {
  taxRatePercent: 10,
  terms: {
    "1y": { base: { non_affiliate: 45000, affiliate: 40000, affiliate_review: 38000 }, upgradeWasher: 7000, upgradeFridge: 7000 },
    // 2년은 두지 않는다: 대표의 결정 (2026-12-02) 으로 1년 × 1.5 (termPrices). 가격표 1장의 비제휴 67,500·제휴 60,000 과 같다
  },
  floorSheet: 12000,
  bicycle: 10000,
  // 대표의 표 (2026-12-01 받은 것. 고객에게 보여 주는 값. 세금 별도). 에어컨은 상담 (null)
  addons: {
    vacuum: 4000,
    fan: 4000,
    heater: 4000,
    kettle: 1500,
    dryer: 2000,
    power_strip: 500,
    light: 4000,
    air_fryer: 5000,
    circulator: 4000,
    steam_humidifier: 4000,
    router: 5000,
    oven: 7000,
    tv32: 17000,
    gas_stove: 12000,
    induction: 12000,
    toaster: 3000,
    aircon: null,
    hair_iron: 3000,
    iron: 3000,
    dehumidifier_6: 6000,
    clothes_dehumidifier: 12000,
    monitor21: 10000,
    oil_heater: 8000,
    bed_single: 16000,
    bed_semidouble: 26000,
    eblanket_single: 5000,
    eblanket_semidouble: 6000,
    desk_100: 8000,
    desk_120: 10000,
    chair_cushion: 1000,
    underbed_storage: 2000,
    floor_desk_chair: 5000,
    tv_stand: 3000,
    shelf_3: 3000,
    hanger_rack: 3000,
    curtain: 5000,
  },
};

const EMPTY_TERM: TermPrices = { base: { non_affiliate: null, affiliate: null, affiliate_review: null }, upgradeWasher: null, upgradeFridge: null };

/**
 * 기간의 요금. 1년(100%)이 아닌 기간(2년 150%)은 1년 값 × 그 % (1엔 미만 버림, 1년이 null 이면 null).
 * 저장된 설정에 2년 값이 있어도 쓰지 않는다 (대표의 결정 2026-12-02: 손으로 적지 않고 계산). 그 밖의 기간은 설정 그대로 (없으면 모두 null)
 */
export function termPrices(p: PriceSettings, termId: string): TermPrices {
  const pct = addonTermPercent(termId);
  if (pct === 100 || termId === LEGACY_TERM) return p.terms[termId] ?? EMPTY_TERM;
  const one = p.terms[LEGACY_TERM] ?? EMPTY_TERM;
  const f = (v: number | null) => (v === null ? null : percentOfYen(v, pct));
  return {
    base: { non_affiliate: f(one.base.non_affiliate), affiliate: f(one.base.affiliate), affiliate_review: f(one.base.affiliate_review) },
    upgradeWasher: f(one.upgradeWasher),
    upgradeFridge: f(one.upgradeFridge),
  };
}
/** 바닥 보호 시트·자전거의 그 기간의 값 (설정의 처음 값 = 1년. 2년은 × 1.5) */
export function termExtraPrice(p: PriceSettings, key: "floorSheet" | "bicycle", termId: string): number {
  return percentOfYen(p[key], addonTermPercent(termId));
}
/** 줄의 이름에 붙이는 계산의 표시 (1년이면 "") 예: " [2년: 1년 12,000엔 × 1.5]" */
export function termCalcNote(termId: string, base: number): string {
  const mult = addonTermMultiplier(termId);
  return mult !== 1 ? ` [${termId === "2y" ? "2년" : termId}: 1년 ${yen(base)} × ${mult}]` : "";
}

/** 견적의 한 줄. check = 가격표만으로 정할 수 없어 대표가 확인해야 하는 줄 (확인하기 전에는 보낼 수 없다) */
export type EstimateLine = { label: string; amount: number; check?: boolean };
export type EstimateTotals = { subtotal: number; tax: number; total: number };

export const AMOUNT_MAX = 10_000_000;
export const LINES_MAX = 40;
export const LABEL_MAX = 100;

export function totalsOf(lines: EstimateLine[], taxRatePercent: number): EstimateTotals {
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  // 소비세는 1엔 미만 버림
  const tax = Math.floor((subtotal * taxRatePercent) / 100);
  return { subtotal, tax, total: subtotal + tax };
}

export const yen = (n: number) => `${n.toLocaleString("ja-JP")}엔`;

/**
 * 고객이 고른 항목 → 견적 초안 (대표가 고칠 수 있다).
 * - 기본 요금: 고객이 고른 렌탈 기간의 요금. 종류는 고른 부동산으로 (partner-agencies.ts baseTierOf: 제휴 표시가 있는 부동산 → 제휴, 후기 할인 희망이면 제휴＋후기,
 *   기타·직접·표시 없음 → 비제휴. 대표가 바꿀 수 있다). 서비스 종류가 '기타'면 0 + 확인
 *   예전 신청(기간 없음)은 1년 요금 + 확인 (기간을 고객에게 확인한다). 가격표에 없는 값(null)은 0 + 확인
 * - 기본 가전(1~4개, 냉장고 대신 원도어 40L 가능)·희망 가전(최대 4개)은 기본 요금에 포함 (이중 청구 금지).
 *   고른 기본 가전은 기본 요금 바로 아래에 0엔 줄로 적는다 (무엇이 들어가는지 고객·대표가 견적에서 본다)
 * - 용량 업 희망: 유료. 세탁기·냉장고 각 줄에 그 기간의 금액 (가격표에 없는 기간이면 0 + 확인)
 * - 바닥 보호 시트·자전거: 크기에 따라 다르므로 처음 값 + 확인
 * - 추가 렌탈·렌탈 가구(체크박스로 고른 품목): 1개 값 × 수량. 금액이 없는 품목(상담·미정)은 0 + 확인.
 *   희망 가전에서도 고른 품목(2개째)·기본 가전과 겹치는 오븐·토스터는 1개 값 + 확인 (무료 칸 대신인지 1대 더인지 대표가 확인. 자세히는 addonLines)
 * - 추가 가전·렌탈 가구·기타 추가(고객이 글로 적은 것): 0 + 확인 (대표가 금액을 넣는다)
 */
export function draftEstimate(d: ApplicationData, opts: IntakeOptions, p: PriceSettings, partners: readonly string[] = []): { tier: Tier; lines: EstimateLine[] } {
  const tier: Tier = baseTierOf(d, partners);
  const lines: EstimateLine[] = [];
  const label = (s: string) => clip(s.replace(/\s+/g, " ").trim());
  const known = !!d.rentalTerm && opts.rentalTerms.some((t) => t.id === d.rentalTerm);
  const termId = known ? d.rentalTerm : LEGACY_TERM;
  const term = termLabelOf(opts, termId);
  const tp = termPrices(p, termId);
  if (d.serviceType === "fighting_rental") {
    const amount = tp.base[tier];
    lines.push({
      label: known ? baseLabel(tier, term) : legacyBaseLabel(tier, term),
      amount: amount ?? 0,
      ...(amount === null || !known ? { check: true } : {}),
    });
  } else {
    const svc = opts.serviceTypes.find((s) => s.id === d.serviceType)?.label ?? d.serviceType;
    lines.push({ label: label(`서비스: ${svc} (렌탈 ${term})`), amount: 0, check: true });
  }
  const basic = basicItemsLine(d, opts);
  if (basic) lines.push(basic);
  if (d.wantsUpgrade) {
    for (const [what, amount] of [
      [UPGRADE_WHAT.upgradeWasher, tp.upgradeWasher],
      [UPGRADE_WHAT.upgradeFridge, tp.upgradeFridge],
    ] as const) {
      lines.push({ label: upgradeLabel(what, term), amount: amount ?? 0, ...(amount === null || !known ? { check: true } : {}) });
    }
  }
  if (d.floorSheet && d.floorSheet !== "none") {
    const fs = opts.floorSheet.find((x) => x.id === d.floorSheet)?.label ?? d.floorSheet;
    lines.push({ label: label(`바닥 보호 시트 ${fs}${termCalcNote(termId, p.floorSheet)}`), amount: termExtraPrice(p, "floorSheet", termId), check: true });
  }
  if (d.bicycle) lines.push({ label: `자전거 렌탈${termCalcNote(termId, p.bicycle)}`, amount: termExtraPrice(p, "bicycle", termId), check: true });
  const addon = addonLines(d, opts, p, termId);
  lines.push(...addon);
  const notice = termNoticeLine(d, termId, addon.length > 0);
  if (notice) lines.push(notice);
  if (d.extraAppliances) lines.push({ label: label(`추가 가전: ${d.extraAppliances}`), amount: 0, check: true });
  if (d.rentalFurniture) lines.push({ label: label(`렌탈 가구: ${d.rentalFurniture}`), amount: 0, check: true });
  if (d.otherExtras) lines.push({ label: label(`기타 추가: ${d.otherExtras}`), amount: 0, check: true });
  return { tier, lines };
}

/**
 * 고른 품목의 줄 (설정 순). 예전 신청(addons 없음)은 줄이 없다.
 * - 1개 값 × 수량. 금액이 없는 품목(상담·미정)은 0 + 확인
 * - 희망 가전(무료)에서도 고른 품목·기본 가전과 겹치는 품목(오븐·토스터): 2개째로 금액을 넣고 확인 (착각일 수 있으므로)
 * - 함께 고를 품목이 빠짐 (전기담요인데 침대 없음 등): 금액을 넣고 확인
 */
export function addonLines(
  d: Pick<ApplicationData, "addons" | "desiredAppliances" | "addonPricing">,
  opts: Pick<IntakeOptions, "addonGroups">,
  p: PriceSettings,
  termId: string = LEGACY_TERM,
): EstimateLine[] {
  const picks = Array.isArray(d.addons) ? d.addons : [];
  // 2년 = 1년 값 × 1.5 (150%, 대표 2026-12-02). 대표의 결정 (같은 날): 그 전의 신청(신청서가 2년에도 1년 값을 보여 줬다)도 같은 규칙으로 계산하고,
  // 견적에서 손님에게 알린다 (termNoticeLine, draftEstimate 가 붙인다). 이미 보낸 견적·저장된 값은 바꾸지 않는다 (초안만 계산)
  // 견적을 만들 때 계산한다 (migration 없음): 예전 2년 신청도 지금의 규칙. 저장된 견적의 줄은 그대로
  const termNote = (base: number) => termCalcNote(termId, base);
  const order = allAddonItems(opts).map((x) => x.item.id);
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...picks]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((pick) => {
      const hit = findAddon(opts, pick.id);
      // REVIEW-addon-prices L3: 저장된 수량이 이상하면(손으로 고친 DB 등) 1 로 보되 말없이 넘기지 않고 확인 필요
      const qtyOk = Number.isInteger(pick.qty) && pick.qty >= 1 && pick.qty <= QTY_MAX_LIMIT;
      const qty = qtyOk ? pick.qty : 1;
      const name = `${hit?.group.label ?? "추가"}: ${hit?.item.label ?? pick.id}${qty > 1 ? ` ×${qty}` : ""}`;
      const base = Object.hasOwn(p.addons, pick.id) ? (p.addons[pick.id] ?? null) : null;
      if (!hit || base === null) return { label: clip(`${name} (상담·금액 미정)`), amount: 0, check: true };
      const unit = addonPriceForTerm(base, termId) ?? 0;
      if (!qtyOk) return { label: clip(`${name}${termNote(base)} — 저장된 수량이 이상함, 수량 확인`), amount: unit, check: true };
      const each = `${qty > 1 ? ` (1개 ${yen(unit)})` : ""}${termNote(base)}`;
      const amount = unit * qty;
      const ov = hit.item.overlap;
      if (ov && overlapHit(ov, d)) {
        const why = ov.list === "basicAppliances" ? "기본 가전(무료)과 별도로 1대 더인지 확인" : "희망 가전(무료)에도 고름 → 2개째인지 확인";
        return { label: clip(`${name}${each} — ${why}`), amount, check: true };
      }
      if (requiresMissing(hit.item.requires, picks)) return { label: clip(`${name}${each} — ${hit.item.requires?.note ?? "함께 고를 품목"} 고르지 않음, 확인`), amount, check: true };
      return { label: clip(`${name}${each}`), amount };
    });
}

/**
 * 대표의 결정 (2026-12-02): 2년 = 1년 × 1.5 를 알리기 전의 신청(data.addonPricing 없음, 신청서가 2년에도 1년 값을 보여 줬다)의 2년 견적에
 * 붙이는 0엔 안내 줄. 관리 화면의 견적과 손님이 받는 견적(/my·카카오)에 그대로 보인다. 대표가 지워도 된다 (확인 필요 아님).
 * 추가 렌탈·렌탈 가구를 고르지 않았거나 1년이면 없음. 새 신청서로 보낸·고친 신청은 신청서에서 2년 값을 보았으므로 없음.
 */
export const TERM_NOTICE_PREFIX = "안내:";
export function termNoticeLine(d: Pick<ApplicationData, "addonPricing">, termId: string, hasAddonLines: boolean): EstimateLine | null {
  const pct = addonTermPercent(termId);
  if (pct === 100 || !hasAddonLines || d.addonPricing === ADDON_PRICING_TERM) return null;
  return { label: clip(`${TERM_NOTICE_PREFIX} ${termId === "2y" ? "2년" : termId} 렌탈의 추가 렌탈·렌탈 가구는 1년 가격의 ${percentRateText(pct)}로 안내드립니다`), amount: 0 };
}

/** 용량 업 줄의 앞머리 (유료). 승인 화면이 "견적에 용량 업이 있는가"를 이 앞머리로 본다 */
export const UPGRADE_PREFIX = "용량 업 (유료):";

export function termLabelOf(opts: Pick<IntakeOptions, "rentalTerms">, termId: string): string {
  return opts.rentalTerms.find((t) => t.id === termId)?.label ?? termId;
}

export function baseLabel(tier: Tier, term: string): string {
  return `기본 가전렌탈 ${term} (${TIER_LABEL[tier]}) — 기본 가전·희망 가전·배송·설치·회수 포함`;
}

/** 기본 가전이 4개 고정이던 때의 기본 요금 줄 (이미 보낸 견적을 고칠 때 알아본다) */
export function baseLabelV1(tier: Tier, term: string): string {
  return `기본 가전렌탈 ${term} (${TIER_LABEL[tier]}) — 기본 가전 4종·희망 가전·배송·설치·회수 포함`;
}

/** 고른 기본 가전의 줄 (0엔, 기본 요금에 포함) */
export const BASIC_ITEMS_PREFIX = "기본 가전 (기본 요금에 포함):";
export function basicItemsLine(d: Pick<ApplicationData, "basicAppliances">, opts: Pick<IntakeOptions, "basicAppliances">): EstimateLine | null {
  const ids = Array.isArray(d.basicAppliances) ? d.basicAppliances : [];
  if (ids.length === 0) return null;
  const names = ids.map((id) => opts.basicAppliances.options.find((x) => x.id === id)?.label ?? id).join(", ");
  return { label: clip(`${BASIC_ITEMS_PREFIX} ${names}`), amount: 0 };
}

/** 예전 신청(기간 기록 없음)의 초안의 기본 요금 줄 */
export function legacyBaseLabel(tier: Tier, term: string, label = baseLabel(tier, term)): string {
  return clip(`${label} · 예전 신청이라 기간 기록 없음 (확인)`);
}

export const UPGRADE_WHAT = { upgradeWasher: "세탁기 6~7kg", upgradeFridge: "냉장고 140~170L" } as const;
export type UpgradeKey = keyof typeof UPGRADE_WHAT;

export function upgradeLabel(what: string, term: string): string {
  return `${UPGRADE_PREFIX} ${what} (${term})`;
}

// ───────── 관리 화면의 견적 고치기 (기간·종류 바꾸기) ─────────

/** 견적을 고칠 때 고를 수 있는 렌탈 기간과 그 요금 */
export type TermChoice = { id: string; label: string; prices: TermPrices };
/** 고치는 중의 줄 (금액은 입력 그대로의 글) */
export type EditRow = { label: string; amount: string; check: boolean };

/**
 * 견적을 고칠 때 고를 수 있는 기간.
 * - 신청에 기간이 있으면 그 기간 하나만 (1년 신청에 2년 요금이 섞이지 않게)
 * - 예전 신청(기간 없음·모르는 값)이면 설정의 모든 기간 (처음 값은 1년)
 */
export function termChoicesFor(rentalTerm: string, opts: Pick<IntakeOptions, "rentalTerms">, p: PriceSettings): { choices: TermChoice[]; appTermId: string } {
  const known = !!rentalTerm && opts.rentalTerms.some((t) => t.id === rentalTerm);
  const ts = known ? opts.rentalTerms.filter((t) => t.id === rentalTerm) : opts.rentalTerms;
  return { choices: ts.map((t) => ({ id: t.id, label: t.label, prices: termPrices(p, t.id) })), appTermId: known ? rentalTerm : "" };
}

/**
 * 견적 줄에서 그 견적의 기간을 찾는다 (예전 신청은 저장된 기간이 없으므로 기본 요금·용량 업 줄의 이름으로).
 * 못 찾으면 fallback (예전 신청은 1년).
 */
export function termOfLines(lines: { label: string }[], choices: TermChoice[], fallback: string): string {
  for (const l of lines) {
    for (const c of choices) {
      if (l.label.startsWith(`기본 가전렌탈 ${c.label} (`) || (l.label.startsWith(UPGRADE_PREFIX) && l.label.endsWith(`(${c.label})`))) return c.id;
    }
  }
  return choices.some((c) => c.id === fallback) ? fallback : (choices[0]?.id ?? fallback);
}

const amountNum = (s: string) => {
  const t = s.replace(/[,\s]/g, "");
  return /^\d{1,8}$/.test(t) ? Number(t) : NaN;
};

/**
 * 기간·기본 요금의 종류를 바꿀 때 줄을 새 값으로 바꾼다.
 * - 기본 요금 줄(이전 기간·종류의 이름, 예전 신청의 이름 포함)과 용량 업 줄(이전 기간의 이름)만 본다. 다른 줄은 그대로
 * - 대표가 금액을 손대지 않은 줄: 이름·금액을 새 값으로 (가격표에 없음 = 0 + 확인 필요)
 * - 대표가 금액을 고친 줄: 기본 요금의 종류만 바꿀 때는 그대로. 기간이 바뀌면 이름만 새 기간으로 하고 금액은 두고 확인 필요
 */
export function retargetRows(rows: EditRow[], from: { term: TermChoice; tier: Tier }, to: { term: TermChoice; tier: Tier }): EditRow[] {
  const termChanged = from.term.id !== to.term.id;
  return rows.map((r) => {
    const amount = amountNum(r.amount);
    const fromBase = from.term.prices.base[from.tier];
    // 기본 가전 4개 고정이던 때의 이름(baseLabelV1)으로 보낸 견적도 알아본다
    const legacy = r.label === legacyBaseLabel(from.tier, from.term.label) || r.label === legacyBaseLabel(from.tier, from.term.label, baseLabelV1(from.tier, from.term.label));
    if (legacy || r.label === baseLabel(from.tier, from.term.label) || r.label === baseLabelV1(from.tier, from.term.label)) {
      const toBase = to.term.prices.base[to.tier];
      // 예전 신청의 줄: 기간을 고르지 않고 종류만 바꾸면 '기간 확인'은 그대로 남긴다
      const keepLegacy = legacy && !termChanged;
      if (amount === (fromBase ?? 0))
        return keepLegacy
          ? { label: legacyBaseLabel(to.tier, to.term.label), amount: String(toBase ?? 0), check: true }
          : { label: baseLabel(to.tier, to.term.label), amount: String(toBase ?? 0), check: toBase === null };
      return termChanged ? { label: baseLabel(to.tier, to.term.label), amount: r.amount, check: true } : r;
    }
    if (!termChanged) return r;
    for (const k of Object.keys(UPGRADE_WHAT) as UpgradeKey[]) {
      if (r.label !== upgradeLabel(UPGRADE_WHAT[k], from.term.label)) continue;
      const toAmt = to.term.prices[k];
      if (amount === (from.term.prices[k] ?? 0)) return { label: upgradeLabel(UPGRADE_WHAT[k], to.term.label), amount: String(toAmt ?? 0), check: toAmt === null };
      return { label: upgradeLabel(UPGRADE_WHAT[k], to.term.label), amount: r.amount, check: true };
    }
    return r;
  });
}

/** 용량 업 줄 하나 (고객이 희망하지 않았어도 대표가 더할 수 있게). 가격표에 없으면 0 + 확인 필요 */
export function upgradeRow(k: UpgradeKey, term: TermChoice): EditRow {
  const a = term.prices[k];
  return { label: upgradeLabel(UPGRADE_WHAT[k], term.label), amount: String(a ?? 0), check: a === null };
}

function clip(s: string): string {
  return s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s;
}

export type EstimateInput = { tier: string; term?: string; lines: { label: unknown; amount: unknown; check?: unknown }[] };

/** 대표가 보낸 견적 검사. 금액은 0 이상 정수, 줄 이름 1~100자, 줄 1~40개 */
export function validateEstimateInput(input: EstimateInput): { ok: true; tier: Tier; lines: EstimateLine[] } | { ok: false; message: string } {
  if (!(TIERS as readonly string[]).includes(input.tier)) return { ok: false, message: "기본 요금의 종류를 골라 주세요." };
  if (!Array.isArray(input.lines) || input.lines.length === 0) return { ok: false, message: "견적에 줄이 하나 이상 있어야 합니다." };
  if (input.lines.length > LINES_MAX) return { ok: false, message: `줄은 ${LINES_MAX}개까지입니다.` };
  const lines: EstimateLine[] = [];
  for (const [i, l] of input.lines.entries()) {
    const label = typeof l.label === "string" ? stripControl(l.label).replace(/\s+/g, " ").trim() : "";
    if (!label) return { ok: false, message: `${i + 1}번째 줄의 이름을 적어 주세요.` };
    if (label.length > LABEL_MAX) return { ok: false, message: `${i + 1}번째 줄의 이름은 ${LABEL_MAX}자 이내로 적어 주세요.` };
    const raw = typeof l.amount === "number" ? String(l.amount) : typeof l.amount === "string" ? l.amount.replace(/[,\s엔円]/g, "") : "";
    if (!/^\d{1,8}$/.test(raw) || Number(raw) > AMOUNT_MAX) return { ok: false, message: `${i + 1}번째 줄의 금액은 0 이상 ${AMOUNT_MAX.toLocaleString("ja-JP")} 이하의 정수(엔)로 적어 주세요.` };
    lines.push({ label, amount: Number(raw), ...(l.check === true ? { check: true } : {}) });
  }
  return { ok: true, tier: input.tier as Tier, lines };
}

// ───────── 가격 설정 (DB) ─────────

export async function loadPrices(db: Db): Promise<PriceSettings> {
  const [row] = await db.query<{ value: unknown }>("select value from app_settings where key = 'prices'");
  return mergePrices(row?.value);
}

const TERM_ID = /^[a-z0-9_]{1,20}$/;
const TERM_KEYS = ["upgradeWasher", "upgradeFridge"] as const;

/**
 * 저장된 값에서 모양이 맞는 것만 쓰고, 나머지는 처음 값.
 * 렌탈 기간 전의 모양({ base, upgradeWasher, upgradeFridge, ... }) 은 1년의 값으로 읽는다 (대표가 고친 값을 잃지 않게).
 */
export function mergePrices(v: unknown): PriceSettings {
  const p = structuredClone(DEFAULT_PRICES);
  if (!v || typeof v !== "object") return p;
  const o = v as Record<string, unknown>;
  const ok = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= AMOUNT_MAX;
  const okOrNull = (x: unknown): x is number | null => x === null || ok(x);
  if (ok(o.taxRatePercent) && o.taxRatePercent <= 100) p.taxRatePercent = o.taxRatePercent;
  for (const k of ["floorSheet", "bicycle"] as const) if (ok(o[k])) p[k] = o[k];
  // 추가 렌탈·렌탈 가구: 이 칸이 생기기 전에 저장한 설정은 addons 가 없다 → 처음 값 (대표의 표)
  if (o.addons && typeof o.addons === "object") {
    for (const [id, v] of Object.entries(o.addons as Record<string, unknown>)) if (ADDON_ID.test(id) && okOrNull(v)) p.addons[id] = v;
  }
  const readTerm = (into: TermPrices, src: Record<string, unknown>, allowNull: boolean) => {
    const good = allowNull ? okOrNull : ok;
    const base = (src.base ?? {}) as Record<string, unknown>;
    for (const t of TIERS) if (good(base[t])) into.base[t] = base[t];
    for (const k of TERM_KEYS) if (good(src[k])) into[k] = src[k];
  };
  if (o.terms && typeof o.terms === "object") {
    for (const [id, raw] of Object.entries(o.terms as Record<string, unknown>)) {
      if (!TERM_ID.test(id) || !raw || typeof raw !== "object") continue;
      const into = p.terms[id] ?? (p.terms[id] = structuredClone(EMPTY_TERM));
      readTerm(into, raw as Record<string, unknown>, true);
    }
  } else if (o.base && typeof o.base === "object") {
    // 예전 모양 (1년만 있던 때)
    readTerm(p.terms[LEGACY_TERM], o, false);
  }
  return p;
}

export type PriceField = { key: string; label: string; max: number; group: string; optional: boolean };

/**
 * /admin/prices 의 칸. 1년(100%)의 기본 요금 3종·용량 업 2종 (비우면 '가격표에 없음'), 그리고 시트·자전거·소비세.
 * 2년의 칸은 없다 (대표의 결정 2026-12-02: 1년 값 × 1.5 로 계산. termPrices)
 */
export function priceFields(opts: Pick<IntakeOptions, "rentalTerms" | "addonGroups">): PriceField[] {
  const out: PriceField[] = [];
  const derived = opts.rentalTerms.filter((t) => addonTermPercent(t.id) !== 100 && t.id !== LEGACY_TERM);
  const derivedNote = derived.length ? ` (${derived.map((t) => `${t.label}은 × ${addonTermMultiplier(t.id)}`).join(", ")})` : "";
  for (const t of opts.rentalTerms.filter((x) => !derived.includes(x))) {
    const g = `렌탈 ${t.label}${t.id === LEGACY_TERM ? derivedNote : ""}`;
    for (const tier of TIERS) out.push({ key: `term.${t.id}.base.${tier}`, label: `기본 가전렌탈 ${t.label} · ${TIER_LABEL[tier]}`, max: AMOUNT_MAX, group: g, optional: true });
    out.push({ key: `term.${t.id}.upgradeWasher`, label: `용량 업 ${t.label}: 세탁기 6~7kg`, max: AMOUNT_MAX, group: g, optional: true });
    out.push({ key: `term.${t.id}.upgradeFridge`, label: `용량 업 ${t.label}: 냉장고 140~170L`, max: AMOUNT_MAX, group: g, optional: true });
  }
  for (const g of opts.addonGroups) {
    for (const it of g.items) out.push({ key: `addon.${it.id}`, label: `${it.label} (1개)`, max: AMOUNT_MAX, group: `${g.label} (1년 값. 2년은 × 1.5)`, optional: true });
  }
  out.push({ key: "floorSheet", label: `바닥 보호 시트 (처음 값, 1년)${derivedNote}`, max: AMOUNT_MAX, group: "그 밖", optional: false });
  out.push({ key: "bicycle", label: `자전거 (처음 값, 1년)${derivedNote}`, max: AMOUNT_MAX, group: "그 밖", optional: false });
  out.push({ key: "taxRatePercent", label: "소비세 (%)", max: 100, group: "그 밖", optional: false });
  return out;
}

export function readPriceField(p: PriceSettings, key: string): number | null {
  const a = /^addon\.([a-z0-9_]{1,30})$/.exec(key);
  if (a) return p.addons[a[1]] ?? null;
  const m = /^term\.([a-z0-9_]{1,20})\.(?:base\.(\w+)|(\w+))$/.exec(key);
  if (m) {
    const tp = termPrices(p, m[1]);
    return m[2] ? (tp.base[m[2] as Tier] ?? null) : (tp[m[3] as (typeof TERM_KEYS)[number]] ?? null);
  }
  return (p as unknown as Record<string, number>)[key];
}

/**
 * 관리 화면의 폼 → 설정. 하나라도 틀리면 저장하지 않는다. 기간의 칸은 비우면 null (가격표에 없음).
 * REVIEW2-term-pricing M1: 폼에 칸이 없는 기간(2년: 1년 × 1.5 로 계산)은 지금 저장된 값(current.terms)을 그대로 남긴다
 * (null 로 덮어쓰지 않고, 저장된 것이 없으면 새로 만들지 않는다). 앞의 판으로 되돌려도 저장해 둔 2년 값·처음 값이 살아 있게.
 */
export function parsePriceForm(
  get: (k: string) => unknown,
  opts: Pick<IntakeOptions, "rentalTerms" | "addonGroups">,
  current?: Pick<PriceSettings, "terms">,
): { ok: true; value: PriceSettings } | { ok: false; message: string } {
  const p: PriceSettings = { ...structuredClone(DEFAULT_PRICES), terms: {} };
  const fields = priceFields(opts);
  const withFields = new Set(fields.map((f) => /^term\.([a-z0-9_]{1,20})\./.exec(f.key)?.[1]).filter((x): x is string => !!x));
  for (const t of opts.rentalTerms) if (withFields.has(t.id)) p.terms[t.id] = structuredClone(EMPTY_TERM);
  for (const [id, tp] of Object.entries(current?.terms ?? {})) if (!withFields.has(id) && TERM_ID.test(id)) p.terms[id] = structuredClone(tp);
  for (const f of fields) {
    const v = get(f.key);
    const s = typeof v === "string" ? v.replace(/[,\s엔円%]/g, "") : "";
    let n: number | null;
    if (s === "" && f.optional) n = null;
    else if (!/^\d{1,8}$/.test(s) || Number(s) > f.max) {
      return { ok: false, message: `'${f.label}'는 0 이상 ${f.max.toLocaleString("ja-JP")} 이하의 정수로 적어 주세요.${f.optional ? " 가격표에 없으면 비워 두세요." : ""}` };
    } else n = Number(s);
    const a = /^addon\.([a-z0-9_]{1,30})$/.exec(f.key);
    if (a) {
      p.addons[a[1]] = n;
      continue;
    }
    const m = /^term\.([a-z0-9_]{1,20})\.(?:base\.(\w+)|(\w+))$/.exec(f.key);
    if (m) {
      if (m[2]) p.terms[m[1]].base[m[2] as Tier] = n;
      else p.terms[m[1]][m[3] as (typeof TERM_KEYS)[number]] = n;
    } else (p as unknown as Record<string, number>)[f.key] = n as number;
  }
  return { ok: true, value: p };
}

export async function savePrices(db: Db, p: PriceSettings): Promise<void> {
  await db.query(
    "insert into app_settings (key, value, updated_at) values ('prices', $1, $2) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at",
    [JSON.stringify(p), new Date()],
  );
}

/** ESTIMATE_REQUIRED: on(기본) | off. 끄면 새 신청도 견적 없이 승인할 수 있다 (보낸 견적은 그래도 동의가 필요). 다른 값은 시작을 멈춘다 */
export function estimateRequiredFromEnv(env: Record<string, string | undefined>): boolean {
  const v = (env.ESTIMATE_REQUIRED ?? "").trim() || "on";
  if (v === "on") return true;
  if (v === "off") return false;
  throw new Error("ESTIMATE_REQUIRED 는 on 또는 off 입니다");
}
