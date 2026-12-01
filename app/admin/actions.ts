"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ADMIN_COOKIE, clientSource, ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { adminCookieOptions } from "@/src/lib/cookie";

export async function login(_prev: { error?: string }, fd: FormData): Promise<{ error?: string }> {
  const { auth } = await ctx();
  const s = await auth.login(String(fd.get("username") ?? ""), String(fd.get("password") ?? ""), await clientSource());
  if (!s.ok) {
    if (s.reason === "LOCKED") {
      const min = Math.ceil(s.retryAfterMs / 60000);
      return s.scope === "account"
        ? { error: `이 아이디로 여러 곳에서 너무 많이 틀려서 잠시 로그인할 수 없습니다 (모든 기기). 약 ${min}분 뒤에 다시 해 주세요.` }
        : { error: `여러 번 틀려서 이 기기에서는 잠시 로그인할 수 없습니다. 약 ${min}분 뒤에 다시 해 주세요.` };
    }
    if (s.reason === "DISABLED") return { error: "관리자 계정이 설정되지 않았습니다. README 의 ADMIN_USERNAME·ADMIN_PASSWORD_HASH 설정을 확인해 주세요." };
    return { error: "아이디 또는 비밀번호가 맞지 않습니다. 같은 기기에서 여러 번 틀리면 잠시 잠깁니다." };
  }
  (await cookies()).set(ADMIN_COOKIE, s.token, adminCookieOptions(process.env, s.expiresAt));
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

export async function reissueLink(id: string): Promise<{ token: string | null }> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const token = await svc.reissueToken(String(id));
  revalidatePath(`/admin/${id}`);
  return { token };
}

export type CloseState = { seq: number; ok: boolean; message?: string };

/** 고객의 취소 요청을 승인 → 취소 성립, 일정 삭제 */
export async function approveCancel(prev: CloseState, fd: FormData): Promise<CloseState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const res = await svc.approveCancel(id, Number(fd.get("version")));
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  return res.ok ? { seq: prev.seq + 1, ok: true, message: "취소를 승인했습니다. 캘린더 일정이 있었다면 지웠습니다." } : { seq: prev.seq + 1, ok: false, message: res.message };
}

/** 거절 (코멘트 필수, 고객 링크 화면에 보임) */
export async function reject(prev: CloseState, fd: FormData): Promise<CloseState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const res = await svc.reject(id, Number(fd.get("version")), String(fd.get("comment") ?? ""));
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  return res.ok ? { seq: prev.seq + 1, ok: true, message: "거절했습니다. 고객의 링크 화면에 코멘트가 보입니다." } : { seq: prev.seq + 1, ok: false, message: res.message };
}

export type EstimateState = { seq: number; ok: boolean; message?: string };

/** 견적 보내기 (처음 또는 고침). 줄은 JSON 한 칸으로 받는다 (크기 제한) */
export async function saveEstimateAction(prev: EstimateState, fd: FormData): Promise<EstimateState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const rawLines = String(fd.get("lines") ?? "");
  let lines: unknown;
  try {
    lines = rawLines.length <= 20_000 ? JSON.parse(rawLines) : null;
  } catch {
    lines = null;
  }
  if (!Array.isArray(lines)) return { seq: prev.seq + 1, ok: false, message: "견적의 줄을 읽지 못했습니다. 새로고침한 뒤 다시 해 주세요." };
  const res = await svc.saveEstimate(id, Number(fd.get("expectedVersion")), { tier: String(fd.get("tier") ?? ""), lines });
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  return res.ok
    ? { seq: prev.seq + 1, ok: true, message: `견적 v${res.version} 을 보냈습니다. 고객이 내 신청 링크에서 확인하고 동의하면 승인할 수 있습니다. 카카오톡으로 알려 주세요.` }
    : { seq: prev.seq + 1, ok: false, message: res.message };
}
