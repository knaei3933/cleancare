"use server";

import { redirect } from "next/navigation";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";

/** [연결하기]: 카카오 로그인(동의 항목 talk_message)으로 보낸다 */
export async function connectKakaoNotifyAction(): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const url = await kakaoNotify.startConnect();
  redirect(url ?? "/admin/kakao-notify?r=not_configured");
}

export async function testKakaoNotifyAction(): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const r = await kakaoNotify.sendTest();
  redirect(`/admin/kakao-notify?r=${r.ok ? "test_ok" : "test_failed"}`);
}

export async function disconnectKakaoNotifyAction(): Promise<void> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  await kakaoNotify.disconnect();
  redirect("/admin/kakao-notify?r=disconnected");
}
