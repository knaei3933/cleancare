"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ADMIN_COOKIE, ctx, requireAdminOrRedirect } from "@/src/lib/server";

export async function login(_prev: { error?: string }, fd: FormData): Promise<{ error?: string }> {
  const { auth } = await ctx();
  const s = await auth.login(String(fd.get("username") ?? ""), String(fd.get("password") ?? ""));
  if (!s) return { error: "아이디 또는 비밀번호가 맞지 않습니다. 여러 번 틀리면 10분 동안 로그인할 수 없습니다." };
  (await cookies()).set(ADMIN_COOKIE, s.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: s.expiresAt,
  });
  redirect("/admin");
}

export async function logout() {
  const { auth } = await ctx();
  const jar = await cookies();
  await auth.logout(jar.get(ADMIN_COOKIE)?.value);
  jar.delete(ADMIN_COOKIE);
  redirect("/admin/login");
}

export type ApproveState = { seq: number; ok: boolean; message?: string };

export async function approve(prev: ApproveState, fd: FormData): Promise<ApproveState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const slot = String(fd.get("timeSlotId") ?? "");
  const res = await svc.approve(id, {
    expectedVersion: Number(fd.get("version")),
    deliveryDate: String(fd.get("deliveryDate") ?? ""),
    timeSlotId: slot === "" ? null : slot,
    discountApplied: fd.get("discountApplied") === "yes",
    upgradeApplied: fd.get("upgradeApplied") === "yes",
    adminNote: String(fd.get("adminNote") ?? "").trim(),
  });
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  return res.ok ? { seq: prev.seq + 1, ok: true, message: "승인했습니다. 캘린더에 일정을 넣었습니다." } : { seq: prev.seq + 1, ok: false, message: res.message };
}

export async function retryCalendar(fd: FormData) {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  await svc.retryCalendar(id);
  revalidatePath(`/admin/${id}`);
}

export async function reissueLink(id: string): Promise<{ token: string }> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const token = await svc.reissueToken(id);
  revalidatePath(`/admin/${id}`);
  return { token };
}
