import { describe, expect, it } from "vitest";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";
import { ApplicationService, areaOf, CALENDAR_DESCRIPTION_MAX, CALENDAR_TITLE_MAX, candidateFit, pickupDate, UNPAID_MARK } from "../src/lib/applications";
import { COLUMNS, rowFor } from "../src/lib/sheets/sync";
import { loadOptions } from "../src/lib/config";
import { buildTerms, DEFAULT_TERMS, loadTerms, saveTerms, validateTerms } from "../src/lib/confirm-terms";
import { calendarTemplateOf, CALENDAR_CONTACT_TEMPLATE } from "../src/lib/consent";
import { noticesFor, NOTICE_MAX_CHARS, reminderDue } from "../src/lib/kakao-notice";
import { EMPTY_BANK, validateBank, type BankAccount } from "../src/lib/bank";
import { flowStage } from "../src/lib/flow";
import { confirmedCancelFeeNotice } from "../src/lib/cancel-fee";
import { summaryLines } from "../src/lib/kakao-account";

/**
 * feat/confirm-flow: 대표가 배송일을 고른다 → 고객이 조건에 동의하고 확정 → 그때 확정 (캘린더·입금 안내).
 * 가상 값만 쓴다 (실제 고객 정보 아님). 시계는 2026-12-01 10:00 JST.
 */
const LINES = [{ label: "기본 가전렌탈 (비제휴, 1년)", amount: 45000 }];
const opts = loadOptions();

async function world() {
  return setup(FIXED_NOW, { requireEstimate: true, requireCustomerConfirm: true });
}
type W = Awaited<ReturnType<typeof world>>;
const view = async (w: W, id: string) => (await w.svc.getForAdmin(id))!;

/** 신청 → 견적 → 동의 (배송일 확정 대기) */
async function agreed(w: W, over = {}) {
  const r = await w.svc.submit(sampleForm({ phone: "090-0000-0000", ...over }));
  if (!r.ok) throw new Error(r.message);
  expect((await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES })).ok).toBe(true);
  expect(await w.svc.agreeEstimate(r.token, 1)).toEqual({ ok: true });
  return r;
}

async function propose(w: W, id: string, over: Parameters<typeof approveInput>[0] = {}) {
  const v = await view(w, id);
  return w.svc.approve(id, approveInput({ expectedVersion: v.version, adminNote: "가상 메모: 주차는 건물 앞", ...over }));
}

async function confirmArgs(w: W, id: string, over: Partial<{ seq: number; termsVersion: string; agreed: boolean; calendarConsentVersion: string }> = {}) {
  const v = await view(w, id);
  const t = await loadTerms(w.db);
  return { seq: v.proposal?.seq ?? 0, termsVersion: t.version, agreed: true, ...over };
}

describe("대표가 배송일을 고르면 → 고객 확정 전에는 확정이 아니다", () => {
  it("제안: 승인 대기 그대로, 캘린더·입금 안내 없음, 카톡 문구는 '배송일 확인 요청' 한 통", async () => {
    const w = await world();
    const r = await agreed(w);
    expect(await propose(w, r.id)).toEqual({ ok: true, proposed: true });
    const v = await view(w, r.id);
    expect(v.status).toBe("pending");
    expect(v.stage).toBe("date_proposed");
    expect(v.approved).toBeNull();
    expect(v.payment.status).toBe("none");
    expect(v.proposal).toMatchObject({ seq: 1, deliveryDate: "2026-12-07", timeSlotId: "am", fit: "in", declined: null });
    expect(w.calendar.events.size).toBe(0);
    expect(w.calendar.upsertCalls).toBe(0);
    const ns = noticesFor(v, { bank: EMPTY_BANK, viewUrl: "https://apply.example.jp/my#v=x", options: opts, cancelFeeYen: 20000 });
    expect(ns.map((n) => n.kind)).toEqual(["date_proposal"]);
    expect(ns[0].text).toContain("12월 7일(월) 오전");
    expect(ns[0].text).toContain("[이 일정으로 확정합니다]");
    expect(ns[0].text).toContain("취소 수수료 20,000엔 (세금 별도)이 듭니다");
    expect(ns[0].text).not.toContain("계좌");
    expect((await w.svc.history(r.id)).map((h) => h.action)).toContain("date_proposed");
  });

  it("견적 동의 전에는 고를 수 없다 · 희망 기간 밖·지난 날은 안 된다", async () => {
    const w = await world();
    const r = await w.svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    expect(await propose(w, r.id)).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });
    const a = await agreed(w);
    expect(await propose(w, a.id, { deliveryDate: "2026-12-20" })).toMatchObject({ ok: false, code: "INVALID" });
    w.setNow(new Date("2026-12-08T01:00:00Z"));
    expect(await propose(w, a.id, { deliveryDate: "2026-12-07" })).toMatchObject({ ok: false, code: "INVALID" });
  });

  it("후보 밖의 날·후보의 날이지만 다른 시간대를 표시한다 (희망 기간 안이면 고를 수 있다)", async () => {
    expect(candidateFit([{ date: "2026-12-07", slots: ["am"] }], "2026-12-07", "am")).toBe("in");
    expect(candidateFit([{ date: "2026-12-07", slots: ["am"] }], "2026-12-07", "pm")).toBe("date_only");
    expect(candidateFit([{ date: "2026-12-07", slots: ["am"] }], "2026-12-08", "am")).toBe("outside");
    expect(candidateFit([], "2026-12-08", "am")).toBe("no_candidates");
    const w = await world();
    const r = await agreed(w);
    expect((await propose(w, r.id, { deliveryDate: "2026-12-10", timeSlotId: "pm" })).ok).toBe(true);
    const v = await view(w, r.id);
    expect(v.proposal!.fit).toBe("outside");
    const t = noticesFor(v, { bank: EMPTY_BANK, viewUrl: null, options: opts })[0].text;
    expect(t).toContain("고르신 후보일이 아닌 날입니다");
  });
});

describe("고객의 확정: 조건에 동의해야 한다", () => {
  it("체크 없음·조건의 판이 다름·제안 번호가 다름·틀린 링크 → 거절, 확정되지 않는다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { agreed: false }))).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { termsVersion: "terms-v1-000000000000" }))).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { seq: 99 }))).toMatchObject({ ok: false, code: "PROPOSAL_CONFLICT" });
    expect(await w.svc.confirmByCustomer("A".repeat(43), await confirmArgs(w, r.id))).toMatchObject({ ok: false, code: "NOT_FOUND" });
    // 문자열 "true" 같은 것은 동의가 아니다 (true 만)
    expect(await w.svc.confirmByCustomer(r.token, { ...(await confirmArgs(w, r.id)), agreed: "true" as unknown as boolean })).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    const v = await view(w, r.id);
    expect(v.status).toBe("pending");
    expect(w.calendar.events.size).toBe(0);
  });

  it("확정 → approved · 입금 대기 · 캘린더 [미입금] · 조건의 판·문구·수수료·시각이 남는다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    w.setNow(new Date("2026-12-01T03:00:00Z"));
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id))).toEqual({ ok: true });
    const v = await view(w, r.id);
    expect(v.status).toBe("approved");
    expect(v.stage).toBe("payment_awaiting");
    expect(v.proposal).toBeNull();
    expect(v.approved).toMatchObject({ deliveryDate: "2026-12-07", timeSlotId: "am" });
    expect(v.customerConfirmedAt).toEqual(new Date("2026-12-01T03:00:00Z"));
    expect(v.payment).toMatchObject({ status: "awaiting", amount: 49500, dueDate: "2026-12-04" });
    const t = buildTerms(DEFAULT_TERMS);
    expect(v.confirmTerms).toEqual({ version: t.version, at: new Date("2026-12-01T03:00:00Z"), cancelFeeYen: 20000, feeTaxExcluded: true, items: t.items });
    expect(v.confirmTerms!.items[0]).toBe("확정 후 고객 사정으로 취소: 취소 수수료 20,000엔 (세금 별도)");
    expect(v.confirmTerms!.items).toContain("입금하신 뒤에 취소하시면, 입금하신 금액에서 취소 수수료(세금 포함)를 뺀 나머지를 돌려 드립니다.");
    const h = (await w.svc.history(r.id)).find((x) => x.action === "customer_confirmed")!;
    expect(h.actor).toBe("customer");
    expect(h.detail).toMatchObject({ seq: 1, termsVersion: t.version, cancelFeeYen: 20000, feeTaxExcluded: true, deliveryDate: "2026-12-07" });
    const ev = w.calendar.events.get(r.id)!;
    expect(ev.title.startsWith(`${UNPAID_MARK} `)).toBe(true);
    expect(ev.date).toBe("2026-12-07");
    // 두 번 눌러도 다시 확정되지 않는다
    expect(await w.svc.confirmByCustomer(r.token, { seq: 1, termsVersion: t.version, agreed: true })).toMatchObject({ ok: false, code: "NO_PROPOSAL" });
  });

  it("캘린더 설명: 드라이버가 현장에서 쓰는 값 (이름·전화·카카오톡 ID·주소·건물·호실·엘리베이터·오토록·시간·물품·회수 예정·입금·번호·관리 링크·메모)", async () => {
    process.env.APP_BASE_URL = "https://admin.example.jp";
    const w = await world();
    const r = await agreed(w, {
      addons: ["aircon"],
      addonQty_aircon: "1",
    });
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    const v = await view(w, r.id);
    const d = w.calendar.events.get(r.id)!.description;
    for (const s of [
      "■ 시간: 2026-12-07 오전",
      "이름: 테스트 홍길동",
      "전화: 090-0000-0000",
      "카카오톡 ID: test_user_000",
      "주소: 〒100-0000 東京都架空区サンプル町1-2-3",
      "맨션·호실: テストハイツ 101",
      "엘리베이터: 있음",
      "오토록: 있음",
      "렌탈 기간: 1년",
      "기본 가전: 세탁기, 냉장고",
      "■ 회수 예정: 2027-12-07 무렵",
      "입금: 대기 (기한 2026-12-04, 청구 49,500엔)",
      "■ 메모: 가상 메모: 주차는 건물 앞",
      `■ 신청 ${v.refNo} (관리 화면: https://admin.example.jp/admin/${r.id})`,
    ]) expect(d).toContain(s);
    expect(d.length).toBeLessThanOrEqual(CALENDAR_DESCRIPTION_MAX);
    // 넣지 않는 것: 이용 부동산·입국 형태·내 신청 링크
    expect(d).not.toContain("가상부동산");
    expect(d).not.toContain("워킹홀리데이");
    expect(d).not.toContain(r.token);
    delete process.env.APP_BASE_URL;
  });

  it("설명이 길어도 Google 의 한도 안으로 자른다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    const v = await view(w, r.id);
    const ev = w.svc.buildEvent({ ...v, data: { ...v.data, otherExtras: "가".repeat(20000) } });
    expect(ev.description.length).toBeLessThanOrEqual(CALENDAR_DESCRIPTION_MAX);
    expect(ev.description.endsWith("…(관리 화면에서 확인)")).toBe(true);
  });

  it("② 캘린더 동의가 v1(이름·연락처 넣지 않음)인 신청: 확정할 때 v2 에 다시 동의해야 하고, 그 전의 일정에는 연락처가 없다", async () => {
    const w = await world();
    const r = await agreed(w);
    await w.db.query("update applications set consent_calendar_version = 'calendar-v1-aaaaaaaaaaaa' where id = $1", [r.id]);
    await propose(w, r.id);
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id))).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    const cur = w.svc.consentDocs().calendar.version;
    expect(calendarTemplateOf(cur)).toBeGreaterThanOrEqual(CALENDAR_CONTACT_TEMPLATE);
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { calendarConsentVersion: cur }))).toEqual({ ok: true });
    const v = await view(w, r.id);
    expect(v.consent.calendar!.version).toBe(cur);
    expect(w.calendar.events.get(r.id)!.description).toContain("이름: 테스트 홍길동");
    // v1 그대로인 신청의 일정 모양
    const old = w.svc.buildEvent({ ...v, consent: { ...v.consent, calendar: { version: "calendar-v1-aaaaaaaaaaaa", at: new Date() } } });
    expect(old.description).not.toContain("테스트 홍길동");
    expect(old.description).not.toContain("090-0000-0000");
    expect(old.description).toContain("이름·연락처: 관리 화면에서");
  });
});

describe("고객이 다른 날을 바라면 · 대표가 날을 바꾸면 다시 확정", () => {
  it("거절(다른 날 요청) → 대표 확인 표시, 그 제안으로는 확정할 수 없다 → 다시 고르면 번호가 올라가고 새 날만 확정된다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    expect(await w.svc.declineByCustomer(r.token, 1, "  ")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.declineByCustomer(r.token, 1, "12월 9일 오후가 좋아요")).toEqual({ ok: true });
    let v = await view(w, r.id);
    expect(v.stage).toBe("date_declined");
    expect(v.adminAttention).toBe(true);
    expect(v.proposal!.declined!.message).toBe("12월 9일 오후가 좋아요");
    expect(flowStage({ status: "pending", cancelRequested: false, estimateStage: "agreed", paymentStatus: "none", deliveredAt: null, proposal: "declined" })).toBe("date_declined");
    expect(noticesFor(v, { bank: EMPTY_BANK, viewUrl: null, options: opts })).toEqual([]);
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id))).toMatchObject({ ok: false, code: "PROPOSAL_CONFLICT" });
    expect(await propose(w, r.id, { deliveryDate: "2026-12-09", timeSlotId: "pm" })).toEqual({ ok: true, proposed: true });
    v = await view(w, r.id);
    expect(v.proposal).toMatchObject({ seq: 2, deliveryDate: "2026-12-09", declined: null, fit: "in" });
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { seq: 1 }))).toMatchObject({ ok: false, code: "PROPOSAL_CONFLICT" });
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id))).toEqual({ ok: true });
    expect(w.calendar.events.get(r.id)!.date).toBe("2026-12-09");
  });

  it("확정 뒤 대표가 날을 바꾸면: 고객이 새 날을 확정할 때까지 일정은 그대로(설명에 '제안 중'), 확정하면 옮기고 기한도 다시 정한다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    expect(await propose(w, r.id)).toMatchObject({ ok: false, code: "INVALID" }); // 같은 날
    expect(await propose(w, r.id, { deliveryDate: "2026-12-10", timeSlotId: "pm" })).toEqual({ ok: true, proposed: true });
    let v = await view(w, r.id);
    expect(v.status).toBe("approved");
    expect(v.stage).toBe("payment_awaiting");
    expect(v.approved!.deliveryDate).toBe("2026-12-07");
    let ev = w.calendar.events.get(r.id)!;
    expect(ev.date).toBe("2026-12-07");
    expect(ev.description).toContain("※ 날짜 변경을 고객에게 제안 중: 2026-12-10");
    // 다시 확정할 때도 조건에 동의
    expect(noticesFor(v, { bank: EMPTY_BANK, viewUrl: null, options: opts }).map((n) => n.kind)).toEqual(["date_proposal"]);
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id, { agreed: false }))).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    expect(await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id))).toEqual({ ok: true });
    v = await view(w, r.id);
    ev = w.calendar.events.get(r.id)!;
    expect(ev.date).toBe("2026-12-10");
    expect(ev.description).not.toContain("제안 중");
    expect(v.payment.dueDate).toBe("2026-12-07");
    expect((await w.svc.history(r.id)).filter((h) => h.action === "customer_confirmed")).toHaveLength(2);
  });

  it("고객이 내용을 바꾸면 고른 날(제안)은 거둔다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    const v0 = await view(w, r.id);
    expect((await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", roomNumber: "202" }), v0.version)).ok).toBe(true);
    const v = await view(w, r.id);
    expect(v.proposal).toBeNull();
    expect(v.stage).toBe("estimate_draft");
  });
});

describe("취소: 확정 전은 무료, 확정 후는 동의한 수수료 (2만엔)", () => {
  it("확정 전(제안 중)의 취소는 바로·무료", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    expect(await w.svc.cancelByCustomer(r.token)).toEqual({ ok: true });
    const v = await view(w, r.id);
    expect(v.status).toBe("cancelled");
    expect(v.cancelFee).toBe(false);
  });

  it("확정 후의 취소: 요청 → 대표가 금액을 넣지 않으면 동의한 20,000엔 (세금 별도) = 22,000엔 · 입금 후면 환불 = 입금 - 22,000", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    expect(await w.svc.cancelByCustomer(r.token)).toEqual({ ok: true });
    let v = await view(w, r.id);
    expect(v.cancelRequested).toBe(true);
    expect(v.cancelFee).toBe(true);
    expect(await w.svc.approveCancel(r.id, v.version, { via: "sheet" })).toEqual({ ok: true });
    v = await view(w, r.id);
    expect(v.status).toBe("cancelled");
    expect(v.cancelFeeAmount).toBe(22000);
    expect(w.calendar.events.has(r.id)).toBe(false);
    expect(confirmedCancelFeeNotice(20000, true, 22000).customer).toContain("20,000엔 (세금 별도), 세금 포함 22,000엔");

    const r2 = await agreed(w);
    await propose(w, r2.id);
    await w.svc.confirmByCustomer(r2.token, await confirmArgs(w, r2.id));
    v = await view(w, r2.id);
    expect((await w.svc.confirmPayment(r2.id, { expectedVersion: v.version, amount: 49500, paidOn: "2026-12-01", note: "" })).ok).toBe(true);
    await w.svc.cancelByCustomer(r2.token);
    v = await view(w, r2.id);
    expect(await w.svc.approveCancel(r2.id, v.version, {}, null)).toEqual({ ok: true });
    v = await view(w, r2.id);
    expect(v.cancelFeeAmount).toBe(22000);
    expect(v.payment).toMatchObject({ status: "refund_pending", refundAmount: 27500 });
  });

  it("나중에 설정의 수수료를 바꿔도 이미 확정한 고객의 조건은 그대로", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    const old = (await view(w, r.id)).confirmTerms!.version;
    expect((await saveTerms(w.db, { cancelFeeYen: "30,000", feeTaxExcluded: false, lines: "새 조건 한 줄" }, FIXED_NOW)).ok).toBe(true);
    const now = await loadTerms(w.db);
    expect(now.version).not.toBe(old);
    expect(now.items).toEqual(["확정 후 고객 사정으로 취소: 취소 수수료 30,000엔 (세금 포함)", "새 조건 한 줄"]); // 체크 칸 없이 보내면(false) 세금 포함
    await w.svc.cancelByCustomer(r.token);
    await w.svc.approveCancel(r.id, (await view(w, r.id)).version, { via: "sheet" });
    expect((await view(w, r.id)).cancelFeeAmount).toBe(22000);
  });
});

describe("예전의 신청 (대표가 승인만 한 것)", () => {
  it("'승인됨·배송일 확정' 은 그대로 확정 (고객 확정을 뒤에서 요구하지 않는다), 입금 확인·납품도 그대로", async () => {
    const w = await world();
    const legacy = new ApplicationService(w.db, w.calendar, opts, { now: () => FIXED_NOW }, { requireEstimate: true, requireCustomerConfirm: false });
    const r = await agreed(w);
    expect(await legacy.approve(r.id, approveInput({ expectedVersion: (await view(w, r.id)).version }))).toEqual({ ok: true });
    const r2 = await agreed(w);
    await legacy.approve(r2.id, approveInput({ expectedVersion: (await view(w, r2.id)).version }));
    await w.svc.confirmPayment(r2.id, { expectedVersion: (await view(w, r2.id)).version, amount: 49500, paidOn: "2026-12-01", note: "" });
    await w.svc.markDelivered(r2.id, (await view(w, r2.id)).version);
    // 새 서비스(확정 흐름)로 읽어도 그대로
    let v = await view(w, r.id);
    expect(v.status).toBe("approved");
    expect(v.stage).toBe("payment_awaiting");
    expect(v.proposal).toBeNull();
    expect(v.customerConfirmedAt).toBeNull();
    expect(v.confirmTerms).toBeNull();
    expect(w.calendar.events.get(r.id)!.date).toBe("2026-12-07");
    expect((await view(w, r2.id)).stage).toBe("delivered");
    expect(await w.svc.markCompleted(r2.id, (await view(w, r2.id)).version)).toEqual({ ok: true });
    // 취소는 전처럼 요청 + 수수료 (금액은 대표가 정한다: 동의한 금액이 없으므로 넣지 않으면 비어 있다)
    await w.svc.cancelByCustomer(r.token);
    v = await view(w, r.id);
    expect(v.cancelFee).toBe(true);
    await w.svc.approveCancel(r.id, v.version, { via: "sheet" });
    expect((await view(w, r.id)).cancelFeeAmount).toBeNull();
  });
});

describe("카톡 문구: 한 장면에 한 통", () => {
  const OVERSEAS = {
    ...EMPTY_BANK,
    bankName: "가상은행",
    branch: "본점",
    accountType: "普通",
    accountNumber: "7654321",
    holder: "クリーンケア",
    bankNameEn: "SAMPLE BANK, LTD.",
    swift: "SMPLJPJT",
    bankAddress: "1-2-3 SAMPLE, CHIYODA-KU, TOKYO 100-0000, JAPAN",
    branchCode: "999",
    holderEn: "SAMPLE CO., LTD.",
    holderAddress: "4-5-6 TEST, OSAKA 500-0000, JAPAN",
    holderPhone: "+81-6-0000-0000",
  };
  it("확정 뒤: 배송일·국내 이체·해외 송금이 소제목으로 한 통 (잘리지 않음). 기한이 가깝고 미입금일 때만 기한 안내로 바뀐다", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    const v = await view(w, r.id);
    const bank = (validateBank(OVERSEAS) as { ok: true; value: BankAccount }).value;
    const url = "https://apply.example.jp/my#v=CCAAAAAA.zzzzzzzzzz.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
    const n1 = noticesFor(v, { bank, viewUrl: url, options: opts, today: "2026-12-01" });
    expect(n1.map((n) => n.kind)).toEqual(["payment_request"]);
    const t = n1[0].text;
    for (const s of ["12월 7일(월) 오전", "■ 입금", "■ 일본의 은행에서", "■ 해외(한국 등)의 은행에서", "SWIFT (BIC): SMPLJPJT", `자세히 보기: ${url}`]) expect(t).toContain(s);
    expect(t.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
    expect(reminderDue(v, "2026-12-02")).toBe(false);
    expect(reminderDue(v, "2026-12-03")).toBe(true);
    const n2 = noticesFor(v, { bank, viewUrl: url, options: opts, today: "2026-12-03" });
    expect(n2.map((n) => n.kind)).toEqual(["payment_reminder"]);
    expect(n2[0].text).toContain("■ 해외(한국 등)의 은행에서");
    expect(n2[0].text.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
  });
});

describe("설정·작은 함수", () => {
  it("조건: 수수료는 0~100만 정수, 10줄·200자, 판은 내용이 바뀌면 바뀐다", () => {
    expect(validateTerms({ cancelFeeYen: "abc", lines: "" }).ok).toBe(false);
    expect(validateTerms({ cancelFeeYen: "2000000", lines: "" }).ok).toBe(false);
    expect(validateTerms({ cancelFeeYen: "0", lines: Array(11).fill("x").join("\n") }).ok).toBe(false);
    expect(validateTerms({ cancelFeeYen: "0", lines: "x".repeat(201) }).ok).toBe(false);
    expect(validateTerms({ cancelFeeYen: "20,000엔", lines: "a\n\n b \n" })).toEqual({ ok: true, value: { cancelFeeYen: 20000, feeTaxExcluded: true, lines: ["a", "b"] } });
    expect(buildTerms({ cancelFeeYen: 0, feeTaxExcluded: true, lines: [] }).items).toEqual(["확정 후 고객 사정으로 취소: 취소 수수료 없음"]);
    expect(buildTerms(DEFAULT_TERMS).version).toMatch(/^terms-v1-[0-9a-f]{12}$/);
    expect(buildTerms({ ...DEFAULT_TERMS, cancelFeeYen: 20001 }).version).not.toBe(buildTerms(DEFAULT_TERMS).version);
  });
  it("회수 예정일 = 배송일 + 렌탈 기간 (2/29 는 그 달 끝으로, 기간이 없으면 null)", () => {
    expect(pickupDate("2026-12-07", "1y")).toBe("2027-12-07");
    expect(pickupDate("2026-12-07", "2y")).toBe("2028-12-07");
    expect(pickupDate("2028-02-29", "1y")).toBe("2029-02-28");
    expect(pickupDate("2026-12-07", "")).toBeNull();
  });
});

describe("카카오 [내 신청] 카드", () => {
  it("고른 날이 있으면 '확인 요청' 한 줄", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    const v = await view(w, r.id);
    expect(summaryLines(v, "계좌는 별도 안내")).toContain("배송일 2026-12-07 확인 요청 · [자세히 보기] 에서 확정해 주세요.");
  });
});

describe("2차 (대표의 답): 제목의 이름·지역 · 배송 현장 정보 · 현관 비밀번호는 비밀 · 회수일", () => {
  const SITE = { floor: "３", doorCode: "1234#", parking: "paid_nearby", parkingNote: "건물 앞 10분 OK (가상)" };
  const col = (k: string) => COLUMNS.findIndex((c) => c.key === k);

  it("지역: 도·부·현을 떼고 첫 시·구 (없으면 정·촌)", () => {
    expect(areaOf("東京都新宿区西新宿1-2-3")).toBe("新宿区");
    expect(areaOf("大阪府大阪市北区梅田9-8-7")).toBe("大阪市");
    expect(areaOf("東京都東村山市本町1")).toBe("東村山市");
    expect(areaOf("神奈川県横浜市中区1")).toBe("横浜市");
    expect(areaOf("東京都西多摩郡瑞穂町1")).toBe("西多摩郡瑞穂町");
    expect(areaOf("")).toBe("");
  });

  it("제목: '#번호 시간대 · 이름 · 지역' (② v1 의 신청은 이름·지역 없음), 80자 안", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    const v = await view(w, r.id);
    const ev = w.calendar.events.get(r.id)!;
    expect(ev.title).toBe(`${UNPAID_MARK} 입주 배송 #${r.id.slice(0, 8)} 오전 · 테스트 홍길동 · 架空区`);
    const old = w.svc.buildEvent({ ...v, consent: { ...v.consent, calendar: { version: "calendar-v1-aaaaaaaaaaaa", at: new Date() } } });
    expect(old.title).toBe(`${UNPAID_MARK} 입주 배송 #${r.id.slice(0, 8)} 오전`);
    const long = w.svc.buildEvent({ ...v, data: { ...v.data, name: "가".repeat(200) } });
    expect(Array.from(long.title).length).toBeLessThanOrEqual(CALENDAR_TITLE_MAX);
  });

  it("층·현관 비밀번호·주차 (모두 선택): 저장·캘린더 설명. 비워도 된다", async () => {
    const w = await world();
    const blank = await w.svc.submit(sampleForm());
    expect(blank.ok).toBe(true);
    const r = await agreed(w, SITE);
    let v = await view(w, r.id);
    expect(v.data).toMatchObject({ floor: "3", doorCode: "1234#", parking: "paid_nearby", parkingNote: "건물 앞 10분 OK (가상)" });
    expect((await w.svc.submit(sampleForm({ floor: "x".repeat(11) }))).ok).toBe(false);
    expect((await w.svc.submit(sampleForm({ parking: "helipad" }))).ok).toBe(false);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    v = await view(w, r.id);
    const d = w.calendar.events.get(r.id)!.description;
    for (const t of ["층: 3", "현관 비밀번호: 1234#", "주차: 근처 유료 주차장 · 건물 앞 10분 OK (가상)"]) expect(d).toContain(t);
    // ② v2 (현관 비밀번호를 적기 전의 판) 의 일정에는 비밀번호를 넣지 않는다
    const v2 = w.svc.buildEvent({ ...v, consent: { ...v.consent, calendar: { version: "calendar-v2-a40f59f36f4f", at: new Date() } } });
    expect(v2.description).not.toContain("1234#");
    expect(v2.description).toContain("층: 3");
  });

  it("현관 비밀번호는 기록·카카오 문구·카카오 카드·시트에 값이 나가지 않는다", async () => {
    const w = await world();
    const r = await agreed(w, SITE);
    const v0 = await view(w, r.id);
    expect((await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", ...SITE, doorCode: "9876*" }), v0.version)).ok).toBe(true);
    const hist = JSON.stringify(await w.svc.history(r.id));
    expect(hist).not.toContain("1234#");
    expect(hist).not.toContain("9876*");
    const ch = (await w.svc.history(r.id)).find((h) => h.action === "changed")!;
    expect(ch.detail.changes!.doorCode).toEqual({ from: "***", to: "***" });
    await w.svc.saveEstimate(r.id, 1, { tier: "non_affiliate", lines: LINES });
    await w.svc.agreeEstimate(r.token, 2);
    await propose(w, r.id);
    let v = await view(w, r.id);
    const texts = () => noticesFor(v, { bank: EMPTY_BANK, viewUrl: null, options: opts, today: "2026-12-03" }).map((n) => n.text).join("\n");
    expect(texts()).not.toContain("9876*");
    expect(summaryLines(v, "계좌").join("\n")).not.toContain("9876*");
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    v = await view(w, r.id);
    expect(texts()).not.toContain("9876*");
    const row = rowFor(v, opts);
    expect(row.join("|")).not.toContain("9876*");
    expect(row[col("doorCode")]).toBe("입력됨 (관리 화면에서)");
    expect(row[col("floor")]).toBe("3");
    expect(row[col("parking")]).toBe("근처 유료 주차장 · 건물 앞 10분 OK (가상)");
    // 시트의 열은 뒤에 더했다 (앞의 열은 그대로)
    expect(COLUMNS.slice(-4).map((c) => c.header)).toEqual(["층", "주차", "현관 비밀번호", "회수일"]);
    expect(COLUMNS[0].header).toBe("신청 ID");
  });

  it("회수일: 대표가 넣으면 그 날 (캘린더·시트), 비우면 '배송일 + 기간' 의 어림. 배송일 뒤만", async () => {
    const w = await world();
    const r = await agreed(w);
    await propose(w, r.id);
    await w.svc.confirmByCustomer(r.token, await confirmArgs(w, r.id));
    let v = await view(w, r.id);
    expect(v.pickup).toEqual({ date: "2027-12-07", manual: false });
    expect(rowFor(v, opts)[col("pickup")]).toBe("2027-12-07 무렵 (어림)");
    expect(await w.svc.setPickupDate(r.id, v.version, "2026-12-07")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.setPickupDate(r.id, v.version, "2027-11-30")).toEqual({ ok: true, changed: true });
    v = await view(w, r.id);
    expect(v.pickup).toEqual({ date: "2027-11-30", manual: true });
    expect(w.calendar.events.get(r.id)!.description).toContain("■ 회수일: 2027-11-30");
    expect(rowFor(v, opts)[col("pickup")]).toBe("2027-11-30");
    expect((await w.svc.history(r.id)).some((h) => h.action === "pickup_date_set")).toBe(true);
    expect(await w.svc.setPickupDate(r.id, v.version - 1, null)).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await w.svc.setPickupDate(r.id, v.version, null)).toEqual({ ok: true, changed: true });
    v = await view(w, r.id);
    expect(v.pickup).toEqual({ date: "2027-12-07", manual: false });
    expect(w.calendar.events.get(r.id)!.description).toContain("■ 회수 예정: 2027-12-07 무렵");
  });
});
