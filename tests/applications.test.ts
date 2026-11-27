import { describe, expect, it } from "vitest";
import { setup, sampleForm } from "./helpers";
import { hashToken } from "../src/lib/crypto";

describe("신청 만들기", () => {
  it("신청을 저장하고 승인 대기로 둔다. 비밀 링크 토큰은 해시로만 저장", async () => {
    const { svc, db } = await setup();
    const res = await svc.submit(sampleForm());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.token.length).toBeGreaterThanOrEqual(43);
    const rows = await db.query<{ token_hash: string; status: string }>("select token_hash, status from applications");
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("pending");
    expect(rows[0].token_hash).toBe(hashToken(res.token));
    expect(JSON.stringify(rows[0])).not.toContain(res.token);
  });

  it("검사에 걸리면 저장하지 않는다", async () => {
    const { svc, db } = await setup();
    const res = await svc.submit(sampleForm({ rangeEnd: "2026-12-06" }));
    expect(res.ok).toBe(false);
    expect(await db.query("select 1 from applications")).toHaveLength(0);
  });

  it("승인 전에는 캘린더에 일정이 생기지 않는다", async () => {
    const { svc, calendar } = await setup();
    await svc.submit(sampleForm());
    expect(calendar.events.size).toBe(0);
  });
});

describe("비밀 링크", () => {
  it("맞는 토큰이면 본인 신청을 보여 준다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const view = await svc.getForCustomer(res.token);
    expect(view?.data.name).toBe("테스트 홍길동");
  });

  it("틀린 토큰·빈 토큰은 거절한다 (보기·수정·취소 모두)", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const wrong = res.token.slice(0, -1) + (res.token.endsWith("A") ? "B" : "A");
    expect(await svc.getForCustomer(wrong)).toBeNull();
    expect(await svc.getForCustomer("")).toBeNull();
    expect((await svc.updateByCustomer(wrong, sampleForm(), 1)).ok).toBe(false);
    expect((await svc.cancelByCustomer(wrong)).ok).toBe(false);
    const view = await svc.getForCustomer(res.token);
    expect(view?.status).toBe("pending");
  });
});

describe("대표 승인", () => {
  it("승인하면 고른 날짜로 캘린더 일정이 생기고, 키는 신청 id", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const r = await svc.approve(res.id, {
      expectedVersion: 1,
      deliveryDate: "2026-12-07",
      timeSlotId: "am",
      discountApplied: true,
      upgradeApplied: false,
      adminNote: "",
    });
    expect(r.ok).toBe(true);
    const ev = calendar.events.get(res.id);
    expect(ev).toBeDefined();
    expect(ev!.key).toBe(res.id);
    expect(ev!.date).toBe("2026-12-07");
    expect(ev!.start).toBe("09:00");
    expect(ev!.title).not.toContain("변경 요청");
    const app = await svc.getForAdmin(res.id);
    expect(app?.status).toBe("approved");
    expect(app?.calendarStatus).toBe("synced");
  });

  it("희망 범위 밖의 날짜로는 승인할 수 없다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const r = await svc.approve(res.id, {
      expectedVersion: 1,
      deliveryDate: "2026-12-20",
      timeSlotId: null,
      discountApplied: false,
      upgradeApplied: false,
      adminNote: "",
    });
    expect(r.ok).toBe(false);
    expect(calendar.events.size).toBe(0);
  });

  it("대표가 보던 사이에 고객이 바꿨으면(버전 불일치) 승인하지 않는다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "202" }), 1);
    const r = await svc.approve(res.id, {
      expectedVersion: 1,
      deliveryDate: "2026-12-07",
      timeSlotId: null,
      discountApplied: false,
      upgradeApplied: false,
      adminNote: "",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("VERSION_CONFLICT");
    expect(calendar.events.size).toBe(0);
  });

  it("같은 신청을 다시 승인해도 일정은 하나 (중복 방지 키)", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, { expectedVersion: 1, deliveryDate: "2026-12-07", timeSlotId: null, discountApplied: false, upgradeApplied: false, adminNote: "" });
    await svc.retryCalendar(res.id);
    await svc.retryCalendar(res.id);
    expect(calendar.events.size).toBe(1);
    expect(calendar.upsertCalls).toBeGreaterThanOrEqual(1);
  });

  it("캘린더 실패는 기록하고, 다시 시도로 맞출 수 있다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    calendar.failNext = true;
    const r = await svc.approve(res.id, { expectedVersion: 1, deliveryDate: "2026-12-07", timeSlotId: null, discountApplied: false, upgradeApplied: false, adminNote: "" });
    expect(r.ok).toBe(true);
    expect((await svc.getForAdmin(res.id))?.calendarStatus).toBe("error");
    await svc.retryCalendar(res.id);
    expect((await svc.getForAdmin(res.id))?.calendarStatus).toBe("synced");
    expect(calendar.events.get(res.id)?.date).toBe("2026-12-07");
  });
});

describe("승인 후 고객의 변경", () => {
  async function approved() {
    const ctx = await setup();
    const res = await ctx.svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await ctx.svc.approve(res.id, { expectedVersion: 1, deliveryDate: "2026-12-07", timeSlotId: "pm1", discountApplied: true, upgradeApplied: false, adminNote: "" });
    return { ...ctx, id: res.id, token: res.token };
  }

  it("승인된 신청을 바꾸면 승인 대기로 돌아가고, 일정은 '변경 요청'으로 표시된다", async () => {
    const { svc, calendar, id, token } = await approved();
    const view = await svc.getForCustomer(token);
    const r = await svc.updateByCustomer(token, sampleForm({ roomNumber: "305" }), view!.version);
    expect(r.ok).toBe(true);
    const app = await svc.getForAdmin(id);
    expect(app?.status).toBe("pending");
    expect(app?.changeRequested).toBe(true);
    expect(app?.adminAttention).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.title).toContain("변경 요청");
    expect(ev.date).toBe("2026-12-07"); // 재승인 전까지 기존 날짜 유지
  });

  it("다시 승인하면 일정이 새 내용으로 바뀌고 '변경 요청' 표시가 사라진다", async () => {
    const { svc, calendar, id, token } = await approved();
    const v = (await svc.getForCustomer(token))!.version;
    await svc.updateByCustomer(token, sampleForm({ roomNumber: "305" }), v);
    const app = await svc.getForAdmin(id);
    const r = await svc.approve(id, { expectedVersion: app!.version, deliveryDate: "2026-12-09", timeSlotId: null, discountApplied: true, upgradeApplied: true, adminNote: "" });
    expect(r.ok).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.title).not.toContain("변경 요청");
    expect(ev.date).toBe("2026-12-09");
    expect(ev.start).toBeNull();
    expect(ev.description).toContain("305");
    expect(calendar.events.size).toBe(1);
    expect((await svc.getForAdmin(id))?.changeRequested).toBe(false);
  });

  it("오래된 버전으로 고객이 수정하면 거절 (다른 창에서 바꾼 경우)", async () => {
    const { svc, token } = await approved();
    const r = await svc.updateByCustomer(token, sampleForm({ roomNumber: "999" }), 1);
    expect(r.ok).toBe(false);
  });
});

describe("고객의 취소", () => {
  it("승인 후 취소하면 상태가 취소, 캘린더 일정이 삭제되고 대표에게 표시된다", async () => {
    const ctx = await setup();
    const res = await ctx.svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await ctx.svc.approve(res.id, { expectedVersion: 1, deliveryDate: "2026-12-07", timeSlotId: null, discountApplied: false, upgradeApplied: false, adminNote: "" });
    await ctx.svc.markSeen(res.id);
    expect(ctx.calendar.events.size).toBe(1);
    const r = await ctx.svc.cancelByCustomer(res.token);
    expect(r.ok).toBe(true);
    expect(ctx.calendar.events.size).toBe(0);
    const app = await ctx.svc.getForAdmin(res.id);
    expect(app?.status).toBe("cancelled");
    expect(app?.adminAttention).toBe(true);
  });

  it("승인 전 취소도 된다. 취소 후에는 수정할 수 없다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    expect((await svc.cancelByCustomer(res.token)).ok).toBe(true);
    const v = (await svc.getForCustomer(res.token))!;
    expect(v.status).toBe("cancelled");
    expect((await svc.updateByCustomer(res.token, sampleForm(), v.version)).ok).toBe(false);
  });

  it("취소된 신청은 대표가 승인할 수 없다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.cancelByCustomer(res.token);
    const app = await svc.getForAdmin(res.id);
    const r = await svc.approve(res.id, { expectedVersion: app!.version, deliveryDate: "2026-12-07", timeSlotId: null, discountApplied: false, upgradeApplied: false, adminNote: "" });
    expect(r.ok).toBe(false);
    expect(calendar.events.size).toBe(0);
  });
});

describe("기록", () => {
  it("만들기·승인·변경·취소를 시각과 무엇이 바뀌었는지와 함께 남긴다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, { expectedVersion: 1, deliveryDate: "2026-12-07", timeSlotId: null, discountApplied: false, upgradeApplied: false, adminNote: "" });
    const v = (await svc.getForCustomer(res.token))!.version;
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "305", bicycle: "yes" }), v);
    await svc.cancelByCustomer(res.token);
    const hist = await svc.history(res.id);
    expect(hist.map((h) => h.action)).toEqual(["created", "approved", "changed", "cancelled"]);
    const changed = hist.find((h) => h.action === "changed")!;
    expect(Object.keys(changed.detail.changes ?? {}).sort()).toEqual(["bicycle", "roomNumber"]);
    expect(changed.detail.changes!.roomNumber).toEqual({ from: "101", to: "305" });
    expect(changed.actor).toBe("customer");
    expect(hist.every((h) => h.at instanceof Date)).toBe(true);
  });

  it("링크를 다시 만들면 예전 토큰은 더 이상 쓸 수 없다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const fresh = await svc.reissueToken(res.id);
    expect(await svc.getForCustomer(res.token)).toBeNull();
    expect((await svc.getForCustomer(fresh))?.id).toBe(res.id);
  });
});
