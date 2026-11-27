import path from "node:path";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createFileDb, type Db } from "./db";
import { ApplicationService } from "./applications";
import { AdminAuth } from "./auth";
import { DevDbCalendar } from "./calendar/fake";
import { loadOptions } from "./config";

export const ADMIN_COOKIE = "cc_admin";

type Ctx = { db: Db; svc: ApplicationService; auth: AdminAuth; devCalendar: DevDbCalendar };

const g = globalThis as unknown as { __intakeCtx?: Promise<Ctx> };

async function build(): Promise<Ctx> {
  const dir = process.env.DATA_DIR ?? path.join(process.cwd(), "data", "pglite");
  const db = await createFileDb(dir);
  // 지금은 개발용 가짜 캘린더. Google 연결 방법은 README 참조.
  const devCalendar = new DevDbCalendar(db);
  const svc = new ApplicationService(db, devCalendar, loadOptions());
  const username = process.env.ADMIN_USERNAME;
  const passwordHash = process.env.ADMIN_PASSWORD_HASH;
  const auth = new AdminAuth(db, username && passwordHash ? { username, passwordHash } : null);
  return { db, svc, auth, devCalendar };
}

export function ctx(): Promise<Ctx> {
  g.__intakeCtx ??= build();
  return g.__intakeCtx;
}

/** 대표 화면·동작 맨 앞에서 부른다. 로그인이 없으면 로그인 화면으로 보낸다. */
export async function requireAdminOrRedirect(): Promise<{ username: string }> {
  const { auth } = await ctx();
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  // instanceof 대신 null 검사: 번들이 클래스를 여러 청크로 복제해도 안전하게 로그인 화면으로 보낸다
  const who = await auth.check(token);
  if (!who) redirect("/admin/login");
  return who;
}
