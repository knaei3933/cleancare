import { describe, expect, it } from "vitest";
import type { Db } from "../src/lib/db";
import { createTestDb } from "./db-helper";
import { AdminAuth, AuthError } from "../src/lib/auth";
import { hashPassword, verifyPassword } from "../src/lib/password.mjs";
import { clientKey } from "../src/lib/client-ip.mjs";

const USER = "owner";
const PASS = "test-only-password-1234";
const HASH = hashPassword(PASS);
const T0 = new Date("2026-12-01T01:00:00Z");
const OWNER_IP = "198.51.100.10";
const ATTACKER_IP = "203.0.113.66";
const LOCK_MAX = 60 * 60 * 1000;

async function makeAuth(opts: { db?: Db; hash?: string } = {}) {
  const db = opts.db ?? (await createTestDb());
  let current = T0;
  const auth = new AdminAuth(db, { username: USER, passwordHash: opts.hash ?? HASH }, { now: () => current });
  return { auth, db, advance: (ms: number) => (current = new Date(current.getTime() + ms)) };
}

describe("비밀번호 해시", () => {
  it("맞는 비밀번호만 통과하고, 해시에는 원문이 없다", () => {
    expect(HASH).not.toContain(PASS);
    expect(HASH).not.toContain("$");
    expect(verifyPassword(PASS, HASH)).toBe(true);
    expect(verifyPassword("wrong", HASH)).toBe(false);
    expect(verifyPassword(PASS, "garbage")).toBe(false);
  });
});

describe("대표 로그인", () => {
  it("로그인 없이(세션 없음·가짜 세션) 대표 기능은 거절한다", async () => {
    const { auth } = await makeAuth();
    await expect(auth.requireAdmin(undefined)).rejects.toBeInstanceOf(AuthError);
    await expect(auth.requireAdmin("")).rejects.toBeInstanceOf(AuthError);
    await expect(auth.requireAdmin("not-a-real-session-token")).rejects.toBeInstanceOf(AuthError);
    expect(await auth.check(undefined)).toBeNull();
    expect(await auth.check("A".repeat(43))).toBeNull();
  });

  it("틀린 비밀번호는 로그인 실패", async () => {
    const { auth } = await makeAuth();
    expect((await auth.login(USER, "nope", OWNER_IP)).ok).toBe(false);
    expect((await auth.login("someone", PASS, OWNER_IP)).ok).toBe(false);
  });

  it("맞으면 세션이 생기고, DB 에는 세션 토큰의 해시만 남는다", async () => {
    const { auth, db } = await makeAuth();
    const s = await auth.login(USER, PASS, OWNER_IP);
    if (!s.ok) throw new Error();
    expect((await auth.requireAdmin(s.token)).username).toBe(USER);
    const rows = await db.query<{ token_hash: string }>("select token_hash from admin_sessions");
    expect(rows[0].token_hash).not.toBe(s.token);
  });

  it("세션이 만료되면 거절, 로그아웃해도 거절", async () => {
    const { auth, advance } = await makeAuth();
    const s = await auth.login(USER, PASS, OWNER_IP);
    if (!s.ok) throw new Error();
    advance(13 * 3600 * 1000);
    await expect(auth.requireAdmin(s.token)).rejects.toBeInstanceOf(AuthError);
    const s2 = await auth.login(USER, PASS, OWNER_IP);
    if (!s2.ok) throw new Error();
    await auth.logout(s2.token);
    await expect(auth.requireAdmin(s2.token)).rejects.toBeInstanceOf(AuthError);
  });
});

describe("총당 시도 막기는 보낸 곳별 (M2)", () => {
  it("다른 곳에서 아무리 틀려도 대표는 자기 곳에서 로그인할 수 있다", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 30; i++) await auth.login(i % 2 ? USER : "someone", "nope", ATTACKER_IP);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("같은 곳에서 5번 틀리면 그 곳만 잠기고, 맞는 비밀번호도 잠시 거절", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 5; i++) await auth.login(USER, "nope", ATTACKER_IP);
    const r = await auth.login(USER, PASS, ATTACKER_IP);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("LOCKED");
    if (!r.ok && r.reason === "LOCKED") expect(r.scope).toBe("source");
  });

  it("잠금은 시간이 지나면 풀리고, 또 틀리면 더 길게 잠긴다 (점점 길어짐)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 5; i++) await auth.login(USER, "nope", ATTACKER_IP);
    const first = await auth.login(USER, PASS, ATTACKER_IP);
    if (first.ok || first.reason !== "LOCKED") throw new Error("expected lock");
    const firstMs = first.retryAfterMs;
    advance(firstMs + 1000);
    expect((await auth.login(USER, "nope", ATTACKER_IP)).ok).toBe(false); // 풀린 뒤 한 번 더 틀림
    const second = await auth.login(USER, PASS, ATTACKER_IP);
    if (second.ok || second.reason !== "LOCKED") throw new Error("expected second lock");
    expect(second.retryAfterMs).toBeGreaterThan(firstMs);
  });

  it("잠금 기록은 DB 에 있어서 서버를 다시 띄워도 남는다", async () => {
    const a = await makeAuth();
    for (let i = 0; i < 5; i++) await a.auth.login(USER, "nope", ATTACKER_IP);
    const b = await makeAuth({ db: a.db });
    expect((await b.auth.login(USER, PASS, ATTACKER_IP)).ok).toBe(false);
    expect((await b.auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("로그인에 성공하면 그 곳의 실패 횟수는 0 으로", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 4; i++) await auth.login(USER, "nope", OWNER_IP);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
    for (let i = 0; i < 4; i++) await auth.login(USER, "nope", OWNER_IP);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });
});

describe("비밀번호를 바꾸면 기존 세션은 무효 (L4)", () => {
  it("다른 해시로 띄운 서버에서는 예전 세션이 통하지 않는다", async () => {
    const a = await makeAuth();
    const s = await a.auth.login(USER, PASS, OWNER_IP);
    if (!s.ok) throw new Error();
    expect(await a.auth.check(s.token)).not.toBeNull();
    const b = await makeAuth({ db: a.db, hash: hashPassword("another-test-only-pass-99") });
    expect(await b.auth.check(s.token)).toBeNull();
    // 같은 해시로 다시 띄우면 그대로 통한다 (재시작만으로는 로그아웃되지 않음)
    const c = await makeAuth({ db: a.db });
    expect(await c.auth.check(s.token)).not.toBeNull();
  });
});

describe("login_attempts 정리 (L-r2-3)", () => {
  const DAY = 24 * 3600 * 1000;

  it("마지막 실패에서 하루가 지나면 실패 횟수를 처음부터 센다", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 4; i++) await auth.login(USER, "nope", ATTACKER_IP);
    advance(DAY + 60_000);
    await auth.login(USER, "nope", ATTACKER_IP); // 리셋되지 않았다면 5번째 → 잠김
    expect((await auth.login(USER, PASS, ATTACKER_IP)).ok).toBe(true);
  });

  it("하루가 지나면 잠금 길이(배수)도 처음(1분)으로 돌아간다", async () => {
    const { auth, advance } = await makeAuth();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 5; i++) await auth.login(USER, "nope", ATTACKER_IP);
      advance(LOCK_MAX);
    }
    advance(DAY + 60_000);
    for (let i = 0; i < 5; i++) await auth.login(USER, "nope", ATTACKER_IP);
    const r = await auth.login(USER, PASS, ATTACKER_IP);
    if (r.ok || r.reason !== "LOCKED") throw new Error("expected lock");
    expect(r.retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it("하루 넘게 지난(잠금도 끝난) 기록은 지운다", async () => {
    const { auth, advance, db } = await makeAuth();
    for (let i = 0; i < 30; i++) await auth.login(USER, "nope", `10.9.0.${i}`);
    expect((await db.query("select 1 from login_attempts")).length).toBeGreaterThan(0);
    advance(DAY + 60_000);
    await auth.login(USER, PASS, OWNER_IP);
    expect(await db.query("select 1 from login_attempts")).toHaveLength(0);
  });
});

describe("IPv6 로 주소를 바꿔 가며 잠금을 피할 수 없다 (REVIEW-nas M3)", () => {
  it("같은 /64 안에서 매번 다른 주소로 5번 틀리면, 같은 /64 의 다른 주소도 잠긴다. 다른 /64 의 대표는 들어간다", async () => {
    const { auth } = await makeAuth();
    const via = (ip: string) => clientKey(`6.6.6.6, ${ip}`, "172.30.0.5", 1);
    for (let i = 1; i <= 5; i++) expect((await auth.login(USER, "nope", via(`2001:db8:66:1::${i.toString(16)}`))).ok).toBe(false);
    const r = await auth.login(USER, PASS, via("2001:db8:66:1:abcd::99"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("LOCKED");
    expect((await auth.login(USER, PASS, via("2001:db8:77:1::1"))).ok).toBe(true);
  });
});

describe("아이디 전체의 느슨한 상한 (REVIEW-nas R1): 15분에 20번 틀리면 그 아이디를 잠시 잠근다", () => {
  const ip6 = (i: number) => clientKey(`2001:db8:${(0x100 + i).toString(16)}::1`, "172.30.0.5", 1); // /64 를 매번 바꾸는 공격자 (/48 보유)

  it("곳을 바꿔 가며 20번 틀리면, 처음 보는 곳의 대표도 맞는 비밀번호로 못 들어간다 (잠금, 15분 이하)", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 20; i++) expect((await auth.login(USER, "nope", ip6(i))).ok).toBe(false);
    const r = await auth.login(USER, PASS, OWNER_IP);
    expect(r.ok).toBe(false);
    if (!r.ok && r.reason === "LOCKED") {
      expect(r.scope).toBe("account");
      expect(r.retryAfterMs).toBeGreaterThan(0);
      expect(r.retryAfterMs).toBeLessThanOrEqual(15 * 60 * 1000);
    } else throw new Error("expected LOCKED");
  });

  it("19번까지는 잠그지 않는다", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 19; i++) await auth.login(USER, "nope", ip6(i));
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("15분보다 오래된 실패는 세지 않는다 (10번 → 16분 뒤 10번 → 들어간다)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 10; i++) await auth.login(USER, "nope", ip6(i));
    advance(16 * 60 * 1000);
    for (let i = 10; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("잠금은 15분 안에 풀린다 (잠긴 동안의 시도는 세지 않으므로 늘어나지 않음)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    for (let i = 0; i < 30; i++) expect((await auth.login(USER, "nope", ip6(100 + i))).ok).toBe(false);
    const r = await auth.login(USER, PASS, OWNER_IP);
    if (r.ok || r.reason !== "LOCKED") throw new Error("expected LOCKED");
    advance(r.retryAfterMs + 1000);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("다른 아이디로 틀린 것은 대표의 아이디를 잠그지 않는다", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 25; i++) await auth.login("someone", "nope", ip6(i));
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("성공하면 그 아이디의 실패 기록을 지운다", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 19; i++) await auth.login(USER, "nope", ip6(i));
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
    for (let i = 0; i < 19; i++) await auth.login(USER, "nope", ip6(200 + i));
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  // REVIEW-nas 재검수 2 S2: 경계 (19/20/21번, 창의 안과 밖)
  const MIN = 60 * 1000;
  const WINDOW = 15 * MIN;

  it("경계: 1~20번째는 INVALID, 21번째부터 LOCKED(account), 잠긴 시도는 기록되지 않는다", async () => {
    const { auth, db } = await makeAuth();
    for (let i = 0; i < 20; i++) {
      const r = await auth.login(USER, "nope", ip6(i));
      expect(r.ok ? "ok" : r.reason, `#${i + 1}`).toBe("INVALID");
    }
    for (let i = 20; i < 23; i++) {
      const r = await auth.login(USER, "nope", ip6(i));
      if (r.ok || r.reason !== "LOCKED") throw new Error(`#${i + 1}: expected LOCKED`);
      expect(r.scope).toBe("account");
    }
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from login_account_failures");
    expect(n).toBe(20);
  });

  it("경계: 창은 정확히 15분 (14분 59초 뒤에는 잠김·남은 1초, 15분 1초 뒤에는 풀림)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    advance(WINDOW - 1000);
    const r = await auth.login(USER, PASS, OWNER_IP);
    if (r.ok || r.reason !== "LOCKED") throw new Error("expected LOCKED at 14:59");
    expect(r.scope).toBe("account");
    expect(r.retryAfterMs).toBe(1000);
    advance(2000);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("경계: 창 안의 19번 + 1번 = 잠김, 창 밖(15분 1초 전)의 1번 + 19번 = 안 잠김", async () => {
    const inside = await makeAuth();
    await inside.auth.login(USER, "nope", ip6(0));
    inside.advance(WINDOW - 1000);
    for (let i = 1; i < 20; i++) await inside.auth.login(USER, "nope", ip6(i));
    const r = await inside.auth.login(USER, PASS, OWNER_IP);
    expect(r.ok ? "ok" : r.reason).toBe("LOCKED");

    const outside = await makeAuth();
    await outside.auth.login(USER, "nope", ip6(0));
    outside.advance(WINDOW + 1000);
    for (let i = 1; i < 20; i++) await outside.auth.login(USER, "nope", ip6(i));
    expect((await outside.auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("풀리는 시각은 최근 20번 중 가장 오래된 실패 + 15분 (가장 새 실패 기준이 아님)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 10; i++) await auth.login(USER, "nope", ip6(i));
    advance(5 * MIN);
    for (let i = 10; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    const r = await auth.login(USER, PASS, OWNER_IP);
    if (r.ok || r.reason !== "LOCKED") throw new Error("expected LOCKED");
    expect(r.retryAfterMs).toBe(10 * MIN);
    advance(10 * MIN + 1000);
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("잠긴 동안 시간이 흐르며 계속 틀려도 잠금은 늘어나지 않는다 (15분 1초 뒤 들어간다)", async () => {
    const { auth, advance } = await makeAuth();
    for (let i = 0; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    for (let m = 1; m <= 14; m++) {
      advance(MIN);
      for (let j = 0; j < 3; j++) expect((await auth.login(USER, "nope", ip6(300 + m * 3 + j))).ok).toBe(false);
    }
    advance(MIN + 1000); // 처음 실패에서 15분 1초
    expect((await auth.login(USER, PASS, OWNER_IP)).ok).toBe(true);
  });

  it("기록은 DB 에 있고 아이디는 해시로만 남는다", async () => {
    const { auth, db } = await makeAuth();
    for (let i = 0; i < 20; i++) await auth.login(USER, "nope", ip6(i));
    const rows = await db.query<{ key: string }>("select key from login_account_failures");
    expect(rows.length).toBe(20);
    for (const r of rows) expect(r.key).not.toContain(USER);
    const again = new AdminAuth(db, { username: USER, passwordHash: HASH }, { now: () => T0 });
    expect((await again.login(USER, PASS, OWNER_IP)).ok).toBe(false);
  });
});
