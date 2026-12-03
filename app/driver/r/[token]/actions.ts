"use server";

import { DeliveryRouteService } from "@/src/lib/delivery-routes/service";
import { loadOptions } from "@/src/lib/config";
import { ctx } from "@/src/lib/server";
import type { DriverRoute } from "@/src/lib/delivery-routes/service";

export async function updateDriverStop(input: {
  token: string;
  stopId: string;
  action: "arrived" | "advance" | "unavailable";
  routeVersion: number;
  skipReason?: string;
}): Promise<{ ok: boolean; message: string; version?: number; route?: DriverRoute }> {
  const { db } = await ctx();
  const svc = new DeliveryRouteService(db, loadOptions().timeSlots);
  const r = await svc.driverStopAction(input);
  return r.ok ? { ok: true, message: "저장했습니다.", version: r.route.version, route: r.route } : { ok: false, message: r.message };
}
