import type { Db } from "./db";
import { stripControl } from "./text";

/**
 * 신청서의 "이용 부동산" 드롭다운에 보이는 부동산 목록. 대표가 관리 화면(/admin/agencies)에서 더하고 지운다.
 * 신청에는 고른 "이름"을 그대로 저장하므로, 목록에서 지워도 예전 신청의 값은 남는다.
 */
export const AGENCY_NAME_MAX = 100;
export const AGENCY_LIST_MAX = 200;

export type Agency = { id: number; name: string };

/** 이름 정리: 제어 문자를 빼고, 빈칸을 하나로, 앞뒤를 뗀다 */
export function cleanAgencyName(raw: string): string {
  return stripControl(raw.replace(/\s+/g, " ")).trim();
}

export async function listAgencies(db: Db): Promise<Agency[]> {
  const rows = await db.query<{ id: string | number; name: string }>("select id, name from real_estate_agencies order by sort_order, id");
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export async function agencyNames(db: Db): Promise<string[]> {
  return (await listAgencies(db)).map((a) => a.name);
}

export type AgencyResult = { ok: true } | { ok: false; message: string };

export async function addAgency(db: Db, raw: string): Promise<AgencyResult> {
  const name = cleanAgencyName(raw);
  if (!name) return { ok: false, message: "부동산 이름을 적어 주세요." };
  if (name.length > AGENCY_NAME_MAX) return { ok: false, message: `이름은 ${AGENCY_NAME_MAX}자 이내로 적어 주세요.` };
  if (name.startsWith("__")) return { ok: false, message: "이름은 밑줄 두 개(__)로 시작할 수 없습니다." };
  return db.transaction(async (tx): Promise<AgencyResult> => {
    const [{ n }] = await tx.query<{ n: number }>("select count(*)::int as n from real_estate_agencies");
    if (n >= AGENCY_LIST_MAX) return { ok: false, message: `목록은 ${AGENCY_LIST_MAX}곳까지입니다.` };
    const [hit] = await tx.query<{ id: string }>("select id from real_estate_agencies where name = $1", [name]);
    if (hit) return { ok: false, message: "이미 목록에 있습니다." };
    await tx.query(
      "insert into real_estate_agencies (name, sort_order, created_at) values ($1, (select coalesce(max(sort_order), 0) + 1 from real_estate_agencies), $2) on conflict (name) do nothing",
      [name, new Date()],
    );
    return { ok: true };
  });
}

export async function removeAgency(db: Db, id: number): Promise<AgencyResult> {
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "목록에 없는 부동산입니다." };
  const rows = await db.query<{ id: string }>("delete from real_estate_agencies where id = $1 returning id", [id]);
  return rows.length > 0 ? { ok: true } : { ok: false, message: "이미 지워졌습니다." };
}
