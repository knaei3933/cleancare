import { describe, expect, it } from "vitest";
import {
  customerActionIds,
  customerLinkOrigin,
  isPublicPath,
  parsePublicHostname,
  publicGate,
  publicPathAllowed,
} from "../src/lib/public-entry.mjs";

/**
 * 공개 입구 (Cloudflare Tunnel → app 의 공개 포트) 의 문지기.
 * 기대 값의 출처 = 대표의 결정 (TASK): 손님의 길 /apply · /my · /api/kakao(skill) · 그 정적 파일만, 나머지(/admin 등)는 404.
 */
const HOST = "apply.example.jp";
const ALLOWED = new Set(["a-apply", "a-my", "a-driver"]);
const gate = (method: string, url: string, extra: { host?: string; action?: string } = {}) =>
  publicGate({ method, url, host: extra.host ?? HOST, nextAction: extra.action }, { hostname: HOST, actionIds: ALLOWED });

describe("공개 호스트 이름", () => {
  it("이름만 받는다 (소문자로), 비면 null", () => {
    expect(parsePublicHostname("Apply.Example.JP")).toBe("apply.example.jp");
    expect(parsePublicHostname("")).toBeNull();
    expect(parsePublicHostname(undefined)).toBeNull();
  });
  it("https://·포트·경로가 붙은 값은 시작을 멈춘다", () => {
    for (const bad of ["https://apply.example.jp", "apply.example.jp:443", "apply.example.jp/apply", "a b", "localhost"]) {
      expect(() => parsePublicHostname(bad), bad).toThrow();
    }
  });
});

describe("손님의 길", () => {
  it("열리는 길", () => {
    const token = "a".repeat(43);
    for (const p of [
      "/", "/apply", "/my", "/api/kakao/skill", "/_next/static/chunks/app.js", "/_next/static/css/a.css", "/apply?_rsc=1",
      `/driver/r/${token}`, "/_next/static/chunks/app/driver/r/%5Btoken%5D/page-0123abcd.js",
    ]) {
      expect(isPublicPath(p), p).toBe(true);
    }
  });
  it("닫히는 길 (관리 화면·그 밖)", () => {
    const token = "a".repeat(43);
    for (const p of [
      "/admin", "/admin/", "/admin/login", "/admin/calendar", "/admin/reply-draft", "/admin/0b5c",
      "/applyx", "/my/x", "/api/kakao", "/api/kakao/skill/x", "/api/other", "/_next/image", "/_next/static",
      `/driver/r/${token}x`, "/driver/r/short", "/driver/r/%61".repeat(43), "/driver/r", "/driver/r/",
      "/_next/static/../../admin", "/%61dmin", "//admin", "/apply/../admin", "/favicon.ico", "/robots.txt",
    ]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});

describe("문지기 (publicGate)", () => {
  const token = "a".repeat(43);
  it("손님의 길은 통과", () => {
    expect(gate("GET", "/apply")).toBe(true);
    expect(gate("HEAD", "/my")).toBe(true);
    expect(gate("POST", "/api/kakao/skill")).toBe(true);
    expect(gate("GET", "/_next/static/chunks/x.js")).toBe(true);
  });
  it("/admin · /admin/* · 관리 API 는 막는다", () => {
    expect(gate("GET", "/admin")).toBe(false);
    expect(gate("GET", "/admin/login")).toBe(false);
    expect(gate("POST", "/admin/login")).toBe(false);
    expect(gate("GET", "/admin/calendar")).toBe(false);
  });
  it("호스트 이름이 다르면 막는다 (대문자·끝의 점·포트 붙음은 같은 이름)", () => {
    expect(gate("GET", "/apply", { host: "other.example.jp" })).toBe(false);
    expect(gate("GET", "/apply", { host: "10.10.10.3:3331" })).toBe(false);
    expect(gate("GET", "/apply", { host: "" })).toBe(false);
    expect(gate("GET", "/apply", { host: "APPLY.example.jp" })).toBe(true);
    expect(gate("GET", "/apply", { host: "apply.example.jp:443" })).toBe(true);
    expect(gate("GET", "/apply", { host: "apply.example.jp." })).toBe(true);
  });
  it("GET·HEAD·POST 말고는 막는다", () => {
    for (const m of ["PUT", "DELETE", "PATCH", "OPTIONS", "TRACE"]) expect(gate(m, "/apply"), m).toBe(false);
  });
  it("서버 액션: 손님 화면(/apply·/my)에서 손님의 액션만. 관리 액션(로그인 등)은 손님 길로 와도 막는다", () => {
    expect(gate("POST", "/apply", { action: "a-apply" })).toBe(true);
    expect(gate("POST", "/my", { action: "a-my" })).toBe(true);
    expect(gate("POST", "/apply", { action: "a-admin-login" })).toBe(false);
    expect(gate("POST", "/api/kakao/skill", { action: "a-apply" })).toBe(false);
    expect(gate("GET", "/apply", { action: "a-admin-login" })).toBe(false);
    expect(gate("POST", `/driver/r/${token}`, { action: "a-driver" })).toBe(true);
    expect(gate("POST", `/driver/r/${token}`, { action: "a-admin" })).toBe(false);
    expect(gate("POST", `/driver/r/${token}`)).toBe(false);
  });
  it("손님 화면의 POST 는 액션 헤더가 있어야 한다 (본문의 $ACTION_ID 로 관리 액션을 부르지 못하게)", () => {
    expect(gate("POST", "/apply")).toBe(false);
    expect(gate("POST", "/my")).toBe(false);
    expect(gate("POST", "/")).toBe(false);
  });
});

describe("손님 액션 목록 (server-reference-manifest)", () => {
  it("모든 사용처가 손님·driver 화면인 액션만 고른다", () => {
    const manifest = {
      node: {
        "a-apply": { workers: { "app/apply/page": {} } },
        "a-my": { workers: { "app/my/page": {}, "app/apply/page": {} } },
        "a-driver": { workers: { "app/driver/r/[token]/page": {} } },
        "a-admin-login": { workers: { "app/admin/login/page": {} } },
        "a-driver-admin": { workers: { "app/driver/r/[token]/page": {}, "app/admin/[id]/page": {} } },
        "a-shared": { workers: { "app/my/page": {}, "app/admin/[id]/page": {} } },
        "a-none": { workers: {} },
      },
      edge: { "a-edge": { workers: { "app/apply/page": {} } } },
    };
    expect([...customerActionIds(manifest)].sort()).toEqual(["a-apply", "a-driver", "a-my"]);
  });
});

describe("앱 안의 두 번째 문 (middleware 가 쓰는 publicPathAllowed: 호스트·액션 목록 없이 길만)", () => {
  const ok = (method: string, url: string, nextAction?: string) => publicPathAllowed({ method, url, nextAction });
  it("관리 화면·그 밖은 막는다", () => {
    for (const p of ["/admin", "/admin/login", "/admin/calendar", "/api/other"]) expect(ok("GET", p), p).toBe(false);
    expect(ok("POST", "/admin/login", "any")).toBe(false);
  });
  it("손님의 길은 연다, 액션은 /apply·/my 의 POST 에서만", () => {
    expect(ok("GET", "/apply")).toBe(true);
    expect(ok("POST", "/my", "x")).toBe(true);
    expect(ok("POST", "/api/kakao/skill")).toBe(true);
    expect(ok("POST", "/api/kakao/skill", "x")).toBe(false);
    expect(ok("POST", "/apply")).toBe(false);
    expect(ok("PUT", "/apply")).toBe(false);
    expect(ok("GET", `/driver/r/${"a".repeat(43)}`)).toBe(true);
    expect(ok("POST", `/driver/r/${"a".repeat(43)}`, "a-driver")).toBe(true);
  });
});

describe("middleware.ts (앱 안의 두 번째 문)", () => {
  it("공개 입구 표시(x-intake-entry: public)가 있는 관리 화면 요청은 404, 사내는 그대로", async () => {
    const { middleware } = await import("../middleware");
    const { NextRequest } = await import("next/server");
    const req = (path: string, entry?: string, method = "GET") =>
      new NextRequest(`http://${HOST}${path}`, { method, headers: entry ? { "x-intake-entry": entry } : {} });
    expect(middleware(req("/admin/login", "public")).status).toBe(404);
    expect(middleware(req("/admin", "public")).status).toBe(404);
    expect(middleware(req("/apply", "public")).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(req("/admin/login", "internal")).headers.get("x-middleware-next")).toBe("1");
    // 표시가 없으면 (server.mjs 없이 next start) 사내로 본다: 지금까지와 같음
    expect(middleware(req("/admin/login")).headers.get("x-middleware-next")).toBe("1");
  });

  it("review M2: driver 画面は noindex・no-referrer・no-store をつける", async () => {
    const { middleware } = await import("../middleware");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest(`http://${HOST}/driver/r/${"a".repeat(43)}`, { headers: { "x-intake-entry": "public" } });
    const res = middleware(req);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("관리 화면에서 다시 만든 손님 링크의 앞부분 (customerLinkOrigin)", () => {
  it("공개했으면 https://<PUBLIC_HOSTNAME> (관리 화면은 사내 주소라 window.location 을 쓰면 손님이 못 연다)", () => {
    expect(customerLinkOrigin({ PUBLIC_HOSTNAME: "Apply.Example.JP" })).toBe("https://apply.example.jp");
  });
  it("공개하지 않았으면 null (지금처럼 화면의 주소)", () => {
    expect(customerLinkOrigin({})).toBeNull();
    expect(customerLinkOrigin({ PUBLIC_HOSTNAME: "" })).toBeNull();
  });
});

describe("검수 REVIEW-public 의 Low (L1·L2·L5)", () => {
  it("L1: 액션 목록이 비어 있으면(manifest 를 못 읽음) 어느 액션도 통과하지 않는다", () => {
    const empty = (url: string, action: string) =>
      publicGate({ method: "POST", url, host: HOST, nextAction: action }, { hostname: HOST, actionIds: new Set() });
    for (const a of ["a-apply", "a-my", "a-admin-login", ""]) {
      expect(empty("/apply", a), a).toBe(false);
      expect(empty("/my", a), a).toBe(false);
    }
  });
  it("L2: 정적 파일의 규칙은 경로의 처음부터 (다른 길 안의 /_next/static/ 은 닫힘)", () => {
    for (const p of ["/admin/_next/static/x.js", "/admin/x/_next/static/y.js", "/x/_next/static/chunks/a.js", "/apply/_next/static/a.js"]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
  it("L2: Host 는 이름 전체가 같아야 한다 (앞·뒤에 붙은 이름은 다른 이름)", () => {
    for (const h of ["evil-apply.example.jp", "xapply.example.jp", "apply.example.jp.evil.com", "a.apply.example.jp", "apply.example.jpx", "apply-example.jp"]) {
      expect(gate("GET", "/apply", { host: h }), h).toBe(false);
    }
  });
  it("L5: 관리 화면의 JS(관리 액션 ID 가 든 chunk)는 밖에서 읽을 수 없다", () => {
    for (const p of [
      "/_next/static/chunks/app/admin/page-0123abcd.js",
      "/_next/static/chunks/app/admin/login/page-630fad294ab18983.js",
      "/_next/static/chunks/app/admin/[id]/page-c743c241c6e6ae1a.js",
      "/_next/static/chunks/app/admin/%5Bid%5D/page-c743.js",
      "/_next/static/chunks/app/admin/reply-draft/page-7493.js",
      "/_next/static/chunks/app/admin/calendar/page-1.js",
      "/_next/static/chunks/app/api/kakao/skill/route-1.js",
      "/_next/static/chunks/app/x/page-1.js",
      "/_next/static/chunks/pages/_app-1.js",
      "/_next/static/chunks/app/layout-1.js/x",
    ]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
  it("L5: 손님 화면이 쓰는 정적 파일은 연다", () => {
    for (const p of [
      "/_next/static/chunks/app/apply/page-f6caca6699cad885.js",
      "/_next/static/chunks/app/my/page-b0f851a462d623fb.js",
      "/_next/static/chunks/app/_not-found/page-1a2b.js",
      "/_next/static/chunks/app/layout-6e96549d1b3437b3.js",
      "/_next/static/chunks/app/page-7565bad7f1545d15.js",
      "/_next/static/chunks/9-249b6fac39727fab.js",
      "/_next/static/chunks/6adbd0bf-c05dce25b21ef4fe.js",
      "/_next/static/chunks/webpack-d482b399378f303e.js",
      "/_next/static/chunks/main-app-1.js",
      "/_next/static/css/0a1b2c.css",
      "/_next/static/media/font-1.woff2",
      "/_next/static/n1QQ6_EIyoC8_ggM79x4u/_buildManifest.js",
      "/_next/static/n1QQ6_EIyoC8_ggM79x4u/_ssgManifest.js",
    ]) {
      expect(isPublicPath(p), p).toBe(true);
    }
  });
});
