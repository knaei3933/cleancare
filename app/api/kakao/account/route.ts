import { KAKAO_BODY_READ_TIMEOUT_MS, logAuthFailLocked, logReject, MAX_BODY_BYTES, readBodyLimited, SECRET_HEADER, secretMatches } from "@/src/lib/ai/kakao";
import { aiRuntime } from "@/src/lib/ai/runtime";
import { handleKakaoAccount } from "@/src/lib/kakao-account";
import { linkKeyFromEnv } from "@/src/lib/kakao-link";
import { ctx, customerOrigin } from "@/src/lib/server";

/**
 * 카카오 전용 블록(신청하기·내 신청·견적 확인·동의·신청 연결)의 스킬. 블록마다 스킬 URL 을 ?op=apply|my|estimate|agree|link 로 등록한다.
 * 문은 /api/kakao/skill 과 같다: KAKAO_SKILL_ENABLED → 合言葉 헤더 (틀리면 401, 많이 틀리면 429) → 몸 64KiB·3초 → bot.id.
 * 더해서 KAKAO_LINK_KEY (32자 이상)가 없으면 503 (사용자 키의 HMAC 을 만들 수 없으므로 아무것도 하지 않는다).
 * AI 는 부르지 않는다 (DB 만이라 5초 안. 콜백 없음).
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const rt = aiRuntime();
  if (!rt.kakao.enabled) return new Response(null, { status: 404 });
  const link = linkKeyFromEnv(process.env);
  if (rt.kakao.secretTooShort || !link.key) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
  if (!rt.kakao.secret) return new Response(null, { status: 404 });
  if (!secretMatches(req.headers.get(SECRET_HEADER), rt.kakao.secret)) {
    const source = req.headers.get("x-intake-client") ?? "unknown";
    await req.body?.cancel().catch(() => {});
    if (!rt.limiters.kakaoAuthFail.take(source).ok) {
      logAuthFailLocked();
      return new Response(null, { status: 429, headers: { "retry-after": "600" } });
    }
    console.warn("kakao account: wrong secret");
    return new Response(null, { status: 401 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    logReject("body_too_large", 413);
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 413 });
  }
  const read = await readBodyLimited(req.body, MAX_BODY_BYTES, KAKAO_BODY_READ_TIMEOUT_MS);
  if (!read.ok) {
    if (read.status === 413) logReject("body_too_large", 413);
    return new Response(null, { status: read.status });
  }
  const { svc, db } = await ctx();
  const op = new URL(req.url).searchParams.get("op");
  try {
    const r = await handleKakaoAccount(read.text, op, {
      config: rt.kakao,
      linkKey: link.key,
      svc,
      db,
      origin: customerOrigin(),
      limiter: rt.limiters.kakaoAccount,
      linkFailUser: rt.limiters.linkFailUser,
      linkFailTotal: rt.limiters.linkFailTotal,
      privacyVersion: svc.consentDocs().privacy.version,
    });
    return r.json !== undefined ? Response.json(r.json, { status: r.status }) : new Response(null, { status: r.status });
  } catch {
    // 오류의 글은 남기지 않는다 (손님의 값이 섞일 수 있다). 카카오에는 200 + 넘기는 글
    console.error("kakao account: failed");
    return Response.json({ version: "2.0", template: { outputs: [{ simpleText: { text: "잠시 후 다시 시도해 주세요. 급하면 [상담원 연결] 을 눌러 주세요." } }] } });
  }
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 404 });
}
