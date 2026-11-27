import type { Db } from "./db";
import type { CalendarEvent, CalendarGateway } from "./calendar/types";
import { CalendarUnavailableError } from "./calendar/types";
import { labelOf, type IntakeOptions } from "./config";
import { hashToken, looksLikeToken, newToken } from "./crypto";
import { isIsoDate } from "./dates";
import { validateApplication, type ApplicationData, type FieldErrors, type RawForm } from "./validation";

export type Status = "pending" | "approved" | "cancelled";
export type CalendarStatus = "none" | "synced" | "error";

export type ApplicationView = {
  id: string;
  status: Status;
  changeRequested: boolean;
  version: number;
  data: ApplicationData;
  approved: null | {
    deliveryDate: string;
    timeSlotId: string | null;
    discountApplied: boolean;
    upgradeApplied: boolean;
    adminNote: string;
    approvedAt: Date;
  };
  adminAttention: boolean;
  calendarStatus: CalendarStatus;
  calendarError: string | null;
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
};

export type HistoryEntry = {
  at: Date;
  actor: "customer" | "admin" | "system";
  action: string;
  detail: { changes?: Record<string, { from: unknown; to: unknown }>; [k: string]: unknown };
};

export type ApproveInput = {
  expectedVersion: number;
  deliveryDate: string;
  timeSlotId: string | null;
  discountApplied: boolean;
  upgradeApplied: boolean;
  adminNote: string;
};

export type Fail = { ok: false; code: "NOT_FOUND" | "VERSION_CONFLICT" | "INVALID" | "CANCELLED" | "NOT_PENDING"; message: string; errors?: FieldErrors };

export const CHANGE_MARK = "[변경 요청·재승인 대기]";

type Row = {
  id: string;
  status: Status;
  change_requested: boolean;
  version: number;
  data: ApplicationData;
  range_start: string;
  range_end: string;
  approved_delivery_date: string | null;
  approved_time_slot: string | null;
  discount_applied: boolean | null;
  upgrade_applied: boolean | null;
  admin_note: string | null;
  approved_at: Date | null;
  cancelled_at: Date | null;
  admin_attention: boolean;
  calendar_status: CalendarStatus;
  calendar_error: string | null;
  created_at: Date;
  updated_at: Date;
};

const COLS = `id, status, change_requested, version, data, range_start::text as range_start, range_end::text as range_end,
  approved_delivery_date::text as approved_delivery_date, approved_time_slot, discount_applied, upgrade_applied, admin_note,
  approved_at, cancelled_at, admin_attention, calendar_status, calendar_error, created_at, updated_at`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toView(r: Row): ApplicationView {
  return {
    id: r.id,
    status: r.status,
    changeRequested: r.change_requested,
    version: r.version,
    data: r.data,
    approved: r.approved_delivery_date
      ? {
          deliveryDate: r.approved_delivery_date,
          timeSlotId: r.approved_time_slot,
          discountApplied: !!r.discount_applied,
          upgradeApplied: !!r.upgrade_applied,
          adminNote: r.admin_note ?? "",
          approvedAt: r.approved_at!,
        }
      : null,
    adminAttention: r.admin_attention,
    calendarStatus: r.calendar_status,
    calendarError: r.calendar_error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    cancelledAt: r.cancelled_at,
  };
}

function diff(a: ApplicationData, b: ApplicationData) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(b) as (keyof ApplicationData)[]) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) changes[k] = { from: a[k], to: b[k] };
  }
  return changes;
}

const fail = (code: Fail["code"], message: string, errors?: FieldErrors): Fail => ({ ok: false, code, message, errors });

export class ApplicationService {
  constructor(
    private readonly db: Db,
    private readonly calendar: CalendarGateway,
    private readonly opts: IntakeOptions,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  // ───────── 고객 ─────────

  async submit(raw: RawForm): Promise<{ ok: true; id: string; token: string } | Fail> {
    const now = this.clock.now();
    const v = validateApplication(raw, this.opts, now);
    if (!v.ok) return fail("INVALID", "입력 내용을 확인해 주세요.", v.errors);
    const token = newToken();
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `insert into applications (token_hash, status, data, range_start, range_end, created_at, updated_at)
         values ($1, 'pending', $2, $3, $4, $5, $5) returning id`,
        [hashToken(token), JSON.stringify(v.value), v.value.rangeStart, v.value.rangeEnd, now],
      );
      await this.log(tx, row.id, now, "customer", "created", {});
      return row.id;
    });
    return { ok: true, id, token };
  }

  async getForCustomer(token: string): Promise<ApplicationView | null> {
    if (!looksLikeToken(token)) return null;
    const [row] = await this.db.query<Row>(`select ${COLS} from applications where token_hash = $1`, [hashToken(token)]);
    return row ? toView(row) : null;
  }

  async updateByCustomer(token: string, raw: RawForm, expectedVersion: number): Promise<{ ok: true; view: ApplicationView } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    const result = await this.db.transaction(async (tx): Promise<{ ok: true; hadApproval: boolean } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (row.status === "cancelled") return fail("CANCELLED", "취소된 신청은 바꿀 수 없습니다. 새로 신청해 주세요.");
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "다른 곳에서 내용이 바뀌었습니다. 새로고침 후 다시 해 주세요.");
      const v = validateApplication(raw, this.opts, now, { rangeStart: row.range_start, rangeEnd: row.range_end });
      if (!v.ok) return fail("INVALID", "입력 내용을 확인해 주세요.", v.errors);
      const changes = diff(row.data, v.value);
      if (Object.keys(changes).length === 0) return { ok: true, hadApproval: false };
      const wasApproved = row.status === "approved";
      await tx.query(
        `update applications set data = $2, range_start = $3, range_end = $4, status = 'pending',
           change_requested = $5, version = version + 1, admin_attention = true, updated_at = $6
         where id = $1`,
        [row.id, JSON.stringify(v.value), v.value.rangeStart, v.value.rangeEnd, wasApproved || row.change_requested, now],
      );
      await this.log(tx, row.id, now, "customer", "changed", { changes, previousStatus: row.status });
      return { ok: true, hadApproval: row.approved_delivery_date !== null };
    });
    if (!result.ok) return result;
    const view = (await this.getForCustomer(token))!;
    if (result.hadApproval) await this.syncCalendar(view.id);
    return { ok: true, view: (await this.getForCustomer(token))! };
  }

  async cancelByCustomer(token: string): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (row.status === "cancelled") return { ok: true, id: row.id };
      await tx.query(
        `update applications set status = 'cancelled', cancelled_at = $2, version = version + 1,
           admin_attention = true, updated_at = $2 where id = $1`,
        [row.id, now],
      );
      await this.log(tx, row.id, now, "customer", "cancelled", { previousStatus: row.status });
      return { ok: true, id: row.id };
    });
    if (!res.ok) return res;
    await this.syncCalendar(res.id);
    return { ok: true };
  }

  // ───────── 대표 (호출 전에 AdminAuth.requireAdmin 로 확인할 것) ─────────

  async list(): Promise<ApplicationView[]> {
    const rows = await this.db.query<Row>(
      `select ${COLS} from applications
       order by admin_attention desc, case status when 'pending' then 0 when 'approved' then 1 else 2 end, created_at desc`,
    );
    return rows.map(toView);
  }

  async getForAdmin(id: string): Promise<ApplicationView | null> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db.query<Row>(`select ${COLS} from applications where id = $1`, [id]);
    return row ? toView(row) : null;
  }

  async markSeen(id: string): Promise<void> {
    if (!UUID.test(id)) return;
    await this.db.query("update applications set admin_attention = false where id = $1", [id]);
  }

  async approve(id: string, input: ApproveInput): Promise<{ ok: true } | Fail> {
    const now = this.clock.now();
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    if (!isIsoDate(input.deliveryDate)) return fail("INVALID", "배송일을 골라 주세요.");
    if (input.timeSlotId !== null && !this.opts.timeSlots.some((s) => s.id === input.timeSlotId)) {
      return fail("INVALID", "시간대를 목록에서 골라 주세요.");
    }
    if (input.adminNote.length > 1000) return fail("INVALID", "메모는 1000자 이내로 적어 주세요.");
    const res = await this.db.transaction(async (tx): Promise<{ ok: true } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (row.status === "cancelled") return fail("CANCELLED", "고객이 취소한 신청입니다.");
      if (row.version !== input.expectedVersion) {
        return fail("VERSION_CONFLICT", "보는 사이에 고객이 내용을 바꿨습니다. 새 내용을 확인한 뒤 다시 승인해 주세요.");
      }
      if (row.status !== "pending") return fail("NOT_PENDING", "이미 승인된 신청입니다.");
      if (input.deliveryDate < row.range_start || input.deliveryDate > row.range_end) {
        return fail("INVALID", `배송일은 고객 희망 범위(${row.range_start} ~ ${row.range_end}) 안에서 골라 주세요.`);
      }
      await tx.query(
        `update applications set status = 'approved', change_requested = false, version = version + 1,
           approved_delivery_date = $2, approved_time_slot = $3, discount_applied = $4, upgrade_applied = $5,
           admin_note = $6, approved_at = $7, admin_attention = false, updated_at = $7
         where id = $1`,
        [id, input.deliveryDate, input.timeSlotId, input.discountApplied, input.upgradeApplied, input.adminNote, now],
      );
      await this.log(tx, id, now, "admin", "approved", {
        deliveryDate: input.deliveryDate,
        timeSlotId: input.timeSlotId,
        discountApplied: input.discountApplied,
        upgradeApplied: input.upgradeApplied,
        reapproval: row.change_requested,
      });
      return { ok: true };
    });
    if (!res.ok) return res;
    await this.syncCalendar(id);
    return { ok: true };
  }

  async reissueToken(id: string): Promise<string> {
    const token = newToken();
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const rows = await tx.query("update applications set token_hash = $2 where id = $1 returning id", [id, hashToken(token)]);
      if (rows.length === 0) throw new Error("not found");
      await this.log(tx, id, now, "admin", "link_reissued", {});
    });
    return token;
  }

  async retryCalendar(id: string): Promise<void> {
    await this.syncCalendar(id);
  }

  async history(id: string): Promise<HistoryEntry[]> {
    return this.db.query<HistoryEntry>(
      "select at, actor, action, detail from application_history where application_id = $1 order by id",
      [id],
    );
  }

  // ───────── 캘린더 ─────────

  /** DB 상태에서 "있어야 할 캘린더 모습"을 계산해 맞춘다. 몇 번 불러도 같은 결과 (멱등). */
  private async syncCalendar(id: string): Promise<void> {
    const view = await this.getForAdmin(id);
    if (!view) return;
    const now = this.clock.now();
    let status: CalendarStatus = view.calendarStatus;
    let error: string | null = null;
    try {
      if (view.status === "cancelled") {
        if (view.approved) {
          await this.calendar.remove(view.id);
          status = "synced";
        }
      } else if (view.approved) {
        await this.calendar.upsert(this.buildEvent(view));
        status = "synced";
      }
    } catch (e) {
      status = "error";
      error = e instanceof CalendarUnavailableError ? e.code : "CALENDAR_ERROR";
    }
    await this.db.query("update applications set calendar_status = $2, calendar_error = $3 where id = $1", [id, status, error]);
    if (error) await this.log(this.db, id, now, "system", "calendar_error", { code: error });
  }

  buildEvent(view: ApplicationView): CalendarEvent {
    const a = view.approved!;
    const d = view.data;
    const o = this.opts;
    const slot = o.timeSlots.find((s) => s.id === a.timeSlotId) ?? null;
    const labels = (ids: string[], list: { id: string; label: string }[]) => ids.map((x) => labelOf(list, x)).join(", ") || "-";
    const title = `${view.changeRequested ? `${CHANGE_MARK} ` : ""}[입주 배송] ${d.name} / ${d.buildingNameJa} ${d.roomNumber}`;
    const lines = [
      view.changeRequested ? `※ 고객이 승인 후 내용을 바꿨습니다. 관리 화면에서 다시 승인해 주세요.` : null,
      `신청 ID: ${view.id}`,
      `입주일: ${d.moveInDate}`,
      `주소: ${d.addressJa} ${d.buildingNameJa} ${d.roomNumber}`,
      `엘리베이터: ${d.elevator ? "있음" : "없음"}`,
      `연락처: ${d.contact}`,
      `인원: ${d.residentsCount}명`,
      `서비스: ${labelOf(o.serviceTypes, d.serviceType)}`,
      `기본 가전: ${labels(d.basicAppliances, o.basicAppliances.options)}`,
      `희망 가전: ${labels(d.desiredAppliances, o.desiredAppliances.options)}`,
      d.extraAppliances ? `추가 가전: ${d.extraAppliances}` : null,
      d.rentalFurniture ? `렌탈 가구: ${d.rentalFurniture}` : null,
      `바닥 보호 시트: ${labelOf(o.floorSheet, d.floorSheet)}`,
      `자전거: ${d.bicycle ? "O" : "X"}`,
      d.otherExtras ? `기타: ${d.otherExtras}` : null,
      `할인 적용: ${a.discountApplied ? "적용" : "미적용"} / 용량 업: ${a.upgradeApplied ? "적용" : "미적용"}`,
      a.adminNote ? `메모: ${a.adminNote}` : null,
    ];
    return {
      key: view.id,
      title,
      description: lines.filter((x): x is string => x !== null).join("\n"),
      date: a.deliveryDate,
      start: slot?.start ?? null,
      end: slot?.end ?? null,
      timeZone: o.delivery.timeZone,
    };
  }

  private async log(db: Db, id: string, at: Date, actor: HistoryEntry["actor"], action: string, detail: object) {
    await db.query("insert into application_history (application_id, at, actor, action, detail) values ($1, $2, $3, $4, $5)", [
      id,
      at,
      actor,
      action,
      JSON.stringify(detail),
    ]);
  }
}
