import { handleKakaoSkill, MAX_BODY_BYTES, readBodyLimited, SECRET_HEADER, secretMatches } from "@/src/lib/ai/kakao";
import { aiRuntime } from "@/src/lib/ai/runtime";

/**
 * 카카오 i 오픈빌더 스킬 서버. KAKAO_SKILL_ENABLED=true 일 때만 (기본은 404).
 * 손님 글·답은 저장하지도, 로그에 찍지도 않는다.
 * 순서 (REVIEW-ai M1): 켜짐 확인 → 헤더의 비밀 확인 → 몸을 64KiB 까지만, 10초 안에 읽기 (넘으면 413, 늦으면 408. chunked 도 같다).
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const rt = aiRuntime();
  if (!rt.kakao.enabled || !rt.kakao.secret) return new Response(null, { status: 404 });
  if (!secretMatches(req.headers.get(SECRET_HEADER), rt.kakao.secret)) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 401 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 413 });
  }
  const read = await readBodyLimited(req.body, MAX_BODY_BYTES);
  if (!read.ok) return new Response(null, { status: read.status });
  const r = await handleKakaoSkill(
    { secretHeader: req.headers.get(SECRET_HEADER), body: read.text },
    { config: rt.kakao, reply: rt.reply, limiter: rt.limiters.kakao },
  );
  // 콜백은 응답 뒤에 이어서 돈다 (이 앱은 늘 켜져 있는 Node 서버라 끝까지 돈다). 실패는 handleKakaoSkill 안에서 로그만.
  if (r.background) void r.background;
  return r.json !== undefined ? Response.json(r.json, { status: r.status }) : new Response(null, { status: r.status });
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 404 });
}
