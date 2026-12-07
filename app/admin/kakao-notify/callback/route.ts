import { ctx, requireAdminOrRedirect } from "@/src/lib/server";

export const dynamic = "force-dynamic";

/**
 * 카카오 로그인의 Redirect URI (관리 쪽에서만: /admin 아래라 공개 입구는 404, 로그인 없이는 로그인 화면으로).
 * state 를 확인하고 code 를 토큰으로 바꿔 암호화해 둔다. 주소에 남은 code 가 다른 곳으로 새지 않게 결과 화면으로 바로 보낸다.
 * 초대 링크로 시작한 state 는 여기서 받지 않는다 (공개 쪽 /kakao-notify/callback 의 것).
 */
export async function GET(req: Request): Promise<Response> {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const q = new URL(req.url).searchParams;
  let result: string;
  if (q.get("error")) {
    result = "denied";
  } else {
    const r = await kakaoNotify.finishConnect("admin", q.get("code"), q.get("state"));
    result = r.ok ? "connected" : r.code;
  }
  return new Response(null, {
    status: 303,
    headers: {
      location: `/admin/kakao-notify?r=${encodeURIComponent(result)}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
