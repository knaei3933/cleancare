import type { Db } from "./db";
import type { Tier } from "./estimate";

/**
 * 제휴 부동산 (대표가 2026-12-02 에 보낸 목록, 이 순서). 신청서 "이용 부동산" 드롭다운의 처음 목록이다.
 * 공개 저장소이므로 회사 이름만 적는다 (담당자·전화·카카오 ID·URL 은 넣지 않는다).
 * 대표는 그 뒤에도 /admin/agencies 에서 더하고 지우고, 제휴 표시(is_partner)를 바꿀 수 있다 (목록의 원본은 DB 의 real_estate_agencies).
 */
export const PARTNER_AGENCIES = [
  "타이코부동산",
  "MK부동산",
  "하우버부동산",
  "아주르부동산",
  "민트부동산",
  "상선부동산",
  "데자이아부동산",
] as const;

/** 한 번만 넣었다는 표시 (app_seeds.key). 목록을 다시 넣어야 할 때는 새 key 로 */
export const PARTNER_AGENCIES_SEED_KEY = "partner_agencies_20261202";
/** 제휴 표시를 처음 한 번 맞췄다는 표시 (is_partner 열이 생긴 때. 7곳의 이름만 true) */
export const PARTNER_FLAG_SEED_KEY = "partner_flag_20261202";

/** app_seeds 에 key 를 넣는다. 이미 있으면 false (이미 돌았음) */
async function markOnce(tx: Db, key: string, now: Date): Promise<boolean> {
  const rows = await tx.query("insert into app_seeds (key, applied_at) values ($1, $2) on conflict (key) do nothing returning key", [key, now]);
  return rows.length > 0;
}

/**
 * 제휴 부동산을 목록에 넣고 제휴 표시를 단다. migrate() 안에서 부르며, 한 DB 에 한 번만 돈다 (app_seeds 의 표시).
 * - 같은 이름의 행이 이미 있으면 더하지 않는다. 다른 행은 지우지 않는다 (제휴 표시는 false 그대로).
 * - 7곳은 지금 목록의 맨 앞에 이 순서로 온다 (sort_order 를 다른 행보다 작게). 이미 있던 같은 이름의 행도 이 자리로 옮긴다.
 * - 한 번 돈 뒤에는 다시 넣지 않는다 → 대표가 관리 화면에서 지운 이름·바꾼 표시는 재시작해도 돌아오지 않는다.
 * - 행 수의 상한(AGENCY_LIST_MAX)은 보지 않는다 (예전 DB 가 상한 가까이면 넘을 수 있다. 대표가 지우면 다시 더할 수 있다)
 */
export async function seedPartnerAgencies(tx: Db, now: Date = new Date()): Promise<boolean> {
  let changed = false;
  if (await markOnce(tx, PARTNER_AGENCIES_SEED_KEY, now)) {
    const [{ base }] = await tx.query<{ base: number }>("select coalesce(min(sort_order), 1)::int as base from real_estate_agencies");
    const start = Math.min(base, 1) - PARTNER_AGENCIES.length - 1;
    for (const [i, name] of PARTNER_AGENCIES.entries()) {
      await tx.query(
        "insert into real_estate_agencies (name, sort_order, created_at) values ($1, $2, $3) on conflict (name) do update set sort_order = excluded.sort_order",
        [name, start + i, now],
      );
    }
    changed = true;
  }
  if (await markOnce(tx, PARTNER_FLAG_SEED_KEY, now)) {
    await tx.query("update real_estate_agencies set is_partner = (name = any($1::text[]))", [[...PARTNER_AGENCIES]]);
    changed = true;
  }
  return changed;
}

/**
 * 견적 초안의 기본 요금 종류 (대표의 결정 2026-12-02).
 * - 제휴 표시가 있는 부동산을 고른 신청: 제휴. 후기 할인을 희망하면 제휴＋후기
 * - 기타 (직접 입력)·부동산 없이 직접 신청·제휴 표시가 없는 부동산: 비제휴 (후기 할인은 제휴 고객만. 비제휴에는 후기 할인이 없다)
 * 제휴인지는 저장된 이름이 지금의 제휴 이름(partners)에 있는지로 본다 (신청에는 이름만 저장한다).
 * 값(엔)은 정하지 않는다: 그 종류의 값은 가격 설정(loadPrices → termPrices)에서.
 */
export function baseTierOf(d: { realEstateVia: string; realEstateAgency: string; wantsDiscount: boolean }, partners: readonly string[]): Tier {
  if (d.realEstateVia !== "agency" || !partners.includes(d.realEstateAgency)) return "non_affiliate";
  return d.wantsDiscount ? "affiliate_review" : "affiliate";
}
