import { looksLikeToken } from "@/src/lib/crypto";
import { JOIN_STATE_COOKIE, PUBLIC_JOIN_PATH } from "@/src/lib/kakao-notify";
import { badInvitePage, htmlPage, PRIVATE_HEADERS } from "@/src/lib/kakao-notify-page";
import { ctx } from "@/src/lib/server";

export const dynamic = "force-dynamic";

/**
 * 공개 쪽: 대표가 만든 초대 링크 (/kakao-notify/join?t=…). 로그인 없이 열리지만 토큰(256 bit, DB 에는 해시만)이 있어야 한다.
 * - 처음 열면 안내와 [카카오로 연결하기] 버튼만 (링크 미리보기가 열어도 아무 일도 없다).
 * - 버튼(&go=1)을 누르면 state 를 만들고 이 브라우저의 쿠키에도 둔 뒤 카카오 로그인으로. 초대는 콜백에서 한 번만 쓴다.
 * 토큰이 없으면 400, 맞지 않으면(없음·쓴 것·기한 지남·거둠) 404. 어느 것인지는 알려 주지 않는다.
 */
export async function GET(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const t = q.get("t");
  if (!t) return badInvitePage(400);
  if (!looksLikeToken(t)) return badInvitePage(404);
  const { kakaoNotify } = await ctx();
  if (q.get("go") !== "1") {
    if (!(await kakaoNotify.checkInvite(t))) return badInvitePage(404);
    return htmlPage(
      200,
      "클린케어 알림 연결",
      `<h1>클린케어 고객 소식 받기</h1>
<p>클린케어 대표님이 보낸 초대입니다. 아래 버튼으로 카카오 로그인을 하고 ‘카카오톡 메시지 전송’에 동의하면, 고객의 신청·변경·취소 같은 소식이 <b>내 카카오톡의 ‘나와의 채팅’</b>으로 옵니다.</p>
<p class="muted">이 링크는 한 번만 쓸 수 있고 24시간 뒤에 끝납니다. 받지 않으려면 클린케어 대표님께 말씀해 주세요.</p>
<a class="btn" href="${PUBLIC_JOIN_PATH}?t=${t}&amp;go=1">카카오로 연결하기</a>`,
    );
  }
  const r = await kakaoNotify.startInvite(t);
  if (!r.ok) return badInvitePage(404);
  return new Response(null, {
    status: 303,
    headers: {
      ...PRIVATE_HEADERS,
      location: r.url,
      // 이 브라우저에서 연 것만 콜백을 끝낼 수 있게 (공개 쪽 /kakao-notify 아래만, 10분)
      "set-cookie": `${JOIN_STATE_COOKIE}=${r.state}; Path=/kakao-notify; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}
