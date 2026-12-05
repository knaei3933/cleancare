"use server";

import { clientSource, ctx } from "@/src/lib/server";
import { forgetCustomerToken, rememberCustomerToken, rememberedCustomerToken } from "@/src/lib/my-device";
import { REMEMBERED_TOKEN } from "@/src/lib/my-device-shared";
import { dataToRaw, formToRaw, type FormState } from "@/src/lib/form";
import { labelOf, loadOptions } from "@/src/lib/config";
import { candidateText } from "@/src/lib/display";
import { legacyOptional, type LegacyOptional } from "@/src/lib/validation";
import { estimateStage, type ApplicationView, type EstimateStage } from "@/src/lib/applications";
import type { EstimateLine } from "@/src/lib/estimate";
import { FLOW_LABEL_CUSTOMER, lockedAfterPayment, normalizeRefNo, type FlowStage } from "@/src/lib/flow";
import { bankLine, loadBank, overseasRemit, type OverseasRemit } from "@/src/lib/bank";
import { issueLinkCode, linkKeyFromEnv, parseViewToken, redeemEntryTokenForApplication, signViewToken, unlinkKakao, viewMacMatches, VIEW_TTL_RECOVERY_MS } from "@/src/lib/kakao-link";
import { contactMatches, findForRecovery } from "@/src/lib/my-recovery";
import { loadTerms } from "@/src/lib/confirm-terms";
import { taxIncludedFee } from "@/src/lib/cancel-fee";
import { loadPrices } from "@/src/lib/estimate";
import { todayIn } from "@/src/lib/dates";
import type { CandidateFit } from "@/src/lib/applications";
import { customerRouteEstimate } from "@/src/lib/delivery-routes/service";

async function customerTokenForAction(token: string): Promise<string> {
  const value = String(token);
  return value === REMEMBERED_TOKEN ? ((await rememberedCustomerToken()) ?? "") : value;
}

/** 일본 시간 YYYY-MM-DD HH:mm */
const jst = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

export type MyView = {
  /** full = /my#t= (원래 링크: 변경·취소까지), view = /my#v= (카카오·안내 문구의 보기 링크: 보기와 견적 동의만) */
  mode: "full" | "view";
  status: "pending" | "approved" | "cancelled" | "rejected" | "completed";
  refNo: string;
  stage: FlowStage;
  stageLabel: string;
  /** 입금 확인 뒤에는 /my 에서 바꿀 수 없다 (카톡 상담으로) */
  locked: boolean;
  /** 입금 안내 (입금 대기일 때만 계좌가 들어 있다) */
  payment: null | { amount: number; dueDate: string | null; bank: string | null; overseas: OverseasRemit | null; paidOn: string | null; paidAmount: number | null; refundAmount: number | null; refundDone: boolean };
  cancelFeeAmount: number | null;
  kakaoLinked: boolean;
  /** 카카오 연결 기능이 켜져 있는가 (KAKAO_LINK_KEY) */
  kakaoAvailable: boolean;
  /** ① 개인정보 동의가 지금의 판인가. 아니면 카카오톡과 잇기 전에 새 판(카카오 채널 식별값을 담은 것)에 다시 동의 */
  privacyConsentCurrent: boolean;
  changeRequested: boolean;
  cancelRequested: boolean;
  /** 승인 후의 취소 요청 → 취소 수수료가 붙는다 (금액은 대표가 연락) */
  cancelFee: boolean;
  /** 대표가 한 번이라도 승인했는가. true 면 고객 혼자 취소할 수 없고 "취소 요청"만 된다 */
  approvedOnce: boolean;
  rejectComment: string | null;
  version: number;
  values: ReturnType<typeof dataToRaw>;
  rangeStart: string;
  rangeEnd: string;
  /** 고른 렌탈 기간의 이름 (예: "1년"). 예전 신청은 "" */
  rentalTerm: string;
  /** 고른 후보일 (한 줄에 하나, 예: "2026-12-05(토) 오전·오후"). 예전 신청은 [] */
  candidates: string[];
  /** 예전 신청을 고칠 때 비워 둬도 되는 칸 */
  legacy: LegacyOptional;
  approved: null | { deliveryDate: string; timeSlot: string };
  /** 견적 단계와 (보낸 것이 있으면) 그 내용. 고객에게는 줄·합계·동의만 보인다 (대표의 '확인 필요' 표시는 보내기 전에 없어진다) */
  estimateStage: EstimateStage;
  estimate: null | { version: number; lines: { label: string; amount: number }[]; taxRate: number; subtotal: number; tax: number; total: number; stale: boolean; agreedAt: string | null };
  inquiries: { at: string; message: string }[];
  /**
   * feat/confirm-flow: 대표가 고른 배송일 (고객 확정 전). reschedule = 확정된 날을 바꾸는 제안.
   * terms = 지금의 취소·변경 조건 (확정 전에 읽고 동의). calendarConsentCurrent = ② 캘린더 동의가 지금 판인가 (아니면 확정할 때 다시 동의)
   */
  proposal: null | {
    seq: number;
    deliveryDate: string;
    timeSlot: string;
    fit: CandidateFit;
    reschedule: boolean;
    declined: null | { at: string; message: string };
  };
  terms: null | { version: string; title: string; items: string[] };
  calendarConsentCurrent: boolean;
  /** 확정할 때 동의한 취소 수수료 (예전에 대표가 승인만 한 신청은 null). taxExcluded = 세금 별도, charged = 세금 포함으로 받는 금액 */
  agreedCancelFee: null | { fee: number; taxExcluded: boolean; charged: number };
  /** 회수일 (대표가 넣은 날 = manual, 아니면 배송일 + 렌탈 기간의 어림). 확정된 신청만 */
  pickup: null | { date: string; manual: boolean };
  /** feat/route-stage1: 오늘 배송일 때만 도착 "めやす". 확정 날짜·시간대는 바꾸지 않는다 */
  deliveryEstimate: null | { start: string; end: string };
  /** 종료 선택 (회수/연장/구매/운반). 고객이 /my 에서 고르고 대표가 확정한다 */
  endChoice: null | {
    seq: number;
    status: "requested" | "approved" | "declined";
    choice: string;
    note: string;
    move: null | {
      fromAddress: string;
      fromBuilding: string;
      fromRoom: string;
      toAddress: string;
      toBuilding: string;
      toRoom: string;
    };
    requestedAt: string;
    decidedAt: string | null;
    decisionNote: string;
  };
  /** 확정할 때 동의한 조건 (판·시각·문구). 고객이 다시 볼 수 있게 */
  agreedTerms: null | { version: string; at: string; items: string[] };
};

export async function loadMine(token: string): Promise<MyView | null> {
  const { svc } = await ctx();
  const customerToken = await customerTokenForAction(token);
  const v = await svc.getForCustomer(customerToken);
  if (!v) {
    // 번호·연락처로 기억한 기기 token 은 원래 링크가 아니다 (보기 전용, loadRemembered 의 #v= 로 연다). 잊지는 않는다
    if (token === REMEMBERED_TOKEN && !(await svc.getForDeviceToken(customerToken))) await forgetCustomerToken();
    return null;
  }
  return toMyView(v, "full", await svc.estimateInquiriesForCustomer(customerToken));
}

/**
 * 이 기기에 기억한 신청 (카카오 흐름에서만 기억한다). 토큰 없는 /my 로 왔을 때 쓴다.
 * 끝났거나 다시 발급되어 쓸 수 없는 토큰이면 잊고 null.
 */
export async function loadRemembered(): Promise<{ refNo: string; viewToken?: string } | null> {
  const token = await rememberedCustomerToken();
  if (!token) return null;
  const { svc } = await ctx();
  const v = await svc.getForCustomer(token);
  if (v) return { refNo: v.refNo };
  // 번호·연락처로 본인 확인한 기기: 원래 링크의 권한은 주지 않고, 2시간 보기 링크만 새로 만든다
  const key = linkKeyFromEnv(process.env).key;
  const d = key ? await svc.getForDeviceToken(token) : null;
  if (d && key) return { refNo: d.refNo, viewToken: signViewToken(key, d.refNo, d.accessEpoch, new Date(Date.now() + VIEW_TTL_RECOVERY_MS)) };
  if (!d) await forgetCustomerToken();
  return null;
}

/** 이 기기에서 잊기 (신청·연결은 그대로). 번호·연락처로 받은 기기 token 이면 DB 에서도 지운다 */
export async function forgetThisDevice(): Promise<{ ok: true }> {
  const token = await rememberedCustomerToken();
  if (token) {
    const { db, svc } = await ctx();
    await svc.revokeCustomerDeviceToken(db, token);
  }
  await forgetCustomerToken();
  return { ok: true };
}

/** 보기 링크 (/my#v=…). 서명·기한·세대(링크 재발급)를 본다. 기한이 지났으면 expired */
export async function loadByViewLink(raw: string): Promise<MyView | { expired: true } | null> {
  const r = await viewTarget(raw);
  if (!r || "expired" in r) return r;
  return toMyView(r.view, "view", []);
}

export type RecoveryOpen = { ok: true; viewToken: string; refNo: string } | { ok: false; message: string };

/**
 * 쿠키·원래 링크가 없는 기기의 복구. 신청 번호와 신청서에 넣은 카카오톡 ID/전화번호가 같으면
 * 2시간 보기 링크를 만든다 (변경·취소는 원래 링크만: 기존 보기 링크 규칙 그대로).
 * 입력 값은 돌려 보내지 않고, 실패는 같은 문장으로 알린다.
 */
export async function openByRecovery(refNoRaw: unknown, contactRaw: unknown): Promise<RecoveryOpen> {
  const refNo = normalizeRefNo(String(refNoRaw ?? "").slice(0, 40));
  const contact = String(contactRaw ?? "").trim().slice(0, 100);
  if (!refNo || contact === "") {
    return { ok: false, message: "신청 번호와 신청서에 넣은 연락처를 확인해 주세요." };
  }
  const key = linkKeyFromEnv(process.env).key;
  if (!key) return { ok: false, message: "지금은 번호로 열 수 없습니다. 카카오톡으로 문의해 주세요." };
  const { db, svc } = await ctx();
  const source = await clientSource();
  // 트랜잭션 밖에서 미리: 이 기기가 이미 원래 링크(#t=)를 기억하고 있는지
  const prev = await rememberedCustomerToken();
  const prevFull = prev ? await svc.getForCustomer(prev) : null;
  const r = await findForRecovery(
    db,
    (tx, ref) => svc.getForRecovery(tx, ref, (data) => contactMatches(data, contact)),
    () => true,
    async (tx, v) => {
      // 이전 cookie 가 다른 신청의 복구 token 이면 지우고, 새 신청의 token 으로 cookie 를 바꾼다.
      // 원래 #t= token 은 지우지 않는다. 원문은 client 로 돌려 보내지 않는다.
      // 같은 신청의 원래 링크(#t=)를 이미 기억한 기기면 그대로 둔다 (보기 전용 token 으로 낮추지 않는다)
      if (prevFull?.id === v.id) return;
      await svc.revokeCustomerDeviceToken(tx, prev);
      const deviceToken = await svc.issueCustomerDeviceToken(tx, v.id);
      await rememberCustomerToken(deviceToken);
    },
    source,
    refNo,
  );
  if (!r.ok) {
    return {
      ok: false,
      message:
        r.reason === "LOCKED"
          ? "여러 번 일치하지 않았습니다. 잠시 뒤에 다시 시도해 주세요."
          : "신청 번호 또는 연락처가 신청 내용과 같지 않습니다.",
    };
  }
  const viewToken = signViewToken(key, r.view.refNo, r.view.accessEpoch, new Date(Date.now() + VIEW_TTL_RECOVERY_MS));
  return { ok: true, viewToken, refNo: r.view.refNo };
}

async function viewTarget(raw: unknown): Promise<{ view: ApplicationView } | { expired: true } | null> {
  const key = linkKeyFromEnv(process.env).key;
  if (!key) return null;
  const t = parseViewToken(raw, new Date());
  if (!t) return null;
  if (t.expired) return { expired: true };
  const { svc } = await ctx();
  const v = await svc.getByRefNo(t.refNo);
  if (!v || !viewMacMatches(key, t, v.accessEpoch)) return null;
  return { view: v };
}

/** 보기 링크에서의 견적 동의 (규칙은 웹·카카오와 같다) */
export async function agreeByViewLink(raw: string, estimateVersion: number): Promise<{ ok: boolean; message: string }> {
  const r = await viewTarget(String(raw));
  if (!r) return { ok: false, message: "링크가 올바르지 않습니다." };
  if ("expired" in r) return { ok: false, message: "링크의 기한이 지났습니다. 카카오톡 채널의 [내 신청] 을 다시 눌러 주세요." };
  const { svc } = await ctx();
  const res = await svc.agreeEstimateById(r.view.id, Number(estimateVersion), "link");
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, message: res.already ? "이미 이 견적에 동의하셨습니다." : "견적에 동의했습니다. 대표가 배송일을 고르면 카카오톡으로 알려 드립니다. 그 날을 이 화면에서 확정해 주세요." };
}

/**
 * /my 의 '카카오톡 연결': 6자리 코드 (10분, 한 번). 채널에서 [신청 연결] 을 누르고 입력한다.
 * ① 개인정보 동의가 예전 판이면(카카오 채널 식별값이 없던 판) 코드를 내기 전에 지금의 판에 동의를 받는다:
 *   seenPrivacyVersion = 고객이 화면에서 읽고 체크한 판. 없으면 needConsent (화면이 문구와 체크를 보여 준다)
 */
export async function issueKakaoLinkCode(
  token: string,
  seenPrivacyVersion?: string,
): Promise<{ ok: true; code: string; minutes: number } | { ok: false; message: string; needConsent?: boolean }> {
  if (!linkKeyFromEnv(process.env).key) return { ok: false, message: "지금은 카카오톡 연결을 쓸 수 없습니다." };
  const { svc, db } = await ctx();
  const customerToken = await customerTokenForAction(token);
  const v = await svc.getForCustomer(customerToken);
  if (!v) return { ok: false, message: "링크가 올바르지 않습니다." };
  if (v.status === "cancelled" || v.status === "rejected" || v.status === "completed") return { ok: false, message: "끝난 신청은 연결할 수 없습니다." };
  if (v.consent.privacy?.version !== svc.consentDocs().privacy.version) {
    if (typeof seenPrivacyVersion !== "string" || seenPrivacyVersion === "") {
      return { ok: false, needConsent: true, message: "카카오톡과 잇기 전에 바뀐 개인정보 동의 문구를 읽고 동의해 주세요." };
    }
    const r = await svc.renewPrivacyConsent(customerToken, seenPrivacyVersion, "kakao_link");
    if (!r.ok) return { ok: false, needConsent: true, message: r.message };
  }
  const r = await issueLinkCode(db, v.id, new Date());
  return { ok: true, code: r.code, minutes: 10 };
}

/**
 * 봇 버튼(/my#e=…)으로 연 로그인 화면. 원래 /my 링크(#t=)로 본인 확인이 성공한 뒤에만
 * 그 신청을 토큰의 카카오 사용자와 잇는다. 토큰만으로는 신청을 보여 주지 않는다.
 */
export async function linkMineByEntry(
  token: string,
  entryToken: string,
  seenPrivacyVersion?: string,
): Promise<{ ok: boolean; message: string; needConsent?: boolean }> {
  const key = linkKeyFromEnv(process.env).key;
  if (!key) return { ok: false, message: "지금은 카카오톡 연결을 쓸 수 없습니다." };
  if (typeof entryToken !== "string" || entryToken.length > 200) return { ok: false, message: "연결 토큰이 올바르지 않습니다. 채널에서 다시 눌러 주세요." };
  const { svc, db, consent } = await ctx();
  const given = await customerTokenForAction(token);
  const m = /(?:^|[#&])t=([A-Za-z0-9_-]+)(?:&|$)/.exec(given);
  const customerToken = m?.[1] ?? given;
  let v = await svc.getForCustomer(customerToken);
  // 번호·연락처로 본인 확인해 이 기기에 기억한 신청도 1탭으로 잇는다 (카카오 연결도 보기 링크만 주므로 같은 권한)
  const device = !v && token === REMEMBERED_TOKEN ? await svc.getForDeviceToken(customerToken) : null;
  if (device) {
    if (device.status === "cancelled" || device.status === "rejected" || device.status === "completed") return { ok: false, message: "끝난 신청은 연결할 수 없습니다." };
    // 바뀐 동의를 받는 일은 원래 링크로만 (보기 전용 token 으로는 신청을 바꾸지 않는다)
    if (device.consent.privacy?.version !== consent.privacy.version) {
      return { ok: false, message: "개인정보 동의 문구가 바뀌어, 처음 받은 내 신청 링크로 연결해 주세요." };
    }
    v = device;
  }
  if (!v) return { ok: false, message: "링크가 올바르지 않습니다. 신청할 때 받은 내 신청 링크를 입력해 주세요." };
  if (v.status === "cancelled" || v.status === "rejected" || v.status === "completed") return { ok: false, message: "끝난 신청은 연결할 수 없습니다." };
  if (v.consent.privacy?.version !== consent.privacy.version) {
    if (typeof seenPrivacyVersion !== "string" || seenPrivacyVersion === "") {
      return { ok: false, needConsent: true, message: "카카오톡과 잇기 전에 바뀐 개인정보 동의 문구를 읽고 동의해 주세요." };
    }
    const renewed = await svc.renewPrivacyConsent(customerToken, seenPrivacyVersion, "kakao_entry");
    if (!renewed.ok) return { ok: false, needConsent: true, message: renewed.message };
    v = (await svc.getForCustomer(customerToken)) ?? v;
  }
  const r = await redeemEntryTokenForApplication(db, entryToken, key, v.id, v.consent.privacy?.version ?? null, new Date(), consent.privacy.version);
  if (!r.ok) {
    const message =
      r.reason === "EXPIRED" || r.reason === "USED"
        ? "연결 토큰의 시간이 지났거나 이미 썼습니다. 채널의 [내 신청] 을 다시 눌러 주세요."
        : r.reason === "TAKEN"
          ? "이 신청은 이미 다른 카카오톡과 이어져 있습니다. 담당자가 확인 후 안내드리겠습니다."
          : r.reason === "NEED_CONSENT"
            ? "카카오톡과 잇기 전에 개인정보 동의 문구를 읽고 동의해 주세요."
            : "연결 토큰이 올바르지 않습니다. 채널에서 다시 눌러 주세요.";
    return { ok: false, message, needConsent: r.reason === "NEED_CONSENT" };
  }
  if (!r.already) await svc.logEvent(v.id, "customer", "kakao_linked", { via: "signed_entry" });
  await rememberCustomerToken(customerToken).catch(() => {});
  return { ok: true, message: r.already ? "이미 이 카카오톡과 연결된 신청입니다." : "카카오톡과 연결했습니다." };
}

/** 카카오톡 연결 해제 (원래 링크로만) */
export async function unlinkKakaoMine(token: string): Promise<{ ok: boolean; message: string }> {
  const { svc, db } = await ctx();
  const v = await svc.getForCustomer(await customerTokenForAction(token));
  if (!v) return { ok: false, message: "링크가 올바르지 않습니다." };
  const done = await unlinkKakao(db, v.id);
  if (done) await svc.logEvent(v.id, "customer", "kakao_unlinked", {});
  return { ok: true, message: done ? "카카오톡 연결을 해제했습니다." : "연결된 카카오톡이 없습니다." };
}

/** /my 의 종료 선택. 대표 확정 전까지 고객이 다시 고를 수 있다 (view 링크에서는 받지 않는다) */
export async function chooseRentalEndMine(
  token: string,
  input: {
    choice: FormDataEntryValue | null;
    note: FormDataEntryValue | null;
    fromAddress: FormDataEntryValue | null;
    fromBuilding: FormDataEntryValue | null;
    fromRoom: FormDataEntryValue | null;
    toAddress: FormDataEntryValue | null;
    toBuilding: FormDataEntryValue | null;
    toRoom: FormDataEntryValue | null;
  },
): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const raw = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v : ""]));
  const res = await svc.chooseRentalEnd(await customerTokenForAction(token), raw);
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, message: "종료 선택을 보냈습니다. 대표가 확인하고 확정하면 카카오톡으로 알려 드립니다." };
}

async function toMyView(v: ApplicationView, mode: "full" | "view", inquiries: { at: Date; message: string }[]): Promise<MyView> {
  const opts = loadOptions();
  const { db, consent } = await ctx();
  const p = v.payment;
  const openProposal = v.proposal && v.status !== "cancelled" && v.status !== "rejected" && v.status !== "completed" && !v.cancelRequested ? v.proposal : null;
  const terms = openProposal && !openProposal.declined ? await loadTerms(db) : null;
  const showPay = p.status !== "none" && p.amount !== null;
  // 계좌는 입금 대기일 때만 (설정이 비면 "계좌는 별도 안내")
  const bank = showPay && v.stage === "payment_awaiting" ? await loadBank(db) : null;
  const deliveryEstimate =
    v.status === "approved" && v.approved
      ? await customerRouteEstimate(db, v.id, v.approved.deliveryDate, todayIn(opts.delivery.timeZone, new Date()))
      : null;
  return {
    mode,
    refNo: v.refNo,
    stage: v.stage,
    stageLabel: FLOW_LABEL_CUSTOMER[v.stage],
    locked: lockedAfterPayment({ paymentStatus: p.status, deliveredAt: v.deliveredAt }),
    payment: showPay
      ? {
          amount: p.amount!,
          dueDate: p.dueDate,
          bank: bank ? bankLine(bank) : null,
          // 해외 송금(한국의 은행에서): 설정에 영문 은행 이름·SWIFT·지점 번호가 있을 때만
          overseas: bank ? overseasRemit(bank) : null,
          paidOn: p.paid?.on ?? null,
          paidAmount: p.paid?.amount ?? null,
          refundAmount: p.refundAmount,
          refundDone: p.status === "refunded",
        }
      : null,
    cancelFeeAmount: v.cancelFeeAmount,
    kakaoLinked: v.kakaoLinked,
    kakaoAvailable: linkKeyFromEnv(process.env).key !== null,
    privacyConsentCurrent: v.consent.privacy?.version === (await ctx()).consent.privacy.version,
    status: v.status,
    changeRequested: v.changeRequested,
    cancelRequested: v.cancelRequested,
    cancelFee: v.cancelFee,
    approvedOnce: v.approved !== null,
    // 거절 코멘트는 고객에게 보여 주기 위한 것 (대표 메모·할인 판단은 보이지 않음)
    rejectComment: v.status === "rejected" ? v.rejectComment : null,
    version: v.version,
    // 보기 링크에는 신청서의 값(주소·연락처 등)을 보내지 않는다 (고치는 화면은 원래 링크에서만)
    values: mode === "full" ? dataToRaw(v.data) : ({} as ReturnType<typeof dataToRaw>),
    rangeStart: v.data.rangeStart,
    rangeEnd: v.data.rangeEnd,
    rentalTerm: v.data.rentalTerm ? labelOf(opts.rentalTerms, v.data.rentalTerm) : "",
    candidates: v.data.deliveryCandidates.map((c) => candidateText(c, opts.timeSlots)),
    legacy: legacyOptional(v.data),
    estimateStage: estimateStage(v),
    estimate: v.estimate
      ? {
          version: v.estimate.version,
          lines: v.estimate.lines.map((l: EstimateLine) => ({ label: l.label, amount: l.amount })),
          taxRate: v.estimate.taxRate,
          subtotal: v.estimate.subtotal,
          tax: v.estimate.tax,
          total: v.estimate.total,
          stale: v.estimate.stale,
          agreedAt: v.estimate.agreedVersion === v.estimate.version && v.estimate.agreedAt ? jst(v.estimate.agreedAt) : null,
        }
      : null,
    inquiries: inquiries.map((q) => ({ at: jst(q.at), message: q.message })),
    proposal: openProposal
      ? {
          seq: openProposal.seq,
          deliveryDate: openProposal.deliveryDate,
          timeSlot: labelOf(opts.timeSlots, openProposal.timeSlotId),
          fit: openProposal.fit,
          reschedule: v.status === "approved",
          declined: openProposal.declined ? { at: jst(openProposal.declined.at), message: openProposal.declined.message } : null,
        }
      : null,
    terms: terms ? { version: terms.version, title: terms.title, items: terms.items } : null,
    calendarConsentCurrent: v.consent.calendar?.version === consent.calendar.version,
    agreedCancelFee: v.confirmTerms
      ? {
          fee: v.confirmTerms.cancelFeeYen,
          taxExcluded: v.confirmTerms.feeTaxExcluded,
          charged: taxIncludedFee(v.confirmTerms.cancelFeeYen, v.confirmTerms.feeTaxExcluded, (await loadPrices(db)).taxRatePercent),
        }
      : null,
    pickup: v.status === "approved" || v.status === "completed" ? v.pickup : null,
    deliveryEstimate,
    endChoice:
      (v.status === "approved" || v.status === "completed") && v.endChoice
        ? {
            seq: v.endChoice.seq,
            status: v.endChoice.status,
            choice: v.endChoice.choice,
            note: v.endChoice.note,
            move: v.endChoice.move,
            requestedAt: jst(v.endChoice.requestedAt),
            decidedAt: v.endChoice.decidedAt ? jst(v.endChoice.decidedAt) : null,
            decisionNote: v.endChoice.decisionNote,
          }
        : null,
    agreedTerms: v.confirmTerms ? { version: v.confirmTerms.version, at: jst(v.confirmTerms.at), items: v.confirmTerms.items } : null,
    // 고객에게는 날짜·시간대만 보여 준다 (대표 메모·할인 판단은 보이지 않음)
    approved: v.approved && v.status === "approved"
      ? { deliveryDate: v.approved.deliveryDate, timeSlot: labelOf(opts.timeSlots, v.approved.timeSlotId) }
      : null,
  };
}

export async function updateMine(prev: FormState, fd: FormData): Promise<FormState> {
  const { svc } = await ctx();
  const token = await customerTokenForAction(String(fd.get("$token") ?? ""));
  const version = Number(fd.get("$version"));
  const raw = formToRaw(fd);
  const res = await svc.updateByCustomer(token, raw, version);
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message, errors: res.errors, values: raw };
  return { seq: prev.seq + 1, ok: true, message: "저장했습니다.", values: dataToRaw(res.view.data), version: res.view.version };
}

export async function cancelMine(token: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const customerToken = await customerTokenForAction(token);
  const res = await svc.cancelByCustomer(customerToken);
  if (!res.ok) return { ok: false, message: res.message };
  const v = await svc.getForCustomer(customerToken);
  return v?.status === "cancelled"
    ? { ok: true, message: "취소했습니다. 취소 수수료는 없습니다." }
    : { ok: true, message: "취소를 요청했습니다. 대표가 확인하면 취소가 확정됩니다." };
}

/** 승인 후의 취소 요청을 거둔다 (정해진 배송 일정은 그대로) */
export async function withdrawCancelMine(token: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.withdrawCancelRequest(await customerTokenForAction(token));
  return res.ok
    ? { ok: true, message: "취소 요청을 거뒀습니다. 정해진 배송 일정은 그대로입니다." }
    : { ok: false, message: res.message };
}

/** 견적에 동의 (본 견적의 version 을 함께 보낸다: 그사이 대표가 고쳤으면 거절) */
export async function agreeMine(token: string, estimateVersion: number): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.agreeEstimate(await customerTokenForAction(token), Number(estimateVersion));
  return res.ok ? { ok: true, message: "견적에 동의했습니다. 대표가 배송일을 고르면 카카오톡으로 알려 드립니다. 그 날을 이 화면에서 확정해 주세요." } : { ok: false, message: res.message };
}

/** 견적에 문의 남기기 (대표가 카카오톡으로 답한다) */
export async function inquireMine(token: string, message: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.inquireEstimate(await customerTokenForAction(token), typeof message === "string" ? message.slice(0, 2000) : "");
  return res.ok ? { ok: true, message: "문의를 보냈습니다. 대표가 카카오톡으로 답해 드립니다." } : { ok: false, message: res.message };
}

export type ConfirmArgs = { seq: number; termsVersion: string; agreed: boolean; calendarConsentVersion?: string };

const confirmInput = (a: ConfirmArgs) => ({
  seq: Number(a?.seq),
  termsVersion: String(a?.termsVersion ?? ""),
  // 체크는 서버도 본다 (true 만)
  agreed: a?.agreed === true,
  calendarConsentVersion: typeof a?.calendarConsentVersion === "string" ? a.calendarConsentVersion : undefined,
});
const CONFIRMED_MSG = "배송일을 확정했습니다. 입금 안내를 확인해 주세요.";

/** 대표가 고른 배송일을 확정 (원래 링크). 조건에 동의 체크가 없으면 서버가 거절한다 */
export async function confirmMine(token: string, a: ConfirmArgs): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.confirmByCustomer(await customerTokenForAction(token), confirmInput(a));
  return res.ok ? { ok: true, message: CONFIRMED_MSG } : { ok: false, message: res.message };
}

/** 보기 링크(카카오)에서의 확정 */
export async function confirmByViewLink(raw: string, a: ConfirmArgs): Promise<{ ok: boolean; message: string }> {
  const r = await viewTarget(String(raw));
  if (!r) return { ok: false, message: "링크가 올바르지 않습니다." };
  if ("expired" in r) return { ok: false, message: "링크의 기한이 지났습니다. 카카오톡 채널의 [내 신청] 을 다시 눌러 주세요." };
  const { svc } = await ctx();
  const res = await svc.confirmById(r.view.id, confirmInput(a));
  return res.ok ? { ok: true, message: CONFIRMED_MSG } : { ok: false, message: res.message };
}

const DECLINED_MSG = "보내 주신 내용을 대표에게 전했습니다. 새 날을 고르면 다시 알려 드립니다.";

/** 고른 날이 어려울 때 다른 날을 요청 (원래 링크) */
export async function declineMine(token: string, seq: number, message: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.declineByCustomer(await customerTokenForAction(token), Number(seq), typeof message === "string" ? message.slice(0, 2000) : "");
  return res.ok ? { ok: true, message: DECLINED_MSG } : { ok: false, message: res.message };
}

export async function declineByViewLink(raw: string, seq: number, message: string): Promise<{ ok: boolean; message: string }> {
  const r = await viewTarget(String(raw));
  if (!r) return { ok: false, message: "링크가 올바르지 않습니다." };
  if ("expired" in r) return { ok: false, message: "링크의 기한이 지났습니다. 카카오톡 채널의 [내 신청] 을 다시 눌러 주세요." };
  const { svc } = await ctx();
  const res = await svc.declineById(r.view.id, Number(seq), typeof message === "string" ? message.slice(0, 2000) : "");
  return res.ok ? { ok: true, message: DECLINED_MSG } : { ok: false, message: res.message };
}
