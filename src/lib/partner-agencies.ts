import type { Db } from "./db";

/**
 * 제휴 부동산 (대표가 2026-12-02 에 보낸 목록, 이 순서). 신청서 "이용 부동산" 드롭다운의 처음 목록이다.
 * 공개 저장소이므로 회사 이름만 적는다 (담당자·전화·카카오 ID·URL 은 넣지 않는다).
 * 대표는 그 뒤에도 /admin/agencies 에서 더하고 지울 수 있다 (목록의 원본은 DB 의 real_estate_agencies).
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

/**
 * 제휴 부동산을 목록에 넣는다. migrate() 안에서 부르며, 한 DB 에 한 번만 돈다 (app_seeds 의 표시).
 * - 같은 이름의 행이 이미 있으면 더하지 않는다. 다른 행은 지우지 않는다.
 * - 7곳은 지금 목록의 맨 앞에 이 순서로 온다 (sort_order 를 다른 행보다 작게). 이미 있던 같은 이름의 행도 이 자리로 옮긴다.
 * - 한 번 돈 뒤에는 다시 넣지 않는다 → 대표가 관리 화면에서 지운 이름은 재시작해도 돌아오지 않는다.
 */
export async function seedPartnerAgencies(tx: Db, now: Date = new Date()): Promise<boolean> {
  const marked = await tx.query("insert into app_seeds (key, applied_at) values ($1, $2) on conflict (key) do nothing returning key", [
    PARTNER_AGENCIES_SEED_KEY,
    now,
  ]);
  if (marked.length === 0) return false;
  const [{ base }] = await tx.query<{ base: number }>("select coalesce(min(sort_order), 1)::int as base from real_estate_agencies");
  const start = Math.min(base, 1) - PARTNER_AGENCIES.length - 1;
  for (const [i, name] of PARTNER_AGENCIES.entries()) {
    await tx.query(
      "insert into real_estate_agencies (name, sort_order, created_at) values ($1, $2, $3) on conflict (name) do update set sort_order = excluded.sort_order",
      [name, start + i, now],
    );
  }
  return true;
}
