import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { entryConfig, makeEntryHandler } from "../src/lib/entry-server.mjs";
import { customerLinkOrigin, parsePublicBaseUrl, publicHostnameFromEnv } from "../src/lib/public-entry.mjs";
import { applyUrlFromEnv } from "../src/lib/ai/knowledge";
import { handleKakaoSkill, KAKAO_BODY_READ_TIMEOUT_MS, MAX_UTTERANCE_CHARS, RATE_LIMITED_TEXT, SECRET_HEADER, kakaoConfigFromEnv, type KakaoDeps } from "../src/lib/ai/kakao";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { rateSettingsFromEnv, withSubmitLimit } from "../src/lib/rate-settings";
import { startFakeLlm, type FakeReply } from "./fake-llm";

/**
 * 공개(Cloudflare Tunnel) 준비 (TUNNEL.md). 값은 모두 가상 (실제 도메인·카카오·손님 값 아님).
 * - PUBLIC_BASE_URL: https 만
 * - 헤더를 꾸며도 관리 화면에 들어갈 수 없다 (입구는 포트로 나눈다. 헤더·Host 는 더 좁히는 데에만 쓴다)
 * - 카카오 스킬: 봇 ID · 글자 수 · 모두 합친 횟수 · 남은 시간 · 비밀 틀림 잠금
 */
const HOST = "apply.example.jp";

describe("PUBLIC_BASE_URL (https 만)", () => {
  it("https://<이름> 만 받는다 (끝의 / 하나, 대문자 이름은 소문자로)", () => {
    expect(parsePublicBaseUrl("https://apply.example.jp")).toEqual({ origin: "https://apply.example.jp", hostname: HOST });
    expect(parsePublicBaseUrl(" https://Apply.Example.JP/ ")).toEqual({ origin: "https://apply.example.jp", hostname: HOST });
    expect(parsePublicBaseUrl("")).toBeNull();
    expect(parsePublicBaseUrl(undefined)).toBeNull();
  });
  it.each([
    "http://apply.example.jp",
    "HTTPS://apply.example.jp",
    "https://apply.example.jp:8443",
    "https://apply.example.jp/apply",
    "https://apply.example.jp?x=1",
    "https://apply.example.jp#x",
    "https://user@apply.example.jp",
    "https://user:pw@apply.example.jp",
    "https://10.10.10.3",
    "https://0x0a.0.0.3",
    "https://[::1]",
    "https:\\\\apply.example.jp",
    "apply.example.jp",
    "https://localhost",
  ])("다른 모양은 시작을 멈춘다 (값은 메시지에 없다): %s", (v) => {
    let msg = "";
    try {
      parsePublicBaseUrl(v);
    } catch (e) {
      msg = (e as Error).message;
    }
    // 어떤 값이든 같은 한 문장 (받은 값을 메시지에 넣지 않는다)
    expect(msg).toBe("PUBLIC_BASE_URL 은 https://<이름> 만 적습니다 (예 https://apply.example.jp, http · 포트 · 경로 없이)");
  });
  it("PUBLIC_BASE_URL 이 먼저, 없으면 예전 이름 PUBLIC_HOSTNAME. 둘이 다르면 멈춘다", () => {
    expect(publicHostnameFromEnv({ PUBLIC_BASE_URL: "https://apply.example.jp" })).toBe(HOST);
    expect(publicHostnameFromEnv({ PUBLIC_HOSTNAME: HOST })).toBe(HOST);
    expect(publicHostnameFromEnv({ PUBLIC_BASE_URL: "https://apply.example.jp", PUBLIC_HOSTNAME: HOST })).toBe(HOST);
    expect(() => publicHostnameFromEnv({ PUBLIC_BASE_URL: "https://apply.example.jp", PUBLIC_HOSTNAME: "other.example.jp" })).toThrow(/다릅니다/);
    expect(publicHostnameFromEnv({})).toBeNull();
  });
  it("입구 설정: PUBLIC_BASE_URL 로 공개 입구의 이름이 정해지고, 없으면 지금과 같다 (PUBLIC_PORT 가 비면 공개 입구 없음)", () => {
    expect(entryConfig({ PORT: "3330", TRUSTED_PROXY_HOPS: "0", PUBLIC_PORT: "3331", PUBLIC_BASE_URL: "https://apply.example.jp" }).public).toEqual({
      port: 3331,
      hops: 1,
      hostname: HOST,
    });
    // compose 는 PUBLIC_BASE_URL 이 비면 PUBLIC_PORT 도 "" 로 넘긴다
    expect(entryConfig({ PORT: "3330", TRUSTED_PROXY_HOPS: "0", PUBLIC_PORT: "", PUBLIC_BASE_URL: "", PUBLIC_PROXY_HOPS: "1" })).toEqual({
      internal: { port: 3330, hops: 0 },
      public: null,
      access: null, // CF_ACCESS_* 가 없으면 Access 확인 없음 (feat/kakao-flow)
    });
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "3331", PUBLIC_BASE_URL: "http://apply.example.jp" })).toThrow(/PUBLIC_BASE_URL/);
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "3331" })).toThrow(/PUBLIC_BASE_URL/);
  });
  it("손님 링크·FAQ 의 신청서 주소도 PUBLIC_BASE_URL 에서", () => {
    expect(customerLinkOrigin({ PUBLIC_BASE_URL: "https://apply.example.jp/" })).toBe("https://apply.example.jp");
    expect(applyUrlFromEnv({ PUBLIC_BASE_URL: "https://apply.example.jp" })).toBe("https://apply.example.jp/apply");
    // FAQ 쪽은 던지지 않는다 (시작을 멈추는 것은 server 의 몫)
    expect(applyUrlFromEnv({ PUBLIC_BASE_URL: "http://apply.example.jp" })).toBeNull();
  });
});

// ── 헤더를 꾸며도 관리 화면에 들어가지 못한다 (진짜 소켓)
type Seen = { url: string; client: string; entry: string };
let calls: Seen[] = [];
const fakeNext = (req: http.IncomingMessage, res: http.ServerResponse) => {
  calls.push({ url: req.url ?? "", client: String(req.headers["x-intake-client"]), entry: String(req.headers["x-intake-entry"]) });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(calls.at(-1)));
};
const servers: http.Server[] = [];
let internalPort = 0;
let publicPort = 0;
async function listen(handler: http.RequestListener): Promise<number> {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return (s.address() as AddressInfo).port;
}
beforeAll(async () => {
  const publicCfg = { hostname: HOST, actionIds: new Set(["apply-action-id"]) };
  internalPort = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg }));
  publicPort = await listen(makeEntryHandler(fakeNext, { kind: "public", hops: 1, publicCfg }));
});
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});
async function send(port: number, method: string, path: string, headers: Record<string, string>) {
  calls = [];
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(method === "POST" ? "{}" : undefined);
  });
  return { status, nextCalled: calls.length > 0, seen: calls[0] };
}

describe("헤더 꾸미기로 관리 화면에 들어갈 수 없다", () => {
  const ADMIN = ["/admin", "/admin/login", "/admin/calendar", "/admin/reply-draft"];

  it("공개 입구 (Tunnel 의 길): Cloudflare 헤더를 빼도, Host 를 사내 주소로 바꿔도, 표시 헤더를 꾸며도 404", async () => {
    const tries: Record<string, string>[] = [
      { host: HOST },
      { host: HOST, "cf-connecting-ip": "203.0.113.9" },
      { host: "10.10.10.3:3330" },
      { host: "localhost" },
      { host: HOST, "x-intake-entry": "internal" },
      { host: HOST, "x-intake-client": "10.10.10.3" },
      { host: HOST, "x-forwarded-for": "10.10.10.3", "x-forwarded-host": "10.10.10.3:3330" },
      { host: HOST, "x-original-url": "/apply", "x-rewrite-url": "/apply" },
    ];
    for (const h of tries) {
      for (const p of ADMIN) {
        const r = await send(publicPort, "GET", p, h);
        expect(r.status, `${p} ${JSON.stringify(h)}`).toBe(404);
        expect(r.nextCalled).toBe(false);
      }
    }
  });

  it("사내 입구에 Cloudflare 의 헤더(Cf-Connecting-Ip·Cf-Ray)나 공개 이름을 붙이면 더 좁아질 뿐 (관리 화면 404)", async () => {
    for (const h of [{ "cf-connecting-ip": "203.0.113.9" } as Record<string, string>, { "CF-Connecting-IP": "203.0.113.9" }, { "cf-ray": "0000-NRT" }, { host: HOST }, { host: `${HOST}:443` }, { host: `${HOST}.` }]) {
      const r = await send(internalPort, "GET", "/admin/login", h);
      expect(r.status, JSON.stringify(h)).toBe(404);
      expect(r.nextCalled).toBe(false);
    }
  });

  it("사내 입구는 지금까지와 같다: 표시 헤더를 꾸며도 internal 로 다시 쓰고, 보낸 곳은 소켓 주소", async () => {
    const r = await send(internalPort, "GET", "/admin/login", { host: "10.10.10.3:3330", "x-intake-entry": "public", "x-intake-client": "198.51.100.1", "x-forwarded-for": "198.51.100.1" });
    expect(r.status).toBe(200);
    expect(r.seen?.entry).toBe("internal");
    expect(r.seen?.client).toBe("127.0.0.1");
  });

  it("공개 입구의 손님 길은 통과하고, 표시는 public (middleware 가 한 번 더 본다)", async () => {
    for (const p of ["/apply", "/api/kakao/skill"]) {
      const r = await send(publicPort, p === "/apply" ? "GET" : "POST", p, { host: HOST, "x-intake-entry": "internal", "x-forwarded-for": "203.0.113.9" });
      expect(r.status, p).toBe(200);
      expect(r.seen?.entry).toBe("public");
      expect(r.seen?.client).toBe("203.0.113.9");
    }
  });

  it("middleware: public 표시가 붙은 관리 화면·그 API 는 404", async () => {
    const { NextRequest } = await import("next/server");
    const { middleware } = await import("../middleware");
    for (const p of ["/admin", "/admin/login", "/admin/reply-draft", "/api/admin", "/api/other"]) {
      const res = middleware(new NextRequest(`http://${HOST}${p}`, { headers: { "x-intake-entry": "public" } }));
      expect(res.status, p).toBe(404);
    }
  });
});

// ── REVIEW-tunnel M2: PUBLIC_BASE_URL 없이 터널을 세우고 Service 를 사내 입구(3330)로 잘못 이은 경우
describe("공개 설정이 없을 때 (publicCfg null): Cloudflare 헤더로 온 요청은 모두 404", () => {
  let port = 0;
  beforeAll(async () => {
    port = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg: null }));
  });
  it("Cf-Connecting-Ip·Cf-Ray 가 있으면 관리 화면도 손님의 길도 404 (Next 에 닿지 않는다)", async () => {
    for (const h of [{ "cf-connecting-ip": "203.0.113.9", host: HOST }, { "cf-ray": "0000-NRT" }, { "CF-Connecting-IP": "203.0.113.9" }] as Record<string, string>[]) {
      for (const p of ["/admin", "/admin/login", "/apply", "/api/kakao/skill"]) {
        const r = await send(port, "GET", p, h);
        expect(r.status, `${p} ${JSON.stringify(h)}`).toBe(404);
        expect(r.nextCalled).toBe(false);
      }
    }
  });
  it("Cloudflare 헤더가 없는 사내 요청은 지금과 같다 (관리 화면 포함)", async () => {
    for (const p of ["/admin/login", "/apply"]) {
      const r = await send(port, "GET", p, { host: "10.10.10.3:3330" });
      expect(r.status, p).toBe(200);
      expect(r.seen?.entry).toBe("internal");
    }
  });
});

// ── REVIEW-tunnel L1: 공개 입구의 손님 주소는 Cf-Connecting-Ip 를 먼저
describe("공개 입구의 손님 주소", () => {
  it("Cf-Connecting-Ip 가 IP 면 그것 (X-Forwarded-For 를 꾸며도, 없어도)", async () => {
    for (const h of [
      { "cf-connecting-ip": "198.51.100.20", "x-forwarded-for": "6.6.6.6, 7.7.7.7" },
      { "cf-connecting-ip": "198.51.100.20" },
    ] as Record<string, string>[]) {
      const r = await send(publicPort, "GET", "/apply", { host: HOST, ...h });
      expect(r.seen?.client, JSON.stringify(h)).toBe("198.51.100.20");
    }
    const v6 = await send(publicPort, "GET", "/apply", { host: HOST, "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" });
    expect(v6.seen?.client).toBe("2001:db8:1:2::/64");
  });
  it("Cf-Connecting-Ip 가 IP 의 모양이 아니면 쓰지 않고 X-Forwarded-For 의 오른쪽 끝", async () => {
    const r = await send(publicPort, "GET", "/apply", { host: HOST, "cf-connecting-ip": "evil, 1.2.3.4", "x-forwarded-for": "6.6.6.6, 7.7.7.7" });
    expect(r.seen?.client).toBe("7.7.7.7");
  });
  it("둘 다 없으면 소켓 주소 (한 번 경고: 모든 손님이 한 곳으로 세어진다)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await send(publicPort, "GET", "/apply", { host: HOST });
    expect(r.seen?.client).toBe("127.0.0.1");
    await send(publicPort, "GET", "/apply", { host: HOST });
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith("public entry: no Cf-Connecting-Ip")).length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });
  it("사내 입구에서는 Cf-Connecting-Ip 로 보낸 곳을 바꾸지 못한다 (소켓 주소 그대로)", async () => {
    const r = await send(internalPort, "GET", "/apply", { host: HOST, "cf-connecting-ip": "198.51.100.20" });
    expect(r.seen?.client).toBe("127.0.0.1");
  });
});

// ── 카카오 스킬
const SECRET = "test-only-skill-secret-0123456789";
const FAQ = "## 요금\n- 기본 청소는 15,000엔입니다.\n";
const simple = (text: string) => ({ version: "2.0", template: { outputs: [{ simpleText: { text } }] } });
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  vi.unstubAllEnvs();
});
function body(utterance: string, extra: { userId?: string; botId?: string; callbackUrl?: string } = {}) {
  return JSON.stringify({
    userRequest: { utterance, callbackUrl: extra.callbackUrl, user: { id: extra.userId ?? "test-user-key-1" } },
    bot: { id: extra.botId ?? "test-bot-id" },
  });
}
async function deps(reply: () => FakeReply, over: Partial<KakaoDeps> = {}) {
  const fake = await startFakeLlm(() => reply());
  closers.push(fake.close);
  const d: KakaoDeps = {
    config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"] },
    reply: { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 3000 }, faq: () => FAQ },
    limiter: new RateLimiter(10, 60_000),
    deadlineMs: 300,
    postCallback: async () => {},
    ...over,
  };
  return { fake, d };
}

describe("카카오 스킬 (밖에서 오는 것을 전제로)", () => {
  it("KAKAO_BOT_ID 를 적으면 다른 봇의 요청은 403 (AI 를 부르지 않는다). 안 적으면 지금과 같다", async () => {
    expect(kakaoConfigFromEnv({ KAKAO_BOT_ID: " test-bot-id " }).botId).toBe("test-bot-id");
    expect(kakaoConfigFromEnv({}).botId).toBeNull();
    const { fake, d } = await deps(() => ({ content: "1" }), { config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"], botId: "test-bot-id" } });
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?", { botId: "other-bot" }) }, d)).status).toBe(403);
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: JSON.stringify({ userRequest: { utterance: "요금?" } }) }, d)).status).toBe(403);
    expect(fake.requests.length).toBe(0);
    const ok = await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?") }, d);
    expect(ok.status).toBe(200);
  });

  it(`발화가 ${MAX_UTTERANCE_CHARS}자를 넘으면 AI 를 부르지 않고 정해진 답`, async () => {
    const { fake, d } = await deps(() => ({ content: "1" }));
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: body("가".repeat(MAX_UTTERANCE_CHARS + 1)) }, d);
    expect(r).toEqual({ status: 200, json: simple(HANDOFF_TEXT) });
    expect(fake.requests.length).toBe(0);
  });

  it("모두 합친 횟수: 사용자 키를 바꿔 가며 보내도 막힌다 (AI 를 부르지 않고 정해진 답)", async () => {
    const { fake, d } = await deps(() => ({ content: "1" }), { totalLimiter: new RateLimiter(2, 60_000) });
    for (const u of ["u1", "u2"]) expect((await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?", { userId: u }) }, d)).status).toBe(200);
    const before = fake.requests.length;
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?", { userId: "u3" }) }, d);
    expect(r).toEqual({ status: 200, json: simple(RATE_LIMITED_TEXT) });
    expect(fake.requests.length).toBe(before);
  });

  it("카카오의 5초: 몸을 읽는 데 시간을 다 썼으면 AI 를 기다리지 않고 바로 정해진 답 (콜백 주소가 없을 때)", async () => {
    const { d } = await deps(() => ({ content: "1", delayMs: 2000 }), { deadlineMs: 4000, startedAt: 1_000, now: () => 5_500 });
    const t0 = Date.now();
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?") }, d);
    expect(r).toEqual({ status: 200, json: simple(HANDOFF_TEXT) });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("몸 읽기의 시간 제한은 카카오의 5초보다 짧다", () => {
    expect(KAKAO_BODY_READ_TIMEOUT_MS).toBeLessThan(5000);
  });
});

describe("/api/kakao/skill: 비밀을 계속 틀리는 곳은 잠근다", () => {
  it("REVIEW-tunnel M1: 같은 곳에서 KAKAO_AUTH_FAIL_PER_10_MINUTES 번 넘게 틀리면 틀린 요청만 429. 맞는 비밀은 같은 곳(카카오의 공통 출구)이라도 통과", async () => {
    const g = globalThis as { __aiLimiters?: unknown };
    delete g.__aiLimiters;
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    vi.stubEnv("KAKAO_AUTH_FAIL_PER_10_MINUTES", "3");
    vi.stubEnv("LLM_BASE_URL", "");
    const { POST } = await import("../app/api/kakao/skill/route");
    const req = (secret: string, client: string) =>
      new Request("http://127.0.0.1/api/kakao/skill", {
        method: "POST",
        headers: { "content-type": "application/json", [SECRET_HEADER]: secret, "x-intake-client": client },
        body: body("상담원 연결"),
      });
    try {
      for (let i = 0; i < 3; i++) expect((await POST(req("wrong-secret-wrong-secret", "203.0.113.7"))).status).toBe(401);
      expect((await POST(req("wrong-secret-wrong-secret", "203.0.113.7"))).status).toBe(429);
      // 다른 봇이 카카오 서버를 거쳐 틀린 비밀로 두드려도, 진짜 오픈빌더(맞는 비밀)의 손님 질문은 답한다
      expect((await POST(req(SECRET, "203.0.113.7"))).status).toBe(200);
      expect((await POST(req("wrong-secret-wrong-secret", "203.0.113.7"))).status).toBe(429);
      expect((await POST(req(SECRET, "203.0.113.7"))).status).toBe(200);
      expect((await POST(req("wrong-secret-wrong-secret", "203.0.113.8"))).status).toBe(401);
    } finally {
      delete g.__aiLimiters;
    }
  });
});

describe("보내기 횟수 제한의 설정 (rate-settings)", () => {
  it("적지 않으면 지금과 같다", () => {
    const r = rateSettingsFromEnv({});
    expect(r).toEqual({ submit: { max: null, windowMinutes: null }, kakaoPerUserPerMinute: 6, kakaoTotalPerMinute: 60, kakaoAuthFailPer10Minutes: 10 });
    const base = { submitLimit: { max: 5, windowMinutes: 10 }, other: 1 };
    expect(withSubmitLimit(base, {})).toEqual(base);
  });
  it("신청서의 제한을 바꿀 수 있다 (적은 것만)", () => {
    const base = { submitLimit: { max: 5, windowMinutes: 10 } };
    expect(withSubmitLimit(base, { SUBMIT_LIMIT_MAX: "3" }).submitLimit).toEqual({ max: 3, windowMinutes: 10 });
    expect(withSubmitLimit(base, { SUBMIT_LIMIT_WINDOW_MINUTES: "60" }).submitLimit).toEqual({ max: 5, windowMinutes: 60 });
  });
  it.each([
    ["SUBMIT_LIMIT_MAX", "0"],
    ["SUBMIT_LIMIT_MAX", "abc"],
    ["SUBMIT_LIMIT_WINDOW_MINUTES", "-1"],
    ["KAKAO_RATE_PER_USER_PER_MINUTE", "1.5"],
    ["KAKAO_RATE_TOTAL_PER_MINUTE", "99999"],
    ["KAKAO_AUTH_FAIL_PER_10_MINUTES", "0"],
  ])("이상한 값은 시작을 멈춘다: %s=%s", (k, v) => {
    expect(() => rateSettingsFromEnv({ [k]: v })).toThrow(new RegExp(k));
  });
});

// ── REVIEW-tunnel 재검수 L5: 공개했을 때 비밀은 32자 이상
describe("공개했을 때 카카오 스킬의 비밀은 32자 이상", () => {
  const S31 = "a".repeat(31);
  const S32 = "b".repeat(32);
  const on = { KAKAO_SKILL_ENABLED: "true", PUBLIC_BASE_URL: "https://apply.example.jp" };

  it("공개 + 32자 미만 (16자 이상이어도) → secretTooShort. 32자면 아님. 공개하지 않았으면 지금과 같다 (16자 이상)", () => {
    expect(kakaoConfigFromEnv({ ...on, KAKAO_SKILL_SECRET: S31 }).secretTooShort).toBe(true);
    expect(kakaoConfigFromEnv({ ...on, KAKAO_SKILL_SECRET: "" }).secretTooShort).toBe(true);
    expect(kakaoConfigFromEnv({ KAKAO_SKILL_ENABLED: "true", PUBLIC_HOSTNAME: HOST, KAKAO_SKILL_SECRET: S31 }).secretTooShort).toBe(true);
    expect(kakaoConfigFromEnv({ ...on, KAKAO_SKILL_SECRET: S32 }).secretTooShort).toBe(false);
    expect(kakaoConfigFromEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET }).secretTooShort).toBe(false);
    // 꺼져 있으면 보지 않는다 (404 그대로)
    expect(kakaoConfigFromEnv({ PUBLIC_BASE_URL: "https://apply.example.jp", KAKAO_SKILL_SECRET: S31 }).secretTooShort).toBe(false);
  });

  it("시작할 때 이름만 로그에 (값은 남기지 않는다). 시작은 멈추지 않는다", async () => {
    const { validateAiEnv } = await import("../src/lib/ai/runtime");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => validateAiEnv({ ...on, KAKAO_SKILL_SECRET: S31 })).not.toThrow();
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("KAKAO_SKILL_SECRET") && l.includes("32") && l.includes("503"))).toBe(true);
    expect(lines.join("\n")).not.toContain(S31);
    warn.mockClear();
    validateAiEnv({ ...on, KAKAO_SKILL_SECRET: S32 });
    validateAiEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: S31 });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("KAKAO_SKILL_SECRET"))).toEqual([]);
    warn.mockRestore();
  });

  it("route: 공개 + 짧은 비밀은 맞는 비밀로 불러도 503 (비교하지 않는다). 32자면 200, 꺼져 있으면 404", async () => {
    const g = globalThis as { __aiLimiters?: unknown };
    delete g.__aiLimiters;
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("PUBLIC_BASE_URL", "https://apply.example.jp");
    const { POST } = await import("../app/api/kakao/skill/route");
    const call = (secret: string) =>
      POST(new Request("http://127.0.0.1/api/kakao/skill", { method: "POST", headers: { "content-type": "application/json", [SECRET_HEADER]: secret, "x-intake-client": "203.0.113.30" }, body: body("상담원 연결") }));
    try {
      vi.stubEnv("KAKAO_SKILL_SECRET", S31);
      for (const s of [S31, "wrong"]) {
        const r = await call(s);
        expect(r.status).toBe(503);
        expect(await r.text()).toBe("");
      }
      vi.stubEnv("KAKAO_SKILL_SECRET", "");
      expect((await call("")).status).toBe(503);
      vi.stubEnv("KAKAO_SKILL_SECRET", S32);
      expect((await call(S32)).status).toBe(200);
      vi.stubEnv("KAKAO_SKILL_ENABLED", "false");
      expect((await call(S32)).status).toBe(404);
    } finally {
      delete g.__aiLimiters;
    }
  });

  it("handleKakaoSkill 도 같다 (secretTooShort 면 503, AI 를 부르지 않는다)", async () => {
    const { fake, d } = await deps(() => ({ content: "1" }), { config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"], secretTooShort: true } });
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: body("요금?") }, d)).status).toBe(503);
    expect(fake.requests.length).toBe(0);
  });
});
