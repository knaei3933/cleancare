import { describe, expect, it } from "vitest";
import { approveInput, sampleForm, setup } from "./helpers";

/** 납품까지 진행한 가상 신청 */
async function deliveredWorld() {
  const w = await setup(undefined, { requireEstimate: true });
  const r = await w.svc.submit(sampleForm());
  if (!r.ok) throw new Error(r.message);
  expect(await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: [{ label: "기본 가전렌탈 (비제휼, 1년)", amount: 45000 }] })).toMatchObject({ ok: true });
  expect(await w.svc.agreeEstimate(r.token, 1)).toEqual({ ok: true });
  expect(await w.svc.approve(r.id, approveInput({ expectedVersion: 1 }))).toEqual({ ok: true });
  const approved = (await w.svc.getForAdmin(r.id))!;
    expect(await w.svc.confirmPayment(r.id, { expectedVersion: approved.version, amount: 49500, paidOn: "2026-12-01", note: "" })).toEqual({ ok: true, already: false });
  const paid = (await w.svc.getForAdmin(r.id))!;
  expect(await w.svc.markDelivered(r.id, paid.version)).toEqual({ ok: true });
  return { ...w, ...r, view: (await w.svc.getForAdmin(r.id))! };
}

describe("rental-end customer choice", () => {
  it("rejects a choice before delivery and stores move details after delivery", async () => {
    const w = await setup();
    const r = await w.svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    expect(await w.svc.chooseRentalEnd(r.token, { choice: "pickup", note: "" })).toMatchObject({ ok: false, code: "INVALID" });
    const w2 = await deliveredWorld();
    const r2 = { token: w2.token, id: w2.id };
    const res = await w2.svc.chooseRentalEnd(r2.token, {
      choice: "move",
      note: "가전만 옮깁니다",
      fromAddress: "Old address 1",
      fromBuilding: "Old heights",
      fromRoom: "101",
      toAddress: "New address 2",
      toBuilding: "New heights",
      toRoom: "202",
    });
    expect(res).toMatchObject({ ok: true });
    const v = (await w2.svc.getForAdmin(r2.id))!;
    expect(v.endChoice).toMatchObject({ status: "requested", seq: 1, choice: "move" });
    expect(v.endChoice?.move).toMatchObject({ fromRoom: "101", toRoom: "202" });
    expect(v.endContactedAt).toBeNull();
    expect((await w2.svc.history(r2.id)).some((h) => h.action === "rental_end_chosen")).toBe(true);
  });

  it("lets the customer change a pending choice and requires admin approval before it is fixed", async () => {
    const w = await deliveredWorld();
    expect(await w.svc.chooseRentalEnd(w.token, { choice: "pickup", note: "12월말" })).toMatchObject({ ok: true });
    expect(await w.svc.chooseRentalEnd(w.token, { choice: "extend", note: "1년 연장" })).toMatchObject({ ok: true });
    let v = (await w.svc.getForAdmin(w.id))!;
    expect(v.endChoice).toMatchObject({ seq: 2, status: "requested", choice: "extend" });
    expect(await w.svc.decideRentalEnd(w.id, v.version, "approve", "가격 32,000엔 안내함")).toEqual({ ok: true });
    v = (await w.svc.getForAdmin(w.id))!;
    expect(v.endChoice).toMatchObject({ seq: 2, status: "approved", decisionNote: "가격 32,000엔 안내함" });
    expect(await w.svc.chooseRentalEnd(w.token, { choice: "pickup", note: "" })).toMatchObject({ ok: false, code: "INVALID" });
    expect((await w.svc.history(w.id)).some((h) => h.action === "rental_end_approved")).toBe(true);
  });

  it("declining reopens the choice and records operator contact separately", async () => {
    const w = await deliveredWorld();
    await w.svc.chooseRentalEnd(w.token, { choice: "purchase", note: "냉장고" });
    let v = (await w.svc.getForAdmin(w.id))!;
    expect(await w.svc.decideRentalEnd(w.id, v.version, "decline", "재고 확인 후 다시 안내")).toEqual({ ok: true });
    v = (await w.svc.getForAdmin(w.id))!;
    expect(v.endChoice).toMatchObject({ status: "declined", decisionNote: "재고 확인 후 다시 안내" });
    expect(await w.svc.chooseRentalEnd(w.token, { choice: "pickup", note: "" })).toMatchObject({ ok: true });
    v = (await w.svc.getForAdmin(w.id))!;
    expect(await w.svc.markRentalEndContacted(w.id, v.version, true)).toEqual({ ok: true });
    const contacted = (await w.svc.getForAdmin(w.id))!;
    expect(contacted.endContactedAt!.toISOString()).toBe("2026-12-01T01:00:00.000Z");
  });

  it("builds the separate operator calendar event one month before pickup and leaves the delivery event untouched", async () => {
    const w = await deliveredWorld();
    const end = w.svc.buildEndEvent(w.view);
    expect(end.key).toBe(`${w.id}:end`);
    expect(end.date).toBe("2027-11-07");
    expect(w.view.pickup?.date).toBe("2027-12-07");
  });
});
