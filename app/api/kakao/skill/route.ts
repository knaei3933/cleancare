import { handleKakaoSkill, SECRET_HEADER } from "@/src/lib/ai/kakao";
import { aiRuntime } from "@/src/lib/ai/runtime";

/**
 * 카카오 i 오픈빌더 스킬 서버. KAKAO_SKILL_ENABLED=true 일 때만 (기본은 404).
 * 손님 글·답은 저장하지도, 로그에 찍지도 않는다.
 */
export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 64 * 1024;

export async function POST(req: Request): Promise<Response> {
  const rt = aiRuntime();
  if (!rt.kakao.enabled || !rt.kakao.secret) return new Response(null, { status: 404 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const body = await req.text();
  const r = await handleKakaoSkill(
    { secretHeader: req.headers.get(SECRET_HEADER), body },
    { config: rt.kakao, reply: rt.reply, limiter: rt.limiters.kakao },
  );
  // 콜백은 응답 뒤에 이어서 돈다 (이 앱은 늘 켜져 있는 Node 서버라 끝까지 돈다). 실패는 handleKakaoSkill 안에서 로그만.
  if (r.background) void r.background;
  return r.json !== undefined ? Response.json(r.json, { status: r.status }) : new Response(null, { status: r.status });
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 404 });
}
