import path from "node:path";
import { cookies, headers } from "next/headers";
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

/**
 * 요청을 보낸 곳. 앱 앞의 프록시가 붙인 X-Forwarded-For 의 "마지막" 항목을 쓴다
 * (Next 는 이 헤더가 없을 때만 소켓 주소를 넣는다). 프록시 없이 바로 공개하면
 * 이 값은 보내는 쪽이 꾸밀 수 있으므로, 공개할 때는 프록시가 이 헤더를 덮어쓰게 한다 (README).
 */
export async function clientSource(): Promise<string> {
  const xff = (await headers()).get("x-forwarded-for") ?? "";
  const last = xff.split(",").map((x) => x.trim()).filter(Boolean).pop();
  return (last ?? "unknown").slice(0, 100);
}
