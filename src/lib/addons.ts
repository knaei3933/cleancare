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

/** 신청서에 보여 줄 1개 값을 품목에 붙인다 */
export function withAddonPrices<T extends { addonGroups: AddonGroup[] }>(opts: T, prices: Record<string, number | null>): T {
  return { ...opts, addonGroups: opts.addonGroups.map((g) => ({ ...g, items: g.items.map((it) => ({ ...it, price: prices[it.id] ?? null })) })) };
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
