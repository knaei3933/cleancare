import { describe, expect, it } from "vitest";
import { setup, sampleForm, approveInput } from "./helpers";
import { hashToken } from "../src/lib/crypto";
import { ApplicationService, CANCEL_MARK, CHANGE_MARK } from "../src/lib/applications";
import { loadOptions } from "../src/lib/config";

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

describe("신청 횟수 제한 (L5)", () => {
  it("같은 곳에서 짧은 시간에 너무 많이 보내면 거절, 다른 곳은 영향 없음", async () => {
    const { svc, db } = await setup();
    const max = loadOptions().submitLimit.max;
    for (let i = 0; i < max; i++) expect((await svc.submit(sampleForm(), { source: "203.0.113.5" })).ok).toBe(true);
    const over = await svc.submit(sampleForm(), { source: "203.0.113.5" });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.code).toBe("RATE_LIMITED");
    expect((await svc.submit(sampleForm(), { source: "198.51.100.7" })).ok).toBe(true);
    expect(await db.query("select 1 from applications")).toHaveLength(max + 1);
  });

  it("창(window)이 지나면 다시 보낼 수 있다", async () => {
    const { svc, setNow } = await setup();
    const { max, windowMinutes } = loadOptions().submitLimit;
    for (let i = 0; i < max; i++) await svc.submit(sampleForm(), { source: "203.0.113.5" });
    setNow(new Date(new Date("2026-12-01T01:00:00Z").getTime() + (windowMinutes + 1) * 60_000));
    expect((await svc.submit(sampleForm(), { source: "203.0.113.5" })).ok).toBe(true);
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
    expect(view?.cancelRequested).toBe(false);
  });
});

describe("대표 승인", () => {
  it("승인하면 고른 날짜·시간대로 캘린더 일정이 생기고, 키는 신청 id", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const r = await svc.approve(res.id, approveInput({ timeSlotId: "pm", discountApplied: true }));
    expect(r.ok).toBe(true);
    const ev = calendar.events.get(res.id)!;
    expect(ev.key).toBe(res.id);
    expect(ev.date).toBe("2026-12-07");
    expect([ev.start, ev.end]).toEqual(["13:00", "19:00"]);
    expect(ev.title).not.toContain("변경 요청");
    const app = await svc.getForAdmin(res.id);
    expect(app?.status).toBe("approved");
    expect(app?.calendarStatus).toBe("synced");
  });

  it("시간대는 꼭 골라야 하고, 두 가지(am·pm) 밖은 거절", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    expect((await svc.approve(res.id, approveInput({ timeSlotId: null }))).ok).toBe(false);
    expect((await svc.approve(res.id, approveInput({ timeSlotId: "pm1" }))).ok).toBe(false);
    expect(calendar.events.size).toBe(0);
  });

  it("희망 범위 밖의 날짜로는 승인할 수 없다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    expect((await svc.approve(res.id, approveInput({ deliveryDate: "2026-12-20" }))).ok).toBe(false);
    expect(calendar.events.size).toBe(0);
  });

  it("배송일이 입주일보다 앞이면 서버가 거절 (예전 데이터라도)", async () => {
    const { svc, db, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    // 규칙이 생기기 전에 들어온 데이터를 흉내: 입주일을 범위 시작 뒤로
    await db.query(`update applications set data = jsonb_set(data, '{moveInDate}', '"2026-12-08"') where id = $1`, [res.id]);
    const r = await svc.approve(res.id, approveInput({ deliveryDate: "2026-12-07" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/입주일/);
    expect(calendar.events.size).toBe(0);
  });

  it("대표가 보던 사이에 고객이 바꿨으면(버전 불일치) 승인하지 않는다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "202" }), 1);
    const r = await svc.approve(res.id, approveInput());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("VERSION_CONFLICT");
    expect(calendar.events.size).toBe(0);
  });

  it("같은 신청을 여러 번 반영해도 일정은 하나 (중복 방지 키)", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput());
    await svc.retryCalendar(res.id);
    await svc.retryCalendar(res.id);
    expect(calendar.events.size).toBe(2);
  });

  it("캘린더 실패는 기록하고, 다시 시도로 맞출 수 있다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    calendar.failNext = true;
    expect((await svc.approve(res.id, approveInput())).ok).toBe(true);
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
    await ctx.svc.approve(res.id, approveInput({ discountApplied: true }));
    return { ...ctx, id: res.id, token: res.token };
  }

  it("승인된 신청을 바꾸면 승인 대기로 돌아가고, 일정은 '변경 요청'으로 표시된다", async () => {
    const { svc, calendar, id, token } = await approved();
    const view = await svc.getForCustomer(token);
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "305" }), view!.version)).ok).toBe(true);
    const app = await svc.getForAdmin(id);
    expect(app?.status).toBe("pending");
    expect(app?.changeRequested).toBe(true);
    expect(app?.adminAttention).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.title.startsWith(CHANGE_MARK)).toBe(true);
    expect(ev.date).toBe("2026-12-07");
  });

  it("다시 승인하면 일정이 새 내용으로 바뀌고 '변경 요청' 표시가 사라진다", async () => {
    const { svc, calendar, id, token } = await approved();
    const v = (await svc.getForCustomer(token))!.version;
    await svc.updateByCustomer(token, sampleForm({ roomNumber: "305" }), v);
    const app = await svc.getForAdmin(id);
    expect((await svc.approve(id, approveInput({ expectedVersion: app!.version, deliveryDate: "2026-12-09", timeSlotId: "pm" }))).ok).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.title).not.toContain("변경 요청");
    expect(ev.date).toBe("2026-12-09");
    expect(ev.start).toBe("13:00");
    expect(ev.description).toContain("305");
    expect(calendar.events.size).toBe(2);
    expect((await svc.getForAdmin(id))?.changeRequested).toBe(false);
  });

  it("오래된 버전으로 고객이 수정하면 거절 (다른 창에서 바꾼 경우)", async () => {
    const { svc, token } = await approved();
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "999" }), 1)).ok).toBe(false);
  });
});

describe("승인 후 고객의 취소 = 취소 요청, 대표가 승인해야 성립 (오너 답변 2, 승인 전은 cancel-rule.test.ts)", () => {
  async function approved() {
    const ctx = await setup();
    const res = await ctx.svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await ctx.svc.approve(res.id, approveInput());
    await ctx.svc.markSeen(res.id);
    return { ...ctx, id: res.id, token: res.token };
  }

  it("승인 후 고객이 취소하면 '취소 요청'만 된다. 일정은 남고 제목에 표시, 대표에게 알림", async () => {
    const { svc, calendar, id, token } = await approved();
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("approved");
    expect(app.cancelRequested).toBe(true);
    expect(app.adminAttention).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.title.startsWith(CANCEL_MARK)).toBe(true);
  });

  it("대표가 취소를 승인하면 취소가 성립하고 일정이 지워진다", async () => {
    const { svc, calendar, id, token } = await approved();
    await svc.cancelByCustomer(token);
    const app = (await svc.getForAdmin(id))!;
    expect((await svc.approveCancel(id, app.version)).ok).toBe(true);
    const after = (await svc.getForAdmin(id))!;
    expect(after.status).toBe("cancelled");
    expect(after.cancelRequested).toBe(false);
    expect(calendar.events.size).toBe(0);
    expect((await svc.getForCustomer(token))?.status).toBe("cancelled");
  });

  it("취소 요청 중에는 고객 수정도, 대표의 배송 (재)승인도 막는다", async () => {
    const { svc, id, token } = await approved();
    // 승인 후 바꿔서 재승인 대기로 만든 다음 취소 요청 → 재승인도 막혀야 한다
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "8" }), (await svc.getForCustomer(token))!.version)).ok).toBe(true);
    await svc.cancelByCustomer(token);
    const v = (await svc.getForCustomer(token))!;
    expect(v.cancelRequested).toBe(true);
    const u = await svc.updateByCustomer(token, sampleForm({ roomNumber: "9" }), v.version);
    expect(u.ok).toBe(false);
    if (!u.ok) expect(u.code).toBe("CANCEL_REQUESTED");
    const r = await svc.approve(id, approveInput({ expectedVersion: v.version }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("CANCEL_REQUESTED");
  });

  it("취소 요청이 없는 신청에는 취소 승인을 할 수 없다", async () => {
    const { svc, id } = await approved();
    const app = (await svc.getForAdmin(id))!;
    expect((await svc.approveCancel(id, app.version)).ok).toBe(false);
    expect((await svc.getForAdmin(id))?.status).toBe("approved");
  });

  it("취소가 성립한 뒤에는 수정·승인 모두 불가", async () => {
    const { svc, id, token, calendar } = await approved();
    await svc.cancelByCustomer(token);
    await svc.approveCancel(id, (await svc.getForAdmin(id))!.version);
    const v = (await svc.getForAdmin(id))!;
    expect((await svc.updateByCustomer(token, sampleForm(), v.version)).ok).toBe(false);
    expect((await svc.approve(id, approveInput({ expectedVersion: v.version }))).ok).toBe(false);
    expect(calendar.events.size).toBe(0);
  });
});

describe("대표의 거절 (오너 답변 3)", () => {
  it("코멘트 없이는 거절할 수 없다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    expect((await svc.reject(res.id, 1, "   ")).ok).toBe(false);
    expect((await svc.getForAdmin(res.id))?.status).toBe("pending");
  });

  it("거절하면 상태가 거절, 고객 링크 화면에 코멘트가 보이고, 일정이 있으면 지운다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput());
    expect(calendar.events.size).toBe(2);
    const app = (await svc.getForAdmin(res.id))!;
    expect((await svc.reject(res.id, app.version, "해당 기간에는 배송이 어렵습니다.")).ok).toBe(true);
    const after = (await svc.getForAdmin(res.id))!;
    expect(after.status).toBe("rejected");
    expect(calendar.events.size).toBe(0);
    const mine = (await svc.getForCustomer(res.token))!;
    expect(mine.status).toBe("rejected");
    expect(mine.rejectComment).toBe("해당 기간에는 배송이 어렵습니다.");
    expect((await svc.updateByCustomer(res.token, sampleForm(), mine.version)).ok).toBe(false);
    expect((await svc.cancelByCustomer(res.token)).ok).toBe(false);
  });

  it("오래된 버전으로는 거절할 수 없다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "7" }), 1);
    const r = await svc.reject(res.id, 1, "사유");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("VERSION_CONFLICT");
  });
});

describe("캘린더 반영과 상태 변화가 겹칠 때 (M1)", () => {
  async function racing(twoProcesses: boolean) {
    const ctx = await setup();
    const res = await ctx.svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    // 승인 쪽 upsert 를 멈춰 둔다 (Google 왕복이 느린 상황)
    const hold = ctx.calendar.holdNextUpsert();
    const other = twoProcesses ? new ApplicationService(ctx.db, ctx.calendar, loadOptions(), { now: () => new Date("2026-12-01T01:00:00Z") }, { requireEstimate: false, requireCustomerConfirm: false }) : ctx.svc;
    const approving = ctx.svc.approve(res.id, approveInput());
    await hold.started;
    return { ...ctx, id: res.id, token: res.token, approving, other, release: hold.release };
  }

  for (const twoProcesses of [false, true]) {
    const label = twoProcesses ? "(서비스 둘 = 프로세스 둘)" : "(같은 서비스)";

    it(`승인 반영 중에 취소가 성립하면, 끝에는 일정이 없고 상태도 맞다 ${label}`, async () => {
      const c = await racing(twoProcesses);
      const cancelling = (async () => {
        expect((await c.other.cancelByCustomer(c.token)).ok).toBe(true);
        const v = (await c.other.getForAdmin(c.id))!.version;
        expect((await c.other.approveCancel(c.id, v)).ok).toBe(true);
      })();
      // 취소 쪽이 DB 를 바꿀 시간을 준 뒤 멈춘 upsert 를 끝낸다
      await new Promise((r) => setTimeout(r, 50));
      c.release();
      await Promise.all([c.approving, cancelling]);
      const app = (await c.svc.getForAdmin(c.id))!;
      expect(app.status).toBe("cancelled");
      expect(c.calendar.events.has(c.id)).toBe(false);
      expect(app.calendarStatus).toBe("synced");
    });

    it(`승인 반영 중에 고객이 바꾸면, 끝에는 '변경 요청' 표시가 붙어 있다 ${label}`, async () => {
      const c = await racing(twoProcesses);
      const changing = (async () => {
        await new Promise((r) => setTimeout(r, 10));
        const v = (await c.other.getForCustomer(c.token))!.version;
        expect((await c.other.updateByCustomer(c.token, sampleForm({ roomNumber: "808" }), v)).ok).toBe(true);
      })();
      await new Promise((r) => setTimeout(r, 50));
      c.release();
      await Promise.all([c.approving, changing]);
      const ev = c.calendar.events.get(c.id)!;
      expect(ev.title.startsWith(CHANGE_MARK)).toBe(true);
      expect(ev.description).toContain("808");
    });
  }
});

describe("확인 표시 (L3)", () => {
  it("새 신청은 '확인할 것', markSeen 으로 꺼지고, 고객이 바꾸면 다시 켜진다. 목록은 확인할 것이 위", async () => {
    const { svc } = await setup();
    const a = await svc.submit(sampleForm({ name: "가상 A" }));
    const b = await svc.submit(sampleForm({ name: "가상 B" }));
    if (!a.ok || !b.ok) throw new Error();
    expect((await svc.getForAdmin(a.id))?.adminAttention).toBe(true);
    await svc.markSeen(a.id);
    expect((await svc.getForAdmin(a.id))?.adminAttention).toBe(false);
    expect((await svc.list()).map((x) => x.data.name)).toEqual(["가상 B", "가상 A"]);
    await svc.markSeen(b.id);
    await svc.updateByCustomer(a.token, sampleForm({ name: "가상 A", roomNumber: "2" }), 1);
    expect((await svc.getForAdmin(a.id))?.adminAttention).toBe(true);
    expect((await svc.list())[0].data.name).toBe("가상 A");
  });
});

describe("기록", () => {
  it("만들기·승인·변경·취소 요청·취소 승인을 시각과 무엇이 바뀌었는지와 함께 남긴다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput());
    const v = (await svc.getForCustomer(res.token))!.version;
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "305", bicycle: "yes" }), v);
    await svc.cancelByCustomer(res.token);
    await svc.approveCancel(res.id, (await svc.getForAdmin(res.id))!.version);
    const hist = await svc.history(res.id);
    expect(hist.map((h) => h.action)).toEqual(["created", "approved", "changed", "cancel_requested", "cancel_approved"]);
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
    expect(fresh).not.toBeNull();
    expect(await svc.getForCustomer(res.token)).toBeNull();
    expect((await svc.getForCustomer(fresh!))?.id).toBe(res.id);
  });

  it("UUID 가 아닌 id·없는 id 로 링크 재발급은 예외 없이 null (L1)", async () => {
    const { svc } = await setup();
    await expect(svc.reissueToken("not-a-uuid")).resolves.toBeNull();
    await expect(svc.reissueToken("00000000-0000-0000-0000-000000000000")).resolves.toBeNull();
  });
});

describe("반영의 줄 세우기 (L-r2-2: M1 의 ①)", () => {
  it("같은 프로세스에서는 한 신청의 캘린더 호출이 겹치지 않는다 (동시에 1개)", async () => {
    const ctx = await setup();
    const res = await ctx.svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    const hold = ctx.calendar.holdNextUpsert();
    const approving = ctx.svc.approve(res.id, approveInput());
    await hold.started;
    // 승인 반영이 멈춘 사이에 고객이 취소 요청 → 이 반영은 앞의 것이 끝날 때까지 기다려야 한다
    const requesting = ctx.svc.cancelByCustomer(res.token);
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.calendar.maxInFlight).toBe(1);
    hold.release();
    await Promise.all([approving, requesting]);
    expect(ctx.calendar.maxInFlight).toBe(1);
    // 줄을 서면 다시 읽기(재시도)가 필요 없다: 승인 1번 + 취소 요청 1번이 각각 배송·회수 알림을 맞춘다
    expect(ctx.calendar.upsertCalls).toBe(4);
    expect(ctx.calendar.events.get(res.id)!.title.startsWith(CANCEL_MARK)).toBe(true);
  });
});

describe("예전 시간대 id 옮기기 (L-r2-4)", () => {
  it("예전 id(pm1·eve 등)를 새 am/pm 으로 옮기고, 기록·확인 표시·캘린더 다시 반영. 두 번 돌려도 그대로", async () => {
    const { svc, db, calendar } = await setup();
    const a = await svc.submit(sampleForm({ name: "가상 옛오후" }));
    const b = await svc.submit(sampleForm({ name: "가상 옛저녁" }));
    const c = await svc.submit(sampleForm({ name: "가상 모름" }));
    if (!a.ok || !b.ok || !c.ok) throw new Error();
    for (const x of [a, b, c]) await svc.approve(x.id, approveInput());
    await db.query("update applications set approved_time_slot = 'pm1' where id = $1", [a.id]);
    await db.query("update applications set approved_time_slot = 'eve' where id = $1", [b.id]);
    await db.query("update applications set approved_time_slot = 'zzz' where id = $1", [c.id]);
    for (const x of [a, b, c]) await svc.markSeen(x.id);

    const report = await svc.migrateLegacyTimeSlots();
    expect(report).toEqual({ moved: 2, cleared: 1 });
    expect((await svc.getForAdmin(a.id))!.approved!.timeSlotId).toBe("am"); // 옛 12–15시 → 시작이 13시 전이라 오전
    expect((await svc.getForAdmin(b.id))!.approved!.timeSlotId).toBe("pm"); // 옛 18–21시 → 오후
    expect((await svc.getForAdmin(c.id))!.approved!.timeSlotId).toBeNull(); // 모르는 id → 시간대 없음(종일)
    for (const x of [a, b, c]) {
      const app = (await svc.getForAdmin(x.id))!;
      expect(app.adminAttention).toBe(true);
      expect((await svc.history(x.id)).some((h) => h.action === "time_slot_migrated")).toBe(true);
    }
    expect(calendar.events.get(a.id)!.start).toBe("08:00");
    expect(calendar.events.get(b.id)!.start).toBe("13:00");
    expect(calendar.events.get(c.id)!.start).toBeNull();
    expect(await svc.migrateLegacyTimeSlots()).toEqual({ moved: 0, cleared: 0 });
  });
});

describe("캘린더 일정에 넣는 내용 (개인정보 최소)", () => {
  it("제목은 '입주 배송 #번호 시간대'. 비밀 토큰·부동산·입국 형태는 일정 어디에도 없다 (이름·전화는 설명에: feat/confirm-flow ② v2)", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm({ name: "가상 이름표", contact: "kakao: secret_contact_77" }));
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput({ timeSlotId: "pm" }));
    const ev = calendar.events.get(res.id)!;
    const shortId = res.id.slice(0, 8);
    // feat/confirm-flow 2차 (대표의 답): ② v2 이상이면 제목에 이름·지역
    expect(ev.title).toBe(`입주 배송 #${shortId} 오후 · 가상 이름표 · 架空区`);
    const all = JSON.stringify(ev);
    expect(ev.title).not.toContain(res.token);
    expect(ev.description).toContain("이름: 가상 이름표");
    expect(all).not.toContain("secret_contact_77"); // 카카오톡 ID 가 있으면 예전 연락처 칸은 넣지 않는다
    expect(all).not.toContain("가상부동산");
    expect(all).not.toContain("워킹홀리데이");
    expect(all).not.toContain("090-0000-7777");
    expect(ev.description).toContain("오토록: 있음");
    expect(all).not.toContain(res.token);
    // 대표가 배송에 필요한 것: 주소·맨션·호실·엘리베이터·물품, 관리 화면 위치
    expect(ev.description).toContain("東京都架空区サンプル町1-2-3");
    expect(ev.description).toContain("テストハイツ 101");
    expect(ev.description).toContain("세탁기");
    expect(ev.description).toContain(`/admin/${res.id}`);
  });
});

describe("시간대 옮기기를 두 프로세스가 동시에 (L-r3-3)", () => {
  it("한 신청은 한 번만 옮겨지고(기록 1개, version 1번), 끝난 신청에는 확인 표시를 켜지 않는다", async () => {
    const { svc, db, calendar } = await setup();
    const a = await svc.submit(sampleForm({ name: "가상 진행" }));
    const b = await svc.submit(sampleForm({ name: "가상 거절됨" }));
    if (!a.ok || !b.ok) throw new Error();
    for (const x of [a, b]) await svc.approve(x.id, approveInput());
    await svc.reject(b.id, (await svc.getForAdmin(b.id))!.version, "가상 사유");
    await db.query("update applications set approved_time_slot = 'eve' where id = any($1)", [[a.id, b.id]]);
    for (const x of [a, b]) await svc.markSeen(x.id);
    const before = Object.fromEntries(await Promise.all([a, b].map(async (x) => [x.id, (await svc.getForAdmin(x.id))!.version])));

    const other = new ApplicationService(db, calendar, loadOptions(), { now: () => new Date("2026-12-01T01:00:00Z") }, { requireEstimate: false, requireCustomerConfirm: false });
    const [r1, r2] = await Promise.all([svc.migrateLegacyTimeSlots(), other.migrateLegacyTimeSlots()]);
    expect(r1.moved + r2.moved).toBe(2);

    for (const x of [a, b]) {
      const hist = (await svc.history(x.id)).filter((h) => h.action === "time_slot_migrated");
      expect(hist, x.id).toHaveLength(1);
      const app = (await svc.getForAdmin(x.id))!;
      expect(app.version).toBe(before[x.id] + 1);
      expect(app.approved!.timeSlotId).toBe("pm");
    }
    expect((await svc.getForAdmin(a.id))!.adminAttention).toBe(true);
    expect((await svc.getForAdmin(b.id))!.adminAttention).toBe(false); // 거절로 끝난 신청
    expect(calendar.events.has(b.id)).toBe(false); // 끝난 신청의 일정은 되살아나지 않는다
  });
});

describe("'다시 반영' 은 이미 맞다고 기록되어 있어도 보낸다 (L-r3-4)", () => {
  it("Google 쪽에서 손으로 지운 일정을 '다시 반영' 으로 되살린다", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput());
    expect((await svc.getForAdmin(res.id))!.calendarStatus).toBe("synced");
    calendar.events.delete(res.id); // 대표가 Google 캘린더 앱에서 실수로 지움
    await svc.retryCalendar(res.id);
    expect(calendar.events.get(res.id)?.date).toBe("2026-12-07");
  });
});
