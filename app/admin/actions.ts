"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ADMIN_COOKIE, clientSource, ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { adminCookieOptions } from "@/src/lib/cookie";
import { BANK_FIELDS, saveBank } from "@/src/lib/bank";
import { saveTerms } from "@/src/lib/confirm-terms";
import { unlinkKakao } from "@/src/lib/kakao-link";
import { linkByAdminSelectedSighting } from "@/src/lib/kakao-candidates";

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
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message };
  return {
    seq: prev.seq + 1,
    ok: true,
    message: res.proposed
      ? "배송일을 골랐습니다. 아래 '카톡 안내 문구'(배송일 확인 요청)를 복사해 보내 주세요. 고객이 확정하면 캘린더에 들어갑니다."
      : "승인했습니다. 캘린더에 일정을 넣었습니다.",
  };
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

/** 상세 화면의 '카카오 연결'. 대표 로그인이 먼저고, 목록에는 user_hash 지문만 전달된다. */
export async function linkKakaoFromSighting(id: string, displayToken: string): Promise<{ ok: boolean; message: string }> {
  await requireAdminOrRedirect();
  const { svc, db, consent } = await ctx();
  const r = await linkByAdminSelectedSighting(db, String(displayToken), String(id), consent.privacy.version, new Date());
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  if (r.ok) {
    if (!r.already) await svc.logEvent(r.applicationId, "admin", "kakao_linked", { via: "admin" });
    return { ok: true, message: r.already ? "이미 연결되어 있습니다." : "카카오톡을 연결했습니다." };
  }
  const message =
    r.reason === "NO_SIGHTING"
      ? "최근 상담 목록이 오래되었거나 없습니다. 새로고침해 주세요."
      : r.reason === "TAKEN"
        ? "다른 카카오톡이 먼저 연결했습니다. 새로고침해 주세요."
        : r.reason === "NEED_CONSENT"
          ? "고객이 새 개인정보 동의를 먼저 해야 연결할 수 있습니다."
          : "연결할 수 없습니다. 새로고침해 주세요.";
  return { ok: false, message };
}

/** 대표가 잘못 고른 연결을 되돌린다. 고객의 '연결 해제' 와 같은 한 행 삭제 경로를 쓴다 */
export async function unlinkKakaoAsAdmin(id: string): Promise<{ ok: boolean; message: string }> {
  await requireAdminOrRedirect();
  const { svc, db } = await ctx();
  const done = await unlinkKakao(db, String(id));
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  if (done) await svc.logEvent(String(id), "admin", "kakao_unlinked", { via: "admin" });
  return { ok: true, message: done ? "카카오톡 연결을 해제했습니다." : "연결된 카카오톡이 없습니다." };
}

export type CloseState = { seq: number; ok: boolean; message?: string };

/** 고객의 취소 요청을 승인 → 취소 성립, 일정 삭제 */
export async function approveCancel(prev: CloseState, fd: FormData): Promise<CloseState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  // 취소 수수료 (엔). 대표가 매번 넣는다 (0 도 됨). 폼에 칸이 없으면(수수료 없는 취소) null
  const rawFee = fd.get("feeAmount");
  let fee: number | null = null;
  if (rawFee !== null) {
    const t = String(rawFee).replace(/[,\s]/g, "");
    if (!/^\d{1,8}$/.test(t)) return { seq: prev.seq + 1, ok: false, message: "취소 수수료를 0 이상의 숫자(엔)로 넣어 주세요. 없으면 0." };
    fee = Number(t);
  }
  const res = await svc.approveCancel(id, Number(fd.get("version")), {}, fee);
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
  const res = await svc.saveEstimate(id, Number(fd.get("expectedVersion")), { tier: String(fd.get("tier") ?? ""), ...(fd.has("term") ? { term: String(fd.get("term")) } : {}), lines });
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  return res.ok
    ? { seq: prev.seq + 1, ok: true, message: `견적 v${res.version} 을 보냈습니다. 아래 '카톡 안내 문구' 를 복사해 고객의 카카오톡 채팅방에 붙여 주세요.` }
    : { seq: prev.seq + 1, ok: false, message: res.message };
}

export type StepState = { seq: number; ok: boolean; message?: string };

const yenNum = (v: FormDataEntryValue | null) => {
  const t = String(v ?? "").replace(/[,\s]/g, "");
  return /^\d{1,8}$/.test(t) ? Number(t) : NaN;
};

/** 입금 확인 (금액·날짜·메모). 관리 화면에서만 (시트에서는 바꾸지 않는다) */
export async function confirmPaymentAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const res = await svc.confirmPayment(id, {
    expectedVersion: Number(fd.get("version")),
    amount: yenNum(fd.get("amount")),
    paidOn: String(fd.get("paidOn") ?? ""),
    note: String(fd.get("note") ?? ""),
  });
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message };
  return { seq: prev.seq + 1, ok: true, message: res.already ? "이미 입금 확인한 신청입니다." : "입금을 확인했습니다. 캘린더의 [미입금] 표시를 걷었습니다." };
}

/** 납품 완료 · 거래 완료 · 환불 완료 (step 으로 고른다) */
export async function stepAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const version = Number(fd.get("version"));
  const step = String(fd.get("step") ?? "");
  const res =
    step === "delivered"
      ? await svc.markDelivered(id, version)
      : step === "completed"
        ? await svc.markCompleted(id, version)
        : step === "refunded"
          ? await svc.markRefunded(id, version)
          : ({ ok: false, message: "알 수 없는 처리입니다." } as const);
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  const done: Record<string, string> = { delivered: "납품 완료로 했습니다.", completed: "거래 완료로 했습니다.", refunded: "환불 완료로 했습니다." };
  return res.ok ? { seq: prev.seq + 1, ok: true, message: done[step] } : { seq: prev.seq + 1, ok: false, message: res.message };
}

/** 입금 계좌 (설정) */
export async function saveBankAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const res = await saveBank(
    db,
    Object.fromEntries(BANK_FIELDS.map((k) => [k, fd.get(k)])),
    new Date(),
  );
  revalidatePath("/admin/settings");
  return res.ok ? { seq: prev.seq + 1, ok: true, message: "저장했습니다." } : { seq: prev.seq + 1, ok: false, message: res.message };
}

/** 배송일 확정 때 고객이 동의하는 취소·변경 조건 (수수료·문구). 바꾸면 판이 바뀌고, 이미 확정한 고객의 조건은 그대로 */
export async function saveTermsAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const res = await saveTerms(
    db,
    { cancelFeeYen: fd.get("cancelFeeYen"), feeTaxExcluded: fd.get("feeTaxExcluded") === "yes", lines: String(fd.get("lines") ?? "") },
    new Date(),
  );
  revalidatePath("/admin/settings");
  return res.ok
    ? { seq: prev.seq + 1, ok: true, message: `저장했습니다 (판 ${res.terms.version}). 이제부터 확정하는 고객에게 이 조건이 보입니다.` }
    : { seq: prev.seq + 1, ok: false, message: res.message };
}

/** 회수일 (대표가 넣는다. 비우면 '배송일 + 렌탈 기간' 의 어림으로) */
export async function savePickupAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const raw = String(fd.get("pickupDate") ?? "").trim();
  const res = await svc.setPickupDate(id, Number(fd.get("version")), fd.get("clear") === "yes" || raw === "" ? null : raw);
  revalidatePath(`/admin/${id}`);
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message };
  return { seq: prev.seq + 1, ok: true, message: res.changed ? "회수일을 저장했습니다. 캘린더·고객 화면·시트에 나갑니다." : "바뀐 것이 없습니다." };
}

/** 렌탈 종료 선택 확정 (대표 승인) / 되돌려 고객이 다시 고르게 하기 */
export async function decideRentalEndAction(prev: StepState, fd: FormData): Promise<StepState> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const id = String(fd.get("id") ?? "");
  const decision = String(fd.get("decision") ?? "");
  const res = await svc.decideRentalEnd(id, Number(fd.get("version")), decision === "approve" ? "approve" : "decline", String(fd.get("note") ?? ""));
  revalidatePath("/admin/rental-end");
  revalidatePath(`/admin/${id}`);
  return res.ok
    ? { seq: prev.seq + 1, ok: true, message: decision === "approve" ? "종료 선택을 확정했습니다." : "되돌렸습니다. 고객이 다시 고를 수 있습니다." }
    : { seq: prev.seq + 1, ok: false, message: res.message };
}

/** 11개월 알림을 보냈다는 표시 */
export async function toggleRentalEndContact(id: string, version: number, contacted: boolean): Promise<{ ok: boolean; message: string }> {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const res = await svc.markRentalEndContacted(id, version, contacted);
  revalidatePath("/admin/rental-end");
  revalidatePath(`/admin/${id}`);
  return res.ok ? { ok: true, message: contacted ? "알림 문구를 보냈다고 기록했습니다." : "알림 기록을 지웠습니다." } : { ok: false, message: res.message };
}
