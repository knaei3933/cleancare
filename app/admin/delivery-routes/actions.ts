"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { loadOptions } from "@/src/lib/config";
import { ctx, ADMIN_COOKIE } from "@/src/lib/server";
import { DeliveryRouteService, requireAdminActor, type RouteFailCode } from "@/src/lib/delivery-routes/service";

const message = (code: RouteFailCode) => (code === "NOT_FOUND" ? "찾을 수 없습니다. 다시 읽어 주세요." : "입력값을 확인해 주세요.");

async function actor(): Promise<string> {
  const { auth } = await ctx();
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  return requireAdminActor(auth, token);
}

export async function createDeliveryTeam(name: string): Promise<{ ok: boolean; message: string }> {
  try {
    await actor();
    const { db } = await ctx();
    const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
    const r = await svc.createTeam(String(name));
    revalidatePath("/admin/delivery-routes");
    return r.ok ? { ok: true, message: "팀을 추가했습니다." } : { ok: false, message: r.message };
  } catch {
    return { ok: false, message: message("INVALID") };
  }
}

export type SaveRouteInput = {
  date: string;
  teamId: string;
  routeVersion: number | null;
  applicationIds: string[];
  serviceMinutes: Record<string, number>;
  travelMinutes: number;
};

export async function saveDeliveryRoute(
  input: SaveRouteInput,
): Promise<{ ok: boolean; message: string; version?: number; noticesChanged?: number; code?: RouteFailCode }> {
  let username: string;
  try {
    username = await actor();
  } catch {
    return { ok: false, message: "다시 로그인해 주세요." };
  }
  const { db } = await ctx();
  const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
  const r = await svc.saveRoute({ ...input, actor: username });
  revalidatePath("/admin/delivery-routes");
  return r.ok
    ? { ok: true, message: `저장했습니다 (v${r.version}). 카카오 문구는 ${r.noticesChanged}곳 바뀌었습니다.`, version: r.version, noticesChanged: r.noticesChanged }
    : { ok: false, message: r.message, code: r.code };
}

export async function issueRouteDriverLink(routeId: string, revokeExisting = false): Promise<{ ok: boolean; message: string; token?: string; expiresAt?: string }> {
  let username: string;
  try {
    username = await actor();
  } catch {
    return { ok: false, message: "다시 로그인해 주세요." };
  }
  const { db } = await ctx();
  const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
  const r = await svc.issueDriverLink(routeId, username, { revokeExisting });
  revalidatePath("/admin/delivery-routes");
  return r.ok
    ? { ok: true, message: "링크를 만들었습니다. 페이지를 다시 읽어도 URL 은 다시 나오지 않습니다.", token: r.token, expiresAt: r.expiresAt.toISOString() }
    : { ok: false, message: r.message };
}

export async function revokeRouteDriverLink(linkId: string): Promise<{ ok: boolean; message: string }> {
  let username: string;
  try {
    username = await actor();
  } catch {
    return { ok: false, message: "다시 로그인해 주세요." };
  }
  const { db } = await ctx();
  const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
  const r = await svc.revokeDriverLink(linkId, username);
  revalidatePath("/admin/delivery-routes");
    return r.ok ? { ok: true, message: "링크를 취소했습니다." } : { ok: false, message: r.message };
}

export async function markRouteNoticeSent(routeId: string, noticeId: number): Promise<{ ok: boolean; message: string }> {
  try {
    await actor();
  } catch {
    return { ok: false, message: "다시 로그인해 주세요." };
  }
  const { db } = await ctx();
  const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
  const r = await svc.markNoticeSent(routeId, Number(noticeId));
  revalidatePath("/admin/delivery-routes");
    return r.ok ? { ok: true, message: "보냄 으로 표시했습니다." } : { ok: false, message: r.message };
}
