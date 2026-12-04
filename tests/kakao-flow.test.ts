import { afterEach, describe, expect, it, vi } from "vitest";
import { approveInput, sampleForm, setup, FIXED_NOW, DEFAULT_CONSENT } from "./helpers";
import { buildConsentDocs, privacyTemplateOf, PRIVACY_KAKAO_TEMPLATE } from "../src/lib/consent";
import { flowStage, normalizeRefNo, REF_RE, paymentDueDaysFromEnv } from "../src/lib/flow";
import { bankLine, loadBank, saveBank, validateBank, EMPTY_BANK } from "../src/lib/bank";
import { noticesFor, noticeText, NOTICE_MAX_CHARS, maskedName, type NoticeKind } from "../src/lib/kakao-notice";
import { handleKakaoAccount, KAKAO_LIMITS, linkCodeOf, statusExtras, withExtras, TEXT, type AccountDeps, type SkillResponse } from "../src/lib/kakao-account";
import { issueLinkCode, kakaoUserHash, linkKeyFromEnv, parseViewToken, signViewToken, viewMacMatches, unlinkKakao } from "../src/lib/kakao-link";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { loadOptions } from "../src/lib/config";
import { POST as ACCOUNT_POST, GET as ACCOUNT_GET } from "../app/api/kakao/account/route";
import { SECRET_HEADER, type KakaoConfig } from "../src/lib/ai/kakao";
import { UNPAID_MARK } from "../src/lib/applications";
import type { Db } from "../src/lib/db";

/**
 * feat/kakao-flow: 카톡 상담 → 신청 → 견적 발행 → 동의(웹·카톡) → 배송일 확정 → 입금 대기 → 입금 확인 → 납품 완료 → 거래 완료.
 * 가상 값만 쓴다 (실제 고객 정보 아님). 시계는 2026-12-01 10:00 JST.
 */
const LINES = [
  { label: "기본 가전렌탈 (비제휴, 1년)", amount: 45000 },
  { label: "자전거 (20인치)", amount: 10000 },
];
const TOTAL = 60500; // (45000 + 10000) * 1.1

async function world(policy: Parameters<typeof setup>[1] = {}) {
  const w = await setup(FIXED_NOW, { requireEstimate: true, ...policy });
  return w;
}

async function newApp(w: Awaited<ReturnType<typeof world>>, over = {}) {
  const r = await w.svc.submit(sampleForm(over));
  if (!r.ok) throw new Error(r.message);
  return r;
}

/** 견적 → 동의 → 승인까지 (입금 대기) */
async function toAwaiting(w: Awaited<ReturnType<typeof world>>) {
  const r = await newApp(w);
  expect(await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES })).toMatchObject({ ok: true, version: 1 });
  expect(await w.svc.agreeEstimate(r.token, 1)).toEqual({ ok: true });
  const v = (await w.svc.getForAdmin(r.id))!;
  expect(await w.svc.approve(r.id, approveInput({ expectedVersion: v.version }))).toEqual({ ok: true });
  return { ...r, view: (await w.svc.getForAdmin(r.id))! };
}
const ver = async (w: Awaited<ReturnType<typeof world>>, id: string) => (await w.svc.getForAdmin(id))!.version;
const pay = (version: number, over: Partial<{ amount: number; paidOn: string; note: string }> = {}) => ({
  expectedVersion: version,
  amount: TOTAL,
  paidOn: "2026-12-01",
  note: "",
  ...over,
});

describe("흐름: 모든 단계", () => {
  it("신청 번호 CC+6자 → 견적 작성 대기 → 견적 확인 대기 → 배송일 확정 대기 → 입금 대기 → 입금 확인 → 납품 완료 → 거래 완료", async () => {
    const w = await world();
    const r = await newApp(w);
    expect(r.refNo).toMatch(REF_RE);
    expect(r.kakaoLinked).toBe(false);
    const stage = async () => (await w.svc.getForAdmin(r.id))!.stage;
    expect(await stage()).toBe("estimate_draft");
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    expect(await stage()).toBe("estimate_awaiting");
    await w.svc.agreeEstimate(r.token, 1);
    expect(await stage()).toBe("agreed");
    expect(await w.svc.approve(r.id, approveInput({ expectedVersion: await ver(w, r.id) }))).toEqual({ ok: true });
    let v = (await w.svc.getForAdmin(r.id))!;
    expect(v.stage).toBe("payment_awaiting");
    // 청구액 = 동의한 견적 합계, 기한 = 배송일(12-07)의 3일 전
    expect(v.payment).toMatchObject({ status: "awaiting", amount: TOTAL, dueDate: "2026-12-04", paid: null });
    // 캘린더: 제목에 [미입금], 설명에 기한·금액. feat/confirm-flow: ② 캘린더 동의 v2 의 신청은 이름도 들어간다 (드라이버용). 계좌는 없다
    let ev = w.calendar.events.get(r.id)!;
    expect(ev.title.startsWith(`${UNPAID_MARK} `)).toBe(true);
    expect(ev.description).toContain("입금: 대기 (기한 2026-12-04");
    expect(ev.description).toContain(`이름: ${sampleForm().name as string}`);

    expect(await w.svc.confirmPayment(r.id, pay(v.version))).toEqual({ ok: true, already: false });
    v = (await w.svc.getForAdmin(r.id))!;
    expect(v.stage).toBe("paid");
    expect(v.payment.paid).toMatchObject({ amount: TOTAL, on: "2026-12-01" });
    ev = w.calendar.events.get(r.id)!;
    expect(ev.title).not.toContain(UNPAID_MARK);
    expect(ev.description).toContain("입금: 확인 (2026-12-01");

    expect(await w.svc.markDelivered(r.id, v.version)).toEqual({ ok: true });
    expect(await stage()).toBe("delivered");
    expect(await w.svc.markCompleted(r.id, await ver(w, r.id))).toEqual({ ok: true });
    v = (await w.svc.getForAdmin(r.id))!;
    expect(v.status).toBe("completed");
    expect(v.stage).toBe("completed");
    // 거래 완료는 일정을 지우지 않는다 (기록)
    expect(w.calendar.events.has(r.id)).toBe(true);
    const actions = (await w.svc.history(r.id)).map((h) => h.action);
    expect(actions).toEqual(expect.arrayContaining(["created", "estimate_issued", "estimate_agreed", "approved", "payment_confirmed", "delivered", "completed"]));
    // 끝난 뒤: 고객은 바꿀 수도 취소할 수도 없다, 대표도 거절할 수 없다
    expect(await w.svc.cancelByCustomer(r.token)).toMatchObject({ ok: false, code: "CLOSED" });
    expect(await w.svc.reject(r.id, v.version, "x")).toMatchObject({ ok: false, code: "CLOSED" });
  });

  it("입금 확인 전에는 납품 완료로 할 수 없다 (선불). 납품 전에는 거래 완료로 할 수 없다", async () => {
    const w = await world();
    const { id, view } = await toAwaiting(w);
    expect(await w.svc.markDelivered(id, view.version)).toMatchObject({ ok: false, code: "NOT_PAID" });
    expect(await w.svc.markCompleted(id, view.version)).toMatchObject({ ok: false, code: "NOT_DELIVERED" });
    expect((await w.svc.getForAdmin(id))!.deliveredAt).toBeNull();
    // 승인 전(견적 동의 단계)도 안 된다
    const w2 = await world();
    const r2 = await newApp(w2);
    expect(await w2.svc.markDelivered(r2.id, 1)).toMatchObject({ ok: false, code: "NOT_PAID" });
  });

  it("입금 확인: 승인됨+입금 대기일 때만, 금액이 다르면 메모 필수, 두 번 눌러도 한 번, version 겹침, 앞날은 안 됨", async () => {
    const w = await world();
    const { id, view } = await toAwaiting(w);
    expect(await w.svc.confirmPayment(id, pay(view.version, { amount: 60000 }))).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.confirmPayment(id, pay(view.version, { paidOn: "2026-12-02" }))).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.confirmPayment(id, pay(view.version, { amount: -1 }))).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.confirmPayment(id, pay(view.version, { amount: 1.5 }))).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.confirmPayment(id, pay(view.version - 1))).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await w.svc.confirmPayment(id, pay(view.version, { amount: 60000, note: "500엔 모자람, 다음에 받기로" }))).toEqual({ ok: true, already: false });
    expect(await w.svc.confirmPayment(id, pay(view.version, { amount: 60000, note: "다시" }))).toEqual({ ok: true, already: true });
    const h = (await w.svc.history(id)).filter((x) => x.action === "payment_confirmed");
    expect(h).toHaveLength(1);
    expect(h[0].detail).toMatchObject({ amount: 60000, billed: TOTAL, diff: -500 });
    // 승인 전의 신청은 입금 확인 불가
    const r2 = await newApp(w);
    expect(await w.svc.confirmPayment(r2.id, pay(1))).toMatchObject({ ok: false, code: "NOT_AWAITING_PAYMENT" });
  });

  it("입금 전에 고객이 내용을 바꾸면 입금 대기를 거두고, 다시 승인할 때 새 합계로", async () => {
    const w = await world();
    const { id, token, view } = await toAwaiting(w);
    const r = await w.svc.updateByCustomer(token, sampleForm({ roomNumber: "202" }), view.version);
    expect(r.ok).toBe(true);
    let v = (await w.svc.getForAdmin(id))!;
    expect(v.status).toBe("pending");
    expect(v.payment).toMatchObject({ status: "none", amount: null, dueDate: null });
    await w.svc.saveEstimate(id, 1, { tier: "non_affiliate", lines: [{ label: "기본", amount: 40000 }] });
    await w.svc.agreeEstimate(token, 2);
    await w.svc.approve(id, approveInput({ expectedVersion: await ver(w, id), deliveryDate: "2026-12-09" }));
    v = (await w.svc.getForAdmin(id))!;
    expect(v.payment).toMatchObject({ status: "awaiting", amount: 44000, dueDate: "2026-12-06" });
  });

  it("입금 확인 뒤에는 /my 에서 바꿀 수 없다 (카톡 상담으로). 취소 요청은 된다", async () => {
    const w = await world();
    const { id, token, view } = await toAwaiting(w);
    await w.svc.confirmPayment(id, pay(view.version));
    const v = (await w.svc.getForAdmin(id))!;
    expect(await w.svc.updateByCustomer(token, sampleForm({ roomNumber: "909" }), v.version)).toMatchObject({ ok: false, code: "LOCKED" });
    expect(await w.svc.cancelByCustomer(token)).toEqual({ ok: true });
    // 취소 요청 중에는 납품 완료 불가
    expect(await w.svc.markDelivered(id, await ver(w, id))).toMatchObject({ ok: false, code: "CANCEL_REQUESTED" });
  });

  it("입금 뒤 취소: 수수료를 꼭 넣고 → 환불 대기(입금 - 수수료) → 환불 완료. 시트에서는 할 수 없다", async () => {
    const w = await world();
    const { id, token, view } = await toAwaiting(w);
    await w.svc.confirmPayment(id, pay(view.version));
    await w.svc.cancelByCustomer(token);
    const v1 = await ver(w, id);
    expect(await w.svc.approveCancel(id, v1)).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.approveCancel(id, v1, { via: "sheet" })).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.approveCancel(id, v1, {}, -5)).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.approveCancel(id, v1, {}, 10000)).toEqual({ ok: true });
    let v = (await w.svc.getForAdmin(id))!;
    expect(v.status).toBe("cancelled");
    expect(v.cancelFeeAmount).toBe(10000);
    expect(v.payment).toMatchObject({ status: "refund_pending", refundAmount: TOTAL - 10000 });
    expect(w.calendar.events.has(id)).toBe(false);
    expect(await w.svc.markRefunded(id, v.version)).toEqual({ ok: true });
    v = (await w.svc.getForAdmin(id))!;
    expect(v.payment.status).toBe("refunded");
    expect(await w.svc.markRefunded(id, v.version)).toMatchObject({ ok: false, code: "NOT_REFUND_PENDING" });
  });

  it("입금 전의 승인 후 취소: 수수료 금액을 남기고 입금 대기는 거둔다", async () => {
    const w = await world();
    const { id, token } = await toAwaiting(w);
    await w.svc.cancelByCustomer(token);
    expect(await w.svc.approveCancel(id, await ver(w, id), {}, 3000)).toEqual({ ok: true });
    const v = (await w.svc.getForAdmin(id))!;
    expect(v.payment.status).toBe("none");
    expect(v.cancelFeeAmount).toBe(3000);
  });

  it("납품 뒤에는 고객 취소·대표 거절이 안 된다", async () => {
    const w = await world();
    const { id, token, view } = await toAwaiting(w);
    await w.svc.confirmPayment(id, pay(view.version));
    await w.svc.markDelivered(id, await ver(w, id));
    expect(await w.svc.cancelByCustomer(token)).toMatchObject({ ok: false, code: "LOCKED" });
    expect(await w.svc.reject(id, await ver(w, id), "x")).toMatchObject({ ok: false, code: "LOCKED" });
  });

  it("예전 흐름(견적 없이 승인)은 입금 흐름 밖: '배송일 확정', 입금·납품 없음 (전과 같다)", async () => {
    const w = await setup(FIXED_NOW, { requireEstimate: false });
    const r = await newApp(w);
    await w.svc.approve(r.id, approveInput());
    const v = (await w.svc.getForAdmin(r.id))!;
    expect(v.stage).toBe("approved_legacy");
    expect(v.payment.status).toBe("none");
    expect(w.calendar.events.get(r.id)!.title).not.toContain(UNPAID_MARK);
    expect(await w.svc.markDelivered(r.id, v.version)).toMatchObject({ ok: false, code: "NOT_PAID" });
  });

  it("입금 기한: 배송일이 가까우면 오늘. PAYMENT_DUE_DAYS_BEFORE 로 바꿀 수 있다", async () => {
    const w = await world({ paymentDueDaysBefore: 10 });
    const { view } = await toAwaiting(w);
    expect(view.payment.dueDate).toBe("2026-12-01");
    expect(paymentDueDaysFromEnv({})).toBe(3);
    expect(paymentDueDaysFromEnv({ PAYMENT_DUE_DAYS_BEFORE: "5" })).toBe(5);
    expect(() => paymentDueDaysFromEnv({ PAYMENT_DUE_DAYS_BEFORE: "31" })).toThrow();
    expect(() => paymentDueDaysFromEnv({ PAYMENT_DUE_DAYS_BEFORE: "x" })).toThrow();
  });

  it("보관 기간: 거래 완료는 완료한 날부터. 입금 대기·환불 대기는 지우지 않는다", async () => {
    const w = await world({ retention: { doneDays: 30, closedDays: 30 } });
    const a = await toAwaiting(w); // 입금 대기
    const b = await toAwaiting(w);
    await w.svc.confirmPayment(b.id, pay(b.view.version));
    await w.svc.markDelivered(b.id, await ver(w, b.id));
    await w.svc.markCompleted(b.id, await ver(w, b.id));
    const c = await toAwaiting(w);
    await w.svc.confirmPayment(c.id, pay(c.view.version));
    await w.svc.cancelByCustomer(c.token);
    await w.svc.approveCancel(c.id, await ver(w, c.id), {}, 0); // 환불 대기
    w.setNow(new Date("2027-03-01T01:00:00Z"));
    const r = await w.svc.purgeExpired();
    expect(r.done).toBe(1);
    expect(await w.svc.getForAdmin(b.id)).toBeNull();
    expect(await w.svc.getForAdmin(a.id)).not.toBeNull();
    expect(await w.svc.getForAdmin(c.id)).not.toBeNull();
  });

  it("예전 신청에 신청 번호를 붙인다 (몇 번 돌려도 같다)", async () => {
    const w = await world();
    const r = await newApp(w);
    await w.db.query("update applications set ref_no = null where id = $1", [r.id]);
    expect(await w.svc.backfillRefNos()).toBe(1);
    expect(await w.svc.backfillRefNos()).toBe(0);
    expect((await w.svc.getForAdmin(r.id))!.refNo).toMatch(REF_RE);
  });

  it("flowStage 의 표 (열의 값 → 단계)", () => {
    const base = { status: "pending" as const, cancelRequested: false, estimateStage: "none" as const, paymentStatus: "none" as const, deliveredAt: null };
    expect(flowStage(base)).toBe("pending");
    expect(flowStage({ ...base, estimateStage: "draft" })).toBe("estimate_draft");
    expect(flowStage({ ...base, status: "approved", paymentStatus: "awaiting" })).toBe("payment_awaiting");
    expect(flowStage({ ...base, status: "approved", paymentStatus: "awaiting", cancelRequested: true })).toBe("cancel_requested");
    expect(flowStage({ ...base, status: "approved", paymentStatus: "confirmed", deliveredAt: new Date() })).toBe("delivered");
    expect(flowStage({ ...base, status: "cancelled", paymentStatus: "refund_pending" })).toBe("cancelled");
    expect(normalizeRefNo(" cc7k3m-2a ")).toBe("CC7K3M2A".slice(0, 8));
    expect(normalizeRefNo("CC0OIL12")).toBeNull();
  });
});

describe("입금 계좌 (설정)", () => {
  it("처음은 비어 있고 '계좌는 별도 안내'. 일부만 적으면 거절, 번호는 숫자", async () => {
    const w = await world();
    expect(await loadBank(w.db)).toEqual(EMPTY_BANK);
    expect(bankLine(EMPTY_BANK)).toBe("계좌는 별도 안내");
    expect(validateBank({ bankName: "가상은행" }).ok).toBe(false);
    expect(validateBank({ bankName: "가상은행", accountNumber: "12a", holder: "カ" }).ok).toBe(false);
    expect(await saveBank(w.db, { bankName: "가상은행", branch: "본점", accountType: "普通", accountNumber: "0000000", holder: "クリーンケア" }, FIXED_NOW)).toEqual({ ok: true });
    expect(bankLine(await loadBank(w.db))).toBe("가상은행 본점 普通 0000000 クリーンケア");
    expect(await saveBank(w.db, {}, FIXED_NOW)).toEqual({ ok: true });
    expect(bankLine(await loadBank(w.db))).toBe("계좌는 별도 안내");
  });
});

describe("카톡 안내 문구 (복사)", () => {
  const BANK = { ...EMPTY_BANK, bankName: "가상은행", branch: "본점", accountType: "普通", accountNumber: "0000000", holder: "クリーンケア" };
  it("단계마다 문구, 머리에 번호와 이름 첫 글자만, 1000자 안, 원래 링크(#t=)·연결 코드 없음", async () => {
    const w = await world();
    const r = await newApp(w);
    const o = loadOptions();
    const url = "https://apply.example.jp/my#v=CCAAAAAA.zzz.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
    const seen: NoticeKind[] = [];
    const check = async () => {
      const v = (await w.svc.getForAdmin(r.id))!;
      for (const n of noticesFor(v, { bank: BANK, viewUrl: url, options: o })) {
        seen.push(n.kind);
        expect(n.text.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
        expect(n.text.startsWith(`[클린케어] 신청 ${v.refNo} (${maskedName(v.data.name)} 님)`)).toBe(true);
        expect(n.text).not.toContain(v.data.name);
        expect(n.text).not.toContain(r.token);
        expect(n.text).not.toMatch(/#t=/);
        expect(n.text).toContain(url);
        // 계좌는 입금 안내에만
        expect(n.text.includes("0000000")).toBe(n.kind === "payment_request" || n.kind === "payment_reminder");
      }
    };
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    await check();
    await w.svc.agreeEstimate(r.token, 1);
    await check();
    await w.svc.approve(r.id, approveInput({ expectedVersion: await ver(w, r.id) }));
    await check();
    await w.svc.confirmPayment(r.id, pay(await ver(w, r.id)));
    await check();
    await w.svc.markDelivered(r.id, await ver(w, r.id));
    await check();
    await w.svc.markCompleted(r.id, await ver(w, r.id));
    await check();
    // feat/confirm-flow: 한 장면에 한 통 (입금 기한 안내는 기한이 가까울 때만: tests/confirm-flow.test.ts)
    expect(seen).toEqual(["estimate_issued", "agreed", "payment_request", "payment_confirmed", "delivered", "completed"]);
  });
  it("계좌가 비면 '계좌는 별도 안내', 입금자명은 번호+성함, 이체 수수료는 고객 부담", async () => {
    const w = await world();
    const { view } = await toAwaiting(w);
    const t = noticeText("payment_request", view, { bank: EMPTY_BANK, viewUrl: null, options: loadOptions() });
    expect(t).toContain("계좌: 계좌는 별도 안내");
    expect(t).toContain(`입금자명: ${view.refNo} 성함`);
    expect(t).toContain("이체 수수료는 고객님 부담");
    expect(t).toContain("60,500엔");
    expect(t).toContain("12월 4일까지");
    expect(t).toContain("채팅방 메뉴의 [내 신청]");
  });
});

// ───────── 카카오 ─────────

const KEY = "test-only-link-key-0123456789abcdef0123";
const BOT = "5f0000000000000000000001";
const config: KakaoConfig = { enabled: true, secret: "x".repeat(32), callbackHosts: ["bot-api.kakao.com"], botId: BOT };

function deps(w: { svc: AccountDeps["svc"]; db: Db }, over: Partial<AccountDeps> = {}): AccountDeps {
  return {
    config,
    linkKey: KEY,
    svc: w.svc,
    db: w.db,
    origin: "https://apply.example.jp",
    limiter: new RateLimiter(100, 60_000),
    linkFailUser: new RateLimiter(5, 600_000),
    linkFailTotal: new RateLimiter(50, 600_000),
    privacyVersion: DEFAULT_CONSENT.privacy.version,
    now: () => FIXED_NOW,
    ...over,
  };
}
const body = (user: string, o: { utterance?: string; params?: object; extra?: object; botId?: string } = {}) =>
  JSON.stringify({
    bot: { id: o.botId ?? `${BOT}!` },
    userRequest: { utterance: o.utterance ?? "", user: { id: user, properties: { plusfriendUserKey: "pf" } } },
    action: { params: o.params ?? {}, clientExtra: o.extra ?? {} },
  });
const textOf = (j: SkillResponse) => JSON.stringify(j);
async function call(d: AccountDeps, op: string | null, b: string) {
  const r = await handleKakaoAccount(b, op, d);
  return { status: r.status, json: r.json! };
}

/** 응답이 카카오의 한도 안인지 */
function withinLimits(j: SkillResponse) {
  expect(j.version).toBe("2.0");
  expect(j.template.outputs.length).toBeLessThanOrEqual(KAKAO_LIMITS.outputs);
  for (const q of j.template.quickReplies ?? []) expect(Array.from(q.label).length).toBeLessThanOrEqual(KAKAO_LIMITS.quickLabel);
  expect((j.template.quickReplies ?? []).length).toBeLessThanOrEqual(KAKAO_LIMITS.quickReplies);
  const cards = j.template.outputs.flatMap((o) => ("textCard" in o ? [o.textCard] : "carousel" in o ? o.carousel.items : []));
  for (const c of cards) {
    expect(Array.from(c.title).length).toBeLessThanOrEqual(KAKAO_LIMITS.title);
    expect(Array.from(c.description).length).toBeLessThanOrEqual(KAKAO_LIMITS.description);
    expect((c.buttons ?? []).length).toBeLessThanOrEqual(KAKAO_LIMITS.buttons);
    for (const b of c.buttons ?? []) expect(Array.from(b.label).length).toBeLessThanOrEqual(KAKAO_LIMITS.buttonLabel);
  }
  for (const o of j.template.outputs) if ("simpleText" in o) expect(o.simpleText.text.length).toBeLessThanOrEqual(KAKAO_LIMITS.simpleText);
}

describe("카카오: 신청하기 → 신청서 링크로 잇기", () => {
  it("'신청하기' 가 낸 서명 토큰(30분, 한 번)으로 낸 신청은 그 카카오 사용자에 이어진다. 두 번째·기한 지남·다른 모양은 잇지 않는다", async () => {
    const w = await world();
    const d = deps(w);
    const a = await call(d, "apply", body("user-A"));
    withinLimits(a.json);
    const url = (a.json.template.outputs[0] as { textCard: { buttons: { webLinkUrl: string }[] } }).textCard.buttons[0].webLinkUrl;
    expect(url).toMatch(/^https:\/\/apply\.example\.jp\/apply#e=e\.[A-Za-z0-9_-]+\.[0-9a-z]+\.[A-Za-z0-9_-]+$/);
    const token = url.split("#e=")[1];
    const r1 = await w.svc.submit(sampleForm(), { kakaoEntryToken: token, kakaoLinkKey: KEY });
    expect(r1).toMatchObject({ ok: true, kakaoLinked: true });
    const r2 = await w.svc.submit(sampleForm(), { kakaoEntryToken: token, kakaoLinkKey: KEY });
    expect(r2).toMatchObject({ ok: true, kakaoLinked: false });
    // 30분 뒤의 코드
    const late = await call(deps(w, { now: () => new Date(FIXED_NOW.getTime() - 31 * 60_000) }), "apply", body("user-A"));
    const lateToken = (late.json.template.outputs[0] as { textCard: { buttons: { webLinkUrl: string }[] } }).textCard.buttons[0].webLinkUrl.split("#e=")[1];
    expect(await w.svc.submit(sampleForm(), { kakaoEntryToken: lateToken, kakaoLinkKey: KEY })).toMatchObject({ ok: true, kakaoLinked: false });
    expect(await w.svc.submit(sampleForm(), { kakaoEntryToken: "' or 1=1 --", kakaoLinkKey: KEY })).toMatchObject({ ok: true, kakaoLinked: false });
    // 이어진 것은 A 의 '내 신청' 에만
    const myA = await call(d, "my", body("user-A"));
    withinLimits(myA.json);
    expect(textOf(myA.json)).toContain((r1 as { refNo: string }).refNo);
    const myB = await call(d, "my", body("user-B"));
    expect(textOf(myB.json)).toContain(TEXT.autoLink.slice(0, 20));
    // 사용자 키·해시는 DB 에 원문으로 없다
    const rows = await w.db.query<{ user_hash: string }>("select user_hash from kakao_links");
    expect(rows[0].user_hash).toBe(kakaoUserHash(KEY, "user-A"));
    expect(JSON.stringify(rows)).not.toContain("user-A");
  });
});

describe("카카오: /my 의 6자리 연결 코드", () => {
  it("진짜 링크로 연 /my 의 코드를 자기 카카오에서 치면 이어진다. 한 번만, 10분, 이미 다른 사람에 이어졌으면 거절", async () => {
    const w = await world();
    const d = deps(w);
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    expect(code).toMatch(/^\d{6}$/);
    const ok = await call(d, "link", body("user-A", { utterance: `코드 ${code.slice(0, 3)} ${code.slice(3)}` }));
    expect(textOf(ok.json)).toContain(`신청 ${r.refNo}`);
    expect((await w.svc.getForAdmin(r.id))!.kakaoLinked).toBe(true);
    expect((await w.svc.history(r.id)).some((h) => h.action === "kakao_linked" && h.detail.via === "link_code")).toBe(true);
    // 같은 코드를 다시 (다른 사람) → 쓸 수 없다
    const again = await call(d, "link", body("user-B", { params: { code } }));
    expect(textOf(again.json)).toContain(TEXT.linkBad.slice(0, 10));
    // 새 코드를 받아도 이미 A 에 이어졌으면 B 는 이을 수 없다
    const c2 = await issueLinkCode(w.db, r.id, FIXED_NOW);
    expect(textOf((await call(d, "link", body("user-B", { params: { code: c2.code } }))).json)).toContain(TEXT.linkTaken.slice(0, 10));
    // 10분 지남
    const r3 = await newApp(w);
    const c3 = await issueLinkCode(w.db, r3.id, FIXED_NOW);
    const late = await call(deps(w, { now: () => new Date(FIXED_NOW.getTime() + 11 * 60_000) }), "link", body("user-C", { params: { code: c3.code } }));
    expect(textOf(late.json)).toContain(TEXT.linkBad.slice(0, 10));
    // 코드가 없는 글 → 입력해 달라는 안내
    expect(textOf((await call(d, "link", body("user-C", { utterance: "신청 연결" }))).json)).toContain(TEXT.linkAsk.slice(0, 10));
    // 연결 해제
    expect(await unlinkKakao(w.db, r.id)).toBe(true);
    expect((await w.svc.getForAdmin(r.id))!.kakaoLinked).toBe(false);
  });

  it("6자리 맞히기: 한 사용자가 10분에 5번 틀리면 맞는 코드도 받지 않는다, 모두 합쳐 50번이면 모두 멈춘다", async () => {
    const w = await world();
    const d = deps(w);
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await call(d, "link", body("attacker", { params: { code: wrong } }));
    expect(textOf((await call(d, "link", body("attacker", { params: { code } }))).json)).toContain(TEXT.linkLocked.slice(0, 10));
    expect((await w.svc.getForAdmin(r.id))!.kakaoLinked).toBe(false);
    // 사용자를 바꿔 가며
    const d2 = deps(w);
    for (let i = 0; i < 50; i++) await call(d2, "link", body(`a${i}`, { params: { code: wrong } }));
    expect(textOf((await call(d2, "link", body("honest", { params: { code } }))).json)).toContain(TEXT.linkLocked.slice(0, 10));
  });

  it("linkCodeOf: 파라미터·발화에서 6자리만", () => {
    expect(linkCodeOf({ code: 123456 }, "")).toBe("123456");
    expect(linkCodeOf({}, "123-456")).toBe("123456");
    expect(linkCodeOf({ code: 12345 }, "")).toBe("012345");
    expect(linkCodeOf({ code: "012345" }, "")).toBe("012345");
    expect(linkCodeOf({}, "1234567")).toBeNull();
    expect(linkCodeOf({}, "abc")).toBeNull();
  });
});

describe("카카오: 견적 확인·동의 (이어진 본인만, 지금 version 만)", () => {
  async function linked(w: Awaited<ReturnType<typeof world>>, user: string) {
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    await call(deps(w), "link", body(user, { params: { code } }));
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    return r;
  }
  it("견적 확인 → [동의합니다](extra: 번호·version) → 동의, 두 번 눌러도 기록은 한 번", async () => {
    const w = await world();
    const d = deps(w);
    const r = await linked(w, "user-A");
    const est = await call(d, "estimate", body("user-A"));
    withinLimits(est.json);
    const agreeQ = est.json.template.quickReplies!.find((q) => q.label === "동의합니다")!;
    expect(agreeQ.extra).toEqual({ ref: r.refNo, ev: 1 });
    expect(textOf(est.json)).toContain("60,500엔");
    const ok = await call(d, "agree", body("user-A", { extra: agreeQ.extra }));
    expect(textOf(ok.json)).toContain("동의하셨습니다");
    expect((await w.svc.getForAdmin(r.id))!.stage).toBe("agreed");
    const twice = await call(d, "agree", body("user-A", { extra: agreeQ.extra }));
    expect(textOf(twice.json)).toContain("이미");
    const h = (await w.svc.history(r.id)).filter((x) => x.action === "estimate_agreed");
    expect(h).toHaveLength(1);
    expect(h[0].detail).toMatchObject({ via: "kakao", estimateVersion: 1 });
  });

  it("남의 신청 번호를 extra 에 넣으면 거절 (이어지지 않은 신청), 이어지지 않은 사용자는 연결 안내", async () => {
    const w = await world();
    const d = deps(w);
    const a = await linked(w, "user-A");
    await linked(w, "user-B");
    const spoof = await call(d, "agree", body("user-B", { extra: { ref: a.refNo, ev: 1 } }));
    expect(textOf(spoof.json)).toContain("이어진 신청이 아닙니다");
    expect((await w.svc.getForAdmin(a.id))!.stage).toBe("estimate_awaiting");
    const stranger = await call(d, "agree", body("user-Z", { extra: { ref: a.refNo, ev: 1 } }));
    expect(textOf(stranger.json)).toContain(TEXT.autoLink.slice(0, 20));
    expect((await w.svc.getForAdmin(a.id))!.stage).toBe("estimate_awaiting");
  });

  it("예전 version 의 동의 버튼은 거절 (대표가 견적을 고친 뒤), stale·취소 요청 중도 거절", async () => {
    const w = await world();
    const d = deps(w);
    const r = await linked(w, "user-A");
    await w.svc.saveEstimate(r.id, 1, { tier: "non_affiliate", lines: [{ label: "기본", amount: 40000 }] });
    const old = await call(d, "agree", body("user-A", { extra: { ref: r.refNo, ev: 1 } }));
    expect(textOf(old.json)).toContain("견적이 바뀌었거나");
    expect((await w.svc.getForAdmin(r.id))!.stage).toBe("estimate_awaiting");
    // stale (고객이 내용 바꿈)
    await w.svc.updateByCustomer(r.token, sampleForm({ roomNumber: "303" }), await ver(w, r.id));
    expect(textOf((await call(d, "agree", body("user-A", { extra: { ref: r.refNo, ev: 2 } }))).json)).toContain("견적이 바뀌었거나");
    // 취소 요청 중 (승인 전이라 바로 취소 → 끝난 신청)
    await w.svc.cancelByCustomer(r.token);
    expect(textOf((await call(d, "agree", body("user-A", { extra: { ref: r.refNo, ev: 2 } }))).json)).toMatch(/끝난 신청|견적이 바뀌었거나/);
  });

  it("버튼 없이 '동의합니다' 를 글로 치면 동의하지 않고 견적과 버튼을 다시 보여 준다", async () => {
    const w = await world();
    const d = deps(w);
    const r = await linked(w, "user-A");
    const j = (await call(d, "agree", body("user-A", { utterance: "동의합니다" }))).json;
    expect(textOf(j)).toContain(TEXT.pressAgree);
    expect((await w.svc.getForAdmin(r.id))!.stage).toBe("estimate_awaiting");
  });

  it("문: bot.id 가 다르면 403, 몸이 JSON 이 아니면 400, 사용자 키가 없으면 400, 모르는 op 는 안내", async () => {
    const w = await world();
    const d = deps(w);
    expect((await handleKakaoAccount(body("u", { botId: "other-bot" }), "my", d)).status).toBe(403);
    expect((await handleKakaoAccount("{oops", "my", d)).status).toBe(400);
    expect((await handleKakaoAccount(JSON.stringify({ bot: { id: BOT }, userRequest: { user: {} } }), "my", d)).status).toBe(400);
    expect(textOf((await call(d, "drop-table", body("u"))).json)).toContain(TEXT.unknownOp);
  });

  it("로그에 사용자 키·코드가 나오지 않는다", async () => {
    const w = await world();
    const logs: string[] = [];
    const spy = (...a: unknown[]) => logs.push(a.map(String).join(" "));
    vi.spyOn(console, "log").mockImplementation(spy);
    vi.spyOn(console, "warn").mockImplementation(spy);
    vi.spyOn(console, "error").mockImplementation(spy);
    const d = deps(w);
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    await call(d, "link", body("secret-user-key-xyz", { params: { code } }));
    await call(d, "my", body("secret-user-key-xyz", { botId: "wrong" }));
    await call(d, "apply", body("secret-user-key-xyz"));
    vi.restoreAllMocks();
    const all = logs.join("\n");
    expect(all).not.toContain("secret-user-key-xyz");
    expect(all).not.toContain(code);
    expect(all).not.toContain(kakaoUserHash(KEY, "secret-user-key-xyz"));
  });
});

describe("카카오: AI 답에 상태를 붙인다 (이어진 사람만)", () => {
  it("이어진 사람: 상태 카드 + 보기 링크 + [내 신청]. 이어지지 않은 사람·열쇠 없음: 그대로", async () => {
    const w = await world();
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    await call(deps(w), "link", body("user-A", { params: { code } }));
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    const ai = { version: "2.0", template: { outputs: [{ simpleText: { text: "FAQ 답" } }] } };
    const ex = await statusExtras("user-A", { linkKey: KEY, svc: w.svc, origin: "https://apply.example.jp", now: () => FIXED_NOW });
    const merged = withExtras(ai, ex) as SkillResponse;
    withinLimits(merged);
    expect(merged.template.outputs[0]).toEqual({ simpleText: { text: "FAQ 답" } });
    expect(textOf(merged)).toContain(`내 신청 ${r.refNo} · 견적 확인 대기`);
    expect(textOf(merged)).toMatch(/https:\/\/apply\.example\.jp\/my#v=CC[0-9A-Z]{6}\./);
    expect(merged.template.quickReplies!.map((q) => q.label)).toEqual(["내 신청"]);
    expect(await statusExtras("user-B", { linkKey: KEY, svc: w.svc, origin: null })).toBeNull();
    expect(await statusExtras("user-A", { linkKey: null, svc: w.svc, origin: null })).toBeNull();
    expect(withExtras(ai, null)).toBe(ai);
  });
});

describe("보기 링크 (/my#v=, 서명)", () => {
  it("맞는 서명·기한 안이면 통과, 고친 서명·다른 세대(링크 재발급)·기한 지남은 거절", async () => {
    const w = await world();
    const r = await newApp(w);
    const v = (await w.svc.getForAdmin(r.id))!;
    const tok = signViewToken(KEY, v.refNo, v.accessEpoch, new Date(FIXED_NOW.getTime() + 3600_000));
    const t = parseViewToken(tok, FIXED_NOW)!;
    expect(t.expired).toBe(false);
    expect(viewMacMatches(KEY, t, v.accessEpoch)).toBe(true);
    expect(viewMacMatches("another-key-0123456789abcdef0123456789", t, v.accessEpoch)).toBe(false);
    const bad = { ...t, mac: t.mac.slice(0, -1) + (t.mac.endsWith("A") ? "B" : "A") };
    expect(viewMacMatches(KEY, bad, v.accessEpoch)).toBe(false);
    expect(parseViewToken(tok, new Date(FIXED_NOW.getTime() + 2 * 3600_000))!.expired).toBe(true);
    expect(parseViewToken("../../etc", FIXED_NOW)).toBeNull();
    await w.svc.reissueToken(r.id);
    const v2 = (await w.svc.getForAdmin(r.id))!;
    expect(v2.accessEpoch).toBe(v.accessEpoch + 1);
    expect(viewMacMatches(KEY, t, v2.accessEpoch)).toBe(false);
  });
  it("KAKAO_LINK_KEY: 32자 미만이면 꺼짐", () => {
    expect(linkKeyFromEnv({}).key).toBeNull();
    expect(linkKeyFromEnv({ KAKAO_LINK_KEY: "short" })).toEqual({ key: null, tooShort: true });
    expect(linkKeyFromEnv({ KAKAO_LINK_KEY: KEY }).key).toBe(KEY);
  });
});

describe("/api/kakao/account (route) 의 문", () => {
  afterEach(() => vi.unstubAllEnvs());
  const req = (secret?: string) =>
    new Request("http://127.0.0.1/api/kakao/account?op=my", {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret ? { [SECRET_HEADER]: secret } : {}) },
      body: body("u"),
    });
  const SECRET = "test-only-skill-secret-0123456789";
  it("꺼져 있으면 404, 열쇠(KAKAO_LINK_KEY)가 없으면 503, 合言葉 가 틀리면 401, GET 은 404", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "");
    expect((await ACCOUNT_POST(req(SECRET))).status).toBe(404);
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    vi.stubEnv("KAKAO_LINK_KEY", "");
    expect((await ACCOUNT_POST(req(SECRET))).status).toBe(503);
    vi.stubEnv("KAKAO_LINK_KEY", KEY);
    expect((await ACCOUNT_POST(req("wrong-secret-wrong-secret-wrong"))).status).toBe(401);
    expect((await ACCOUNT_POST(req())).status).toBe(401);
    expect((await ACCOUNT_GET()).status).toBe(404);
  });
});

// ───────── ① 개인정보 동의 v3 (카카오 채널 식별값) ─────────

/** v3 전(feat/term-capup cb714c7)의 ① 판. 이 판으로 동의한 신청 = 예전 신청 */
const OLD_PRIVACY = "privacy-v2-c8d8dce91d76";

describe("동의 v3: 카카오와 잇기 전에 새 판에 동의", () => {
  async function oldApp(w: Awaited<ReturnType<typeof world>>) {
    const r = await newApp(w);
    await w.db.query("update applications set consent_privacy_version = $2 where id = $1", [r.id, OLD_PRIVACY]);
    return r;
  }

  it("문구: ① 에 '카카오 채널 식별값(상담 연결용)' 이 항목·목적·보관에 있고, 판은 v3. ② 는 그대로", () => {
    const d = buildConsentDocs({ businessName: null, contact: null, retention: { doneDays: null, closedDays: null } });
    const t = JSON.stringify(d.privacy.sections);
    expect(t).toContain("카카오 채널 식별값(상담 연결용)");
    expect(t).toContain("카카오톡 채널에서 내 신청의 진행 확인·견적 동의 (상담 연결)");
    expect(t).toContain("'연결 해제'");
    expect(privacyTemplateOf(d.privacy.version)).toBeGreaterThanOrEqual(PRIVACY_KAKAO_TEMPLATE); // feat/confirm-flow 2차: v4
    expect(privacyTemplateOf(OLD_PRIVACY)).toBe(2);
    expect(privacyTemplateOf(null)).toBe(0);
    expect(d.calendar.version).toMatch(/^calendar-v3-/); // feat/confirm-flow 2차
  });

  it("예전 판으로 동의한 신청은 6자리를 쳐도 잇지 않는다 (코드는 쓰이지 않고 남는다) → 새 판에 동의하면 같은 코드로 이어진다", async () => {
    const w = await world();
    const d = deps(w);
    const r = await oldApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    const no = await call(d, "link", body("user-A", { params: { code } }));
    expect(textOf(no.json)).toContain(TEXT.linkNeedConsent.slice(0, 15));
    expect((await w.svc.getForAdmin(r.id))!.kakaoLinked).toBe(false);
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
    // 틀린 횟수로 세지 않는다 (맞는 코드이므로)
    expect(d.linkFailUser.blocked(kakaoUserHash(KEY, "user-A"))).toBe(false);
    // 고객이 /my 에서 새 판을 읽고 동의
    expect(await w.svc.renewPrivacyConsent(r.token, OLD_PRIVACY, "kakao_link")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.svc.renewPrivacyConsent(r.token, DEFAULT_CONSENT.privacy.version, "kakao_link")).toEqual({ ok: true, renewed: true });
    expect(await w.svc.renewPrivacyConsent(r.token, DEFAULT_CONSENT.privacy.version, "kakao_link")).toEqual({ ok: true, renewed: false });
    const v = (await w.svc.getForAdmin(r.id))!;
    expect(v.consent.privacy?.version).toBe(DEFAULT_CONSENT.privacy.version);
    expect(v.consent.privacy?.at).toEqual(FIXED_NOW);
    const h = (await w.svc.history(r.id)).filter((x) => x.action === "consent_renewed");
    expect(h).toHaveLength(1);
    expect(h[0].detail).toMatchObject({ kinds: ["privacy"], from: { privacy: OLD_PRIVACY }, via: "kakao_link" });
    const ok = await call(d, "link", body("user-A", { params: { code } }));
    expect(textOf(ok.json)).toContain(`신청 ${r.refNo}`);
    expect((await w.svc.getForAdmin(r.id))!.kakaoLinked).toBe(true);
  });

  it("새 판(지금의 판)으로 낸 신청은 그대로 이어진다 (신청하기 링크·6자리 모두)", async () => {
    const w = await world();
    const d = deps(w);
    const r = await newApp(w);
    expect((await w.svc.getForAdmin(r.id))!.consent.privacy?.version).toBe(DEFAULT_CONSENT.privacy.version);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    expect(textOf((await call(d, "link", body("user-N", { params: { code } }))).json)).toContain(`신청 ${r.refNo}`);
    const a = await call(d, "apply", body("user-M"));
    const k = (a.json.template.outputs[0] as { textCard: { buttons: { webLinkUrl: string }[] } }).textCard.buttons[0].webLinkUrl.split("#e=")[1];
    // 예전 판의 글로 신청하면 신청부터 거절 (판이 바뀌었다고 안내) → 이어지지도 않는다
    const stale = await w.svc.submit(sampleForm({ consentPrivacyVersion: OLD_PRIVACY }), { kakaoEntryToken: k, kakaoLinkKey: KEY });
    expect(stale).toMatchObject({ ok: false, code: "INVALID" });
    expect(await w.db.query("select 1 from kakao_link_codes where used_at is not null and kind = 'entry'")).toHaveLength(0);
    expect(await w.svc.submit(sampleForm(), { kakaoEntryToken: k, kakaoLinkKey: KEY })).toMatchObject({ ok: true, kakaoLinked: true });
  });

  it("코드를 받은 뒤 동의 판이 바뀌면(문구 설정이 바뀜) 잇지 않는다", async () => {
    const w = await world();
    const r = await newApp(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    const changed = buildConsentDocs({ businessName: "가상상사", contact: null, retention: { doneDays: null, closedDays: null } });
    const res = await call(deps(w, { privacyVersion: changed.privacy.version }), "link", body("user-A", { params: { code } }));
    expect(textOf(res.json)).toContain(TEXT.linkNeedConsent.slice(0, 15));
  });

  it("예전 신청은 그대로 돈다: 보기·견적·동의·승인·입금·납품·고치기(새 판에 다시 동의)·끝난 신청은 다시 동의 불가", async () => {
    const w = await world();
    const r = await oldApp(w);
    expect((await w.svc.getForCustomer(r.token))!.consent.privacy?.version).toBe(OLD_PRIVACY);
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    expect(await w.svc.agreeEstimate(r.token, 1)).toEqual({ ok: true });
    expect(await w.svc.approve(r.id, approveInput({ expectedVersion: await ver(w, r.id) }))).toEqual({ ok: true });
    expect(await w.svc.confirmPayment(r.id, pay(await ver(w, r.id)))).toEqual({ ok: true, already: false });
    expect(await w.svc.markDelivered(r.id, await ver(w, r.id))).toEqual({ ok: true });
    // 동의 판은 승인·입금으로 바뀌지 않는다 (고객이 동의한 것만 남긴다)
    expect((await w.svc.getForAdmin(r.id))!.consent.privacy?.version).toBe(OLD_PRIVACY);
    // 다른 예전 신청: 고치면 새 판에 동의 (전과 같은 규칙)
    const r2 = await oldApp(w);
    const up = await w.svc.updateByCustomer(r2.token, sampleForm({ roomNumber: "707" }), 1);
    expect(up.ok).toBe(true);
    expect((await w.svc.getForAdmin(r2.id))!.consent.privacy?.version).toBe(DEFAULT_CONSENT.privacy.version);
    // 끝난 신청은 다시 동의(=잇기 준비)할 수 없다
    const r3 = await oldApp(w);
    await w.svc.cancelByCustomer(r3.token);
    expect(await w.svc.renewPrivacyConsent(r3.token, DEFAULT_CONSENT.privacy.version, "kakao_link")).toMatchObject({ ok: false, code: "CLOSED" });
  });
});
