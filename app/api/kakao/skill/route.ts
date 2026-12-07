import { handleKakaoSkill, KAKAO_BODY_READ_TIMEOUT_MS, logAuthFailLocked, logReject, MAX_BODY_BYTES, readBodyLimited, SECRET_HEADER, secretMatches } from "@/src/lib/ai/kakao";
import { aiPrices } from "@/src/lib/ai/prices";
import { aiRuntime } from "@/src/lib/ai/runtime";
import { entryCard, q, statusExtras, withExtras, type Output } from "@/src/lib/kakao-account";
import { handleUnlinkedContactMessage } from "@/src/lib/kakao-candidates";
import { botUserKeyOf, kakaoUserHash, linkKeyFromEnv } from "@/src/lib/kakao-link";
import { ctx, customerOrigin } from "@/src/lib/server";

/**
 * 카카오 i 오픈빌더 스킬 서버. KAKAO_SKILL_ENABLED=true 일 때만 (기본은 404).
 * 기본 AI 답은 손님 글·답을 저장하지 않는다. 예외는 아직 연결되지 않은 상담의 최소 연결 표시뿐이다:
 * user_hash 지문·마스크한 마지막 문 모양·시각 (원문·botUserKey 는 저장하지 않는다).
 * 순서 (REVIEW-ai M1): 켜짐 확인 → 헤더의 비밀 확인 (틀리면 401, 같은 곳에서 너무 많이 틀리면 429. 맞으면 잠금과 상관없이 통과)
 *   → 몸을 64KiB 까지만, 3초 안에 읽기 (넘으면 413, 늦으면 408. chunked 도 같다) → 답 (카카오의 5초 안. 몸을 읽은 시간을 뺀 나머지만 AI 를 기다린다).
 * 공개(Tunnel)로 오는 요청도 같다. 보낸 곳(IP)은 server.mjs 가 정한 x-intake-client (손님이 보낸 같은 이름의 헤더는 지운다).
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const startedAt = Date.now();
  const rt = aiRuntime();
  if (!rt.kakao.enabled) return new Response(null, { status: 404 });
  // REVIEW-tunnel 재검수 L5: 공개했는데 비밀이 32자보다 짧으면 비교도 하지 않고 503 (시작할 때 로그에 이름만)
  if (rt.kakao.secretTooShort) {
    await req.body?.cancel().catch(() => {});
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
  if (!rt.kakao.secret) return new Response(null, { status: 404 });
  // REVIEW-tunnel M1: 비밀을 먼저 비교한다 (시간이 일정한 비교라 싸다). 맞으면 잠금을 보지 않는다.
  // 카카오의 스킬 호출은 모든 봇이 같은 카카오 서버(같은 출구 IP)에서 오므로, 다른 봇이 틀린 비밀로 두드려도
  // 진짜 손님의 답은 막히지 않아야 한다. 잠금은 틀린 쪽만: 너무 많이 틀린 곳은 401 대신 429 (로그는 이유만, 1분에 한 줄까지).
  if (!secretMatches(req.headers.get(SECRET_HEADER), rt.kakao.secret)) {
    const source = req.headers.get("x-intake-client") ?? "unknown";
    await req.body?.cancel().catch(() => {});
    if (!rt.limiters.kakaoAuthFail.take(source).ok) {
      logAuthFailLocked(); // 이유의 종류만, 1분에 한 줄까지 (보낸 곳·값은 남기지 않는다)
      return new Response(null, { status: 429, headers: { "retry-after": "600" } });
    }
    console.warn("kakao skill: wrong secret"); // 보낸 곳·값은 남기지 않는다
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
  // REVIEW-ai-items M1: AI 가 말하는 값 = 신청서·견적과 같은 가격 설정 (짧게 기억, 못 읽으면 처음 값 + 로그 한 줄)
  const prices = await aiPrices(async () => (await ctx()).db);
  const r = await handleKakaoSkill(
    { secretHeader: req.headers.get(SECRET_HEADER), body: read.text },
    {
      config: rt.kakao,
      reply: aiRuntime(process.env, process.cwd(), prices).reply,
      limiter: rt.limiters.kakao,
      totalLimiter: rt.limiters.kakaoTotal,
      startedAt,
      // 이어진 신청이 있으면 답 아래에 상태 카드 + [내 신청] (읽기만). 안 이어진 사람의 자동연결 카드는 [내 신청]·[신청하기] 블록이 낸다
      extras: async (userId) => {
        const linkKey = linkKeyFromEnv(process.env).key;
        if (!linkKey) return null;
        const { svc } = await ctx();
        const ex = await statusExtras(userId, { linkKey, svc, origin: customerOrigin() });
        return ex ? (json: unknown) => withExtras(json, ex) : null;
      },
      // 아직 연결되지 않은 손님이 신청번호 같은 단서를 보내면 AI 보다 먼저 연결을 시도한다.
      // 실패해도 카드로 로그인·새 신청을 열어 주고, null 이면 기존 AI 상담을 그대로 쓴다.
      contactLink: async (userId, utterance) => {
        const linkKey = linkKeyFromEnv(process.env).key;
        const key = botUserKeyOf(userId);
        if (!linkKey || !key) return null;
        const userHash = kakaoUserHash(linkKey, key);
        const { svc, db } = await ctx();
        const r = await handleUnlinkedContactMessage(db, svc, linkKey, key, utterance, svc.consentDocs().privacy.version, new Date());
        if (!r) return null;
        const message =
          r.ok
            ? "신청 번호를 확인했습니다. 이 카카오톡과 신청을 연결했습니다."
            : r.reason === "TAKEN"
              ? "이 신청은 다른 카카오톡과 연결되어 있습니다. 담당자가 확인 후 안내드리겠습니다."
              : r.reason === "NEED_CONSENT"
                ? "연결 전에 개인정보 동의가 필요합니다. [내 신청 연결] 에서 원래 링크로 로그인해 주세요."
                : "바로 연결할 수 없습니다. [내 신청 연결] 에서 원래 링크로 로그인하거나 [신청서 작성] 으로 이어서 신청해 주세요.";
        const outputs: Output[] = [{ simpleText: { text: message } }];
        if (!r.ok) outputs.push(await entryCard(userHash, new Date(), { linkKey, db, origin: customerOrigin() }));
        return { version: "2.0", template: { outputs, quickReplies: [q("내 신청"), q("신청하기")] } };
      },
      // 대표의 카카오 알림도 여기서 (이어진 신청이 없으면 "신청 없음"). 연결 키가 없으면 사용자를 가릴 수 없어 null
      onHumanRequested: async (userId, utterance) => {
        const linkKey = linkKeyFromEnv(process.env).key;
        const key = botUserKeyOf(userId);
        const { svc } = await ctx();
        await svc.notifyHumanRequestedForKakaoUser(linkKey && key ? kakaoUserHash(linkKey, key) : null, utterance);
      },
    },
  );
  // 콜백은 응답 뒤에 이어서 돈다 (이 앱은 늘 켜져 있는 Node 서버라 끝까지 돈다). 실패는 handleKakaoSkill 안에서 로그만.
  if (r.background) void r.background;
  return r.json !== undefined ? Response.json(r.json, { status: r.status }) : new Response(null, { status: r.status });
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 404 });
}
