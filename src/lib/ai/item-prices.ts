import type { AddonGroup, AddonItem } from "../addons";
import { loadOptions } from "../config";
import { DEFAULT_PRICES } from "../estimate";

/**
 * fix/ai-items (대표 12/02: "가구 렌탈 2,000엔~26,000엔" 처럼 폭만 말하지 말고 품목마다의 값을 안내).
 * 추가렌탈·가구렌탈의 품목과 1개 값의 표. 품목·이름은 config/intake-options.json 의 addonGroups (신청서와 같은 것),
 * 값은 estimate.ts DEFAULT_PRICES.addons (신청서·견적의 처음 값 = 대표의 표). 여기서 값을 새로 적지 않는다.
 * FAQ(content/ai/faq-ko.md)의 {{ITEM_PRICES}} 자리를 이 표의 줄로 채운다 (knowledge.ts fillFaq).
 */

/** FAQ 안의 품목 목록의 자리. 앱이 추가렌탈·가구렌탈의 목록 두 줄로 바꾼다 */
export const ITEM_PRICES_MARK = "{{ITEM_PRICES}}";
const ITEM_PRICES_MARK_RE = /\{\{\s*ITEM_PRICES\s*\}\}/gi;

/** FAQ 의 세금·상담의 한마디 (combo.ts TAX_NOTE 와 같은 글. FAQ 의 모든 금액 줄의 끝) */
export const ITEM_TAX_NOTE = "세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";

export type CatalogItem = {
  id: string;
  /** 신청서의 이름 그대로 ("TV (32인치)") */
  label: string;
  /** 1개(1세트) 값, 세금 별도. null = 상담 (에어컨) */
  price: number | null;
  /** 함께 고를 품목 (전기담요 → "침대와 함께") */
  with?: string;
  overlap: boolean;
};
export type CatalogGroup = { id: "extra_rental" | "furniture"; head: string; items: CatalogItem[] };

const HEAD: Record<string, string> = { extra_rental: "추가렌탈 목록", furniture: "가구렌탈 목록" };

const toItem = (it: AddonItem): CatalogItem => ({
  id: it.id,
  label: it.label,
  price: Object.hasOwn(DEFAULT_PRICES.addons, it.id) ? (DEFAULT_PRICES.addons[it.id] ?? null) : null,
  ...(it.requires?.note ? { with: it.requires.note } : {}),
  overlap: !!it.overlap,
});

let cache: CatalogGroup[] | null = null;
/** 신청서의 차례. 추가렌탈·가구렌탈 두 무리 (설정에 없는 무리는 넣지 않는다) */
export function itemCatalog(): CatalogGroup[] {
  if (!cache) {
    const groups: AddonGroup[] = loadOptions().addonGroups;
    cache = groups
      .filter((g) => g.id === "extra_rental" || g.id === "furniture")
      .map((g) => ({ id: g.id as CatalogGroup["id"], head: HEAD[g.id], items: g.items.map(toItem) }));
  }
  return cache;
}

export function catalogItem(id: string): CatalogItem | undefined {
  for (const g of itemCatalog()) {
    const hit = g.items.find((x) => x.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/** 금액의 글 ("4,000엔". 상담은 "상담") */
export const priceText = (p: number | null) => (p === null ? "상담" : `${p.toLocaleString("en-US")}엔`);
/** 목록의 한 품목 ("전기담요 (싱글용, 침대와 함께) 5,000엔"·"에어컨 상담") */
export function itemPhrase(it: CatalogItem): string {
  const label = it.with ? (it.label.endsWith(")") ? `${it.label.slice(0, -1)}, ${it.with})` : `${it.label} (${it.with})`) : it.label;
  return `${label} ${priceText(it.price)}`;
}

/** FAQ 의 목록 두 줄 ("- 추가렌탈 목록: …", "- 가구렌탈 목록: …") */
export function itemPriceLines(): string[] {
  return itemCatalog().map((g) => {
    const list = g.items.map(itemPhrase).join(", ");
    const tail =
      g.id === "furniture"
        ? "이며, 가구렌탈은 가전렌탈과 함께 신청하실 때만 고를 수 있습니다."
        : "이며, 목록에 없는 가전은 신청서에 적어 주시면 담당자가 확인 후 안내드립니다.";
    const unit = g.id === "furniture" ? "1개·1세트" : "1개";
    return `- ${g.head}: ${g.head.replace(/ 목록$/, "")}(1년, ${unit})의 안내 기준 금액은 ${list}${tail} ${ITEM_TAX_NOTE}`;
  });
}

/** FAQ 의 {{ITEM_PRICES}} 를 목록의 줄로 (자리가 없으면 그대로) */
export function fillItemPrices(faq: string): string {
  return faq.replace(ITEM_PRICES_MARK_RE, () => itemPriceLines().join("\n"));
}

/** FAQ 의 항목이 이 표에서 만든 목록의 줄인가 ("추가렌탈 목록: …"·"가구렌탈 목록: …"). 손으로 적은 줄의 시험은 이 줄을 뺀다 */
export function isItemListEntry(entry: string): boolean {
  return itemCatalog().some((g) => entry.startsWith(`${g.head}:`));
}
