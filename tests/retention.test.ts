import { describe, expect, it } from "vitest";
import { retentionFromEnv } from "../src/lib/retention";
import { approveInput, sampleForm, setup } from "./helpers";

// FIXED_NOW = 2026-12-01 10:00 JST. sampleForm 은 희망 기간 12/5~12/11, approveInput 은 배송일 12/7.
const jst = (isoLocal: string) => new Date(`${isoLocal}+09:00`);

describe("보관 기간 설정 (RETENTION_DAYS_*)", () => {
  it("없거나 비면 끔 (아무것도 지우지 않음)", () => {
    expect(retentionFromEnv({})).toEqual({ doneDays: null, closedDays: null });
    expect(retentionFromEnv({ RETENTION_DAYS_DONE: "", RETENTION_DAYS_CLOSED: "  " })).toEqual({ doneDays: null, closedDays: null });
  });
  it("양의 정수만. 이상한 값이면 시작하지 않는다 (조용히 끄거나 0일로 다 지우지 않게)", () => {
    expect(retentionFromEnv({ RETENTION_DAYS_DONE: "365", RETENTION_DAYS_CLOSED: "180" })).toEqual({ doneDays: 365, closedDays: 180 });
    for (const bad of ["0", "-1", "1.5", "abc", "30d", "1e3"]) {
      expect(() => retentionFromEnv({ RETENTION_DAYS_DONE: bad })).toThrow(/RETENTION_DAYS_DONE/);
      expect(() => retentionFromEnv({ RETENTION_DAYS_CLOSED: bad })).toThrow(/RETENTION_DAYS_CLOSED/);
    }
  });
});

async function delivered(t: Awaited<ReturnType<typeof setup>>) {
  const r = await t.svc.submit(sampleForm());
  if (!r.ok) throw new Error("submit");
  expect((await t.svc.approve(r.id, approveInput())).ok).toBe(true); // 배송일 2026-12-07
  return r;
}

async function count(t: Awaited<ReturnType<typeof setup>>) {
  const [{ n }] = await t.db.query<{ n: number }>("select count(*)::int as n from applications");
  return n;
}

describe("보관 기간이 지난 신청 지우기 (purgeExpired)", () => {
  it("설정이 없으면 아무리 오래되어도 지우지 않는다 (기본은 끔)", async () => {
    const t = await setup();
    await delivered(t);
    t.setNow(jst("2036-01-01T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 0, keptCalendarNotRemoved: 0 });
    expect(await count(t)).toBe(1);
  });

  it("배송 완료: 배송일 + N일 이 되는 날(일본 시간 0시)부터 지운다. 그 전날 23:59 에는 남는다", async () => {
    const t = await setup(undefined, { retention: { doneDays: 30, closedDays: null } });
    await delivered(t); // 12/7 + 30일 = 2027-01-06
    t.setNow(jst("2027-01-05T23:59:59"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 0, keptCalendarNotRemoved: 0 });
    expect(await count(t)).toBe(1);
    t.setNow(jst("2027-01-06T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 1, closed: 0, keptCalendarNotRemoved: 0 });
    expect(await count(t)).toBe(0);
  });

  it("행을 통째로 지우고(기록도 함께), 건수만 남긴다. 캘린더 일정은 건드리지 않는다", async () => {
    const t = await setup(undefined, { retention: { doneDays: 30, closedDays: null } });
    const r = await delivered(t);
    expect(t.calendar.events.has(r.id)).toBe(true);
    const before = { up: t.calendar.upsertCalls, rm: t.calendar.removeCalls };
    t.setNow(jst("2027-01-06T09:00:00"));
    await t.svc.purgeExpired();
    expect(await t.db.query("select 1 from application_history")).toHaveLength(0);
    expect(await t.svc.getForCustomer(r.token)).toBeNull();
    expect(t.calendar.events.has(r.id)).toBe(true);
    expect({ up: t.calendar.upsertCalls, rm: t.calendar.removeCalls }).toEqual(before);
    const log = await t.db.query<{ kind: string; days: number; count: number; at: Date }>("select kind, days, count, at from retention_purges");
    expect(log).toEqual([{ kind: "done", days: 30, count: 1, at: jst("2027-01-06T09:00:00") }]);
    // 남는 기록에 개인정보·신청 id 가 없다
    const cols = await t.db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'retention_purges' order by column_name",
    );
    expect(cols.map((c) => c.column_name)).toEqual(["at", "count", "days", "id", "kind"]);
    // 지울 것이 없으면 기록하지 않는다
    await t.svc.purgeExpired();
    expect(await t.db.query("select 1 from retention_purges")).toHaveLength(1);
  });

  it("승인 대기·변경 확인 중·취소 요청 중인 신청은 '배송 완료'로 보지 않는다", async () => {
    const t = await setup(undefined, { retention: { doneDays: 1, closedDays: 1 } });
    await t.svc.submit(sampleForm()); // 승인 대기
    const changed = await delivered(t);
    expect((await t.svc.updateByCustomer(changed.token, sampleForm({ contact: "kakao: test_user_009" }), 2)).ok).toBe(true); // 변경 확인 중
    const cancelReq = await delivered(t);
    expect((await t.svc.cancelByCustomer(cancelReq.token)).ok).toBe(true); // 취소 요청 중 (승인 후)
    t.setNow(jst("2027-06-01T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 0, keptCalendarNotRemoved: 0 });
    expect(await count(t)).toBe(3);
  });

  it("거절·취소: 거절·취소한 날(일본 시간) + N일 이 되는 날부터 지운다", async () => {
    const t = await setup(undefined, { retention: { doneDays: null, closedDays: 180 } });
    // 2026-12-01 23:30 JST 에 거절 (UTC 로는 12/1 14:30) → 기준일 12/1, 지우는 날 2027-05-30
    t.setNow(jst("2026-12-01T23:30:00"));
    const a = await t.svc.submit(sampleForm());
    if (!a.ok) throw new Error("submit");
    expect((await t.svc.reject(a.id, 1, "가상 사유")).ok).toBe(true);
    // 2026-12-02 00:10 JST 에 고객이 취소 (승인 전 → 바로 확정) (UTC 로는 12/1 15:10 — UTC 날짜로 세면 하루 틀린다) → 지우는 날 2027-05-31
    t.setNow(jst("2026-12-02T00:10:00"));
    const b = await t.svc.submit(sampleForm());
    if (!b.ok) throw new Error("submit");
    expect((await t.svc.cancelByCustomer(b.token)).ok).toBe(true); // 승인 전이라 바로 취소 확정
    expect((await t.svc.getForAdmin(b.id))!.status).toBe("cancelled");

    t.setNow(jst("2027-05-29T23:59:59"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 0, keptCalendarNotRemoved: 0 });
    t.setNow(jst("2027-05-30T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 1, keptCalendarNotRemoved: 0 });
    expect(await t.svc.getForAdmin(a.id)).toBeNull();
    expect(await t.svc.getForAdmin(b.id)).not.toBeNull();
    t.setNow(jst("2027-05-31T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 1, keptCalendarNotRemoved: 0 });
    expect(await count(t)).toBe(0);
  });

  it("한쪽만 켜면 다른 쪽은 지우지 않는다", async () => {
    const t = await setup(undefined, { retention: { doneDays: 1, closedDays: null } });
    const a = await t.svc.submit(sampleForm());
    if (!a.ok) throw new Error("submit");
    await t.svc.reject(a.id, 1, "가상 사유");
    await delivered(t);
    t.setNow(jst("2027-06-01T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 1, closed: 0, keptCalendarNotRemoved: 0 });
    expect(await t.svc.getForAdmin(a.id)).not.toBeNull();
  });
});

describe("캘린더 일정이 지워지지 않은 신청은 지우지 않는다 (REVIEW-pg L1)", () => {
  it("취소 승인 때 일정 삭제가 실패했으면 보관 기간이 지나도 남기고 건수를 알린다. 다시 반영해 지워지면 다음 번에 지운다", async () => {
    const t = await setup(undefined, { retention: { doneDays: null, closedDays: 30 } });
    const r = await delivered(t);
    expect((await t.svc.cancelByCustomer(r.token)).ok).toBe(true);
    t.calendar.failNext = true; // 취소 승인 때의 remove 가 실패
    expect((await t.svc.approveCancel(r.id, 3)).ok).toBe(true);
    expect((await t.svc.getForAdmin(r.id))!.calendarStatus).toBe("error");
    expect(t.calendar.events.has(r.id)).toBe(true);

    t.setNow(jst("2027-03-01T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 0, keptCalendarNotRemoved: 1 });
    expect(await t.svc.getForAdmin(r.id)).not.toBeNull();
    expect(await t.db.query("select 1 from retention_purges")).toHaveLength(0);

    await t.svc.retryCalendar(r.id); // 대표가 "캘린더 다시 반영"
    expect(t.calendar.events.has(r.id)).toBe(false);
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 1, keptCalendarNotRemoved: 0 });
    expect(await t.svc.getForAdmin(r.id)).toBeNull();
  });

  it("거절 때 일정 삭제가 실패한 것도 같다. 승인된 적 없는(일정이 없던) 신청은 그대로 지운다", async () => {
    const t = await setup(undefined, { retention: { doneDays: null, closedDays: 1 } });
    const r = await delivered(t);
    t.calendar.failNext = true;
    expect((await t.svc.reject(r.id, 2, "가상 사유")).ok).toBe(true);
    const never = await t.svc.submit(sampleForm());
    if (!never.ok) throw new Error("submit");
    expect((await t.svc.reject(never.id, 1, "가상 사유")).ok).toBe(true);
    t.setNow(jst("2027-03-01T00:00:00"));
    expect(await t.svc.purgeExpired()).toEqual({ done: 0, closed: 1, keptCalendarNotRemoved: 1 });
    expect(await t.svc.getForAdmin(r.id)).not.toBeNull();
    expect(await t.svc.getForAdmin(never.id)).toBeNull();
  });
});
