import { cookies } from "next/headers";
import { looksLikeToken } from "./crypto";

/**
 * feat/kakao-autolink-3: 카카오 인앱 브라우저(손님 본인의 폰)에서 신청·연결한 신청을 이 기기에 기억한다.
 * - 채널 메뉴 등에서 토큰 없는 /my 로 와도 "신청을 찾을 수 없습니다" 에서 멈추지 않게 한다.
 * - 값은 손님의 원래 링크 토큰(#t= 와 같은 것). httpOnly · SameSite=Lax · 운영은 Secure · path=/my 만.
 * - 카카오 흐름(봇 버튼의 /apply#e=, /my#e= 연결)에서만 넣는다. 대표·사내 PC 의 신청은 기억하지 않는다.
 */
export const MY_DEVICE_COOKIE = "cc_my";
export const MY_DEVICE_COOKIE_MAX_AGE_S = 365 * 24 * 3600;

export function deviceCookieOptions(env: Record<string, string | undefined> = process.env) {
    return { httpOnly: true, sameSite: "lax" as const, secure: env.NODE_ENV === "production", path: "/my", maxAge: MY_DEVICE_COOKIE_MAX_AGE_S };
}

export async function rememberCustomerToken(token: string): Promise<void> {
  if (!looksLikeToken(token)) return;
  (await cookies()).set(MY_DEVICE_COOKIE, token, deviceCookieOptions());
}

export async function rememberedCustomerToken(): Promise<string | null> {
  const v = (await cookies()).get(MY_DEVICE_COOKIE)?.value ?? "";
  return looksLikeToken(v) ? v : null;
}

export async function forgetCustomerToken(): Promise<void> {
  (await cookies()).set(MY_DEVICE_COOKIE, "", { ...deviceCookieOptions(), maxAge: 0 });
}
