import { hashToken, looksLikeToken, newToken } from "../crypto";
import type { Db } from "../db";
import { isIsoDate } from "../dates";
import type { TimeSlot } from "../config";
import { plannedWindows, type PlannedWindow } from "./eta";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RouteFailCode = "INVALID" | "NOT_FOUND" | "VERSION_CONFLICT" | "DUPLICATE";
export type RouteFail = { ok: false; code: RouteFailCode; message: string };
export type RouteOk<T> = { ok: true } & T;
export type RouteResult<T> = RouteOk<T> | RouteFail;
const fail = (code: RouteFailCode, message: string): RouteFail => ({ ok: false, code, message });

export class AdminRouteError extends Error {
  constructor() {
    super("admin route access required");
    this.name = "AdminRouteError";
  }
}

/** Server Action 用の入口。DB には触らず、セッション検査だけを薄く出して unit test できるようにする。 */
export async function requireAdminActor(
  auth: { check(token: string | undefined): Promise<unknown> },
  token: string | undefined,
): Promise<string> {
  if (typeof token !== "string") throw new AdminRouteError();
  const who = await auth.check(token);
  const username = (who as { username?: unknown } | null | undefined)?.username;
  if (typeof username !== "string") throw new AdminRouteError();
  return username;
}

export type DeliveryTeam = { id: string; displayName: string; isActive: boolean };
export type RouteCandidate = {
  id: string;
  refNo: string;
  status: string;
  approvedDeliveryDate: string;
  approvedTimeSlotId: string | null;
  name: string;
  postalCode: string;
  addressJa: string;
  buildingNameJa: string;
  roomNumber: string;
  floor: string;
  doorCode: string;
  phone: string;
  kakaoId: string;
  parking: string;
  parkingNote: string;
  elevator: boolean;
  autoLock: string;
  accessEpoch: number;
  assignedElsewhere: boolean;
};
export type AdminRouteStop = RouteCandidate & {
  stopId: string;
  routeId: string;
  position: number;
  status: "pending" | "en_route" | "visited" | "skipped";
  serviceMinutes: number;
  plannedWindowStart: string | null;
  plannedWindowEnd: string | null;
  visitedAt: Date | null;
  skipReason: string | null;
  /** review H1: 今の申込状態が driver に見せる条件を満たすか。false は代表画面だけに残す。 */
  eligibleForDriver: boolean;
};
export type AdminRouteLink = { id: string; expiresAt: Date; revokedAt: Date | null; lastSeenAt: Date | null };
export type RouteNotice = {
  id: number;
  stopId: string;
  refNo: string;
  name: string;
  approvedTimeSlotId: string | null;
  status: "pending" | "sent_manually" | "skipped";
  windowStart: string | null;
  windowEnd: string | null;
};
export type DeliveryRoute = {
  id: string;
  routeDate: string;
  teamId: string;
  status: DeliveryRouteStatus;
  version: number;
  travelMinutes: number;
};
export type DeliveryRouteStatus = "draft" | "published" | "in_progress" | "completed" | "cancelled";
export type RouteDay = {
  date: string;
  teams: DeliveryTeam[];
  selectedTeamId: string | null;
  route: DeliveryRoute | null;
  stops: AdminRouteStop[];
  candidates: RouteCandidate[];
  links: AdminRouteLink[];
  notices: RouteNotice[];
};
export type DriverStop = RouteCandidate & {
  stopId: string;
  position: number;
  status: AdminRouteStop["status"];
  serviceMinutes: number;
  plannedWindowStart: string | null;
  plannedWindowEnd: string | null;
};
export type DriverRoute = {
  routeId: string;
  routeDate: string;
  teamName: string;
  version: number;
  travelMinutes: number;
  stops: DriverStop[];
};
export type DriverLink = { token: string; expiresAt: Date };

const appColumns = `
  a.id, a.ref_no, a.status, a.approved_delivery_date::text as approved_delivery_date, a.approved_time_slot,
  a.data->>'name' as name, a.data->>'postalCode' as postal_code, a.data->>'addressJa' as address_ja,
  a.data->>'buildingNameJa' as building_name_ja, a.data->>'roomNumber' as room_number,
  a.data->>'floor' as floor, a.data->>'doorCode' as door_code, a.data->>'phone' as phone,
  a.data->>'kakaoId' as kakao_id, a.data->>'parking' as parking, a.data->>'parkingNote' as parking_note,
  coalesce((a.data->>'elevator') in ('yes', 'true'), false) as elevator, a.data->>'autoLock' as auto_lock,
  a.access_epoch`;

/** review H1: 承認ずみ・その route の日・時間帯あり・取り消し/変更まちなし。これを満たす行だけ driver へ行く。 */
const DRIVER_ELIGIBLE_SQL = `
  a.status = 'approved' and a.cancel_requested = false and a.change_requested = false
  and a.approved_delivery_date = s.route_date
  and a.approved_time_slot is not null and a.approved_time_slot <> ''`;

function appFromRow(r: Record<string, unknown>): Omit<RouteCandidate, "id"> & { id: string } {
  return {
    id: String(r.id),
    refNo: String(r.ref_no ?? ""),
    status: String(r.status),
    approvedDeliveryDate: String(r.approved_delivery_date ?? ""),
    approvedTimeSlotId: r.approved_time_slot === null || r.approved_time_slot === undefined ? null : String(r.approved_time_slot),
    name: String(r.name ?? ""),
    postalCode: String(r.postal_code ?? ""),
    addressJa: String(r.address_ja ?? ""),
    buildingNameJa: String(r.building_name_ja ?? ""),
    roomNumber: String(r.room_number ?? ""),
    floor: String(r.floor ?? ""),
    doorCode: String(r.door_code ?? ""),
    phone: String(r.phone ?? ""),
    kakaoId: String(r.kakao_id ?? ""),
    parking: String(r.parking ?? ""),
    parkingNote: String(r.parking_note ?? ""),
    elevator: r.elevator === true,
    autoLock: String(r.auto_lock ?? ""),
    accessEpoch: Number(r.access_epoch ?? 0),
    assignedElsewhere: r.assigned_elsewhere === true,
  };
}

function routeFromRow(r: Record<string, unknown>): DeliveryRoute {
  const rawDate = r.route_date instanceof Date ? r.route_date.toISOString().slice(0, 10) : String(r.route_date).slice(0, 10);
  return {
    id: String(r.id),
    routeDate: rawDate,
    teamId: String(r.team_id),
    status: r.status as DeliveryRouteStatus,
    version: Number(r.version),
    travelMinutes: Number(r.travel_minutes),
  };
}

function stopFromRow(r: Record<string, unknown>): AdminRouteStop {
  const visitedAt = r.visited_at instanceof Date ? r.visited_at : r.visited_at ? new Date(String(r.visited_at)) : null;
  return {
    ...appFromRow(r),
    stopId: String(r.stop_id),
    routeId: String(r.route_id),
    position: Number(r.position),
    status: r.stop_status as AdminRouteStop["status"],
    serviceMinutes: Number(r.service_minutes),
    plannedWindowStart: r.planned_window_start === null || r.planned_window_start === undefined ? null : String(r.planned_window_start).slice(0, 5),
    plannedWindowEnd: r.planned_window_end === null || r.planned_window_end === undefined ? null : String(r.planned_window_end).slice(0, 5),
    visitedAt,
    skipReason: r.skip_reason === null || r.skip_reason === undefined ? null : String(r.skip_reason),
    eligibleForDriver: r.eligible_for_driver === true,
  };
}

const stopSelect = `
  select s.id as stop_id, s.route_id, s.position, s.status as stop_status, s.service_minutes,
         s.planned_window_start::text, s.planned_window_end::text, s.visited_at, s.skip_reason,
         (${DRIVER_ELIGIBLE_SQL}) as eligible_for_driver,
         ${appColumns}
  from route_stops s join applications a on a.id = s.application_id`;

const candidateSelect = `select ${appColumns} from applications a`;

const CANDIDATE_WHERE = `
  where a.status = 'approved' and a.approved_delivery_date = $1::date
    and a.cancel_requested = false and a.change_requested = false
    and a.approved_time_slot is not null and a.approved_time_slot <> ''
  order by a.approved_time_slot, a.ref_no`;

class RouteSaveError extends Error {
  constructor(readonly code: RouteFailCode, message: string) {
    super(message);
  }
}

function cleanTime(x: string | null): string | null {
  return x === null ? null : x.slice(0, 5);
}

export class DeliveryRouteService {
  constructor(
    private readonly db: Db,
    private readonly timeSlots: TimeSlot[],
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  async listTeams(): Promise<DeliveryTeam[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      "select id, display_name, is_active from delivery_teams where is_active = true order by display_name",
    );
    return rows.map((r) => ({ id: String(r.id), displayName: String(r.display_name), isActive: r.is_active === true }));
  }

  async createTeam(rawName: string): Promise<RouteResult<{ teamId: string }>> {
    const displayName = rawName.trim().slice(0, 80);
    if (!displayName) return fail("INVALID", "チーム名を入れてください。");
    try {
      const [row] = await this.db.query<{ id: string }>(
        "insert into delivery_teams (display_name) values ($1) on conflict (display_name) do update set is_active = true, updated_at = now() returning id",
        [displayName],
      );
      return { ok: true, teamId: row.id };
    } catch {
      return fail("DUPLICATE", "같은 팀 이름이 있습니다.");
    }
  }

  async getDay(rawDate: string, requestedTeamId?: string): Promise<RouteDay> {
    if (!isIsoDate(rawDate)) throw new Error("날짜 모양이 올바르지 않습니다");
    const teams = await this.listTeams();
    const teamFilter = requestedTeamId && UUID_RE.test(requestedTeamId) ? requestedTeamId : null;
    const [route] = await this.db.query<Record<string, unknown>>(
      teamFilter
        ? "select * from delivery_routes where route_date = $1::date and team_id = $2 order by created_at limit 1"
        : "select * from delivery_routes where route_date = $1::date order by created_at limit 1",
      teamFilter ? [rawDate, teamFilter] : [rawDate],
    );
    const found = route ? routeFromRow(route) : null;
    const selectedTeamId = teamFilter ?? found?.teamId ?? teams[0]?.id ?? null;
    const routeId = found?.id ?? null;
    const [candidates, stops, links, notices] = await Promise.all([
      this.db.query<Record<string, unknown>>(
        `select app.*, exists (
           select 1 from route_stops os join delivery_routes oroute on oroute.id = os.route_id
           where os.application_id = app.id and oroute.route_date = app.approved_delivery_date::date
             and ($2::uuid is null or oroute.id <> $2)
         ) as assigned_elsewhere
         from (${candidateSelect} ${CANDIDATE_WHERE}) app`,
        [rawDate, routeId],
      ),
      routeId
        ? this.db.query<Record<string, unknown>>(`${stopSelect} where s.route_id = $1 order by s.position`, [routeId])
        : Promise.resolve([] as Record<string, unknown>[]),
      routeId
        ? this.db.query<Record<string, unknown>>(
            "select id, expires_at, revoked_at, last_seen_at from driver_route_links where route_id = $1 order by created_at desc",
            [routeId],
          )
        : Promise.resolve([] as Record<string, unknown>[]),
      routeId
        ? this.db.query<Record<string, unknown>>(
            `select n.id, n.route_stop_id, n.status, n.planned_window_start::text, n.planned_window_end::text,
                    s.id as stop_id, a.ref_no, a.data->>'name' as name, a.approved_time_slot
             from route_kakao_notices n
             join route_stops s on s.id = n.route_stop_id
             join applications a on a.id = s.application_id
             where n.route_id = $1 and (${DRIVER_ELIGIBLE_SQL}) order by n.id`,
            [routeId],
          )
        : Promise.resolve([] as Record<string, unknown>[]),
    ]);
    return {
      date: rawDate,
      teams,
      selectedTeamId,
      route: found,
      stops: stops.map(stopFromRow),
      candidates: candidates.map(appFromRow),
      links: links.map((r) => ({
        id: String(r.id),
        expiresAt: r.expires_at instanceof Date ? r.expires_at : new Date(String(r.expires_at)),
        revokedAt: r.revoked_at ? (r.revoked_at instanceof Date ? r.revoked_at : new Date(String(r.revoked_at))) : null,
        lastSeenAt: r.last_seen_at ? (r.last_seen_at instanceof Date ? r.last_seen_at : new Date(String(r.last_seen_at))) : null,
      })),
      notices: notices.map((r) => ({
        id: Number(r.id),
        stopId: String(r.route_stop_id),
        refNo: String(r.ref_no ?? ""),
        name: String(r.name ?? ""),
        approvedTimeSlotId: r.approved_time_slot === null || r.approved_time_slot === undefined ? null : String(r.approved_time_slot),
        status: r.status as RouteNotice["status"],
        windowStart: cleanTime(r.planned_window_start === null || r.planned_window_start === undefined ? null : String(r.planned_window_start)),
        windowEnd: cleanTime(r.planned_window_end === null || r.planned_window_end === undefined ? null : String(r.planned_window_end)),
      })),
    };
  }

  async getRouteById(routeId: string): Promise<DeliveryRoute | null> {
    if (!UUID_RE.test(routeId)) return null;
    const [row] = await this.db.query<Record<string, unknown>>("select * from delivery_routes where id = $1", [routeId]);
    return row ? routeFromRow(row) : null;
  }

  private async routeStops(routeId: string): Promise<AdminRouteStop[]> {
    const rows = await this.db.query<Record<string, unknown>>(`${stopSelect} where s.route_id = $1 order by s.position`, [routeId]);
    return rows.map(stopFromRow);
  }

  private async replaceNotices(tx: Db, route: DeliveryRoute, before: AdminRouteStop[], after: AdminRouteStop[], planned: Map<string, PlannedWindow>): Promise<number> {
    const oldByApp = new Map(before.map((s) => [s.id, { start: s.plannedWindowStart, end: s.plannedWindowEnd }]));
    let changed = 0;
    for (const stop of after) {
      const p = planned.get(stop.stopId);
      if (!p) continue;
      const old = oldByApp.get(stop.id);
      if (old?.start === p.start && old?.end === p.end) continue;
      changed += 1;
      await tx.query(
        `insert into route_kakao_notices (route_id, route_stop_id, planned_window_start, planned_window_end, status, updated_at)
         values ($1, $2, $3::time, $4::time, 'pending', now())
         on conflict (route_stop_id) do update set
           planned_window_start = excluded.planned_window_start,
           planned_window_end = excluded.planned_window_end,
           status = 'pending', updated_at = now()`,
        [route.id, stop.stopId, p.start, p.end],
      );
    }
    return changed;
  }

  /** review H1/M1: 保存の直前に、今の申込と同じ日の他チームを確かめる。新規 route は、この检查を通るまで作らない。 */
  private async validateStopInputs(tx: Db, ids: string[], date: string, routeId: string | null): Promise<void> {
    const eligible = await tx.query<{ id: string }>(
      `${candidateSelect} where a.id = any($1::uuid[])
         and a.status = 'approved' and a.approved_delivery_date = $2::date
         and a.cancel_requested = false and a.change_requested = false
         and a.approved_time_slot is not null and a.approved_time_slot <> ''`,
      [ids, date],
    );
    if (eligible.length !== ids.length) throw new RouteSaveError("INVALID", "루트에서 빠졌거나 취소되었거나 시간대가 없는 신청이 있습니다. 다시 읽고 저장해 주세요.");
    const duplicates = await tx.query<{ id: string }>(
      `select distinct a.id
       from applications a
       where a.id = any($1::uuid[])
         and exists (
           select 1 from route_stops s join delivery_routes r on r.id = s.route_id
           where s.application_id = a.id and r.route_date = $2::date
             and ($3::uuid is null or r.id <> $3::uuid)
         )`,
      [ids, date, routeId],
    );
    if (duplicates.length > 0) throw new RouteSaveError("INVALID", "다른 팀 루트에 들어간 신청이 있습니다. 다시 읽어 주세요.");
  }

  async saveRoute(input: {
    date: string;
    teamId: string;
    routeVersion: number | null;
    applicationIds: string[];
    serviceMinutes: Record<string, number>;
    travelMinutes: number;
    actor: string;
  }): Promise<RouteResult<{ routeId: string; version: number; noticesChanged: number }>> {
    if (!isIsoDate(input.date)) return fail("INVALID", "날짜가 올바르지 않습니다.");
    if (!UUID_RE.test(input.teamId)) return fail("INVALID", "팀이 올바르지 않습니다.");
    const ids = Array.from(new Set(input.applicationIds));
    if (ids.length === 0) return fail("INVALID", "루트에 넣을 신청을 1곳 이상 골라 주세요.");
    if (ids.some((x) => !UUID_RE.test(x))) return fail("INVALID", "신청이 올바르지 않습니다.");
    const travel = Math.round(Number(input.travelMinutes));
    if (!Number.isFinite(travel) || travel < 0 || travel > 240) return fail("INVALID", "이동 예상 시간은 0~240분으로 넣어 주세요.");
    const cleanService: Record<string, number> = {};
    for (const id of ids) {
      const n = Math.round(Number(input.serviceMinutes[id] ?? 60));
      if (!Number.isFinite(n) || n < 1 || n > 240) return fail("INVALID", "작업 시간은 1~240분으로 넣어 주세요.");
      cleanService[id] = n;
    }
    const now = this.clock.now();
    try {
      return await this.db.transaction(async (tx): Promise<RouteResult<{ routeId: string; version: number; noticesChanged: number }>> => {
        let route: DeliveryRoute;
        let before: AdminRouteStop[] = [];
        if (input.routeVersion === null) {
          await this.validateStopInputs(tx, ids, input.date, null);
          const [created] = await tx.query<Record<string, unknown>>(
            `insert into delivery_routes (route_date, team_id, travel_minutes) values ($1::date, $2, $3) returning *`,
            [input.date, input.teamId, travel],
          );
          if (!created) return fail("DUPLICATE", "이 날·이 팀 루트가 이미 있습니다. 다시 읽어 주세요.");
          route = routeFromRow(created);
        } else {
          const expected = Math.round(Number(input.routeVersion));
          const [found] = await tx.query<Record<string, unknown>>(
            "select * from delivery_routes where route_date = $1::date and team_id = $2 for update",
            [input.date, input.teamId],
          );
          if (!found) return fail("NOT_FOUND", "루트가 없습니다. 다시 읽어 주세요.");
          route = routeFromRow(found);
          if (route.version !== expected) return fail("VERSION_CONFLICT", "다른 저장에서 루트가 새로 바뀌었습니다. 다시 읽어 주세요.");
          before = (await tx.query<Record<string, unknown>>(`${stopSelect} where s.route_id = $1 order by s.position`, [route.id])).map(stopFromRow);
          await this.validateStopInputs(tx, ids, input.date, route.id);
          const [updated] = await tx.query<Record<string, unknown>>(
            "update delivery_routes set version = version + 1, travel_minutes = $2, updated_at = $3 where id = $1 and version = $4 returning *",
            [route.id, travel, now, expected],
          );
          if (!updated) return fail("VERSION_CONFLICT", "다른 저장에서 루트가 새로 바뀌었습니다. 다시 읽어 주세요.");
          route = routeFromRow(updated);
        }
        await tx.query("delete from route_stops where route_id = $1 and application_id <> all($2::uuid[])", [route.id, ids]);
        let position = 1;
        let after: AdminRouteStop[];
        for (const applicationId of ids) {
          const [row] = await tx.query<{ stop_id: string }>(
            `insert into route_stops (route_id, route_date, application_id, position, service_minutes)
             values ($1, $2::date, $3, $4, $5)
             on conflict (route_id, application_id) do update set
               position = excluded.position, service_minutes = excluded.service_minutes, updated_at = now()
             returning id as stop_id`,
            [route.id, input.date, applicationId, position, cleanService[applicationId]],
          );
          position += 1;
          void row;
        }
        // ドライバー画面・Kakao 文で必要なので、保存直後の停止を読み直す。
        after = await tx.query<Record<string, unknown>>(`${stopSelect} where s.route_id = $1 order by s.position`, [route.id]).then((rows) => rows.map(stopFromRow));
        const planned = plannedWindows(
          after.map((s) => ({ stopId: s.stopId, approvedTimeSlotId: s.approvedTimeSlotId, serviceMinutes: s.serviceMinutes })),
          this.timeSlots,
          { travelMinutes: route.travelMinutes },
        );
        for (const [stopId, p] of planned) {
          await tx.query(
            "update route_stops set planned_window_start = $2::time, planned_window_end = $3::time, updated_at = $4 where id = $1",
            [stopId, p.start, p.end, now],
          );
        }
        const noticesChanged = await this.replaceNotices(tx, route, before, after, planned);
        await tx.query(
          `insert into route_events (route_id, at, actor, action, route_version, detail)
           values ($1, $2, $3, $4, $5, $6::jsonb)`,
          [route.id, now, input.actor, input.routeVersion === null ? "created" : "saved", route.version, JSON.stringify({ order: ids, travel, noticesChanged })],
        );
        return { ok: true, routeId: route.id, version: route.version, noticesChanged };
      });
    } catch (e) {
      if (e instanceof RouteSaveError) return fail(e.code, e.message);
      if (e instanceof Error && /delivery_routes_route_date_team_id|delivery_teams_display_name/.test(e.message)) {
        return fail("DUPLICATE", "같은 날·같은 팀 루트가 이미 있습니다. 다시 읽어 주세요.");
      }
      if (e instanceof Error && /route_stops_application_date_uq/.test(e.message)) {
        return fail("INVALID", "동시에 다른 팀 루트에 들어간 신청이 있습니다. 다시 읽어 주세요.");
      }
      throw e;
    }
  }

  async issueDriverLink(routeId: string, actor = "admin", options: { revokeExisting?: boolean } = {}): Promise<RouteResult<DriverLink>> {
    if (!UUID_RE.test(routeId)) return fail("INVALID", "루트가 올바르지 않습니다.");
    const now = this.clock.now();
    const token = newToken();
    try {
      return await this.db.transaction(async (tx): Promise<RouteResult<DriverLink>> => {
        const [route] = await tx.query<Record<string, unknown>>("select * from delivery_routes where id = $1 for update", [routeId]);
        if (!route) return fail("NOT_FOUND", "루트가 없습니다.");
        const r = routeFromRow(route);
        const expiresAt = new Date(`${r.routeDate}T14:59:59.999Z`);
        if (expiresAt <= now) return fail("INVALID", "지난 날의 링크는 만들 수 없습니다.");
        const counts = await tx.query<{ total: string; eligible: string }>(
          `select count(*)::text as total, count(*) filter (where eligible_for_driver)::text as eligible
           from (${stopSelect}) x where x.route_id = $1`,
          [routeId],
        );
        const total = Number(counts[0]?.total ?? 0);
        const eligible = Number(counts[0]?.eligible ?? 0);
        if (total === 0 || eligible !== total) return fail("INVALID", "기사에게 보내지 않을 곳이 있습니다. 루트를 다시 읽고 저장해 주세요.");
        let revokedExisting = 0;
        if (options.revokeExisting) {
          const revoked = await tx.query<{ id: string }>(
            "update driver_route_links set revoked_at = $2 where route_id = $1 and revoked_at is null returning id",
            [routeId, now],
          );
          revokedExisting = revoked.length;
        }
        const [row] = await tx.query<{ id: string; expires_at: Date }>(
          `insert into driver_route_links (route_id, token_hash, label, expires_at)
           values ($1, $2, $3, $4) returning id, expires_at`,
          [routeId, hashToken(token), `${r.routeDate} ${r.teamId}`, expiresAt],
        );
        if (r.status === "draft") await tx.query("update delivery_routes set status = 'published', updated_at = $2 where id = $1", [routeId, now]);
        await tx.query(
          `insert into route_events (route_id, at, actor, action, route_version, detail)
           values ($1, $2, $3, 'driver_link_issued', $4, $5::jsonb)`,
          [routeId, now, actor, r.version, JSON.stringify({ revokedExisting })],
        );
        return { ok: true, token, expiresAt: row.expires_at };
      });
    } catch {
      return fail("NOT_FOUND", "루트가 없습니다.");
    }
  }

  async revokeDriverLink(linkId: string, actor = "admin"): Promise<RouteResult<{ revoked: true }>> {
    if (!UUID_RE.test(linkId)) return fail("INVALID", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    return this.db.transaction(async (tx): Promise<RouteResult<{ revoked: true }>> => {
      const [row] = await tx.query<{ route_id: string; revoked_at: Date | null }>(
        "update driver_route_links set revoked_at = $2 where id = $1 and revoked_at is null returning route_id, revoked_at",
        [linkId, now],
      );
      if (!row) return fail("NOT_FOUND", "취소할 수 있는 링크가 없습니다.");
      const [route] = await tx.query<{ version: number }>("select version from delivery_routes where id = $1", [row.route_id]);
      await tx.query(
        `insert into route_events (route_id, at, actor, action, route_version, detail)
         values ($1, $2, $3, 'driver_link_revoked', $4, '{}'::jsonb)`,
        [row.route_id, now, actor, route?.version ?? 0],
      );
      return { ok: true, revoked: true };
    });
  }

  async markNoticeSent(routeId: string, noticeId: number): Promise<RouteResult<{ sent: true }>> {
    if (!UUID_RE.test(routeId) || !Number.isInteger(noticeId) || noticeId <= 0) return fail("INVALID", "문구가 올바르지 않습니다.");
    const rows = await this.db.query(
      "update route_kakao_notices set status = 'sent_manually', updated_at = now() where id = $1 and route_id = $2",
      [noticeId, routeId],
    );
    return rows.length > 0 ? { ok: true, sent: true } : fail("NOT_FOUND", "문구가 없습니다.");
  }

  async getDriverRoute(rawToken: string): Promise<DriverRoute | null> {
    if (!looksLikeToken(rawToken)) return null;
    const tokenHash = hashToken(rawToken);
    const now = this.clock.now();
    const [link] = await this.db.query<{ route_id: string }>(
      `select route_id from driver_route_links
       where token_hash = $1 and revoked_at is null and expires_at > $2`,
      [tokenHash, now],
    );
    if (!link) return null;
    await this.db.query("update driver_route_links set last_seen_at = $2 where token_hash = $1", [tokenHash, now]);
    const [route] = await this.db.query<Record<string, unknown>>(
      `select r.*, t.display_name from delivery_routes r join delivery_teams t on t.id = r.team_id where r.id = $1 and r.status <> 'cancelled'`,
      [link.route_id],
    );
    if (!route) return null;
    const rows = await this.db.query<Record<string, unknown>>(
      `${stopSelect} where s.route_id = $1 and (${DRIVER_ELIGIBLE_SQL}) order by s.position`,
      [link.route_id],
    );
    return {
      routeId: String(route.id),
      routeDate: route.route_date instanceof Date ? route.route_date.toISOString().slice(0, 10) : String(route.route_date).slice(0, 10),
      teamName: String(route.display_name),
      version: Number(route.version),
      travelMinutes: Number(route.travel_minutes),
      stops: rows.map((row) => {
        const s = stopFromRow(row);
        const { routeId: _routeId, visitedAt: _visitedAt, skipReason: _skipReason, ...driver } = s;
        return driver;
      }),
    };
  }

  async driverStopAction(input: {
    token: string;
    stopId: string;
    action: "arrived" | "advance" | "unavailable";
    routeVersion: number;
    skipReason?: string;
  }): Promise<RouteResult<{ route: DriverRoute }>> {
    if (!looksLikeToken(input.token) || !UUID_RE.test(input.stopId)) return fail("INVALID", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    try {
      const result = await this.db.transaction(async (tx): Promise<RouteResult<{ route: DriverRoute }>> => {
        const [link] = await tx.query<{ route_id: string }>(
          `select route_id from driver_route_links
           where token_hash = $1 and revoked_at is null and expires_at > $2 for update`,
          [hashToken(input.token), now],
        );
        if (!link) return fail("NOT_FOUND", "링크 기한이 끝났거나 취소되었습니다. 다시 읽어 주세요.");
        const [routeRow] = await tx.query<Record<string, unknown>>(
          `select r.*, t.display_name from delivery_routes r join delivery_teams t on t.id = r.team_id where r.id = $1 for update`,
          [link.route_id],
        );
        const route = routeFromRow(routeRow ?? {});
        if (!routeRow) return fail("NOT_FOUND", "루트가 없습니다.");
        if (route.version !== Math.round(Number(input.routeVersion))) return fail("VERSION_CONFLICT", "루트가 새로 바뀌었습니다. 다시 읽어 주세요.");
        const stops = await tx.query<Record<string, unknown>>(
          `${stopSelect} where s.route_id = $1 and (${DRIVER_ELIGIBLE_SQL}) order by s.position`,
          [route.id],
        );
        const all = stops.map(stopFromRow);
        const current = all.find((s) => s.stopId === input.stopId);
        if (!current || (current.status !== "pending" && current.status !== "en_route")) return fail("INVALID", "이 곳은 이미 처리했습니다. 다시 읽어 주세요.");
        let newStatus: AdminRouteStop["status"] = "visited";
        let visitedAt: Date | null = now;
        let skipReason: string | null = null;
        if (input.action === "arrived") {
          newStatus = "en_route";
          visitedAt = null;
        } else if (input.action === "unavailable") {
          newStatus = "skipped";
          visitedAt = null;
          skipReason = (input.skipReason ?? "").trim().slice(0, 300) || "unavailable";
        }
        await tx.query(
          `update route_stops set status = $2, visited_at = $3, skip_reason = $4, updated_at = $5 where id = $1`,
          [current.stopId, newStatus, visitedAt, skipReason, now],
        );
        let next: AdminRouteStop | undefined;
        if (input.action === "advance") {
          next = all.find((s) => s.stopId !== current.stopId && (s.status === "pending" || s.status === "en_route"));
          if (next) await tx.query("update route_stops set status = 'en_route', updated_at = $3 where id = $1 and status in ('pending','en_route')", [next.stopId, now, now]);
        }
        const remaining = all.filter((s) => s.stopId !== current.stopId && (s.status === "pending" || s.status === "en_route"));
        const routeStatus: DeliveryRouteStatus = input.action === "advance" && remaining.length === 0 ? "completed" : "in_progress";
        const [updatedRoute] = await tx.query<Record<string, unknown>>(
          `update delivery_routes set status = case when $2::text = 'completed' then 'completed' else 'in_progress' end,
             version = version + 1, updated_at = $3 where id = $1 returning *`,
          [route.id, routeStatus, now],
        );
        const saved = routeFromRow(updatedRoute);
        await tx.query(
          `insert into route_events (route_id, at, actor, action, route_version, detail)
           values ($1, $2, 'driver', $3, $4, $5::jsonb)`,
          [route.id, now, input.action, saved.version, JSON.stringify({ stopId: current.stopId, status: newStatus, next: next?.stopId ?? null })],
        );
        const refreshed = await tx.query<Record<string, unknown>>(
          `select r.*, t.display_name from delivery_routes r join delivery_teams t on t.id = r.team_id where r.id = $1`,
          [route.id],
        );
        const out = routeFromRow(refreshed[0]!);
        const rows = await tx.query<Record<string, unknown>>(
          `${stopSelect} where s.route_id = $1 and (${DRIVER_ELIGIBLE_SQL}) order by s.position`,
          [route.id],
        );
        return {
          ok: true,
          route: {
            routeId: out.id,
            routeDate: out.routeDate,
            teamName: String(refreshed[0]?.display_name ?? ""),
            version: out.version,
            travelMinutes: out.travelMinutes,
            stops: rows.map((row) => {
              const s = stopFromRow(row);
              const { routeId: _routeId, visitedAt: _visitedAt, skipReason: _skipReason, ...driver } = s;
              return driver;
            }),
          },
        };
      });
      return result;
    } catch (e) {
      if (e instanceof Error && /route_stops_position_unique/.test(e.message)) return fail("VERSION_CONFLICT", "처리가 겹쳤습니다. 다시 읽어 주세요.");
      throw e;
    }
  }
}

/** お客の /my 用。確定日・時間帯を変えず、当日の表示だけを読む。 */
export async function customerRouteEstimate(db: Db, applicationId: string, approvedDeliveryDate: string, today: string): Promise<{ start: string; end: string } | null> {
  if (approvedDeliveryDate !== today) return null;
  const [row] = await db.query<{ planned_window_start: string; planned_window_end: string }>(
    `select s.planned_window_start::text, s.planned_window_end::text
     from route_stops s
     join delivery_routes r on r.id = s.route_id
     join applications a on a.id = s.application_id
     where a.id = $1 and r.route_date = $2::date and a.status = 'approved' and r.status <> 'cancelled'
     order by r.version desc limit 1`,
    [applicationId, approvedDeliveryDate],
  );
  return row ? { start: row.planned_window_start.slice(0, 5), end: row.planned_window_end.slice(0, 5) } : null;
}
