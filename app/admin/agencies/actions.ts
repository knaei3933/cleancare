"use server";

import { revalidatePath } from "next/cache";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { addAgency, removeAgency, setAgencyPartner } from "@/src/lib/agencies";

export type AgencyState = { seq: number; ok: boolean; message?: string };

export async function addAgencyAction(prev: AgencyState, fd: FormData): Promise<AgencyState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const name = fd.get("name");
  const r = await addAgency(db, typeof name === "string" ? name.slice(0, 1000) : "", fd.get("partner") === "yes");
  revalidatePath("/admin/agencies");
  return r.ok ? { seq: prev.seq + 1, ok: true, message: "목록에 넣었습니다. 신청서의 드롭다운에 바로 나옵니다." } : { seq: prev.seq + 1, ok: false, message: r.message };
}

export async function removeAgencyAction(prev: AgencyState, fd: FormData): Promise<AgencyState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const r = await removeAgency(db, Number(fd.get("id")));
  revalidatePath("/admin/agencies");
  return r.ok ? { seq: prev.seq + 1, ok: true, message: "목록에서 지웠습니다. 이미 들어온 신청의 부동산 이름은 그대로 남습니다." } : { seq: prev.seq + 1, ok: false, message: r.message };
}

/** 제휴 표시 바꾸기 (partner=yes → 제휴, 그 밖 → 비제휴) */
export async function setPartnerAction(prev: AgencyState, fd: FormData): Promise<AgencyState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const partner = fd.get("partner") === "yes";
  const r = await setAgencyPartner(db, Number(fd.get("id")), partner);
  revalidatePath("/admin/agencies");
  return r.ok
    ? {
        seq: prev.seq + 1,
        ok: true,
        message: partner
          ? "제휴로 바꿨습니다. 이 부동산을 고른 신청은 아직 보내지 않은 견적의 초안부터 제휴 요금입니다."
          : "비제휴로 바꿨습니다. 이 부동산을 고른 신청은 아직 보내지 않은 견적의 초안부터 비제휴 요금입니다.",
      }
    : { seq: prev.seq + 1, ok: false, message: r.message };
}
