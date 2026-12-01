import { randomInt } from "node:crypto";

/**
 * 거래의 단계 (feat/kakao-flow). 진실은 applications 의 열(status·견적·payment_status·delivered_at)이고, 단계는 그 읽는 법이다.
 *
 *   카톡 상담 → 신청 → 견적 발행 → 견적 동의 → 대표가 배송일 제안 → 고객이 확정(캘린더) → 입금 대기 → 입금 확인 → 납품 완료 → 거래 완료
 *
 * - feat/confirm-flow: 대표의 '승인' = 배송일 제안 (date_proposed). 고객이 /my 에서 조건에 동의하고 확정해야 확정 (approved).
 *   고객이 다른 날을 바라면 date_declined (대표가 다시 제안). 확정하면 payment_status = awaiting (입금 대기)
 * - 견적에 동의한 뒤에만 제안할 수 있다 (estimateStage)
 * - 입금 확인은 대표가 관리 화면에서만 (금액·날짜). 납품 완료는 입금 확인 뒤에만 (선불만). 거래 완료는 대표가 누른다
 * - 예전에 승인된 신청(입금 흐름 전, payment_status = none)은 '배송일 확정' 그대로 (입금·납품 버튼은 나오지 않는다)
 */
export type FlowStage =
  | "estimate_draft"
  | "estimate_awaiting"
  | "agreed"
  | "date_proposed"
  | "date_declined"
  | "pending"
  | "payment_awaiting"
  | "paid"
  | "delivered"
  | "approved_legacy"
  | "completed"
  | "cancel_requested"
  | "cancelled"
  | "rejected";

export type PaymentStatus = "none" | "awaiting" | "confirmed" | "refund_pending" | "refunded";

export type FlowInput = {
  status: "pending" | "approved" | "cancelled" | "rejected" | "completed";
  cancelRequested: boolean;
  estimateStage: "none" | "draft" | "awaiting" | "agreed";
  paymentStatus: PaymentStatus;
  deliveredAt: Date | null;
  /** 대표가 고른 배송일이 고객의 확정을 기다리는가 (declined = 고객이 다른 날을 바람) */
  proposal?: "none" | "proposed" | "declined";
};

export function flowStage(v: FlowInput): FlowStage {
  if (v.status === "cancelled") return "cancelled";
  if (v.status === "rejected") return "rejected";
  if (v.status === "completed") return "completed";
  if (v.cancelRequested) return "cancel_requested";
  if (v.status === "approved") {
    if (v.deliveredAt) return "delivered";
    if (v.paymentStatus === "confirmed") return "paid";
    if (v.paymentStatus === "awaiting") return "payment_awaiting";
    return "approved_legacy";
  }
  if (v.proposal === "proposed") return "date_proposed";
  if (v.proposal === "declined") return "date_declined";
  if (v.estimateStage === "draft") return "estimate_draft";
  if (v.estimateStage === "awaiting") return "estimate_awaiting";
  if (v.estimateStage === "agreed") return "agreed";
  return "pending";
}

/** 대표·시트가 보는 단계의 이름 (한국어) */
export const FLOW_LABEL: Record<FlowStage, string> = {
  estimate_draft: "견적 작성 대기",
  estimate_awaiting: "견적 확인 대기",
  agreed: "배송일 확정 대기",
  date_proposed: "고객 확정 대기",
  date_declined: "고객이 다른 날 희망",
  pending: "승인 대기",
  payment_awaiting: "입금 대기",
  paid: "입금 확인",
  delivered: "납품 완료",
  approved_legacy: "배송일 확정",
  completed: "거래 완료",
  cancel_requested: "취소 요청",
  cancelled: "취소됨",
  rejected: "거절됨",
};

/** 고객이 보는 단계의 이름 */
export const FLOW_LABEL_CUSTOMER: Record<FlowStage, string> = {
  estimate_draft: "견적 준비 중",
  estimate_awaiting: "견적 확인 대기",
  agreed: "배송일 확정 대기",
  date_proposed: "배송일 확인 요청",
  date_declined: "다른 날 조정 중",
  pending: "확인 중",
  payment_awaiting: "입금 대기",
  paid: "입금 확인",
  delivered: "납품 완료",
  approved_legacy: "배송일 확정",
  completed: "거래 완료",
  cancel_requested: "취소 요청 확인 중",
  cancelled: "취소됨",
  rejected: "접수 불가",
};

/** 입금 확인 뒤(또는 납품 뒤)에는 고객이 /my 에서 내용을 바꿀 수 없다 (오너 결정: 카톡 상담으로) */
export function lockedAfterPayment(v: { paymentStatus: PaymentStatus; deliveredAt: Date | null }): boolean {
  return v.paymentStatus === "confirmed" || v.paymentStatus === "refund_pending" || v.paymentStatus === "refunded" || v.deliveredAt !== null;
}

// ───────── 신청 번호 ─────────

/** 헷갈리는 글자(0 O 1 I L)를 뺀 31자 */
export const REF_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const REF_RE = /^CC[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

export function newRefNo(): string {
  let s = "CC";
  for (let i = 0; i < 6; i++) s += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return s;
}

/** 사람이 친 번호를 같은 모양으로 (공백·하이픈을 빼고 대문자). 모양이 아니면 null */
export function normalizeRefNo(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  return REF_RE.test(s) ? s : null;
}

// ───────── 입금 기한 ─────────

/** 입금 기한 = 배송일의 N일 전 (오너 결정: 3일). PAYMENT_DUE_DAYS_BEFORE 로 바꿀 수 있다 (0~30) */
export function paymentDueDaysFromEnv(env: Record<string, string | undefined>): number {
  const v = env.PAYMENT_DUE_DAYS_BEFORE?.trim();
  if (!v) return 3;
  if (!/^\d{1,2}$/.test(v) || Number(v) > 30) throw new Error("PAYMENT_DUE_DAYS_BEFORE 는 0~30 의 정수로 적어 주세요.");
  return Number(v);
}
