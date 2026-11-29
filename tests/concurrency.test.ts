import { describe, expect, it } from "vitest";
import { AdminAuth } from "../src/lib/auth";
import { hashPassword } from "../src/lib/password.mjs";
import { loadOptions } from "../src/lib/config";
import { createTestDb, TEST_DB_KIND } from "./db-helper";
import { sampleForm, setup } from "./helpers";

/**
 * REVIEW-pg M1: Postgres 에서는 트랜잭션이 정말로 동시에 돈다 (PGlite 는 연결이 하나라 한 줄로 섰다).
 * "세고 나서 쓰는" 곳이 동시에 와도 수가 맞는지 본다. TEST_DATABASE_URL 로 Postgres 에서도 같은 테스트가 돈다.
 */
describe(`동시에 보낼 때 (${TEST_DB_KIND})`, () => {
  it("같은 곳에서 12건을 한꺼번에 보내도 신청은 상한(5)까지만 저장된다", async () => {
    const { svc, db } = await setup();
    const max = loadOptions().submitLimit.max;
    const results = await Promise.all(Array.from({ length: 12 }, () => svc.submit(sampleForm(), { source: "203.0.113.9" })));
    const ok = results.filter((r) => r.ok).length;
    const limited = results.filter((r) => !r.ok && r.code === "RATE_LIMITED").length;
    expect({ ok, limited }).toEqual({ ok: max, limited: 12 - max });
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from applications");
    expect(n).toBe(max);
    // 다른 곳은 영향 없음
    expect((await svc.submit(sampleForm(), { source: "203.0.113.10" })).ok).toBe(true);
  });

  it("같은 곳에서 틀린 로그인 12번이 한꺼번에 와도 실패 수를 하나도 잃지 않는다 (곳별·곳+아이디별 모두)", async () => {
    const db = await createTestDb();
    const auth = new AdminAuth(db, { username: "owner", passwordHash: hashPassword("test-only-password-1234") }, { now: () => new Date("2026-12-01T01:00:00Z") });
    const results = await Promise.all(Array.from({ length: 12 }, () => auth.login("owner", "wrong-password-x", "198.51.100.77")));
    const invalid = results.filter((r) => !r.ok && r.reason === "INVALID").length;
    expect(invalid).toBeGreaterThan(0);
    const rows = await db.query<{ key: string; failures: number }>("select key, failures from login_attempts order by key");
    expect(rows).toHaveLength(2);
    // 틀렸다고 답한 수만큼 두 기록 모두 늘어야 한다
    expect(rows.map((r) => r.failures)).toEqual([invalid, invalid]);
    // REVIEW-pg L-r2-1: 잠금 확인 → 비밀번호 검사 → 실패 기록이 한 줄로 서므로, 동시에 와도 5번째에서 멈춘다
    expect(invalid).toBe(5);
    // 곳+아이디 기준(5번)을 넘었으므로 잠겨 있다
    const after = await auth.login("owner", "test-only-password-1234", "198.51.100.77");
    expect(after.ok).toBe(false);
  });

  it("같은 곳에서 아이디를 바꿔 가며 12번 한꺼번에 틀려도, 곳별 기준(10번)에서 멈춘다", async () => {
    const db = await createTestDb();
    const auth = new AdminAuth(db, { username: "owner", passwordHash: hashPassword("test-only-password-1234") }, { now: () => new Date("2026-12-01T01:00:00Z") });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => auth.login(`guess${i}`, "wrong-password-x", "198.51.100.78")));
    const invalid = results.filter((r) => !r.ok && r.reason === "INVALID").length;
    const locked = results.filter((r) => !r.ok && r.reason === "LOCKED").length;
    expect({ invalid, locked }).toEqual({ invalid: 10, locked: 2 });
  });

  it("다른 곳 60군데에서 같은 아이디로 한꺼번에 틀려도, 아이디 전체 상한(20번)에서 멈춘다 (REVIEW-nas 재검수 2 S2)", async () => {
    const db = await createTestDb();
    const auth = new AdminAuth(db, { username: "owner", passwordHash: hashPassword("test-only-password-1234") }, { now: () => new Date("2026-12-01T01:00:00Z") });
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => auth.login("owner", "wrong-password-x", `198.51.${100 + Math.floor(i / 50)}.${(i % 50) + 1}`)));
    const invalid = results.filter((r) => !r.ok && r.reason === "INVALID").length;
    const accountLocked = results.filter((r) => !r.ok && r.reason === "LOCKED" && r.scope === "account").length;
    expect({ invalid, accountLocked }).toEqual({ invalid: 20, accountLocked: 40 });
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from login_account_failures");
    expect(n).toBe(20);
  });
});
