/**
 * 공개 쪽 /kakao-notify/join · /kakao-notify/callback 의 작은 화면 (초대 받은 사람용).
 * JS 없이 HTML 한 장 (공개 입구는 이 화면의 chunk 를 열지 않는다). 글은 모두 정해진 문구만 (입력·DB 의 값은 넣지 않는다).
 */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (t: string) => t.replace(/[&<>"']/g, (c) => ESC[c]);

/** 캐시·검색·Referer·틀 안에 넣기를 모두 막는다 (주소에 초대 토큰·code 가 있을 수 있다) */
export const PRIVATE_HEADERS: Record<string, string> = {
  "cache-control": "no-store, max-age=0",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function htmlPage(status: number, title: string, body: string, extra: Record<string, string> = {}): Response {
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;max-width:32rem;margin:2.5rem auto;padding:0 1rem;line-height:1.6;color:#1a1a1a;background:#fff}
h1{font-size:1.25rem}.btn{display:inline-block;margin-top:1rem;padding:.8rem 1.4rem;border-radius:.5rem;background:#fee500;color:#191919;text-decoration:none;font-weight:600}
.muted{color:#555;font-size:.9rem}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.muted{color:#aaa}}</style>
</head><body>${body}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...PRIVATE_HEADERS, ...extra } });
}

/** 초대가 맞지 않을 때 (없음·쓴 것·기한 지남·거둠 모두 같은 말: 어느 것인지 알려 주지 않는다) */
export function badInvitePage(status = 404): Response {
  return htmlPage(
    status,
    "클린케어 알림",
    `<h1>링크를 열 수 없습니다</h1><p>링크가 맞지 않거나, 이미 쓰였거나, 시간이 지났습니다. 클린케어 대표님께 새 링크를 부탁해 주세요.</p>`,
  );
}

/** 콜백의 결과 (정해진 코드만. 모르는 코드는 일반 문구) */
export const RESULT_TEXT: Record<string, { ok: boolean; title: string; text: string }> = {
  connected: {
    ok: true,
    title: "연결했습니다",
    text: "이제 클린케어의 고객 소식이 카카오톡의 ‘나와의 채팅’으로 옵니다. 이 화면은 닫아도 됩니다.",
  },
  denied: { ok: false, title: "연결하지 않았습니다", text: "카카오 로그인에서 동의하지 않았습니다. 받으려면 같은 링크를 다시 열어 동의해 주세요." },
  scope_missing: {
    ok: false,
    title: "연결하지 않았습니다",
    text: "‘카카오톡 메시지 전송’ 동의가 없어 연결하지 못했습니다. 같은 링크를 다시 열어 동의해 주세요.",
  },
  bad_state: { ok: false, title: "연결하지 못했습니다", text: "요청이 오래되었거나 다른 브라우저에서 열렸습니다. 같은 링크를 처음부터 다시 열어 주세요." },
  bad_invite: { ok: false, title: "연결하지 못했습니다", text: "링크가 이미 쓰였거나 시간이 지났습니다. 클린케어 대표님께 새 링크를 부탁해 주세요." },
};

export function resultPage(code: string): Response {
  const r = (Object.hasOwn(RESULT_TEXT, code) ? RESULT_TEXT[code] : null) ?? { ok: false, title: "연결하지 못했습니다", text: "잠시 뒤 같은 링크를 다시 열어 주세요." };
  return htmlPage(200, "클린케어 알림", `<h1>${escapeHtml(r.title)}</h1><p>${escapeHtml(r.text)}</p>`);
}
