type Env = Record<string, string | undefined>;

/**
 * 관리 화면 로그인 쿠키의 secure.
 * - ADMIN_COOKIE_SECURE 가 비어 있으면: 운영(NODE_ENV=production)은 true, 개발은 false (예전과 같음)
 * - "true" / "false" 만 받는다. 다른 값은 시작을 멈춘다 (값은 메시지에 넣지 않는다)
 * - false 는 사내 LAN 의 http (예: http://10.10.10.3:3330) 에서만. 공개(Tunnel)한 뒤에도 관리 화면은 사내 http 뿐이라 false 그대로
 */
function cookieSecureFromEnv(env: Env): boolean {
  const v = env.ADMIN_COOKIE_SECURE;
  if (v === undefined || v === "") return env.NODE_ENV === "production";
  if (v === "true") return true;
  if (v === "false") return false;
  throw new Error("ADMIN_COOKIE_SECURE 는 true 또는 false 만 적습니다 (비우면 운영에서는 true)");
}

/** 서버가 시작할 때 부른다 (src/lib/server.ts → instrumentation.ts). false 면 경고를 한 줄 남긴다. */
export function validateCookieEnv(env: Env = process.env): void {
  if (env.ADMIN_COOKIE_SECURE === "false") {
    console.warn("admin cookie: ADMIN_COOKIE_SECURE=false (secure 없음). 관리 화면은 사내 LAN 의 http 에서만 씁니다. 공개한 뒤에도 false 그대로 (관리 화면은 밖에서 404). 관리 화면을 https 로만 쓸 때만 true.");
  }
  cookieSecureFromEnv(env);
}

/** 로그인 쿠키의 설정. httpOnly·sameSite 는 언제나 같다 */
export function adminCookieOptions(env: Env, expires: Date) {
  return { httpOnly: true, sameSite: "lax" as const, secure: cookieSecureFromEnv(env), path: "/", expires };
}
