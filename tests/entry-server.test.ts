import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { entryConfig, makeEntryHandler } from "../src/lib/entry-server.mjs";

/**
 * server.mjs 의 두 입구를 진짜 소켓으로 시험한다 (Next 의 handle 만 가짜: 받은 헤더를 그대로 돌려준다).
 * - 사내 입구 (10.10.10.3:3330): 전부 지금까지처럼. 앞에 프록시가 없으므로 X-Forwarded-For 는 믿지 않는다 (hops 0)
 * - 공개 입구 (cloudflared 만 닿는 포트): 공개 호스트 이름 + 손님의 길만. 손님 주소 = X-Forwarded-For 의 끝 (hops 1)
 */
const HOST = "apply.example.jp";
const LOGIN_ACTION = "60f1952f-login";
const APPLY_ACTION = "605f522c-apply";
const actionIds = new Set([APPLY_ACTION]);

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
  internalPort = await listen(makeEntryHandler(fakeNext, { kind: "internal", hops: 0, publicCfg: { hostname: HOST, actionIds } }));
  publicPort = await listen(makeEntryHandler(fakeNext, { kind: "public", hops: 1, publicCfg: { hostname: HOST, actionIds } }));
});
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

async function send(port: number, method: string, path: string, headers: Record<string, string> = {}) {
  calls = [];
  // fetch 는 Host 를 바꾸지 못하므로 http.request
  const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.end(method === "POST" ? "{}" : undefined);
  });
  return { status, seen: status === 200 ? (JSON.parse(text) as Seen) : null, nextCalled: calls.length > 0 };
}
const pub = (method: string, path: string, headers: Record<string, string> = {}) =>
  send(publicPort, method, path, { host: HOST, ...headers });

describe("공개 입구: 관리 화면은 404 (Next 에 닿지도 않는다)", () => {
  for (const [method, path, extra] of [
    ["GET", "/admin", {}],
    ["GET", "/admin/", {}],
    ["GET", "/admin/login", {}],
    ["POST", "/admin/login", { "next-action": LOGIN_ACTION }],
    ["GET", "/admin/calendar", {}],
    ["GET", "/admin/reply-draft", {}],
    ["GET", "/admin/00000000-0000-0000-0000-000000000000", {}],
    // 서버 액션은 어느 경로로도 불리므로: 손님 화면에 로그인 액션을 붙여 와도 막는다
    ["POST", "/apply", { "next-action": LOGIN_ACTION }],
    ["POST", "/my", { "next-action": LOGIN_ACTION }],
    // 헤더 없이 본문($ACTION_ID_…)으로 부르는 길
    ["POST", "/apply", { "content-type": "multipart/form-data; boundary=x" }],
    ["GET", "/api/other", {}],
    ["GET", "/_next/image?url=x", {}],
  ] as const) {
    it(`${method} ${path} ${Object.keys(extra).join(",")}`, async () => {
      const r = await pub(method, path, extra);
      expect(r.status).toBe(404);
      expect(r.nextCalled).toBe(false);
    });
  }

  it("공개 호스트 이름이 아니면 손님의 길도 404", async () => {
    const r = await send(publicPort, "GET", "/apply", { host: "evil.example.com" });
    expect(r.status).toBe(404);
    expect(r.nextCalled).toBe(false);
  });
});

describe("공개 입구: 손님의 길은 200", () => {
  for (const [method, path, extra] of [
    ["GET", "/", {}],
    ["GET", "/apply", {}],
    ["GET", "/my", {}],
    ["POST", "/apply", { "next-action": APPLY_ACTION }],
    ["POST", "/api/kakao/skill", { "content-type": "application/json" }],
    ["GET", "/_next/static/chunks/app/apply/page-abc.js", {}],
  ] as const) {
    it(`${method} ${path}`, async () => {
      const r = await pub(method, path, extra);
      expect(r.status).toBe(200);
      expect(r.seen?.entry).toBe("public");
    });
  }

  it("손님 주소 = Cloudflare 가 끝에 붙인 주소 (손님이 앞에 꾸며 넣은 값은 무시)", async () => {
    const r = await pub("GET", "/apply", { "x-forwarded-for": "6.6.6.6, 198.51.100.20" });
    expect(r.seen?.client).toBe("198.51.100.20");
  });

  it("손님이 보낸 x-intake-client · x-intake-entry 는 지우고 다시 쓴다", async () => {
    const r = await pub("GET", "/apply", { "x-forwarded-for": "198.51.100.20", "x-intake-client": "1.2.3.4", "x-intake-entry": "internal" });
    expect(r.seen).toEqual({ url: "/apply", client: "198.51.100.20", entry: "public" });
  });
});

describe("사내 입구: 지금까지처럼", () => {
  for (const path of ["/admin", "/admin/login", "/admin/calendar", "/apply", "/my"]) {
    it(`GET ${path} 는 Next 로`, async () => {
      const r = await send(internalPort, "GET", path, { host: "10.10.10.3:3330" });
      expect(r.status).toBe(200);
      expect(r.seen?.entry).toBe("internal");
    });
  }
  it("로그인 액션도 사내에서는 된다", async () => {
    const r = await send(internalPort, "POST", "/admin/login", { host: "10.10.10.3:3330", "next-action": LOGIN_ACTION });
    expect(r.status).toBe(200);
  });

  it("X-Forwarded-For 를 꾸며도 소켓 주소로 센다 (신청 횟수 제한·로그인 잠금을 피하지 못한다)", async () => {
    for (const xff of ["6.6.6.6", "6.6.6.6, 7.7.7.7", "2001:db8::1"]) {
      const r = await send(internalPort, "GET", "/admin/login", { host: "10.10.10.3:3330", "x-forwarded-for": xff });
      expect(r.seen?.client, xff).toBe("127.0.0.1");
    }
  });
  it("x-intake-client · x-intake-entry 를 꾸며도 덮어쓴다", async () => {
    const r = await send(internalPort, "GET", "/apply", { host: "10.10.10.3:3330", "x-intake-client": "9.9.9.9", "x-intake-entry": "public" });
    expect(r.seen).toEqual({ url: "/apply", client: "127.0.0.1", entry: "internal" });
  });

  it("Tunnel 이 잘못 사내 포트로 이어져도 (공개 호스트 이름·Cloudflare 헤더) 관리 화면은 404", async () => {
    const variants: Record<string, string>[] = [{ host: HOST }, { host: "10.10.10.3:3330", "cf-connecting-ip": "198.51.100.20" }, { host: "10.10.10.3:3330", "cf-ray": "abc-NRT" }];
    for (const h of variants) {
      const blocked = await send(internalPort, "GET", "/admin/login", h);
      expect(blocked.status, JSON.stringify(h)).toBe(404);
      expect(blocked.nextCalled).toBe(false);
      const open = await send(internalPort, "GET", "/apply", { ...h, host: HOST });
      expect(open.status).toBe(200);
      // 사내 입구이므로 XFF 는 여전히 믿지 않는다
      expect(open.seen?.client).toBe("127.0.0.1");
      expect(open.seen?.entry).toBe("public");
    }
  });
});

describe("입구 설정 (환경 변수)", () => {
  it("PUBLIC_PORT 가 없으면 사내 입구 하나 (지금과 같음)", () => {
    const c = entryConfig({ PORT: "3330", TRUSTED_PROXY_HOPS: "0" });
    expect(c.internal).toEqual({ port: 3330, hops: 0 });
    expect(c.public).toBeNull();
  });
  it("PUBLIC_PORT 가 있으면 PUBLIC_HOSTNAME 이 꼭 있어야 하고, 공개 입구의 단수는 기본 1", () => {
    const c = entryConfig({ PORT: "3330", TRUSTED_PROXY_HOPS: "0", PUBLIC_PORT: "3331", PUBLIC_HOSTNAME: "Apply.Example.JP" });
    expect(c.public).toEqual({ port: 3331, hops: 1, hostname: "apply.example.jp" });
    expect(c.internal.hops).toBe(0);
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "3331" })).toThrow(/PUBLIC_HOSTNAME/);
  });
  it("공개 포트와 사내 포트가 같으면 시작하지 않는다", () => {
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "3330", PUBLIC_HOSTNAME: HOST })).toThrow(/PUBLIC_PORT/);
  });
  it("포트·단수의 이상한 값은 시작을 멈춘다", () => {
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "x", PUBLIC_HOSTNAME: HOST })).toThrow(/PUBLIC_PORT/);
    expect(() => entryConfig({ PORT: "3330", PUBLIC_PORT: "3331", PUBLIC_HOSTNAME: HOST, PUBLIC_PROXY_HOPS: "9" })).toThrow();
  });
  it("PUBLIC_PROXY_HOPS 로 공개 입구의 단수를 바꿀 수 있다", () => {
    expect(entryConfig({ PUBLIC_PORT: "3331", PUBLIC_HOSTNAME: HOST, PUBLIC_PROXY_HOPS: "2" }).public?.hops).toBe(2);
  });
});
