import { JOIN_STATE_COOKIE, PUBLIC_CALLBACK_PATH } from "@/src/lib/kakao-notify";
import { badInvitePage, PRIVATE_HEADERS, RESULT_TEXT, resultPage } from "@/src/lib/kakao-notify-page";
import { ctx } from "@/src/lib/server";

export const dynamic = "force-dynamic";

const CLEAR_COOKIE = `${JOIN_STATE_COOKIE}=; Path=/kakao-notify; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * 공개 쪽: 초대 링크로 시작한 카카오 로그인의 Redirect URI (카카오 앱에 https://<공개 주소>/kakao-notify/callback 을 등록).
 * - ?code&state: state(한 번만·10분·쿠키와 같아야)와 초대(한 번만·24시간)를 확인하고 토큰을 암호화해 둔다.
 *   주소에 남은 code 가 새지 않게 결과 화면(?r=…)으로 바로 보낸다.
 * - ?r=…: 정해진 결과 문구만. 그 밖(아무것도 없음)은 400.
 */
export async function GET(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const done = (result: string) =>
    new Response(null, {
      status: 303,
      headers: { ...PRIVATE_HEADERS, location: `${PUBLIC_CALLBACK_PATH}?r=${encodeURIComponent(result)}`, "set-cookie": CLEAR_COOKIE },
    });
  if (q.get("error")) return done("denied");
  if (q.has("code") || q.has("state")) {
    const { kakaoNotify } = await ctx();
    const r = await kakaoNotify.finishConnect("invite", q.get("code"), q.get("state"), cookieValue(req.headers.get("cookie"), JOIN_STATE_COOKIE));
    return done(r.ok ? "connected" : r.code);
  }
  const r = q.get("r");
  if (r !== null) return resultPage(Object.hasOwn(RESULT_TEXT, r) ? r : "other");
  return badInvitePage(400);
}
