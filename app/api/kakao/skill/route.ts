import { handleKakaoSkill, KAKAO_BODY_READ_TIMEOUT_MS, MAX_BODY_BYTES, readBodyLimited, SECRET_HEADER, secretMatches } from "@/src/lib/ai/kakao";
import { aiRuntime } from "@/src/lib/ai/runtime";

/**
 * 카카오 i 오픈빌더 스킬 서버. KAKAO_SKILL_ENABLED=true 일 때만 (기본은 404).
 * 손님 글·답은 저장하지도, 로그에 찍지도 않는다.
 * 순서 (REVIEW-ai M1): 켜짐 확인 → (같은 곳에서 비밀을 너무 많이 틀렸으면 429) → 헤더의 비밀 확인
 *   → 몸을 64KiB 까지만, 3초 안에 읽기 (넘으면 413, 늦으면 408. chunked 도 같다) → 답 (카카오의 5초 안. 몸을 읽은 시간을 뺀 나머지만 AI 를 기다린다).
 * 공개(Tunnel)로 오는 요청도 같다. 보낸 곳(IP)은 server.mjs 가 정한 x-intake-client (손님이 보낸 같은 이름의 헤더는 지운다).
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const startedAt = Date.now();
  const rt = aiRuntime();
  if (!rt.kakao.enabled || !rt.kakao.secret) return new Response(null, { status: 404 });
  const source = req.headers.get("x-intake-client") ?? "unknown";
  if (rt.limiters.kakaoAuthFail.blocked(source)) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 429, headers: { "retry-after": "600" } });
  }
  if (!secretMatches(req.headers.get(SECRET_HEADER), rt.kakao.secret)) {
    rt.limiters.kakaoAuthFail.take(source);
    console.warn("kakao skill: wrong secret"); // 보낸 곳·값은 남기지 않는다
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 401 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 413 });
  }
  const read = await readBodyLimited(req.body, MAX_BODY_BYTES, KAKAO_BODY_READ_TIMEOUT_MS);
  if (!read.ok) return new Response(null, { status: read.status });
  const r = await handleKakaoSkill(
    { secretHeader: req.headers.get(SECRET_HEADER), body: read.text },
    { config: rt.kakao, reply: rt.reply, limiter: rt.limiters.kakao, totalLimiter: rt.limiters.kakaoTotal, startedAt },
  );
  // 콜백은 응답 뒤에 이어서 돈다 (이 앱은 늘 켜져 있는 Node 서버라 끝까지 돈다). 실패는 handleKakaoSkill 안에서 로그만.
  if (r.background) void r.background;
  return r.json !== undefined ? Response.json(r.json, { status: r.status }) : new Response(null, { status: r.status });
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 404 });
}
