"use server";

import { redirect } from "next/navigation";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";

const back = (r: string) => redirect(`/admin/kakao-notify?r=${encodeURIComponent(r)}`);
const idOf = (fd: FormData) => {
  const v = String(fd.get("id") ?? "");
  return /^[1-9][0-9]{0,8}$/.test(v) ? Number(v) : 0;
};

/** [새 사람 연결]: 이 브라우저의 카카오 계정을 부르는 이름으로 잇는다 (대표 본인 등) */
export async function connectKakaoNotifyAction(fd: FormData): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const r = await kakaoNotify.startConnect({ label: fd.get("label") });
  if (r.ok) redirect(r.url);
  back(r.code);
}

/** [다시 연결]: 그 사람의 줄에 새 토큰 (끊겼을 때) */
export async function reconnectKakaoNotifyAction(fd: FormData): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const r = await kakaoNotify.startConnect({ recipientId: idOf(fd) });
  if (r.ok) redirect(r.url);
  back(r.code);
}

export async function testKakaoNotifyAction(fd: FormData): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const r = await kakaoNotify.sendTest(idOf(fd));
  back(r.ok ? "test_ok" : "test_failed");
}

export async function testAllKakaoNotifyAction(): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const rs = await kakaoNotify.sendTestAll();
  const ok = rs.filter((r) => r.result.ok).length;
  back(rs.length === 0 ? "test_none" : ok === rs.length ? "test_all_ok" : ok === 0 ? "test_failed" : "test_some_failed");
}

export async function disconnectKakaoNotifyAction(fd: FormData): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  await kakaoNotify.disconnect(idOf(fd));
  back("disconnected");
}

export type InviteState = { seq: number; url?: string; expiresAt?: string; error?: string };

const INVITE_ERROR: Record<string, string> = {
  bad_label: "부르는 이름을 1~20자로 적어 주세요.",
  too_many: "받는 사람이 너무 많습니다 (10명까지). 먼저 연결을 끊어 주세요.",
  too_many_invites: "열린 초대가 너무 많습니다. 쓰지 않은 초대를 거둔 뒤 다시 해 주세요.",
  not_configured: "서버에 카카오 알림 설정이 없습니다.",
};

/** [초대 링크 만들기]: 링크는 이 응답에서 한 번만 보인다 (DB 에는 해시만. 주소창·기록에 남지 않게 redirect 하지 않는다) */
export async function createInviteAction(prev: InviteState, fd: FormData): Promise<InviteState> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const r = await kakaoNotify.createInvite(fd.get("label"));
  if (!r.ok) return { seq: prev.seq + 1, error: INVITE_ERROR[r.code] ?? "초대 링크를 만들지 못했습니다." };
  return { seq: prev.seq + 1, url: r.url, expiresAt: r.expiresAt.toISOString() };
}

export async function revokeInviteAction(fd: FormData): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  await kakaoNotify.revokeInvite(idOf(fd));
  back("invite_revoked");
}
