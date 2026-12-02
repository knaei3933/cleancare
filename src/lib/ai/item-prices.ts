import { addonPriceForTerm, extensionPrice, type AddonGroup, type AddonItem } from "../addons";
import { loadOptions } from "../config";
import { DEFAULT_PRICES, readPriceField, type PriceSettings } from "../estimate";

/**
 * fix/ai-items (대표 12/02: "가구 렌탈 2,000엔~26,000엔" 처럼 폭만 말하지 말고 품목마다의 값을 안내).
 * 추가렌탈·가구렌탈의 품목과 1개 값의 표. 품목·이름은 config/intake-options.json 의 addonGroups (신청서와 같은 것),
 * 값은 신청서·견적과 같은 가격 설정 (REVIEW-ai-items M1: loadPrices(db) = /admin/prices 의 값, 못 읽으면 DEFAULT_PRICES. ai/prices.ts).
 * 여기서 값을 새로 적지 않는다. 값은 부를 때마다 인자로 받는다 (품목의 모양만 기억한다).
 * FAQ(content/ai/faq-ko.md)의 {{ITEM_PRICES}} 자리를 이 표의 줄로, {{PRICE:…}} 자리를 그 값으로 채운다 (knowledge.ts fillFaq).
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
type Addons = PriceSettings["addons"];

const HEAD: Record<string, string> = { extra_rental: "추가렌탈 목록", furniture: "가구렌탈 목록" };

/** 품목의 모양 (설정 파일에서. 값은 넣지 않는다) */
let shape: { id: CatalogGroup["id"]; head: string; items: AddonItem[] }[] | null = null;
function groups() {
  if (!shape) {
    const gs: AddonGroup[] = loadOptions().addonGroups;
    shape = gs.filter((g) => g.id === "extra_rental" || g.id === "furniture").map((g) => ({ id: g.id as CatalogGroup["id"], head: HEAD[g.id], items: g.items }));
  }
  return shape;
}

const priceOf = (addons: Addons, id: string): number | null => (Object.hasOwn(addons, id) ? (addons[id] ?? null) : null);

/** 신청서의 차례. 추가렌탈·가구렌탈 두 무리 (설정에 없는 무리는 넣지 않는다). addons = 그때의 가격 설정의 값 */
export function itemCatalog(addons: Addons = DEFAULT_PRICES.addons): CatalogGroup[] {
  return groups().map((g) => ({
    id: g.id,
    head: g.head,
    items: g.items.map((it) => ({ id: it.id, label: it.label, price: priceOf(addons, it.id), ...(it.requires?.note ? { with: it.requires.note } : {}), overlap: !!it.overlap })),
  }));
}

export function catalogItem(id: string, addons: Addons = DEFAULT_PRICES.addons): CatalogItem | undefined {
  for (const g of itemCatalog(addons)) {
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
export function itemPriceLines(addons: Addons = DEFAULT_PRICES.addons): string[] {
  return itemCatalog(addons).map((g) => {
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
export function fillItemPrices(faq: string, addons: Addons = DEFAULT_PRICES.addons): string {
  return faq.replace(ITEM_PRICES_MARK_RE, () => itemPriceLines(addons).join("\n"));
}

/**
 * REVIEW-ai-items M1: FAQ 의 손으로 적은 문장 속 금액의 자리. {{PRICE:<키>}} → "4,000엔" (null = "상담").
 * 키는 /admin/prices 의 칸 이름 (estimate.ts readPriceField: addon.<id> · term.<기간>.base.<종류> · term.<기간>.upgradeWasher … · floorSheet · bicycle · taxRatePercent)
 * 와 가구의 폭 furniture.min · furniture.max (함께 고를 품목(방석·전기담요)과 상담은 빼고).
 * 뒤에 :tax 를 붙이면 세금 포함 금액 (1엔 미만 버림, 견적과 같은 계산), :pct 는 "10%" 의 모양.
 * 대표 12/02: :ext1y·:ext6m·:ext1m 은 그 값(1년 값)의 연장 요금 (80%·50%·1개월 10%), :y2 는 처음부터 2년의 값 (150%) — addons.ts 에서 계산 (1엔 미만 버림).
 * 모르는 키는 바꾸지 않는다 → 중괄호가 남은 줄은 손님에게 보내지 않는다 (LEFTOVER_MARK_RE).
 */
const PRICE_SLOT_RE = /\{\{\s*PRICE:([A-Za-z0-9_.]+)(?::(tax|pct|ext1y|ext6m|ext1m|y2))?\s*\}\}/g;

function slotValue(p: PriceSettings, key: string): number | null | undefined {
  if (key === "furniture.min" || key === "furniture.max") {
    const g = groups().find((x) => x.id === "furniture");
    const vals = (g?.items ?? []).filter((it) => !it.requires).map((it) => priceOf(p.addons, it.id)).filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    return key === "furniture.min" ? Math.min(...vals) : Math.max(...vals);
  }
  if (/^addon\.[a-z0-9_]+$/.test(key) || /^term\.[a-z0-9_]+\.(base\.[a-z_]+|upgradeWasher|upgradeFridge)$/.test(key) || ["floorSheet", "bicycle", "taxRatePercent"].includes(key)) {
    const v = readPriceField(p, key);
    return typeof v === "number" || v === null ? v : undefined;
  }
  return undefined;
}

export function fillPriceSlots(faq: string, p: PriceSettings = DEFAULT_PRICES): string {
  return faq.replace(PRICE_SLOT_RE, (whole, key: string, mod?: string) => {
    const v = slotValue(p, key);
    if (v === undefined) return whole;
    if (mod === "pct") return v === null ? whole : `${v}%`;
    if (v === null) return "상담";
    if (mod === "ext1y" || mod === "ext6m" || mod === "ext1m") return priceText(extensionPrice(v, mod.slice(3) as "1y" | "6m" | "1m") ?? 0);
    if (mod === "y2") return priceText(addonPriceForTerm(v, "2y") ?? 0);
    return priceText(mod === "tax" ? v + Math.floor((v * p.taxRatePercent) / 100) : v);
  });
}

/** FAQ 의 항목이 이 표에서 만든 목록의 줄인가 ("추가렌탈 목록: …"·"가구렌탈 목록: …"). 손으로 적은 줄의 시험은 이 줄을 뺀다 */
export function isItemListEntry(entry: string): boolean {
  return groups().some((g) => entry.startsWith(`${g.head}:`));
}
