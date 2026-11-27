import { describe, expect, it } from "vitest";
import { createPgDb, dbTargetFromEnv, migrate, pgPoolConfig } from "../src/lib/db";
import { createTestDb, TEST_DB_KIND } from "./db-helper";

describe("DB 고르기 (DATABASE_URL)", () => {
  it("DATABASE_URL 이 없으면 PGlite (DATA_DIR, 없으면 data/pglite)", () => {
    expect(dbTargetFromEnv({}, "/app")).toEqual({ kind: "pglite", dir: "/app/data/pglite" });
    expect(dbTargetFromEnv({ DATA_DIR: "/srv/d" }, "/app")).toEqual({ kind: "pglite", dir: "/srv/d" });
    expect(dbTargetFromEnv({ DATABASE_URL: "" }, "/app")).toEqual({ kind: "pglite", dir: "/app/data/pglite" });
    expect(dbTargetFromEnv({ DATABASE_URL: "   " }, "/app")).toEqual({ kind: "pglite", dir: "/app/data/pglite" });
  });

  it("DATABASE_URL 이 있으면 Postgres (DATA_DIR 은 무시)", () => {
    expect(dbTargetFromEnv({ DATABASE_URL: "postgres://u@db:5432/x", DATA_DIR: "/srv/d" }, "/app")).toEqual({
      kind: "postgres",
      url: "postgres://u@db:5432/x",
    });
  });

  it("postgres:// 나 postgresql:// 가 아니면 시작하지 않는다 (오타로 PGlite 에 조용히 쓰지 않게)", () => {
    expect(() => dbTargetFromEnv({ DATABASE_URL: "mysql://x" }, "/app")).toThrow(/DATABASE_URL/);
  });
});

describe(`마이그레이션 (${TEST_DB_KIND})`, () => {
  it("몇 번 돌려도 같다 (이미 있는 DB 를 다시 올려도 데이터가 남는다)", async () => {
    const db = await createTestDb();
    await db.query(
      `insert into applications (token_hash, status, data, range_start, range_end, created_at, updated_at)
       values ('h1', 'pending', '{}'::jsonb, '2026-12-05', '2026-12-11', now(), now())`,
    );
    await migrate(db);
    await migrate(db);
    const rows = await db.query<{ n: number }>("select count(*)::int as n from applications");
    expect(rows[0].n).toBe(1);
  });

  it("동시에 두 번 돌려도 실패하지 않는다 (프로세스가 겹쳐 뜰 때)", async () => {
    const db = await createTestDb();
    await expect(Promise.all([migrate(db), migrate(db), migrate(db)])).resolves.toBeDefined();
  });

  it("v3 열: 동의 기록·보관 기간 삭제 기록", async () => {
    const db = await createTestDb();
    const cols = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'applications'",
    );
    const names = cols.map((c) => c.column_name);
    for (const c of ["consent_privacy_version", "consent_privacy_at", "consent_calendar_version", "consent_calendar_at"]) {
      expect(names).toContain(c);
    }
    const t = await db.query("select 1 from information_schema.tables where table_schema = current_schema() and table_name = 'retention_purges'");
    expect(t).toHaveLength(1);
  });
});

describe(`트랜잭션 (${TEST_DB_KIND})`, () => {
  it("안에서 오류가 나면 모두 되돌린다", async () => {
    const db = await createTestDb();
    await expect(
      db.transaction(async (tx) => {
        await tx.query("insert into submit_events (source_hash, at) values ('a', now())");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.query("select 1 from submit_events")).toHaveLength(0);
  });

  it("끝나면 남고, 값의 모양(날짜·jsonb·정수)이 같다", async () => {
    const db = await createTestDb();
    const at = new Date("2026-12-01T01:00:00Z");
    await db.transaction(async (tx) => {
      await tx.query(
        `insert into applications (token_hash, status, data, range_start, range_end, created_at, updated_at)
         values ('h2', 'pending', $1, '2026-12-05', '2026-12-11', $2, $2)`,
        [JSON.stringify({ a: [1, "x"] }), at],
      );
    });
    const [r] = await db.query<{ data: unknown; created_at: Date; version: number; range_start: string }>(
      "select data, created_at, version, range_start::text as range_start from applications",
    );
    expect(r.data).toEqual({ a: [1, "x"] });
    expect(r.created_at).toBeInstanceOf(Date);
    expect(r.created_at.toISOString()).toBe(at.toISOString());
    expect(r.version).toBe(1);
    expect(r.range_start).toBe("2026-12-05");
  });

  it("다른 트랜잭션의 select … for update 는 앞의 것이 끝날 때까지 기다린다 (같은 행 잠금)", async () => {
    const db = await createTestDb();
    await db.query(
      `insert into applications (token_hash, status, data, range_start, range_end, created_at, updated_at)
       values ('h3', 'pending', '{}'::jsonb, '2026-12-05', '2026-12-11', now(), now())`,
    );
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const first = db.transaction(async (tx) => {
      await tx.query("select id from applications where token_hash = 'h3' for update");
      locked();
      await gate;
      await tx.query("update applications set version = version + 1 where token_hash = 'h3'");
      order.push("first");
    });
    await lockedP;
    const second = db.transaction(async (tx) => {
      const [row] = await tx.query<{ version: number }>("select version from applications where token_hash = 'h3' for update");
      order.push(`second:${row.version}`);
    });
    await new Promise((r) => setTimeout(r, 50));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first", "second:2"]);
  });
});

describe("Postgres 연결의 시간 제한 (REVIEW-pg L2)", () => {
  it("응답하지 않는 서버에는 정해진 시간 안에 포기한다 (멈춰 있지 않는다)", async () => {
    const net = await import("node:net");
    const silent = net.createServer(() => {}); // 연결은 받지만 아무 말도 하지 않음
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    const port = (silent.address() as { port: number }).port;
    const t0 = Date.now();
    try {
      await expect(createPgDb(`postgres://nobody@127.0.0.1:${port}/x`, { connectTimeoutMs: 500 })).rejects.toThrow();
      expect(Date.now() - t0).toBeLessThan(5000);
    } finally {
      silent.close();
    }
  });

  it("기본값: 연결 10초, 문장 30초, 트랜잭션 안에서 멈춘 연결 60초", () => {
    const c = pgPoolConfig("postgres://u@h:5432/d", {});
    expect(c.connectionTimeoutMillis).toBe(10_000);
    expect(c.statement_timeout).toBe(30_000);
    expect(c.idle_in_transaction_session_timeout).toBe(60_000);
  });

  it(`문장이 statement_timeout 을 넘으면 오류 (${TEST_DB_KIND})`, async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url) {
      // PGlite 에는 연결·문장 시간 제한이 없다 (같은 프로세스 안). 설정 값만 위에서 본다.
      expect(TEST_DB_KIND).toBe("pglite");
      return;
    }
    const db = await createPgDb(url, { statementTimeoutMs: 200 });
    try {
      await expect(db.query("select pg_sleep(2)")).rejects.toThrow(/statement timeout/);
    } finally {
      await db.close();
    }
  });
});

describe("비밀번호를 URL 에 넣지 않는다 (REVIEW-pg L3)", () => {
  it("DATABASE_URL 에 비밀번호가 없으면 PGPASSWORD 를 쓴다 (특수 문자도 그대로)", async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url) {
      expect(TEST_DB_KIND).toBe("pglite");
      return;
    }
    const admin = await createTestDb();
    const role = `t_pw_${Date.now().toString(36)}`;
    const pw = "p@ss/w:rd#%?&=+ ö";
    await admin.query(`create role ${role} login password '${pw.replace(/'/g, "''")}'`);
    try {
      const u = new URL(url);
      const noPw = `postgres://${role}@${u.host}${u.pathname}`;
      const db = await createPgDb(noPw, { password: pw, migrate: false });
      const [r] = await db.query<{ who: string }>("select current_user as who");
      expect(r.who).toBe(role);
      await db.close();
    } finally {
      await admin.query(`drop role if exists ${role}`);
    }
  });

  it("앱은 PGPASSWORD 환경 변수를 비밀번호로 넘긴다", () => {
    const withEnv = pgPoolConfig("postgres://u@h/d", { password: undefined }, { PGPASSWORD: "a@b/c:d#e%f" });
    expect(decodeURIComponent(new URL(withEnv.connectionString!).password)).toBe("a@b/c:d#e%f");
    expect(new URL(withEnv.connectionString!).host).toBe("h");
    expect(new URL(pgPoolConfig("postgres://u@h/d", {}, {}).connectionString!).password).toBe("");
  });
});
