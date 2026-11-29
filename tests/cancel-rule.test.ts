import { describe, expect, it } from "vitest";
import { setup, sampleForm, approveInput } from "./helpers";
import { CANCEL_MARK, CANCEL_FEE_NOTICE } from "../src/lib/applications";

/**
 * オーナーの決め (2026-11): 代表が一度承認したものはお客が取り消せない。承認の前なら取り消せる。
 * これで手数料がつく・つかないを分ける。金額は決めない (代表から連絡)。
 */

async function submitted() {
  const ctx = await setup();
  const res = await ctx.svc.submit(sampleForm());
  if (!res.ok) throw new Error("submit");
  return { ...ctx, id: res.id, token: res.token };
}

async function approved() {
  const ctx = await submitted();
  expect((await ctx.svc.approve(ctx.id, approveInput())).ok).toBe(true);
  await ctx.svc.markSeen(ctx.id);
  return ctx;
}

describe("承認の前: お客が自分ですぐ取り消せる (手数料なし)", () => {
  it("承認待ちで取り消すと、すぐ cancelled になり、申し出・手数料の印はつかない", async () => {
    const { svc, id, token } = await submitted();
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("cancelled");
    expect(app.cancelRequested).toBe(false);
    expect(app.cancelFee).toBe(false);
    expect(app.cancelledAt).toEqual(new Date("2026-12-01T01:00:00Z"));
    expect((await svc.getForCustomer(token))?.status).toBe("cancelled");
  });

  it("カレンダーには何も入らない (呼び出しも 0 回)", async () => {
    const { svc, calendar, token } = await submitted();
    await svc.cancelByCustomer(token);
    expect(calendar.events.size).toBe(0);
    expect(calendar.upsertCalls + calendar.removeCalls).toBe(0);
  });

  it("履歴は customer の cancelled_by_customer (fee: false)。代表の取り消し承認は要らない・できない", async () => {
    const { svc, id, token } = await submitted();
    await svc.cancelByCustomer(token);
    const hist = await svc.history(id);
    expect(hist.map((h) => h.action)).toEqual(["created", "cancelled_by_customer"]);
    expect(hist[1].actor).toBe("customer");
    expect(hist[1].detail.fee).toBe(false);
    const r = await svc.approveCancel(id, (await svc.getForAdmin(id))!.version);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("CLOSED");
  });

  it("取り消したあとは変更も代表の承認もできない", async () => {
    const { svc, id, token } = await submitted();
    await svc.cancelByCustomer(token);
    const v = (await svc.getForAdmin(id))!.version;
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "9" }), v)).ok).toBe(false);
    expect((await svc.approve(id, approveInput({ expectedVersion: v }))).ok).toBe(false);
  });
});

describe("承認のあと: お客は自分で取り消せない。申し出 → 代表の承認 → 予定を消す (手数料あり)", () => {
  it("承認ずみで取り消すと申し出だけになり、手数料ありの印がつく。予定は残る", async () => {
    const { svc, calendar, id, token } = await approved();
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("approved");
    expect(app.cancelRequested).toBe(true);
    expect(app.cancelFee).toBe(true);
    expect(app.adminAttention).toBe(true);
    expect(calendar.events.get(id)!.title.startsWith(CANCEL_MARK)).toBe(true);
  });

  it("申し出の履歴に fee: true を残す", async () => {
    const { svc, id, token } = await approved();
    await svc.cancelByCustomer(token);
    const last = (await svc.history(id)).at(-1)!;
    expect(last.action).toBe("cancel_requested");
    expect(last.detail.fee).toBe(true);
  });

  it("一度承認したあと変更して承認待ちに戻ったものも『承認ずみ』あつかい (approved_at あり)", async () => {
    const { svc, id, token } = await approved();
    const v = (await svc.getForCustomer(token))!.version;
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "305" }), v)).ok).toBe(true);
    expect((await svc.getForAdmin(id))!.status).toBe("pending");
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("pending");
    expect(app.cancelRequested).toBe(true);
    expect(app.cancelFee).toBe(true);
  });

  it("代表が取り消しを承認すると cancelled、予定が消え、手数料ありの印は記録として残る", async () => {
    const { svc, calendar, id, token } = await approved();
    await svc.cancelByCustomer(token);
    expect((await svc.approveCancel(id, (await svc.getForAdmin(id))!.version)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("cancelled");
    expect(app.cancelFee).toBe(true);
    expect(calendar.events.size).toBe(0);
    expect((await svc.history(id)).at(-1)!.detail.fee).toBe(true);
  });

  it("カレンダーの予定の説明にも手数料ありの旨が出る", async () => {
    const { svc, calendar, id, token } = await approved();
    await svc.cancelByCustomer(token);
    expect(calendar.events.get(id)!.description).toContain("수수료");
  });
});

describe("承認ずみの取り消しの申し出を、お客が取りさげる", () => {
  it("取りさげると申し出・手数料の印が消え、予定は承認ずみのまま残る (消さない)", async () => {
    const { svc, calendar, id, token } = await approved();
    await svc.cancelByCustomer(token);
    const removesBefore = calendar.removeCalls;
    expect((await svc.withdrawCancelRequest(token)).ok).toBe(true);
    const app = (await svc.getForAdmin(id))!;
    expect(app.status).toBe("approved");
    expect(app.cancelRequested).toBe(false);
    expect(app.cancelRequestedAt).toBeNull();
    expect(app.cancelFee).toBe(false);
    const ev = calendar.events.get(id)!;
    expect(ev).toBeDefined();
    expect(ev.title.startsWith(CANCEL_MARK)).toBe(false);
    expect(ev.description).not.toContain("수수료");
    expect(calendar.removeCalls).toBe(removesBefore);
  });

  it("履歴 cancel_withdrawn を残し、代表に知らせる。取りさげのあとは代表の取り消し承認はできない", async () => {
    const { svc, id, token } = await approved();
    await svc.cancelByCustomer(token);
    await svc.markSeen(id);
    await svc.withdrawCancelRequest(token);
    const app = (await svc.getForAdmin(id))!;
    expect(app.adminAttention).toBe(true);
    const last = (await svc.history(id)).at(-1)!;
    expect(last.action).toBe("cancel_withdrawn");
    expect(last.actor).toBe("customer");
    const r = await svc.approveCancel(id, app.version);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NO_CANCEL_REQUEST");
  });

  it("取りさげたあとは、また変更も申し出もできる", async () => {
    const { svc, token } = await approved();
    await svc.cancelByCustomer(token);
    await svc.withdrawCancelRequest(token);
    const v = (await svc.getForCustomer(token))!.version;
    expect((await svc.updateByCustomer(token, sampleForm({ roomNumber: "808" }), v)).ok).toBe(true);
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    expect((await svc.getForCustomer(token))!.cancelFee).toBe(true);
  });

  it("申し出がないとき・取り消しずみ・まちがったリンクでは取りさげられない", async () => {
    const a = await approved();
    const r1 = await a.svc.withdrawCancelRequest(a.token);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe("NO_CANCEL_REQUEST");
    await a.svc.cancelByCustomer(a.token);
    await a.svc.approveCancel(a.id, (await a.svc.getForAdmin(a.id))!.version);
    const r2 = await a.svc.withdrawCancelRequest(a.token);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe("CLOSED");
    expect((await a.svc.withdrawCancelRequest("x")).ok).toBe(false);
  });
});

describe("画面に出す手数料の文", () => {
  it("『承認ずみのため取り消し手数料がかかる・金額は代表から連絡』の旨で、金額の数字はふくまない", () => {
    for (const s of [CANCEL_FEE_NOTICE.customer, CANCEL_FEE_NOTICE.admin]) {
      expect(s).toContain("승인");
      expect(s).toContain("취소 수수료");
      expect(s).toContain("대표");
      expect(s).not.toMatch(/[0-9０-９]/);
    }
    expect(CANCEL_FEE_NOTICE.customer).toMatch(/연락/);
  });
});
