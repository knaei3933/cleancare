import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { BlockList, type AddressInfo } from "node:net";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { makeEntryHandler } from "../src/lib/entry-server.mjs";
import { accessConfigFromEnv, isLanSocket, lanFromEnv, makeAccessVerifier } from "../src/lib/cf-access.mjs";

/**
 * 관리 화면을 Cloudflare Access 뒤에서 열 때 (feat/kakao-flow).
 *   cleancare-admin.<도메인> → Access → cloudflared → app 의 사내 입구 3330
 * - 값(CF_ACCESS_TEAM_DOMAIN·CF_ACCESS_AUD)이 있으면: LAN 밖(소켓이 LAN 이 아님, 또는 Cloudflare 의 헤더가 있음)은 JWT 가 맞을 때만
 *   - Cloudflare 의 헤더가 있고 JWT 가 없거나 틀림 → 지금과 같은 404 / LAN 밖의 직접 요청 → 403
 * - LAN 의 직접 요청은 그대로. 값이 없으면 지금과 같다
 * 진짜 소켓 + 진짜 RSA 서명. Cloudflare 의 certs 만 가짜 fetch.
 */
const TEAM = "package-lab-test.cloudflareaccess.com";
const ISS = `https://${TEAM}`;
const AUD = "aud0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab";
const ADMIN_HOST = "cleancare-admin.example.test";
const PUBLIC_HOST = "apply.example.jp";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
let certFetches = 0;
const fakeFetch = (async (url: string) => {
  certFetches++;
  expect(url).toBe(`${ISS}/cdn-cgi/access/certs`);
  return new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "k1", alg: "RS256", n: jwk.n, e: jwk.e }] }), { status: 200 });
}) as unknown as typeof fetch;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(over: Record<string, unknown> = {}, opts: { kid?: string; alg?: string; key?: KeyObject } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" });
  const body = b64({ aud: [AUD], iss: ISS, exp: now + 600, iat: now - 5, nbf: now - 5, email: "owner@example.test", type: "app", ...over });
  const s = createSign("RSA-SHA256");
  s.update(`${head}.${body}`);
  return `${head}.${body}.${s.sign(opts.key ?? privateKey).toString("base64url")}`;
}

type Seen = { url: string; client: string; entry: string };
let calls: Seen[] = [];
const fakeNext = (req: http.IncomingMessage, res: http.ServerResponse) => {
  calls.push({ url: req.url ?? "", client: String(req.headers["x-intake-client"]), entry: String(req.headers["x-intake-entry"]) });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(calls.at(-1)));
};

const servers: http.Server[] = [];
async function listen(handler: http.RequestListener): Promise<number> {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return (s.address() as AddressInfo).port;
}
const cfg = { teamDomain: TEAM, issuer: ISS, aud: AUD };
// 시험의 소켓은 127.0.0.1. "LAN 밖" 을 만들려고 LAN 목록에서 뺀 것과, LAN 으로 넣은 것 둘
const outsideLan = new BlockList();
outsideLan.addSubnet("10.10.10.0", 24, "ipv4");
const insideLan = new BlockList();
insideLan.addSubnet("127.0.0.0", 8, "ipv4");
let outsidePort = 0;
let lanPort = 0;
let plainPort = 0;
beforeAll(async () => {
  const verify = makeAccessVerifier(cfg, { fetchImpl: fakeFetch });
  const publicCfg = { hostname: PUBLIC_HOST, actionIds: new Set<string>() };
  outsidePort = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg, access: { cfg: { lan: outsideLan }, verify } }));
  lanPort = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg, access: { cfg: { lan: insideLan }, verify } }));
  // 값이 없을 때 (지금과 같음)
  plainPort = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg }));
});
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

async function send(port: number, path: string, headers: Record<string, string> = {}) {
  calls = [];
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "GET", path, headers: { host: ADMIN_HOST, ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
  return { status, seen: calls[0] ?? null };
}
const viaCf = (extra: Record<string, string> = {}) => ({ "cf-ray": "8abc-NRT", "cf-connecting-ip": "203.0.113.7", ...extra });

describe("Access 의 값이 있을 때: Cloudflare 를 거친 관리 요청", () => {
  it("맞는 JWT → 관리 화면까지 (사내 입구와 같은 표시), 횟수 제한의 단위는 Cf-Connecting-Ip", async () => {
    const r = await send(outsidePort, "/admin", viaCf({ "cf-access-jwt-assertion": jwt() }));
    expect(r.status).toBe(200);
    expect(r.seen).toMatchObject({ url: "/admin", entry: "internal", client: "203.0.113.7" });
  });
  it("cloudflared 가 LAN 주소(같은 기계)에서 이어도 Cloudflare 의 헤더가 있으면 밖으로 센다 → JWT 없으면 404", async () => {
    expect((await send(lanPort, "/admin", viaCf())).status).toBe(404);
    expect((await send(lanPort, "/admin", viaCf({ "cf-access-jwt-assertion": jwt() }))).status).toBe(200);
  });
  const bad: [string, Record<string, string>][] = [
    ["JWT 없음", viaCf()],
    ["다른 키로 서명", viaCf({ "cf-access-jwt-assertion": jwt({}, { key: other.privateKey }) })],
    ["aud 가 다름", viaCf({ "cf-access-jwt-assertion": jwt({ aud: ["someone-else-aud-000000"] }) })],
    ["iss 가 다름", viaCf({ "cf-access-jwt-assertion": jwt({ iss: "https://evil.cloudflareaccess.com" }) })],
    ["기한 지남", viaCf({ "cf-access-jwt-assertion": jwt({ exp: Math.floor(Date.now() / 1000) - 3600 }) })],
    ["alg=none", viaCf({ "cf-access-jwt-assertion": `${b64({ alg: "none", kid: "k1" })}.${b64({ aud: [AUD], iss: ISS, exp: 9e9 })}.` })],
    ["HS256 바꿔치기", viaCf({ "cf-access-jwt-assertion": jwt({}, { alg: "HS256" }) })],
    ["모르는 kid", viaCf({ "cf-access-jwt-assertion": jwt({}, { kid: "nope" }) })],
    ["모양이 아님", viaCf({ "cf-access-jwt-assertion": "abc.def" })],
    ["서명을 고침 (본문 바꿈)", viaCf({ "cf-access-jwt-assertion": (() => { const [h, , sg] = jwt().split("."); return `${h}.${b64({ aud: [AUD], iss: ISS, exp: 9e9 })}.${sg}`; })() })],
  ];
  for (const [name, headers] of bad) {
    it(`${name} → 404 (지금과 같다, Next 에 닿지 않는다)`, async () => {
      const r = await send(outsidePort, "/admin", headers);
      expect(r.status).toBe(404);
      expect(r.seen).toBeNull();
    });
  }
  it("JWT 없이 서버 액션(Next-Action)을 다른 길로 불러도 막힌다", async () => {
    const r = await send(outsidePort, "/", viaCf({ "next-action": "60f1952f-login" }));
    expect(r.status).toBe(404);
  });
  it("JWT 가 없어도 공개 이름 + 손님의 길은 지금처럼 (터널을 3330 에 잘못 이은 경우의 손님)", async () => {
    const r = await send(outsidePort, "/apply", viaCf({ host: PUBLIC_HOST }));
    expect(r.status).toBe(200);
    expect(r.seen?.entry).toBe("public");
  });
});

describe("Access 의 값이 있을 때: LAN 밖의 직접 요청 (Cloudflare 헤더 없음)", () => {
  it("JWT 없으면 403, X-Forwarded-For 로 LAN 인 척해도 403", async () => {
    expect((await send(outsidePort, "/admin")).status).toBe(403);
    expect((await send(outsidePort, "/admin", { "x-forwarded-for": "10.10.10.5" })).status).toBe(403);
  });
  it("맞는 JWT 면 통과", async () => {
    expect((await send(outsidePort, "/admin", { "cf-access-jwt-assertion": jwt() })).status).toBe(200);
  });
});

describe("LAN 에서 온 것은 그대로", () => {
  it("LAN 의 직접 요청은 JWT 없이 관리 화면", async () => {
    const r = await send(lanPort, "/admin");
    expect(r.status).toBe(200);
    expect(r.seen).toMatchObject({ entry: "internal", client: "127.0.0.1" });
  });
});

describe("Access 의 값이 없을 때 (지금과 같다)", () => {
  it("Cloudflare 헤더 + 관리 화면 → 404, JWT 를 붙여도 404 (확인하지 않으므로 열지 않는다)", async () => {
    expect((await send(plainPort, "/admin", viaCf())).status).toBe(404);
    expect((await send(plainPort, "/admin", viaCf({ "cf-access-jwt-assertion": jwt() }))).status).toBe(404);
  });
  it("헤더 없는 직접 요청은 그대로 200", async () => {
    expect((await send(plainPort, "/admin")).status).toBe(200);
  });
});

describe("설정과 도구", () => {
  it("둘 다 비면 null, 하나만이면 시작을 멈춘다, 모양이 틀리면 멈춘다 (값은 메시지에 없다)", () => {
    expect(accessConfigFromEnv({})).toBeNull();
    expect(() => accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: TEAM })).toThrow(/함께/);
    expect(() => accessConfigFromEnv({ CF_ACCESS_AUD: AUD })).toThrow(/함께/);
    expect(() => accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: "evil/path", CF_ACCESS_AUD: AUD })).toThrow();
    expect(() => accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: "x" })).toThrow();
    try {
      accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: "secret-ish?" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-ish");
    }
    const c = accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: `https://${TEAM}/`, CF_ACCESS_AUD: AUD })!;
    expect(c.issuer).toBe(ISS);
  });
  it("LAN 목록: 기본 10.10.10.0/24 + 이 기계. IPv4 매핑 IPv6 도. 모양이 틀리면 멈춘다", () => {
    const lan = lanFromEnv({});
    expect(isLanSocket(lan, "10.10.10.25")).toBe(true);
    expect(isLanSocket(lan, "::ffff:10.10.10.25")).toBe(true);
    expect(isLanSocket(lan, "127.0.0.1")).toBe(true);
    expect(isLanSocket(lan, "172.18.0.5")).toBe(false);
    expect(isLanSocket(lan, "10.10.11.1")).toBe(false);
    expect(isLanSocket(lan, undefined)).toBe(false);
    expect(isLanSocket(lanFromEnv({ ADMIN_LAN_CIDRS: "192.168.1.0/24" }), "192.168.1.9")).toBe(true);
    expect(() => lanFromEnv({ ADMIN_LAN_CIDRS: "10.10.10.0/99" })).toThrow();
    expect(() => lanFromEnv({ ADMIN_LAN_CIDRS: "everything" })).toThrow();
  });
  it("certs 를 매번 받지 않는다 (1시간 둔다). 모르는 kid 는 1분에 한 번까지만 다시 받는다", async () => {
    let t = 1_000_000_000_000;
    let n = 0;
    const f = (async () => {
      n++;
      return new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "k1", n: jwk.n, e: jwk.e }] }));
    }) as unknown as typeof fetch;
    const v = makeAccessVerifier(cfg, { fetchImpl: f, now: () => t });
    const tok = (o: Record<string, unknown> = {}, k?: string) => jwt({ exp: Math.floor(t / 1000) + 600, iat: Math.floor(t / 1000), nbf: Math.floor(t / 1000), ...o }, { kid: k });
    expect((await v(tok())).ok).toBe(true);
    expect((await v(tok())).ok).toBe(true);
    expect(n).toBe(1);
    expect((await v(tok({}, "x1"))).ok).toBe(false);
    expect((await v(tok({}, "x2"))).ok).toBe(false);
    expect(n).toBe(1); // 1분 안에는 다시 받지 않는다 (첫 받기에서 1분이 지나지 않음)
    t += 61_000;
    expect((await v(tok({}, "x3"))).ok).toBe(false);
    expect(n).toBe(2);
  });
  it("certs 를 받지 못하면 거절 (열지 않는 쪽)", async () => {
    const v = makeAccessVerifier(cfg, { fetchImpl: (async () => new Response("no", { status: 500 })) as unknown as typeof fetch });
    expect(await v(jwt())).toEqual({ ok: false, reason: "kid" });
  });
  it("fake fetch 가 실제로 불렸다", () => {
    expect(certFetches).toBeGreaterThan(0);
  });
});
