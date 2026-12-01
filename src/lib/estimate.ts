import type { Db } from "./db";
import type { IntakeOptions } from "./config";
import type { ApplicationData } from "./validation";
import { stripControl } from "./text";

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

export type PriceSettings = {
  /** 소비세 (%) */
  taxRatePercent: number;
  /** 기본 가전렌탈 1년 (세금 별도). 기본 가전·희망 가전·배송·설치·회수 포함 */
  base: Record<Tier, number>;
  /** 용량 업 (기본품 대체 추가금) */
  upgradeWasher: number;
  upgradeFridge: number;
  /** 바닥 보호 시트(카펫) 6~10조 — 가격표는 조 수마다 다르다. 처음 값은 6조 */
  floorSheet: number;
  /** 자전거 — 가격표는 인치마다 다르다. 처음 값은 20인치 */
  bicycle: number;
};

export const DEFAULT_PRICES: PriceSettings = {
  taxRatePercent: 10,
  base: { non_affiliate: 45000, affiliate: 40000, affiliate_review: 38000 },
  upgradeWasher: 7000,
  upgradeFridge: 7000,
  floorSheet: 12000,
  bicycle: 10000,
};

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
 * - 기본 요금: 할인을 희망하면 제휴＋후기, 아니면 비제휴 (대표가 바꾼다). 서비스 종류가 '기타'면 0 + 확인
 * - 기본 가전 4종·희망 가전(최대 4개)은 기본 요금에 포함 (이중 청구 금지)
 * - 용량 업 희망: 세탁기·냉장고 각 줄 (이벤트 적용 여부는 대표가 확인)
 * - 바닥 보호 시트·자전거: 크기에 따라 다르므로 처음 값 + 확인
 * - 추가 가전·렌탈 가구·기타 추가(고객이 글로 적은 것): 0 + 확인 (대표가 금액을 넣는다)
 */
export function draftEstimate(d: ApplicationData, opts: IntakeOptions, p: PriceSettings): { tier: Tier; lines: EstimateLine[] } {
  const tier: Tier = d.wantsDiscount ? "affiliate_review" : "non_affiliate";
  const lines: EstimateLine[] = [];
  const label = (s: string) => clip(s.replace(/\s+/g, " ").trim());
  if (d.serviceType === "fighting_rental") {
    lines.push({ label: baseLabel(tier), amount: p.base[tier] });
  } else {
    const svc = opts.serviceTypes.find((s) => s.id === d.serviceType)?.label ?? d.serviceType;
    lines.push({ label: label(`서비스: ${svc}`), amount: 0, check: true });
  }
  if (d.wantsUpgrade) {
    lines.push({ label: "용량 업: 세탁기 6~7kg", amount: p.upgradeWasher, check: true });
    lines.push({ label: "용량 업: 냉장고 140~170L", amount: p.upgradeFridge, check: true });
  }
  if (d.floorSheet && d.floorSheet !== "none") {
    const fs = opts.floorSheet.find((x) => x.id === d.floorSheet)?.label ?? d.floorSheet;
    lines.push({ label: label(`바닥 보호 시트 ${fs}`), amount: p.floorSheet, check: true });
  }
  if (d.bicycle) lines.push({ label: "자전거 렌탈", amount: p.bicycle, check: true });
  if (d.extraAppliances) lines.push({ label: label(`추가 가전: ${d.extraAppliances}`), amount: 0, check: true });
  if (d.rentalFurniture) lines.push({ label: label(`렌탈 가구: ${d.rentalFurniture}`), amount: 0, check: true });
  if (d.otherExtras) lines.push({ label: label(`기타 추가: ${d.otherExtras}`), amount: 0, check: true });
  return { tier, lines };
}

export function baseLabel(tier: Tier): string {
  return `기본 가전렌탈 1년 (${TIER_LABEL[tier]}) — 기본 가전 4종·희망 가전·배송·설치·회수 포함`;
}

function clip(s: string): string {
  return s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s;
}

export type EstimateInput = { tier: string; lines: { label: unknown; amount: unknown; check?: unknown }[] };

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

/** 저장된 값에서 모양이 맞는 것만 쓰고, 나머지는 처음 값 */
export function mergePrices(v: unknown): PriceSettings {
  const p = structuredClone(DEFAULT_PRICES);
  if (!v || typeof v !== "object") return p;
  const o = v as Record<string, unknown>;
  const ok = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= AMOUNT_MAX;
  if (ok(o.taxRatePercent) && o.taxRatePercent <= 100) p.taxRatePercent = o.taxRatePercent;
  const base = (o.base ?? {}) as Record<string, unknown>;
  for (const t of TIERS) if (ok(base[t])) p.base[t] = base[t];
  for (const k of ["upgradeWasher", "upgradeFridge", "floorSheet", "bicycle"] as const) if (ok(o[k])) p[k] = o[k];
  return p;
}

export const PRICE_FIELDS: { key: string; label: string; max: number }[] = [
  { key: "base.non_affiliate", label: "기본 가전렌탈 1년 · 비제휴", max: AMOUNT_MAX },
  { key: "base.affiliate", label: "기본 가전렌탈 1년 · 제휴 부동산", max: AMOUNT_MAX },
  { key: "base.affiliate_review", label: "기본 가전렌탈 1년 · 제휴 부동산＋후기", max: AMOUNT_MAX },
  { key: "upgradeWasher", label: "용량 업: 세탁기 6~7kg", max: AMOUNT_MAX },
  { key: "upgradeFridge", label: "용량 업: 냉장고 140~170L", max: AMOUNT_MAX },
  { key: "floorSheet", label: "바닥 보호 시트 (처음 값)", max: AMOUNT_MAX },
  { key: "bicycle", label: "자전거 (처음 값)", max: AMOUNT_MAX },
  { key: "taxRatePercent", label: "소비세 (%)", max: 100 },
];

export function readPriceField(p: PriceSettings, key: string): number {
  if (key.startsWith("base.")) return p.base[key.slice(5) as Tier];
  return (p as unknown as Record<string, number>)[key];
}

/** 관리 화면의 폼 → 설정. 하나라도 틀리면 저장하지 않는다 */
export function parsePriceForm(get: (k: string) => unknown): { ok: true; value: PriceSettings } | { ok: false; message: string } {
  const p = structuredClone(DEFAULT_PRICES);
  for (const f of PRICE_FIELDS) {
    const v = get(f.key);
    const s = typeof v === "string" ? v.replace(/[,\s엔円%]/g, "") : "";
    if (!/^\d{1,8}$/.test(s) || Number(s) > f.max) return { ok: false, message: `'${f.label}'는 0 이상 ${f.max.toLocaleString("ja-JP")} 이하의 정수로 적어 주세요.` };
    const n = Number(s);
    if (f.key.startsWith("base.")) p.base[f.key.slice(5) as Tier] = n;
    else (p as unknown as Record<string, number>)[f.key] = n;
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
