import type { Db } from "./db";
import { stripControl } from "./text";

/**
 * 신청서의 "이용 부동산" 드롭다운에 보이는 부동산 목록. 대표가 관리 화면(/admin/agencies)에서 더하고 지운다.
 * 신청에는 고른 "이름"을 그대로 저장하므로, 목록에서 지워도 예전 신청의 값은 남는다.
 */
export const AGENCY_NAME_MAX = 100;
export const AGENCY_LIST_MAX = 200;

/** partner: 제휴 표시 (고르면 견적 초안의 기본 요금이 제휴. partner-agencies.ts baseTierOf) */
export type Agency = { id: number; name: string; partner: boolean };

/** 보이지 않는 글자: 폭 없는 빈칸·글자 방향 바꾸기 등 (REVIEW-partner-agents L2: 이것만으로 된 이름을 막는다) */
const INVISIBLE_RE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** 이름 정리: 제어 문자·보이지 않는 글자를 빼고, 빈칸을 하나로, 앞뒤를 뗀다. 목록의 이름과 신청서의 기타 이름이 같이 쓴다 */
export function cleanAgencyName(raw: string): string {
  return stripControl(raw.replace(INVISIBLE_RE, "").replace(/\s+/g, " ")).trim();
}

export async function listAgencies(db: Db): Promise<Agency[]> {
  const rows = await db.query<{ id: string | number; name: string; is_partner: boolean }>("select id, name, is_partner from real_estate_agencies order by sort_order, id");
  return rows.map((r) => ({ id: Number(r.id), name: r.name, partner: r.is_partner === true }));
}

export async function agencyNames(db: Db): Promise<string[]> {
  return (await listAgencies(db)).map((a) => a.name);
}

/** 제휴 표시가 있는 이름 (신청서의 묶음·견적 초안의 기본 요금) */
export async function partnerNames(db: Db): Promise<string[]> {
  return (await listAgencies(db)).filter((a) => a.partner).map((a) => a.name);
}

export type AgencyResult = { ok: true } | { ok: false; message: string };

export async function addAgency(db: Db, raw: string, partner = false): Promise<AgencyResult> {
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
      "insert into real_estate_agencies (name, sort_order, created_at, is_partner) values ($1, (select coalesce(max(sort_order), 0) + 1 from real_estate_agencies), $2, $3) on conflict (name) do nothing",
      [name, new Date(), partner],
    );
    return { ok: true };
  });
}

export async function removeAgency(db: Db, id: number): Promise<AgencyResult> {
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "목록에 없는 부동산입니다." };
  const rows = await db.query<{ id: string }>("delete from real_estate_agencies where id = $1 returning id", [id]);
  return rows.length > 0 ? { ok: true } : { ok: false, message: "이미 지워졌습니다." };
}

/** 제휴 표시를 바꾼다 (이미 들어온 신청·보낸 견적은 그대로. 아직 보내지 않은 견적의 초안부터 바뀐다) */
export async function setAgencyPartner(db: Db, id: number, partner: boolean): Promise<AgencyResult> {
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "목록에 없는 부동산입니다." };
  const rows = await db.query<{ id: string }>("update real_estate_agencies set is_partner = $2 where id = $1 returning id", [id, partner]);
  return rows.length > 0 ? { ok: true } : { ok: false, message: "이미 지워졌습니다." };
}
