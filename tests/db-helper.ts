import { afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { createMemoryDb, createPgDb, type Db } from "../src/lib/db";

/**
 * 테스트용 DB.
 * - 기본: PGlite (메모리)
 * - TEST_DATABASE_URL 이 있으면: 그 Postgres 에 테스트마다 새 schema 를 만들어 쓴다 (끝나면 지운다).
 *   같은 테스트가 두 DB 에서 똑같이 통과하는지 보려는 것.
 */
const opened: { db: Db; schema: string | null }[] = [];

export const TEST_DB_KIND: "pglite" | "postgres" = process.env.TEST_DATABASE_URL ? "postgres" : "pglite";

export async function createTestDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const db = await createMemoryDb();
    opened.push({ db, schema: null });
    return db;
  }
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const db = await createPgDb(url, { schema, max: 4 });
  opened.push({ db, schema });
  return db;
}

afterAll(async () => {
  for (const { db, schema } of opened.splice(0)) {
    if (schema) await db.query(`drop schema if exists ${schema} cascade`);
    await db.close();
  }
});
