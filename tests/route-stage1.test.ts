import { describe, expect, it } from "vitest";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";
import { createTestDb } from "./db-helper";
import { createPgDb } from "../src/lib/db";
import { loadOptions } from "../src/lib/config";
import { hashToken } from "../src/lib/crypto";
import { routeKakaoText } from "../src/lib/delivery-routes/kakao";
import { plannedWindows } from "../src/lib/delivery-routes/eta";
import { routeOverviewUrl, stopNavigationUrl } from "../src/lib/delivery-routes/maps";
import { AdminRouteError, DeliveryRouteService, customerRouteEstimate, requireAdminActor } from "../src/lib/delivery-routes/service";

const DAY = "2026-12-07";

async function routeEnv() {
  const { db, svc } = await setup();
  const routes = new DeliveryRouteService(db, loadOptions().timeSlots, { now: () => FIXED_NOW });
  return { db, svc, routes };
}

async function makeApproved(env: Awaited<ReturnType<typeof routeEnv>>, name: string, slot: "am" | "pm" = "am", date = DAY) {
  const submitted = await env.svc.submit(sampleForm({ name }));
  if (!submitted.ok) throw new Error();
  expect((await env.svc.approve(submitted.id, approveInput({ timeSlotId: slot, deliveryDate: date }))).ok).toBe(true);
  return submitted.id;
}

async function threeApproved(env: Awaited<ReturnType<typeof routeEnv>>) {
  return [await makeApproved(env, "テスト太郎"), await makeApproved(env, "テスト花子", "pm"), await makeApproved(env, "テスト三郎", "pm")];
}

describe("route stage 1", () => {
  it("migration creates route tables and remains runnable twice", async () => {
    const db = await createTestDb();
    await db.exec("select 1");
    const tables = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_name in ('delivery_teams','delivery_routes','route_stops','driver_route_links','route_events','route_kakao_notices')",
    );
    expect(new Set(tables.map((x) => x.table_name))).toEqual(
      new Set(["delivery_teams", "delivery_routes", "route_stops", "driver_route_links", "route_events", "route_kakao_notices"]),
    );
  });

  it("collects approved applications for the date and excludes cancel requests and other dates", async () => {
    const env = await routeEnv();
    const included = await makeApproved(env, "テスト入る");
    const otherDate = await makeApproved(env, "テスト別日", "am", "2026-12-09");
    const cancelled = await makeApproved(env, "テスト取消", "am");
    await env.svc.submit(sampleForm({ name: "テスト待ち" }));
    await env.db.query("update applications set cancel_requested = true where id = $1", [cancelled]);
    const team = await env.routes.createTeam("チームA");
    if (!team.ok) throw new Error();
    const day = await env.routes.getDay(DAY);
    expect(day.candidates.map((x) => x.id)).toEqual([included]);
    expect(day.candidates.map((x) => x.id)).not.toContain(otherDate);
    expect(day.candidates.map((x) => x.id)).not.toContain(cancelled);
  });

  it("marks a stale route stop for the rep but hides it and its data from the driver", async () => {
    const env = await routeEnv();
    const id = await makeApproved(env, "テスト外れる");
    const team = await env.routes.createTeam("外れるチーム");
    if (!team.ok) throw new Error();
    const saved = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [id],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    if (!saved.ok) throw new Error();
    const link = await env.routes.issueDriverLink(saved.routeId);
    if (!link.ok) throw new Error();
    const [stop] = await env.db.query<{ id: string }>("select id from route_stops");
    await env.db.query("update applications set cancel_requested = true where id = $1", [id]);
    let day = await env.routes.getDay(DAY);
    expect(day.stops).toHaveLength(1);
    expect(day.stops[0].eligibleForDriver).toBe(false);
    let driver = await env.routes.getDriverRoute(link.token);
    expect(driver).not.toBeNull();
    expect(driver?.stops).toHaveLength(0);
    expect(JSON.stringify(driver)).not.toContain("テスト外れる");
    expect(JSON.stringify(driver)).not.toContain("玄関番号");
    const action = await env.routes.driverStopAction({ token: link.token, stopId: stop.id, action: "arrived", routeVersion: 1 });
    expect(action).toMatchObject({ ok: false, code: "INVALID" });
    expect(await env.routes.issueDriverLink(saved.routeId)).toMatchObject({ ok: false, code: "INVALID" });
    expect(await env.db.query("select 1 from route_stops where id = $1", [stop.id])).toHaveLength(1);
    await env.db.query("update applications set status = 'cancelled', cancelled_at = now() where id = $1", [id]);
    driver = await env.routes.getDriverRoute(link.token);
    expect(driver?.stops).toHaveLength(0);
    expect(JSON.stringify(driver)).not.toContain("テスト外れる");
    day = await env.routes.getDay(DAY);
    expect(day.stops[0].eligibleForDriver).toBe(false);
  });

  it("rejects an invalid new route without leaving an empty route row", async () => {
    const env = await routeEnv();
    const id = await makeApproved(env, "テスト外す前");
    const team = await env.routes.createTeam("空を作らない");
    if (!team.ok) throw new Error();
    await env.db.query("update applications set cancel_requested = true where id = $1", [id]);
    const bad = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [id],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    expect(bad).toMatchObject({ ok: false, code: "INVALID" });
    expect(await env.db.query("select 1 from delivery_routes")).toHaveLength(0);
  });

  it("excludes an approved application with no time slot", async () => {
    const env = await routeEnv();
    const withSlot = await makeApproved(env, "テスト時間あり");
    const noSlot = await makeApproved(env, "テスト時間なし");
    await env.db.query("update applications set approved_time_slot = null where id = $1", [noSlot]);
    const day = await env.routes.getDay(DAY);
    expect(day.candidates.map((x) => x.id)).toEqual([withSlot]);
  });

  it("saves order, increments version, records events, and rejects a stale version", async () => {
    const env = await routeEnv();
    const ids = await threeApproved(env);
    const team = await env.routes.createTeam("テストチーム");
    if (!team.ok) throw new Error();
    const first = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: ids,
      serviceMinutes: { [ids[0]]: 60, [ids[1]]: 30, [ids[2]]: 45 },
      travelMinutes: 20,
      actor: "admin",
    });
    expect(first).toMatchObject({ ok: true, version: 1, noticesChanged: 3 });
    if (!first.ok) throw new Error();
    const second = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: 1,
      applicationIds: [...ids].reverse(),
      serviceMinutes: Object.fromEntries(ids.map((id) => [id, 40])),
      travelMinutes: 30,
      actor: "admin",
    });
    expect(second).toMatchObject({ ok: true, version: 2 });
    if (!second.ok) throw new Error();
    const stops = await env.db.query<{ application_id: string; position: number; planned_window_start: string }>(
      "select application_id, position, planned_window_start::text from route_stops order by position",
    );
    expect(stops.map((x) => x.application_id)).toEqual([...ids].reverse());
    const events = await env.db.query<{ action: string }>("select action from route_events order by id");
    expect(events.map((x) => x.action)).toEqual(["created", "saved"]);
    const stale = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: 1,
      applicationIds: ids,
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    expect(stale).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  });

  it("reads /my route estimate without changing confirmed date or slot", async () => {
    const env = await routeEnv();
    const id = await makeApproved(env, "テストめやす");
    const team = await env.routes.createTeam("めやすチーム");
    if (!team.ok) throw new Error();
    await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [id],
      serviceMinutes: { [id]: 60 },
      travelMinutes: 30,
      actor: "admin",
    });
    expect(await customerRouteEstimate(env.db, id, DAY, DAY)).toEqual({ start: "08:30", end: "09:30" });
    expect(await customerRouteEstimate(env.db, id, DAY, "2026-12-08")).toBeNull();
    const row = await env.db.query<{ approved_delivery_date: string; approved_time_slot: string }>(
      "select approved_delivery_date::text, approved_time_slot from applications where id = $1",
      [id],
    );
    expect(row[0]).toEqual({ approved_delivery_date: DAY, approved_time_slot: "am" });
  });

  it("stores only a driver link hash, expires and revokes it, and keeps other routes hidden", async () => {
    const env = await routeEnv();
    const id = await makeApproved(env, "テストA");
    const otherId = await makeApproved(env, "テストB", "pm", "2026-12-09");
    const team = await env.routes.createTeam("リンクチーム");
    if (!team.ok) throw new Error();
    const saved = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [id],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    const other = await env.routes.saveRoute({
      date: "2026-12-09",
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [otherId],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    if (!saved.ok || !other.ok) throw new Error();
    const link = await env.routes.issueDriverLink(saved.routeId);
    expect(link.ok).toBe(true);
    if (!link.ok) throw new Error();
    const rows = await env.db.query<{ token_hash: string }>("select token_hash from driver_route_links");
    expect(rows[0].token_hash).toBe(hashToken(link.token));
    expect(JSON.stringify(rows)).not.toContain(link.token);
    expect(new Date(link.expiresAt).toISOString()).toBe("2026-12-07T14:59:59.999Z");
    const route = await env.routes.getDriverRoute(link.token);
    expect(route?.routeId).toBe(saved.routeId);
    expect(route?.stops.map((s) => s.id)).toEqual([id]);
    expect(route?.stops.map((s) => s.id)).not.toContain(otherId);
    expect(await env.routes.getDriverRoute(`${link.token}x`)).toBeNull();
    const expired = await new DeliveryRouteService(env.db, loadOptions().timeSlots, { now: () => new Date("2026-12-08T00:30:00.000Z") }).getDriverRoute(link.token);
    expect(expired).toBeNull();
    const [row] = await env.db.query<{ id: string }>("select id from driver_route_links");
    expect((await env.routes.revokeDriverLink(row.id)).ok).toBe(true);
    expect(await env.routes.getDriverRoute(link.token)).toBeNull();
  });

  it("driver stop actions require a valid link and route version, and audit changes", async () => {
    const env = await routeEnv();
    const id = await makeApproved(env, "テスト操作");
    const team = await env.routes.createTeam("操作チーム");
    if (!team.ok) throw new Error();
    const saved = await env.routes.saveRoute({
      date: DAY,
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [id],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    if (!saved.ok) throw new Error();
    const [stop] = await env.db.query<{ id: string }>("select id from route_stops");
    const noToken = await env.routes.driverStopAction({ token: "", stopId: stop.id, action: "arrived", routeVersion: 1 });
    expect(noToken).toMatchObject({ ok: false, code: "INVALID" });
    const link = await env.routes.issueDriverLink(saved.routeId);
    if (!link.ok) throw new Error();
    const stale = await env.routes.driverStopAction({ token: link.token, stopId: stop.id, action: "arrived", routeVersion: 0 });
    expect(stale).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    const arrived = await env.routes.driverStopAction({ token: link.token, stopId: stop.id, action: "arrived", routeVersion: 1 });
    expect(arrived).toMatchObject({ ok: true, route: { version: 2 } });
    if (!arrived.ok) throw new Error();
    expect(arrived.route.stops[0].status).toBe("en_route");
    const done = await env.routes.driverStopAction({ token: link.token, stopId: stop.id, action: "advance", routeVersion: 2 });
    expect(done).toMatchObject({ ok: true, route: { version: 3 } });
    if (!done.ok) throw new Error();
    expect(done.route.stops[0].status).toBe("visited");
    expect(await env.db.query<{ status: string }>("select status from route_stops")).toEqual([{ status: "visited" }]);
    expect(await env.db.query<{ action: string }>("select action from route_events where actor = 'driver' order by id")).toEqual([
      { action: "arrived" },
      { action: "advance" },
    ]);
  });

  it("encodes Google navigation URLs and limits overview waypoints to three", () => {
    const address = { postalCode: "100-0000", addressJa: "東京都架空区サンプル町1-2-3", buildingNameJa: "テストハイツ", roomNumber: "101" };
    const nav = stopNavigationUrl(address);
    expect(nav).toContain("https://www.google.com/maps/dir/?api=1&");
    expect(nav).toContain("dir_action=navigate");
    expect(nav).toContain("travelmode=driving");
    expect(new URL(nav).searchParams.get("destination")).toBe("100-0000 東京都架空区サンプル町1-2-3 テストハイツ 101");
    expect(nav).not.toContain("origin=");
    const overview = routeOverviewUrl([address, address, address, address]);
    expect(overview).not.toBeNull();
    expect(overview!.match(/waypoints=/g)).toHaveLength(1);
    expect(new URL(overview!).searchParams.get("waypoints")!.split("|")).toHaveLength(3);
    expect(routeOverviewUrl([address, address, address, address, address])).toBeNull();
  });

  it("makes Korean route text and flags estimates outside the approved slot", () => {
    const text = routeKakaoText({
      refNo: "CCTEST00",
      routeDate: DAY,
      windowStart: "14:00",
      windowEnd: "15:00",
      timeSlotId: "pm",
      timeSlots: loadOptions().timeSlots,
      viewUrl: "https://example.test/my#v=test",
    });
    expect(text).toContain("14시~15시경에 찾아갑니다.");
    expect(text).toContain("신청 번호: CCTEST00");
    expect(text).toContain("오후");
    expect(text).toContain("https://example.test/my#v=test");
    const slots = loadOptions().timeSlots;
    const inSlot = plannedWindows([{ stopId: "s1", approvedTimeSlotId: "am", serviceMinutes: 60 }], slots, { travelMinutes: 30 }).get("s1");
    expect(inSlot?.slotMismatch).toBe(false);
    const outside = plannedWindows([{ stopId: "s2", approvedTimeSlotId: "am", serviceMinutes: 301 }], slots, { travelMinutes: 0 }).get("s2");
    expect(outside?.start).toBe("08:00");
    expect(outside?.end).toBe("13:01");
    expect(outside?.slotMismatch).toBe(true);
  });

  it("requires an admin session before route admin helpers", async () => {
    const auth = { check: async (token?: string) => (token === "session" ? { username: "admin" } : null) };
    await expect(requireAdminActor(auth, undefined)).rejects.toBeInstanceOf(AdminRouteError);
    await expect(requireAdminActor(auth, "")).rejects.toBeInstanceOf(AdminRouteError);
    await expect(requireAdminActor(auth, "session")).resolves.toBe("admin");
    await expect(requireAdminActor({ check: async () => null }, "x")).rejects.toBeInstanceOf(AdminRouteError);
  });
});

describe("review M1: same-day concurrent team saves", () => {
  const concurrent = process.env.ROUTE_M1_DATABASE_URL ? it : it.skip;

  concurrent("keeps only one route_stops row when two teams race", { timeout: 30_000 }, async () => {
    const url = process.env.ROUTE_M1_DATABASE_URL!;
    const schema = `route_m1_${Date.now().toString(36)}`;
    const db = await createPgDb(url, { schema, max: 4 });
    try {
      const [app] = await db.query<{ id: string }>(
        `insert into applications
           (token_hash, status, data, range_start, range_end, approved_delivery_date, approved_time_slot, created_at, updated_at)
         values ($1, 'approved', $2::jsonb, $3::date, $3::date, $3::date, 'am', $4, $4) returning id`,
        [`m1-${schema}`, JSON.stringify({ name: "テスト同時", addressJa: "東京都架空区サンプル町1-1-1" }), DAY, FIXED_NOW],
      );
      const first = new DeliveryRouteService(db, loadOptions().timeSlots, { now: () => FIXED_NOW });
      const second = new DeliveryRouteService(db, loadOptions().timeSlots, { now: () => FIXED_NOW });
      const teamA = await first.createTeam("M1 A");
      const teamB = await second.createTeam("M1 B");
      if (!teamA.ok || !teamB.ok) throw new Error();
      const input = {
        date: DAY,
        routeVersion: null,
        applicationIds: [app.id],
        serviceMinutes: { [app.id]: 60 },
        travelMinutes: 30,
        actor: "admin",
      };
      const [a, b] = await Promise.all([
        first.saveRoute({ ...input, teamId: teamA.teamId }),
        second.saveRoute({ ...input, teamId: teamB.teamId }),
      ]);
      const okCount = [a, b].filter((x) => x.ok).length;
      expect(okCount).toBe(1);
      expect(a.ok || b.ok).toBe(true);
      const rows = await db.query<{ count: string }>("select count(*)::text as count from route_stops where application_id = $1", [app.id]);
      expect(rows[0].count).toBe("1");
    } finally {
      await db.query(`drop schema if exists ${schema} cascade`);
      await db.close();
    }
  });
});
