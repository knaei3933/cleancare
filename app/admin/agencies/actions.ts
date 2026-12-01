"use server";

import { revalidatePath } from "next/cache";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { addAgency, removeAgency } from "@/src/lib/agencies";

export type AgencyState = { seq: number; ok: boolean; message?: string };

export async function addAgencyAction(prev: AgencyState, fd: FormData): Promise<AgencyState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const name = fd.get("name");
  const r = await addAgency(db, typeof name === "string" ? name.slice(0, 1000) : "");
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
