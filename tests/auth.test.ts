import { describe, expect, it } from "vitest";
import { createMemoryDb } from "../src/lib/db";
import { AdminAuth, AuthError } from "../src/lib/auth";
import { hashPassword, verifyPassword } from "../src/lib/password.mjs";

const USER = "owner";
const PASS = "test-only-password-1234";

async function makeAuth(now = new Date("2026-12-01T01:00:00Z")) {
  const db = await createMemoryDb();
  let current = now;
  const auth = new AdminAuth(db, { username: USER, passwordHash: hashPassword(PASS) }, { now: () => current });
  return { auth, db, advance: (ms: number) => (current = new Date(current.getTime() + ms)) };
}

describe("비밀번호 해시", () => {
  it("맞는 비밀번호만 통과하고, 해시에는 원문이 없다", () => {
    const h = hashPassword(PASS);
    expect(h).not.toContain(PASS);
    expect(h).not.toContain("$"); // .env 의 변수 치환을 피한다
    expect(verifyPassword(PASS, h)).toBe(true);
    expect(verifyPassword("wrong", h)).toBe(false);
    expect(verifyPassword(PASS, "garbage")).toBe(false);
  });
});

describe("대표 로그인", () => {
  it("로그인 없이(세션 없음·가짜 세션) 대표 기능은 거절한다", async () => {
    const { auth } = await makeAuth();
    await expect(auth.requireAdmin(undefined)).rejects.toBeInstanceOf(AuthError);
    await expect(auth.requireAdmin("")).rejects.toBeInstanceOf(AuthError);
    await expect(auth.requireAdmin("not-a-real-session-token")).rejects.toBeInstanceOf(AuthError);
    // 화면에서 쓰는 check() 도 같은 판단 (예외 대신 null → 로그인 화면으로)
    expect(await auth.check(undefined)).toBeNull();
    expect(await auth.check("A".repeat(43))).toBeNull();
  });

  it("틀린 비밀번호는 로그인 실패", async () => {
    const { auth } = await makeAuth();
    expect(await auth.login(USER, "nope")).toBeNull();
    expect(await auth.login("someone", PASS)).toBeNull();
  });

  it("맞으면 세션이 생기고, DB 에는 세션 토큰의 해시만 남는다", async () => {
    const { auth, db } = await makeAuth();
    const s = await auth.login(USER, PASS);
    expect(s).not.toBeNull();
    const ctx = await auth.requireAdmin(s!.token);
    expect(ctx.username).toBe(USER);
    const rows = await db.query<{ token_hash: string }>("select token_hash from admin_sessions");
    expect(rows[0].token_hash).not.toBe(s!.token);
  });

  it("세션이 만료되면 거절, 로그아웃해도 거절", async () => {
    const { auth, advance } = await makeAuth();
    const s = (await auth.login(USER, PASS))!;
    advance(13 * 3600 * 1000);
    await expect(auth.requireAdmin(s.token)).rejects.toBeInstanceOf(AuthError);
    const s2 = (await auth.login(USER, PASS))!;
    await auth.logout(s2.token);
    await expect(auth.requireAdmin(s2.token)).rejects.toBeInstanceOf(AuthError);
  });

  it("연속 실패가 많으면 잠시 막는다", async () => {
    const { auth } = await makeAuth();
    for (let i = 0; i < 5; i++) await auth.login(USER, "nope");
    expect(await auth.login(USER, PASS)).toBeNull();
  });
});
