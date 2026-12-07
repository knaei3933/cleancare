import type { Db } from "./db";
import type { CalendarEvent, CalendarGateway } from "./calendar/types";
import { CalendarUnavailableError } from "./calendar/types";
import { labelOf, type IntakeOptions } from "./config";
import { hashToken, looksLikeToken, newToken } from "./crypto";
import { agencyNames, partnerNames } from "./agencies";
import { validateApplication, withDataDefaults, type ApplicationData, type FieldErrors, type RawForm } from "./validation";
import { addDays, isIsoDate, todayIn } from "./dates";
import { buildConsentDocs, calendarTemplateOf, CALENDAR_CONTACT_TEMPLATE, CONSENT_FIELDS, type ConsentDocs } from "./consent";
import { loadTerms, taxIncludedFee, type ConfirmTerms } from "./confirm-terms";
import { PARKING_LABEL, SECRET_MASK } from "./validation";
import { RETENTION_OFF, type RetentionPolicy } from "./retention";
import { CANCEL_FEE_NOTICE } from "./cancel-fee";
import { stripControl } from "./text";
import { autoLockText } from "./display";
import { groupCellText } from "./addons";
import { draftEstimate, loadPrices, totalsOf, validateEstimateInput, yen, type EstimateInput, type EstimateLine, type Tier } from "./estimate";
import { flowStage, lockedAfterPayment, newRefNo, type FlowStage, type PaymentStatus } from "./flow";
import { redeemEntryToken } from "./kakao-link";
import { parseRentalEndChoice, validateRentalEndInput, type RentalEndChoiceView } from "./rental-end";
import type { CustomerEvent } from "./customer-events";

/**
 * 상태
 * - pending: 승인 대기 (changeRequested=true 면 승인 후 고객이 바꿔서 재승인 대기)
 * - approved: 배송일 확정
 * - cancelled: 취소됨. 승인 전이면 고객이 바로 취소, 승인 후면 고객의 취소 요청을 대표가 승인해 성립
 * - rejected: 대표가 코멘트를 달아 거절
 * cancelRequested 는 pending/approved 위에 얹히는 표시 (대표가 승인하면 cancelled 로).
 *
 * 취소 규칙 (오너 결정): 대표가 한 번이라도 승인한 신청(approved_at 있음)은 고객이 혼자 취소할 수 없다.
 * - 승인 전: 고객이 바로 취소 (수수료 없음, 캘린더에는 아무것도 없음)
 * - 승인 후: 취소 요청 → 대표 승인 → 일정 삭제. 요청에 cancelFee=true 를 남긴다 (금액은 대표가 따로 연락)
 * - 승인 후의 취소 요청은 대표가 처리하기 전이면 고객이 거둘 수 있다 (일정은 그대로 둔다)
 */
export type Status = "pending" | "approved" | "cancelled" | "rejected" | "completed";
export type CalendarStatus = "none" | "synced" | "error";

export type ApplicationView = {
  id: string;
  status: Status;
  changeRequested: boolean;
  cancelRequested: boolean;
  cancelRequestedAt: Date | null;
  /** 승인 후의 취소 요청이라 취소 수수료가 붙는다는 표시 (취소가 성립한 뒤에도 기록으로 남는다) */
  cancelFee: boolean;
  rejectComment: string | null;
  rejectedAt: Date | null;
  version: number;
  data: ApplicationData;
  /** 대표 메모 (승인 전에도 시트에서 적을 수 있다). 승인하면 approved.adminNote 와 같다 */
  adminNote: string;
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
  /** 동의한 문구의 판과 시각. 동의를 둘로 나누기 전의 신청은 null */
  consent: { privacy: ConsentRecord | null; calendar: ConsentRecord | null };
  /** 견적 동의 없이는 승인할 수 없는 신청 (견적 기능 뒤의 새 신청). 예전 신청은 false — 견적을 내면 그때부터 동의가 필요 */
  estimateRequired: boolean;
  estimate: EstimateView | null;
  /** 짧은 신청 번호 (CC + 6자). 입금자명·채팅에서 쓴다. 비밀이 아니다 */
  refNo: string;
  /** 입금 (feat/kakao-flow). none = 입금 흐름 전 (견적 없이 승인한 예전 신청 등) */
  payment: {
    status: PaymentStatus;
    /** 청구액 = 승인할 때의 견적 합계 */
    amount: number | null;
    dueDate: string | null;
    paid: null | { amount: number; on: string; note: string; confirmedAt: Date };
    refundAmount: number | null;
    refundedAt: Date | null;
  };
  /** 취소 수수료의 금액 (대표가 취소를 승인할 때 넣는다. 0 도 됨) */
  cancelFeeAmount: number | null;
  deliveredAt: Date | null;
  completedAt: Date | null;
  /** 보기 링크(서명)의 세대. 링크를 다시 만들면 올라간다 */
  accessEpoch: number;
  kakaoLinked: boolean;
  /** 화면·시트·카카오에 보이는 단계 */
  stage: FlowStage;
  /** 대표가 고른 배송일 (고객 확정 전). 확정하면 null. 확정된 신청의 날짜를 바꾸는 제안이면 approved 와 함께 있다 */
  proposal: ProposalView | null;
  /** 고객이 확정한 시각. 예전에 대표가 승인만 한 신청은 null (그래도 확정으로 본다) */
  customerConfirmedAt: Date | null;
  /** 고객이 확정할 때 동의한 취소·변경 조건 (그때의 판·문구·수수료) */
  confirmTerms: null | { version: string; at: Date; cancelFeeYen: number; feeTaxExcluded: boolean; items: string[] };
  /**
   * 회수일. manual = 대표가 관리 화면에서 넣은 날 (있으면 이것), 없으면 확정된 배송일 + 렌탈 기간의 어림 (estimate).
   * 배송일·기간이 없으면 null
   */
  pickup: null | { date: string; manual: boolean };
  /** 대표가 11개월 알림을 보냈다는 표시 */
  endContactedAt: Date | null;
  /** 고객이 고른 종료 선택. null = 아직 고르지 않음. requested 만 대표가 승인·거절할 수 있다 */
  endChoice: RentalEndChoiceView | null;
};

/**
 * 제안의 날이 고객의 후보와 어떤가.
 * in = 후보의 날·시간대 그대로 / date_only = 후보의 날이지만 다른 시간대 / outside = 후보 밖의 날 (희망 기간 안) / no_candidates = 후보가 없는 예전 신청
 */
export type CandidateFit = "in" | "date_only" | "outside" | "no_candidates";

export type ProposalView = {
  seq: number;
  deliveryDate: string;
  timeSlotId: string;
  discountApplied: boolean;
  upgradeApplied: boolean;
  fit: CandidateFit;
  proposedAt: Date;
  /** 고객이 이 날을 받지 않고 다른 날을 바람 */
  declined: null | { at: Date; message: string };
};

type ProposalJson = Omit<ProposalView, "proposedAt" | "declined"> & { proposedAt: string; declined: null | { at: string; message: string } };
/** feeTaxExcluded 가 없는 것(세금 표시 전에 확정한 것)은 그때 본 글 그대로 세금 포함으로 읽는다 */
type TermsJson = { cancelFeeYen: number; feeTaxExcluded?: boolean; items: string[] };

/** 제안의 날이 고객의 후보와 맞는가 */
export function candidateFit(candidates: { date: string; slots: string[] }[], date: string, slot: string): CandidateFit {
  if (candidates.length === 0) return "no_candidates";
  const c = candidates.find((x) => x.date === date);
  if (!c) return "outside";
  return c.slots.includes(slot) ? "in" : "date_only";
}

export type ConsentRecord = { version: string; at: Date };

export type EstimateView = {
  version: number;
  tier: Tier;
  lines: EstimateLine[];
  taxRate: number;
  subtotal: number;
  tax: number;
  total: number;
  /** 고객이 신청 내용을 바꿔 대표가 견적을 다시 봐야 함 (동의할 수 없다) */
  stale: boolean;
  issuedAt: Date;
  /** 고객이 동의한 견적의 version 과 시각. 지금 version 과 같을 때만 "동의함" */
  agreedVersion: number | null;
  agreedAt: Date | null;
};

/**
 * 견적 단계 (승인 대기 중의 신청에서만 뜻이 있다)
 * - none: 견적이 필요 없는 예전 신청 (견적도 없음)
 * - draft: 대표가 견적을 만들어야 함 (없음, 또는 고객이 내용을 바꿔 다시 봐야 함)
 * - awaiting: 고객의 동의를 기다림
 * - agreed: 고객이 지금 견적에 동의함 → 대표가 승인할 수 있다
 */
export type EstimateStage = "none" | "draft" | "awaiting" | "agreed";
export function estimateStage(v: Pick<ApplicationView, "estimate" | "estimateRequired">): EstimateStage {
  const e = v.estimate;
  if (!e) return v.estimateRequired ? "draft" : "none";
  if (e.stale) return "draft";
  return e.agreedVersion === e.version ? "agreed" : "awaiting";
}

export type HistoryEntry = {
  at: Date;
  actor: "customer" | "admin" | "system";
  action: string;
  detail: { changes?: Record<string, { from: unknown; to: unknown }>; [k: string]: unknown };
};

/** 누가 어디서 한 일인지 (기록용). sheet = 스프레드시트에서 고친 것을 동기화가 앱의 같은 처리로 넣었다 */
export type ActionMeta = { via?: "app" | "sheet" };

export type ApproveInput = {
  expectedVersion: number;
  deliveryDate: string;
  timeSlotId: string | null;
  discountApplied: boolean;
  upgradeApplied: boolean;
  adminNote: string;
};

/** 고객의 확정 (본 제안 번호 · 본 조건의 판 · 동의 체크 · (예전 판이면) ② 캘린더 동의의 지금 판) */
export type ConfirmInput = { seq: number; termsVersion: string; agreed: boolean; calendarConsentVersion?: string };

export type FailCode =
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "INVALID"
  | "CLOSED"
  | "NOT_PENDING"
  | "CANCEL_REQUESTED"
  | "NO_CANCEL_REQUEST"
  | "RATE_LIMITED"
  | "NOTE_CONFLICT"
  | "ESTIMATE_REQUIRED"
  | "ESTIMATE_CONFLICT"
  | "NOT_AWAITING_PAYMENT"
  | "NOT_PAID"
  | "NOT_DELIVERED"
  | "NOT_REFUND_PENDING"
  | "LOCKED"
  | "NO_PROPOSAL"
  | "PROPOSAL_CONFLICT"
  | "TERMS_REQUIRED";
export type Fail = { ok: false; code: FailCode; message: string; errors?: FieldErrors };

export const CHANGE_MARK = "[변경 요청·재승인 대기]";
export const CANCEL_MARK = "[취소 요청·확인 대기]";
export const UNPAID_MARK = "[미입금]";

export { CANCEL_FEE_NOTICE };

type Row = {
  id: string;
  status: Status;
  change_requested: boolean;
  cancel_requested: boolean;
  cancel_requested_at: Date | null;
  cancel_fee: boolean;
  reject_comment: string | null;
  rejected_at: Date | null;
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
  calendar_version: number | null;
  created_at: Date;
  updated_at: Date;
  consent_privacy_version: string | null;
  consent_privacy_at: Date | null;
  consent_calendar_version: string | null;
  consent_calendar_at: Date | null;
  estimate_required: boolean;
  estimate: EstimateJson | null;
  ref_no: string | null;
  payment_status: PaymentStatus;
  payment_amount: number | null;
  payment_due_date: string | null;
  paid_amount: number | null;
  paid_on: string | null;
  paid_note: string | null;
  payment_confirmed_at: Date | null;
  delivered_at: Date | null;
  completed_at: Date | null;
  cancel_fee_amount: number | null;
  refund_amount: number | null;
  refunded_at: Date | null;
  access_epoch: number;
  kakao_linked: boolean;
  date_proposal: ProposalJson | null;
  proposal_seq: number;
  customer_confirmed_at: Date | null;
  confirm_terms_version: string | null;
  confirm_terms_at: Date | null;
  confirm_terms: TermsJson | null;
  pickup_date: string | null;
  end_choice: unknown;
  end_choice_seq: number;
  end_contacted_at: Date | null;
};

type EstimateJson = Omit<EstimateView, "issuedAt" | "agreedAt"> & { issuedAt: string; agreedAt: string | null };

const COLS = `id, status, change_requested, cancel_requested, cancel_requested_at, cancel_fee, reject_comment, rejected_at, version, data,
  range_start::text as range_start, range_end::text as range_end,
  approved_delivery_date::text as approved_delivery_date, approved_time_slot, discount_applied, upgrade_applied, admin_note,
  approved_at, cancelled_at, admin_attention, calendar_status, calendar_error, calendar_version, created_at, updated_at,
  consent_privacy_version, consent_privacy_at, consent_calendar_version, consent_calendar_at, estimate_required,
  (select jsonb_build_object('version', e.version, 'tier', e.tier, 'lines', e.lines, 'taxRate', e.tax_rate, 'subtotal', e.subtotal,
     'tax', e.tax, 'total', e.total, 'stale', e.stale, 'issuedAt', e.issued_at, 'agreedVersion', e.agreed_version, 'agreedAt', e.agreed_at)
   from application_estimates e where e.application_id = applications.id) as estimate,
  ref_no, payment_status, payment_amount, payment_due_date::text as payment_due_date, paid_amount, paid_on::text as paid_on, paid_note,
  payment_confirmed_at, delivered_at, completed_at, cancel_fee_amount, refund_amount, refunded_at, access_epoch,
  exists (select 1 from kakao_links k where k.application_id = applications.id) as kakao_linked,
  date_proposal, proposal_seq, customer_confirmed_at, confirm_terms_version, confirm_terms_at, confirm_terms,
  pickup_date::text as pickup_date, end_choice, end_choice_seq, end_contacted_at`;

function toProposal(j: ProposalJson | null): ProposalView | null {
  if (!j) return null;
  return { ...j, proposedAt: new Date(j.proposedAt), declined: j.declined ? { at: new Date(j.declined.at), message: j.declined.message } : null };
}

function toEstimate(j: EstimateJson | null): EstimateView | null {
  if (!j) return null;
  return { ...j, issuedAt: new Date(j.issuedAt), agreedAt: j.agreedAt ? new Date(j.agreedAt) : null };
}

/**
 * 예전(직전 버전) 시간대 id 와 그 시작 시각. 지금 설정에 없는 id 는 migrateLegacyTimeSlots 가
 * 시작 시각으로 옮긴다: 13시 전 → am(8–13), 13시부터 → pm(13–19). 모르는 id 는 시간대 없음(종일).
 */
const LEGACY_SLOT_STARTS: Record<string, string> = { pm1: "12:00", pm2: "15:00", eve: "18:00" };

/** Google 캘린더 설명의 길이 (API 의 한도 8,192자보다 조금 작게) */
export const CALENDAR_DESCRIPTION_MAX = 8000;
/** 캘린더 제목의 길이 (휴대폰 달력에서 읽을 만큼) */
export const CALENDAR_TITLE_MAX = 80;
/** 현관 비밀번호를 캘린더에 넣어도 되는 ② 의 첫 틀 번호 */
const CALENDAR_DOOR_TEMPLATE = 3;

const clip = (t: string, n: number) => (Array.from(t).length <= n ? t : `${Array.from(t).slice(0, n - 1).join("")}…`);

/**
 * 제목에 넣는 지역: 주소에서 도·도·부·현을 떼고 첫 시·구·정·촌까지 (예: 東京都新宿区西新宿1-2-3 → 新宿区, 大阪府大阪市北区… → 大阪市).
 * 모르는 모양이면 앞의 8자. 비면 ""
 */
export function areaOf(addressJa: string): string {
  const a = addressJa.trim().replace(/^(東京都|北海道|京都府|大阪府|.{2,3}県)/, "");
  if (!a) return "";
  // 市·区를 먼저 (東村山市 이 '東村' 으로 잘리지 않게), 없으면 町·村 (郡 ○○町 등)
  const m = /^(.{1,8}?[市区])/.exec(a) ?? /^(.{1,10}?[町村])/.exec(a);
  return m ? m[1] : clip(a, 8);
}

/** 회수 예정일 = 배송일 + 렌탈 기간 (기간 id 가 "<n>y" 일 때만. 예전 신청·모르는 기간은 null) */
export function pickupDate(deliveryDate: string, term: string): string | null {
  const m = /^(\d{1,2})y$/.exec(term);
  if (!m || !isIsoDate(deliveryDate)) return null;
  const [y, mo, d] = deliveryDate.split("-").map(Number);
  const t = new Date(Date.UTC(y + Number(m[1]), mo - 1, d));
  // 2/29 + 1년 → 3/1 이 되지 않게 그 달의 끝으로
  if (t.getUTCMonth() !== mo - 1) t.setUTCDate(0);
  return t.toISOString().slice(0, 10);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SYNC_ROUNDS = 5;

const CLOSED_MSG: Record<"cancelled" | "rejected" | "completed", string> = {
  cancelled: "취소된 신청입니다. 다시 신청하려면 새 신청서를 써 주세요.",
  rejected: "대표가 거절한 신청입니다. 내용을 확인한 뒤 새로 신청해 주세요.",
  completed: "거래가 끝난 신청입니다. 궁금한 점은 카카오톡으로 문의해 주세요.",
};
const LOCKED_MSG = "입금이 확인된 신청은 이 화면에서 바꿀 수 없습니다. 바꿀 내용은 카카오톡 상담으로 알려 주세요.";

function toView(r: Row): ApplicationView {
  return {
    id: r.id,
    status: r.status,
    changeRequested: r.change_requested,
    cancelRequested: r.cancel_requested,
    cancelRequestedAt: r.cancel_requested_at,
    cancelFee: r.cancel_fee,
    rejectComment: r.reject_comment,
    rejectedAt: r.rejected_at,
    version: r.version,
    data: withDataDefaults(r.data),
    adminNote: r.admin_note ?? "",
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
    consent: {
      privacy: r.consent_privacy_version && r.consent_privacy_at ? { version: r.consent_privacy_version, at: r.consent_privacy_at } : null,
      calendar: r.consent_calendar_version && r.consent_calendar_at ? { version: r.consent_calendar_version, at: r.consent_calendar_at } : null,
    },
    estimateRequired: r.estimate_required,
    estimate: toEstimate(r.estimate),
    refNo: r.ref_no ?? "",
    payment: {
      status: r.payment_status,
      amount: r.payment_amount,
      dueDate: r.payment_due_date,
      paid:
        r.paid_amount !== null && r.paid_on && r.payment_confirmed_at
          ? { amount: r.paid_amount, on: r.paid_on, note: r.paid_note ?? "", confirmedAt: r.payment_confirmed_at }
          : null,
      refundAmount: r.refund_amount,
      refundedAt: r.refunded_at,
    },
    cancelFeeAmount: r.cancel_fee_amount,
    deliveredAt: r.delivered_at,
    completedAt: r.completed_at,
    accessEpoch: r.access_epoch,
    kakaoLinked: r.kakao_linked,
    stage: flowStage({
      status: r.status,
      cancelRequested: r.cancel_requested,
      estimateStage: estimateStage({ estimate: toEstimate(r.estimate), estimateRequired: r.estimate_required }),
      paymentStatus: r.payment_status,
      deliveredAt: r.delivered_at,
      proposal: r.date_proposal ? (r.date_proposal.declined ? "declined" : "proposed") : "none",
    }),
    proposal: toProposal(r.date_proposal),
    customerConfirmedAt: r.customer_confirmed_at,
    confirmTerms:
      r.confirm_terms_version && r.confirm_terms_at && r.confirm_terms
        ? {
            version: r.confirm_terms_version,
            at: r.confirm_terms_at,
            cancelFeeYen: r.confirm_terms.cancelFeeYen,
            feeTaxExcluded: r.confirm_terms.feeTaxExcluded ?? false,
            items: r.confirm_terms.items,
          }
        : null,
    pickup: r.pickup_date
      ? { date: r.pickup_date, manual: true }
        : r.approved_delivery_date
          ? (() => {
              const d = pickupDate(r.approved_delivery_date, withDataDefaults(r.data).rentalTerm);
              return d ? { date: d, manual: false } : null;
            })()
          : null,
    endContactedAt: r.end_contacted_at,
    endChoice: parseRentalEndChoice(r.end_choice),
  };
}

const CONSENT_CHANGED = "동의 문구가 바뀌었습니다. 새로고침한 뒤 문구를 다시 읽고 동의해 주세요.";

/** 고객이 본 동의 문구의 판이 지금의 판과 같은지 (체크 자체는 validateApplication 이 본다) */
function consentVersionErrors(raw: RawForm, docs: ConsentDocs): FieldErrors {
  const e: FieldErrors = {};
  for (const kind of ["privacy", "calendar"] as const) {
    const f = CONSENT_FIELDS[kind];
    const seen = raw[f.version];
    if ((Array.isArray(seen) ? seen[0] : seen) !== docs[kind].version) e[f.check] = CONSENT_CHANGED;
  }
  return e;
}

function diff(a: ApplicationData, b: ApplicationData) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(b) as (keyof ApplicationData)[]) {
    // 값 규칙의 표시(addonPricing)는 고객이 바꾼 내용이 아니다 (이것만 다르면 저장하지 않는다 → 승인된 신청이 그대로)
    if (k === "addonPricing") continue;
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) changes[k] = { from: a[k], to: b[k] };
  }
  // 현관 비밀번호는 비밀 값: 기록에는 바뀐 것만 (값은 남기지 않는다)
  if (changes.doorCode) changes.doorCode = { from: a.doorCode ? SECRET_MASK : "", to: b.doorCode ? SECRET_MASK : "" };
  return changes;
}

const fail = (code: FailCode, message: string, errors?: FieldErrors): Fail => ({ ok: false, code, message, errors });
/** 끝난 신청 (고객·대표가 더 바꿀 수 없다). 캘린더 일정을 지우는 것은 cancelled·rejected 뿐 (거래 완료는 기록으로 남긴다) */
const isClosed = (s: Status): s is "cancelled" | "rejected" | "completed" => s === "cancelled" || s === "rejected" || s === "completed";
const removesEvent = (s: Status) => s === "cancelled" || s === "rejected";
const endEventKey = (applicationId: string) => `${applicationId}:end`;
const isLocked = (r: Row) => lockedAfterPayment({ paymentStatus: r.payment_status, deliveredAt: r.delivered_at });
type Who = { refNo: string; name: string };
/** 알림에 쓰는 신청 번호·이름 (customerEvent) */
/** 카카오 상담원 요청의 "새 소식"·알림은 같은 신청(신청 없는 사용자)에 12시간에 한 번 */
const HUMAN_NOTICE_MS = 12 * 3600_000;
const whoOf = (r: Row): Who => ({ refNo: r.ref_no ?? "", name: withDataDefaults(r.data).name });

/** 아직 쓰이지 않은 신청 번호 (31^6 ≈ 8.9억 가지라 겹침은 드물다. 겹치면 다시 뽑는다) */
async function freeRefNo(db: Db): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const ref = newRefNo();
    const [hit] = await db.query("select 1 from applications where ref_no = $1", [ref]);
    if (!hit) return ref;
  }
  throw new Error("신청 번호를 만들지 못했습니다");
}

/** 입금 확인·취소 수수료의 금액 (엔, 정수) */
const MONEY_MAX = 10_000_000;
const isMoney = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MONEY_MAX;

export type ConfirmPaymentInput = { expectedVersion: number; amount: number; paidOn: string; note: string };

export class ApplicationService {
  /** 같은 프로세스 안에서 신청별 캘린더 반영을 한 줄로 세운다 */
  private readonly syncChains = new Map<string, Promise<void>>();

  private readonly consent: ConsentDocs;
  private readonly retention: RetentionPolicy;
  /** 새 신청에 견적 동의를 요구하는가 (ESTIMATE_REQUIRED, 기본 켬). 끄면 전처럼 견적 없이 승인할 수 있다 (보낸 견적은 그래도 동의가 필요) */
  private readonly requireEstimate: boolean;
  /** 입금 기한 = 배송일의 이 일수 전 (오너 결정: 3일) */
  private readonly paymentDueDaysBefore: number;
  /**
   * feat/confirm-flow: 대표의 승인 = 배송일 제안, 고객이 확정해야 확정 (기본 켬).
   * 끄면 전처럼 대표의 승인으로 바로 확정 (앞서 있던 시험이 쓰는 흐름. 실제 서버는 늘 켠다)
   */
  private readonly requireCustomerConfirm: boolean;
  /** 신청이 바뀔 때마다 (커밋 뒤) 불린다. 스프레드시트 동기화가 쓴다. 실패해도 앱의 처리에는 영향이 없다 */
  private listeners: ((id: string | null) => void)[] = [];
  /** 고객의 동작 (종류 포함). 대표의 카카오 알림이 쓴다. 실패해도 고객의 처리에는 영향이 없다 */
  private customerListeners: ((e: CustomerEvent) => void)[] = [];

  constructor(
    private readonly db: Db,
    private readonly calendar: CalendarGateway,
    private readonly opts: IntakeOptions,
    private readonly clock: { now(): Date } = { now: () => new Date() },
    policy: { consent?: ConsentDocs; retention?: RetentionPolicy; requireEstimate?: boolean; paymentDueDaysBefore?: number; requireCustomerConfirm?: boolean } = {},
  ) {
    this.requireCustomerConfirm = policy.requireCustomerConfirm ?? true;
    this.requireEstimate = policy.requireEstimate ?? true;
    this.paymentDueDaysBefore = policy.paymentDueDaysBefore ?? 3;
    this.retention = policy.retention ?? RETENTION_OFF;
    this.consent = policy.consent ?? buildConsentDocs({ businessName: null, contact: null, retention: this.retention });
  }

  /** 신청이 바뀐 것을 알리는 곳을 단다 (id = null 이면 여러 건이 바뀜, 예: 보관 기간 삭제) */
  onChange(fn: (id: string | null) => void): void {
    this.listeners.push(fn);
  }

  private changed(id: string | null): void {
    for (const fn of this.listeners) {
      try {
        fn(id);
      } catch {
        // 알림 쪽의 실패는 신청 처리에 영향을 주지 않는다
      }
    }
  }

  /** 고객이 신청을 움직인 것을 알리는 곳을 단다 (커밋 뒤에 불린다. 대표의 동작에서는 불리지 않는다) */
  onCustomerEvent(fn: (e: CustomerEvent) => void): void {
    this.customerListeners.push(fn);
  }

  private customerEvent(e: CustomerEvent): void {
    for (const fn of this.customerListeners) {
      try {
        fn(e);
      } catch {
        // 알림 쪽의 실패는 신청 처리에 영향을 주지 않는다
      }
    }
  }

  /** 신청서에 보여 줄 동의 문구 (판 포함) */
  consentDocs(): ConsentDocs {
    return this.consent;
  }

  // ───────── 고객 ─────────

  /**
   * @param meta.source 보낸 곳 (IP 등). 횟수 제한에만 쓰고 해시로만 저장한다.
   * @param meta.kakaoApplyCode 카카오의 '신청하기'가 낸 신청서 링크의 코드 (/apply#k=…). 살아 있고 쓰지 않은 것이면 이 신청을 그 카카오 사용자와 잇는다.
   *   코드가 틀려도 신청은 받는다 (kakaoLinked = false).
   */
  async submit(
    raw: RawForm,
    meta: { source?: string; kakaoApplyCode?: string; kakaoEntryToken?: string; kakaoLinkKey?: string } = {},
  ): Promise<{ ok: true; id: string; token: string; refNo: string; kakaoLinked: boolean } | Fail> {
    const now = this.clock.now();
    const v = validateApplication(raw, this.opts, now, undefined, await agencyNames(this.db));
    const ce = consentVersionErrors(raw, this.consent);
    if (!v.ok || Object.keys(ce).length > 0) return fail("INVALID", "입력 내용을 확인해 주세요.", { ...ce, ...(v.ok ? {} : v.errors) });
    const token = newToken();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; refNo: string; kakaoLinked: boolean } | Fail> => {
      if (meta.source !== undefined) {
        const src = hashToken(`submit:${meta.source}`);
        const { max, windowMinutes } = this.opts.submitLimit;
        const since = new Date(now.getTime() - windowMinutes * 60_000);
        // REVIEW-pg M1: 같은 곳의 신청은 여기서 한 줄로 세운다 (세고 → 쓰는 사이에 다른 트랜잭션이 끼지 않게).
        // 잠금은 트랜잭션이 끝나면 풀린다. PGlite 는 연결이 하나라 원래 한 줄이지만 같은 SQL 을 쓴다.
        await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [src]);
        await tx.query("delete from submit_events where at < $1", [new Date(now.getTime() - 24 * 3600_000)]);
        const [{ n }] = await tx.query<{ n: number }>("select count(*)::int as n from submit_events where source_hash = $1 and at > $2", [src, since]);
        if (n >= max) return fail("RATE_LIMITED", `짧은 시간에 신청이 너무 많습니다. ${windowMinutes}분 뒤에 다시 보내 주세요.`);
        await tx.query("insert into submit_events (source_hash, at) values ($1, $2)", [src, now]);
      }
      const refNo = await freeRefNo(tx);
      const [row] = await tx.query<{ id: string }>(
        `insert into applications (token_hash, status, data, range_start, range_end, created_at, updated_at,
           consent_privacy_version, consent_privacy_at, consent_calendar_version, consent_calendar_at, estimate_required, ref_no)
         values ($1, 'pending', $2, $3, $4, $5, $5, $6, $5, $7, $5, $8, $9) returning id`,
        [hashToken(token), JSON.stringify(v.value), v.value.rangeStart, v.value.rangeEnd, now, this.consent.privacy.version, this.consent.calendar.version, this.requireEstimate, refNo],
      );
      await this.log(tx, row.id, now, "customer", "created", {});
      let kakaoLinked = false;
      if (meta.kakaoApplyCode && /^[A-Za-z0-9_-]{43}$/.test(meta.kakaoApplyCode)) {
        // 한 번만: 쓰지 않았고 살아 있는 코드만 (같은 코드로 두 번 보내도 두 번째는 잇지 않는다)
        const [code] = await tx.query<{ user_hash: string }>(
          `update kakao_link_codes set used_at = $2, application_id = $3
           where code_hash = $1 and kind = 'apply' and used_at is null and expires_at > $2 and user_hash is not null returning user_hash`,
          [hashToken(`apply:${meta.kakaoApplyCode}`), now, row.id],
        );
        if (code) {
          await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'apply_link')", [row.id, code.user_hash, now]);
          await this.log(tx, row.id, now, "customer", "kakao_linked", { via: "apply_link" });
          kakaoLinked = true;
        }
      }
      if (!kakaoLinked && meta.kakaoEntryToken && meta.kakaoLinkKey) {
        // 서명·기한·한 번 사용을 토큰 자체와 DB 에서 다시 본다. 실패해도 신청은 그대로 받는다
        const entry = await redeemEntryToken(tx, meta.kakaoEntryToken, meta.kakaoLinkKey, now);
        if (entry.ok) {
          await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'signed_entry')", [row.id, entry.userHash, now]);
          await this.log(tx, row.id, now, "customer", "kakao_linked", { via: "signed_entry" });
          kakaoLinked = true;
        }
      }
      return { ok: true, id: row.id, refNo, kakaoLinked };
    });
    if (res.ok) {
      this.changed(res.id);
      this.customerEvent({ kind: "submitted", applicationId: res.id, refNo: res.refNo, name: v.value.name });
    }
    return res.ok ? { ok: true, id: res.id, token, refNo: res.refNo, kakaoLinked: res.kakaoLinked } : res;
  }

  /**
   * ① 개인정보 동의만 지금의 판으로 다시 받는다 (카카오톡과 잇기 전에. 오너 결정: v3 에 카카오 채널 식별값을 더함).
   * seenVersion = 고객이 화면에서 본 판. 지금의 판과 다르면 CONSENT 를 다시 읽게 한다. 이미 지금의 판이면 아무것도 하지 않는다.
   */
  async renewPrivacyConsent(token: string, seenVersion: string, via: string): Promise<{ ok: true; renewed: boolean } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const current = this.consent.privacy.version;
    if (seenVersion !== current) return fail("INVALID", CONSENT_CHANGED);
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; renewed: boolean } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.consent_privacy_version === current) return { ok: true, id: row.id, renewed: false };
      await tx.query("update applications set consent_privacy_version = $2, consent_privacy_at = $3, updated_at = $3 where id = $1", [row.id, current, now]);
      await this.log(tx, row.id, now, "customer", "consent_renewed", { kinds: ["privacy"], from: { privacy: row.consent_privacy_version }, to: { privacy: current }, via });
      return { ok: true, id: row.id, renewed: true };
    });
    if (!res.ok) return res;
    if (res.renewed) this.changed(res.id);
    return { ok: true, renewed: res.renewed };
  }

  /** 신청 번호가 없는 예전 신청에 번호를 붙인다 (서버 시작 때 한 번. 몇 번 돌려도 같다) */
  async backfillRefNos(): Promise<number> {
    const rows = await this.db.query<{ id: string }>("select id from applications where ref_no is null");
    let n = 0;
    for (const r of rows) {
      const done = await this.db.transaction(async (tx) => {
        const refNo = await freeRefNo(tx);
        return (await tx.query("update applications set ref_no = $2 where id = $1 and ref_no is null returning id", [r.id, refNo])).length;
      });
      n += done;
    }
    return n;
  }

  async getForCustomer(token: string): Promise<ApplicationView | null> {
    if (!looksLikeToken(token)) return null;
    const [row] = await this.db.query<Row>(`select ${COLS} from applications where token_hash = $1`, [hashToken(token)]);
    return row ? toView(row) : null;
  }

  /**
   * 복구 성공의 같은 트랜잭션 안에서만 발급한다. 한 신청의 device token 은 하나만 남기고,
   * 지난 token 을 지운다. 원문은 caller 가 cookie 에 넣고 어디에도 기록하지 않는다.
   */
  async issueCustomerDeviceToken(db: Db, applicationId: string): Promise<string> {
    if (!UUID.test(applicationId)) throw new Error("invalid application id");
    const token = newToken();
    const expiresAt = new Date(this.clock.now().getTime() + 365 * 24 * 3600_000);
    await db.query("delete from customer_device_tokens where expires_at < now()");
    await db.query("delete from customer_device_tokens where application_id = $1", [applicationId]);
    await db.query("insert into customer_device_tokens (token_hash, application_id, expires_at) values ($1, $2, $3)", [
      hashToken(token),
      applicationId,
      expiresAt,
    ]);
    return token;
  }

  /**
   * 번호·연락처 복구로 이 기기에 기억한 token 의 신청. 보기 전용 (원래 #t= 처럼 변경·취소·문의에는 쓰지 않는다):
   * caller 는 이것으로 2시간 보기 링크(#v=)만 만든다.
   */
  async getForDeviceToken(token: string | null): Promise<ApplicationView | null> {
    if (!looksLikeToken(token)) return null;
    const [row] = await this.db.query<Row>(
      `select ${COLS} from applications where id = (select application_id from customer_device_tokens where token_hash = $1 and expires_at > now())`,
      [hashToken(token)],
    );
    return row ? toView(row) : null;
  }

  /** cookie 를 새 신청으로 바꾸기 전에, 이전 cookie 가 복구 token 이라면 그 credential 만 지운다 (#t= 는 지우지 않는다) */
  async revokeCustomerDeviceToken(db: Db, token: string | null): Promise<void> {
    if (!looksLikeToken(token)) return;
    await db.query("delete from customer_device_tokens where token_hash = $1", [hashToken(token)]);
  }

  async updateByCustomer(token: string, raw: RawForm, expectedVersion: number): Promise<{ ok: true; view: ApplicationView } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    const result = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; changed: boolean; event?: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "취소를 요청한 신청은 바꿀 수 없습니다. 대표의 확인을 기다려 주세요.");
      if (isLocked(row)) return fail("LOCKED", LOCKED_MSG);
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "다른 곳에서 내용이 바뀌었습니다. 새로고침 후 다시 해 주세요.");
      const v = validateApplication(raw, this.opts, now, withDataDefaults(row.data), await agencyNames(tx));
      const ce = consentVersionErrors(raw, this.consent);
      if (!v.ok || Object.keys(ce).length > 0) return fail("INVALID", "입력 내용을 확인해 주세요.", { ...ce, ...(v.ok ? {} : v.errors) });
      // 지금 판의 문구에 다시 동의한 것 → 판이 바뀌었으면 새 판·새 시각으로 (같으면 처음 시각 그대로)
      const renewed = (["privacy", "calendar"] as const).filter(
        (k) => (k === "privacy" ? row.consent_privacy_version : row.consent_calendar_version) !== this.consent[k].version,
      );
      if (renewed.length > 0) {
        await tx.query(
          `update applications set
             consent_privacy_version = $2, consent_privacy_at = case when $4 then $6::timestamptz else consent_privacy_at end,
             consent_calendar_version = $3, consent_calendar_at = case when $5 then $6::timestamptz else consent_calendar_at end
           where id = $1`,
          [row.id, this.consent.privacy.version, this.consent.calendar.version, renewed.includes("privacy"), renewed.includes("calendar"), now],
        );
        await this.log(tx, row.id, now, "customer", "consent_renewed", {
          kinds: renewed,
          from: { privacy: row.consent_privacy_version, calendar: row.consent_calendar_version },
          to: { privacy: this.consent.privacy.version, calendar: this.consent.calendar.version },
        });
      }
      const changes = diff(withDataDefaults(row.data), v.value);
      if (Object.keys(changes).length === 0) return { ok: true, id: row.id, changed: false };
      const wasApproved = row.status === "approved";
      // 입금 전에 바꾸면 입금 대기를 거둔다 (견적을 다시 받고, 다시 승인할 때 새 합계로 다시 정한다)
      // 대표가 고른 배송일(제안)은 거둔다: 바뀐 내용으로 대표가 다시 골라 다시 제안한다
      await tx.query(
        `update applications set data = $2, range_start = $3, range_end = $4, status = 'pending',
           change_requested = $5, version = version + 1, admin_attention = true, updated_at = $6, date_proposal = null,
           payment_status = case when payment_status = 'awaiting' then 'none' else payment_status end,
           payment_amount = case when payment_status = 'awaiting' then null else payment_amount end,
           payment_due_date = case when payment_status = 'awaiting' then null else payment_due_date end
         where id = $1`,
        [row.id, JSON.stringify(v.value), v.value.rangeStart, v.value.rangeEnd, wasApproved || row.change_requested, now],
      );
      await this.log(tx, row.id, now, "customer", "changed", { changes, previousStatus: row.status });
      // 내용이 바뀌면 견적은 대표가 다시 본다 (고객의 동의도 다시 받는다)
      if (row.estimate && !row.estimate.stale) {
        await tx.query("update application_estimates set stale = true, agreed_version = null, agreed_at = null where application_id = $1", [row.id]);
        await this.log(tx, row.id, now, "system", "estimate_stale", { estimateVersion: row.estimate.version, wasAgreed: row.estimate.agreedVersion === row.estimate.version });
      }
      const fields = Object.keys(changes) as (keyof ApplicationData)[];
      return { ok: true, id: row.id, changed: true, event: { kind: "changed", applicationId: row.id, ...whoOf(row), fields } };
    });
    if (!result.ok) return result;
    if (result.changed) {
      await this.syncCalendar(result.id);
      this.changed(result.id);
      if (result.event) this.customerEvent(result.event);
    }
    return { ok: true, view: (await this.getForCustomer(token))! };
  }

  /**
   * 고객의 취소.
   * - 한 번도 승인되지 않은 신청(approved_at 없음): 바로 cancelled (수수료 없음). 일정이 없으므로 캘린더는 건드리지 않는다.
   * - 한 번이라도 승인된 신청: "취소 요청"만 세우고 cancel_fee 를 켠다. 대표가 approveCancel 해야 취소가 성립한다.
   */
  async cancelByCustomer(token: string): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; sync: boolean; event?: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.cancel_requested) return { ok: true, id: row.id, sync: false };
      if (row.delivered_at) return fail("LOCKED", "납품이 끝난 신청은 취소할 수 없습니다. 카카오톡 상담으로 문의해 주세요.");
      if (row.approved_at === null) {
        await tx.query(
          `update applications set status = 'cancelled', cancelled_at = $2, cancel_fee = false, version = version + 1,
             admin_attention = true, updated_at = $2 where id = $1`,
          [row.id, now],
        );
        await this.log(tx, row.id, now, "customer", "cancelled_by_customer", { status: row.status, fee: false });
        return { ok: true, id: row.id, sync: false, event: { kind: "cancelled", applicationId: row.id, ...whoOf(row) } };
      }
      await tx.query(
        `update applications set cancel_requested = true, cancel_requested_at = $2, cancel_fee = true, version = version + 1,
           admin_attention = true, updated_at = $2 where id = $1`,
        [row.id, now],
      );
      await this.log(tx, row.id, now, "customer", "cancel_requested", { status: row.status, fee: true });
      return { ok: true, id: row.id, sync: true, event: { kind: "cancel_requested", applicationId: row.id, ...whoOf(row) } };
    });
    if (!res.ok) return res;
    if (res.sync) await this.syncCalendar(res.id);
    this.changed(res.id);
    if (res.event) this.customerEvent(res.event);
    return { ok: true };
  }

  /** 승인 후의 취소 요청을 고객이 거둔다. 일정은 지우지 않고, 요청 표시(제목·설명)만 걷어 낸다. */
  async withdrawCancelRequest(token: string): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; event: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (!row.cancel_requested) return fail("NO_CANCEL_REQUEST", "거둘 취소 요청이 없습니다.");
      await tx.query(
        `update applications set cancel_requested = false, cancel_requested_at = null, cancel_fee = false, version = version + 1,
           admin_attention = true, updated_at = $2 where id = $1`,
        [row.id, now],
      );
      await this.log(tx, row.id, now, "customer", "cancel_withdrawn", { status: row.status, requestedAt: row.cancel_requested_at });
      return { ok: true, id: row.id, event: { kind: "cancel_withdrawn", applicationId: row.id, ...whoOf(row) } };
    });
    if (!res.ok) return res;
    await this.syncCalendar(res.id);
    this.changed(res.id);
    this.customerEvent(res.event);
    return { ok: true };
  }

  // ───────── 대표 (호출 전에 로그인 확인을 할 것) ─────────

  async list(): Promise<ApplicationView[]> {
    const rows = await this.db.query<Row>(
      `select ${COLS} from applications
       order by admin_attention desc,
         case when cancel_requested then 0 when status = 'pending' then 1 when status = 'approved' then 2 when payment_status = 'refund_pending' then 2 else 3 end,
         created_at desc`,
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

  /**
   * 대표의 '승인'. feat/confirm-flow 부터는 배송일 제안 (고객이 /my 에서 확정해야 확정. requireCustomerConfirm).
   * 끈 서비스(앞서 있던 시험)는 전처럼 바로 확정한다.
   */
  async approve(id: string, rawInput: ApproveInput, meta: ActionMeta = {}): Promise<{ ok: true; proposed?: true } | Fail> {
    if (this.requireCustomerConfirm) {
      const r = await this.proposeDate(id, rawInput, meta);
      return r.ok ? { ok: true, proposed: true } : r;
    }
    const now = this.clock.now();
    const input = this.cleanApproveInput(rawInput);
    if ("ok" in input) return input;
    const res = await this.db.transaction(async (tx): Promise<{ ok: true } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (isClosed(row.status)) return fail("CLOSED", row.status === "cancelled" ? "취소된 신청입니다." : "거절한 신청입니다.");
      if (row.version !== input.expectedVersion) {
        return fail("VERSION_CONFLICT", "보는 사이에 고객이 내용을 바꿨습니다. 새 내용을 확인한 뒤 다시 승인해 주세요.");
      }
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "고객이 취소를 요청했습니다. 취소를 승인하거나 거절로 처리해 주세요.");
      if (row.status !== "pending") return fail("NOT_PENDING", "이미 승인된 신청입니다.");
      const bad = this.checkDateForRow(row, input.deliveryDate) ?? this.checkEstimateForRow(row);
      if (bad) return bad;
      const pay = await this.applyConfirmation(tx, row, input, now);
      await this.log(tx, id, now, "admin", "approved", {
        deliveryDate: input.deliveryDate,
        timeSlotId: input.timeSlotId,
        discountApplied: input.discountApplied,
        upgradeApplied: input.upgradeApplied,
        reapproval: row.change_requested,
        ...(row.estimate ? { estimateVersion: row.estimate.version, estimateTotal: row.estimate.total } : {}),
        ...(pay.paymentAmount !== null ? { paymentAmount: pay.paymentAmount, paymentDueDate: pay.paymentDueDate } : {}),
        ...(meta.via === "sheet" ? { via: "sheet" } : {}),
      });
      return { ok: true };
    });
    if (!res.ok) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return { ok: true };
  }

  private cleanApproveInput(rawInput: ApproveInput): (ApproveInput & { timeSlotId: string }) | Fail {
    const input = { ...rawInput, adminNote: stripControl(String(rawInput.adminNote ?? ""), { multiline: true }).trim() };
    if (!isIsoDate(input.deliveryDate)) return fail("INVALID", "배송일을 골라 주세요.");
    if (input.timeSlotId === null || !this.opts.timeSlots.some((s) => s.id === input.timeSlotId)) {
      return fail("INVALID", "배송 시간대(오전/오후)를 골라 주세요.");
    }
    if (input.adminNote.length > 1000) return fail("INVALID", "메모는 1000자 이내로 적어 주세요.");
    return { ...input, timeSlotId: input.timeSlotId };
  }

  /** 배송일이 고객 희망 기간 안 · 입주일 이후인가 */
  private checkDateForRow(row: Row, date: string): Fail | null {
    if (date < row.range_start || date > row.range_end) {
      return fail("INVALID", `배송일은 고객 희망 범위(${row.range_start} ~ ${row.range_end}) 안에서 골라 주세요.`);
    }
    if (date < row.data.moveInDate) return fail("INVALID", `배송일은 입주일(${row.data.moveInDate}) 이후여야 합니다.`);
    return null;
  }

  /** 견적 동의가 필요한 신청인데 아직이면 거절 (승인 대기 중의 신청만) */
  private checkEstimateForRow(row: Row): Fail | null {
    if (row.status !== "pending") return null;
    const stage = estimateStage({ estimate: toEstimate(row.estimate), estimateRequired: row.estimate_required });
    if (stage === "draft") return fail("ESTIMATE_REQUIRED", "견적을 먼저 보내 주세요. 고객이 견적에 동의해야 배송일을 정할 수 있습니다.");
    if (stage === "awaiting") return fail("ESTIMATE_REQUIRED", "고객이 아직 견적에 동의하지 않았습니다. 동의한 뒤에 배송일을 정할 수 있습니다.");
    return null;
  }

  /**
   * 확정: approved 로, 배송일·시간대를 넣고 입금 대기를 연다 (전의 '승인' 그대로).
   * 입금 (오너 결정: 은행 이체, 선불). 동의한 견적이 있으면 그 합계를 청구액으로 → 입금 대기.
   * 견적 없이 확정하는 예전 신청은 입금 흐름 밖 (none, 전과 같다). 입금이 이미 확인된 신청은 그대로 둔다.
   */
  private async applyConfirmation(
    tx: Db,
    row: Row,
    p: { deliveryDate: string; timeSlotId: string; discountApplied: boolean; upgradeApplied: boolean; adminNote: string },
    now: Date,
    extra: { terms?: ConfirmTerms } = {},
  ): Promise<{ paymentAmount: number | null; paymentDueDate: string | null }> {
    const stage = estimateStage({ estimate: toEstimate(row.estimate), estimateRequired: row.estimate_required });
    const agreed = stage === "agreed" && row.estimate ? row.estimate.total : null;
    const startPayment = agreed !== null && row.payment_status !== "confirmed";
    const today = todayIn(this.opts.delivery.timeZone, now);
    const dueRaw = addDays(p.deliveryDate, -this.paymentDueDaysBefore);
    const due = dueRaw < today ? today : dueRaw;
    const t = extra.terms ?? null;
    await tx.query(
      `update applications set status = 'approved', change_requested = false, version = version + 1,
         approved_delivery_date = $2, approved_time_slot = $3, discount_applied = $4, upgrade_applied = $5,
         admin_note = $6, approved_at = $7, admin_attention = false, updated_at = $7,
         payment_status = case when $8 then 'awaiting' else payment_status end,
         payment_amount = case when $8 then $9::integer else payment_amount end,
         payment_due_date = case when $8 then $10::date else payment_due_date end,
         date_proposal = null,
         customer_confirmed_at = case when $11 then $7::timestamptz else customer_confirmed_at end,
         confirm_terms_version = case when $11 then $12 else confirm_terms_version end,
         confirm_terms_at = case when $11 then $7::timestamptz else confirm_terms_at end,
         confirm_terms = case when $11 then $13::jsonb else confirm_terms end
       where id = $1`,
      [row.id, p.deliveryDate, p.timeSlotId, p.discountApplied, p.upgradeApplied, p.adminNote, now, startPayment, agreed, due,
        t !== null, t?.version ?? null, t ? JSON.stringify({ cancelFeeYen: t.cancelFeeYen, feeTaxExcluded: t.feeTaxExcluded, items: t.items }) : null],
    );
    return { paymentAmount: startPayment ? agreed : null, paymentDueDate: startPayment ? due : null };
  }

  /**
   * 대표가 배송일을 고른다 (고객의 후보든, 후보 밖이라도 희망 기간 안이면 된다). 고객이 확정해야 확정.
   * - 승인 대기 중: 견적 동의 뒤에만. 캘린더에는 아직 아무것도 넣지 않는다
   * - 이미 확정된 신청의 날을 바꿀 때도 같다 (고객이 새 날을 확정할 때까지 지금 확정된 일정이 그대로)
   * - 다시 고르면 제안 번호가 올라가고, 고객은 새 날을 다시 확정해야 한다
   */
  async proposeDate(id: string, rawInput: ApproveInput, meta: ActionMeta = {}): Promise<{ ok: true; seq: number } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const now = this.clock.now();
    const input = this.cleanApproveInput(rawInput);
    if ("ok" in input) return input;
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; seq: number } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.version !== input.expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 신청이 바뀌었습니다. 새 내용을 확인한 뒤 다시 골라 주세요.");
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "고객이 취소를 요청했습니다. 취소를 승인하거나 거절로 처리해 주세요.");
      if (row.delivered_at) return fail("LOCKED", "납품이 끝난 신청입니다.");
      const bad = this.checkDateForRow(row, input.deliveryDate) ?? this.checkEstimateForRow(row);
      if (bad) return bad;
      const today = todayIn(this.opts.delivery.timeZone, now);
      if (input.deliveryDate < today) return fail("INVALID", "지난 날은 고를 수 없습니다.");
      if (row.status === "approved" && row.approved_delivery_date === input.deliveryDate && row.approved_time_slot === input.timeSlotId) {
        return fail("INVALID", "지금 확정된 날·시간대와 같습니다. 바꿀 날을 골라 주세요.");
      }
      const seq = row.proposal_seq + 1;
      const fit = candidateFit(withDataDefaults(row.data).deliveryCandidates, input.deliveryDate, input.timeSlotId);
      const proposal: ProposalJson = {
        seq,
        deliveryDate: input.deliveryDate,
        timeSlotId: input.timeSlotId,
        discountApplied: input.discountApplied,
        upgradeApplied: input.upgradeApplied,
        fit,
        proposedAt: now.toISOString(),
        declined: null,
      };
      await tx.query(
        `update applications set date_proposal = $2, proposal_seq = $3, admin_note = $4, version = version + 1, admin_attention = false, updated_at = $5 where id = $1`,
        [id, JSON.stringify(proposal), seq, input.adminNote, now],
      );
      await this.log(tx, id, now, "admin", "date_proposed", {
        seq,
        deliveryDate: input.deliveryDate,
        timeSlotId: input.timeSlotId,
        fit,
        discountApplied: input.discountApplied,
        upgradeApplied: input.upgradeApplied,
        ...(row.status === "approved" ? { reschedule: { from: row.approved_delivery_date, fromSlot: row.approved_time_slot } } : {}),
        ...(row.change_requested ? { reapproval: true } : {}),
        ...((row.admin_note ?? "") !== input.adminNote ? { noteChanged: true } : {}),
        ...(meta.via === "sheet" ? { via: "sheet" } : {}),
      });
      return { ok: true, seq };
    });
    if (!res.ok) return res;
    // 확정된 신청의 날을 바꾸는 제안이면 캘린더 설명에 '변경 제안 중' 을 단다 (승인 전이면 아무것도 넣지 않는다)
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 지금의 취소·변경 조건 (고객 화면·관리 화면) */
  async confirmTerms(): Promise<ConfirmTerms> {
    return loadTerms(this.db);
  }

  /**
   * 고객이 대표가 고른 배송일을 확정한다 (/my 의 '이 일정으로 확정합니다').
   * - seq: 고객이 본 제안의 번호 (그사이 대표가 날을 바꿨으면 거절)
   * - termsVersion: 고객이 본 취소·변경 조건의 판. 지금의 판과 다르면 거절 (다시 읽고 동의). agreed 가 아니면 거절
   * - calendarConsentVersion: ② 캘린더 동의가 예전 판인 신청은 지금의 판에 다시 동의해야 한다 (캘린더에 연락처가 들어가므로)
   * 확정하면 approved (캘린더 [미입금]·입금 안내). 조건의 판·문구·수수료·시각을 남긴다.
   */
  async confirmByCustomer(token: string, input: ConfirmInput): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    return this.confirmWhere("token_hash = $1", hashToken(token), input, "web");
  }

  /** 보기 링크(서명을 확인한 쪽이 id 를 준다)에서의 확정. 규칙은 같다 */
  async confirmById(id: string, input: ConfirmInput): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    return this.confirmWhere("id = $1", id, input, "link");
  }

  private async confirmWhere(where: string, key: string, input: ConfirmInput, via: "web" | "link"): Promise<{ ok: true } | Fail> {
    if (input.agreed !== true) return fail("TERMS_REQUIRED", "취소·변경 조건을 읽고 동의에 체크해 주세요.");
    const terms = await loadTerms(this.db);
    if (input.termsVersion !== terms.version) return fail("TERMS_REQUIRED", "취소·변경 조건이 바뀌었습니다. 새로고침한 뒤 조건을 다시 읽고 동의해 주세요.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; event: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where ${where} for update`, [key]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "취소를 요청한 신청입니다.");
      const p = toProposal(row.date_proposal);
      if (!p) return fail("NO_PROPOSAL", row.status === "approved" ? "이미 확정된 신청입니다." : "대표가 아직 배송일을 정하지 않았습니다.");
      if (!Number.isInteger(input.seq) || p.seq !== input.seq) return fail("PROPOSAL_CONFLICT", "대표가 배송일을 바꿨습니다. 새로고침한 뒤 새 날을 확인해 주세요.");
      if (p.declined) return fail("PROPOSAL_CONFLICT", "다른 날을 요청하신 일정입니다. 대표가 새 날을 정하면 다시 확인해 주세요.");
      const bad = this.checkDateForRow(row, p.deliveryDate) ?? this.checkEstimateForRow(row);
      if (bad) return fail("PROPOSAL_CONFLICT", "신청 내용이 바뀌어 이 날로 확정할 수 없습니다. 대표가 다시 정하면 알려 드립니다.");
      if (p.deliveryDate < todayIn(this.opts.delivery.timeZone, now)) return fail("PROPOSAL_CONFLICT", "이 날은 이미 지났습니다. 대표가 새 날을 정하면 알려 드립니다.");
      const calNow = this.consent.calendar.version;
      const renewCal = row.consent_calendar_version !== calNow;
      if (renewCal && input.calendarConsentVersion !== calNow) return fail("TERMS_REQUIRED", "캘린더 기록 동의 문구가 바뀌었습니다. 문구를 읽고 동의에 체크해 주세요.");
      const result = await this.applyConfirmation(
        tx,
        row,
        { deliveryDate: p.deliveryDate, timeSlotId: p.timeSlotId, discountApplied: p.discountApplied, upgradeApplied: p.upgradeApplied, adminNote: row.admin_note ?? "" },
        now,
        { terms },
      );
      if (renewCal) {
        await tx.query("update applications set consent_calendar_version = $2, consent_calendar_at = $3 where id = $1", [row.id, calNow, now]);
        await this.log(tx, row.id, now, "customer", "consent_renewed", { kinds: ["calendar"], from: { calendar: row.consent_calendar_version }, to: { calendar: calNow }, via: "confirm" });
      }
      await this.log(tx, row.id, now, "customer", "customer_confirmed", {
        seq: p.seq,
        deliveryDate: p.deliveryDate,
        timeSlotId: p.timeSlotId,
        fit: p.fit,
        termsVersion: terms.version,
        cancelFeeYen: terms.cancelFeeYen,
        feeTaxExcluded: terms.feeTaxExcluded,
        ...(row.status === "approved" ? { reschedule: { from: row.approved_delivery_date, fromSlot: row.approved_time_slot } } : {}),
        ...(row.estimate ? { estimateVersion: row.estimate.version, estimateTotal: row.estimate.total } : {}),
        ...(result.paymentAmount !== null ? { paymentAmount: result.paymentAmount, paymentDueDate: result.paymentDueDate } : {}),
        ...(via !== "web" ? { via } : {}),
      });
      return { ok: true, id: row.id, event: { kind: "date_confirmed", applicationId: row.id, ...whoOf(row), via } };
    });
    if (!res.ok) return res;
    await this.syncCalendar(res.id);
    this.changed(res.id);
    this.customerEvent(res.event);
    return { ok: true };
  }

  /** 고객이 대표가 고른 날을 받지 않고 다른 날을 바란다 (글은 필수, 500자). 확정된 신청이면 지금 일정이 그대로 */
  async declineByCustomer(token: string, seq: number, message: string): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    return this.declineWhere("token_hash = $1", hashToken(token), seq, message, "web");
  }

  async declineById(id: string, seq: number, message: string): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    return this.declineWhere("id = $1", id, seq, message, "link");
  }

  private async declineWhere(where: string, key: string, seq: number, message: string, via: "web" | "link"): Promise<{ ok: true } | Fail> {
    const text = stripControl(String(message ?? ""), { multiline: true }).trim();
    if (!text) return fail("INVALID", "바라는 날이나 사정을 적어 주세요.");
    if (text.length > 500) return fail("INVALID", "500자 이내로 적어 주세요.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; event: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where ${where} for update`, [key]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "취소를 요청한 신청입니다.");
      const p = row.date_proposal;
      if (!p) return fail("NO_PROPOSAL", "확인할 배송일이 없습니다.");
      if (!Number.isInteger(seq) || p.seq !== seq) return fail("PROPOSAL_CONFLICT", "대표가 배송일을 바꿨습니다. 새로고침한 뒤 새 날을 확인해 주세요.");
      const declined = { ...p, declined: { at: now.toISOString(), message: text } };
      await tx.query("update applications set date_proposal = $2, version = version + 1, admin_attention = true, updated_at = $3 where id = $1", [row.id, JSON.stringify(declined), now]);
      await this.log(tx, row.id, now, "customer", "proposal_declined", { seq: p.seq, deliveryDate: p.deliveryDate, timeSlotId: p.timeSlotId, message: text, ...(via !== "web" ? { via } : {}) });
      return { ok: true, id: row.id, event: { kind: "date_declined", applicationId: row.id, ...whoOf(row), via } };
    });
    if (!res.ok) return res;
    await this.syncCalendar(res.id);
    this.changed(res.id);
    this.customerEvent(res.event);
    return { ok: true };
  }

  /**
   * 대표 메모만 바꾼다 (스프레드시트의 메모 칸). 승인된 신청이면 캘린더 설명도 고친다.
   * expectedNote: 시트가 마지막으로 본 앱의 메모. 지금 앱의 메모가 그것과 다르면(앱에서도 바뀜) 바꾸지 않는다 (NOTE_CONFLICT).
   */
  async updateAdminNote(id: string, expectedNote: string, note: string, meta: ActionMeta = {}): Promise<{ ok: true; changed: boolean } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const clean = stripControl(note, { multiline: true }).trim();
    if (clean.length > 1000) return fail("INVALID", "메모는 1000자 이내로 적어 주세요.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; changed: boolean } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      const current = row.admin_note ?? "";
      if (current === clean) return { ok: true, changed: false };
      if (current !== expectedNote) return fail("NOTE_CONFLICT", "앱에서도 메모가 바뀌었습니다.");
      await tx.query("update applications set admin_note = $2, version = version + 1, updated_at = $3 where id = $1", [id, clean, now]);
      // 앞의 메모를 남긴다 (잘못 들어가도 기록에서 되돌릴 수 있게)
      await this.log(tx, id, now, "admin", "note_changed", { from: current, to: clean, ...(meta.via === "sheet" ? { via: "sheet" } : {}) });
      return { ok: true, changed: true };
    });
    if (!res.ok || !res.changed) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 고객의 취소 요청을 승인 → 취소 성립, 일정이 있으면 지운다 */
  /**
   * @param feeAmount 취소 수수료 (엔, 대표가 매번 넣는다. 0 도 됨). 시트에서 온 처리는 null (넣지 않음).
   *   입금이 확인된 신청은 금액이 꼭 필요하다 (환불액 = 입금액 - 수수료 → 환불 대기)
   */
  async approveCancel(id: string, expectedVersion: number, meta: ActionMeta = {}, feeAmount: number | null = null): Promise<{ ok: true } | Fail> {
    if (feeAmount !== null && !isMoney(feeAmount)) return fail("INVALID", "취소 수수료는 0 이상의 정수(엔)로 적어 주세요.");
    return this.close(id, expectedVersion, "cancelled", null, meta, feeAmount);
  }

  /** 거절. 코멘트는 필수이며 고객의 링크 화면에 보인다. 일정이 있으면 지운다. */
  async reject(id: string, expectedVersion: number, comment: string, meta: ActionMeta = {}): Promise<{ ok: true } | Fail> {
    const c = stripControl(comment, { multiline: true }).trim();
    if (!c) return fail("INVALID", "거절 이유(고객에게 보이는 코멘트)를 적어 주세요.");
    if (c.length > 1000) return fail("INVALID", "코멘트는 1000자 이내로 적어 주세요.");
    return this.close(id, expectedVersion, "rejected", c, meta);
  }

  private async close(
    id: string,
    expectedVersion: number,
    to: "cancelled" | "rejected",
    comment: string | null,
    meta: ActionMeta,
    feeAmount: number | null = null,
  ): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (isClosed(row.status)) return fail("CLOSED", "이미 끝난 신청입니다.");
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 고객이 내용을 바꿨습니다. 새 내용을 확인해 주세요.");
      if (to === "cancelled" && !row.cancel_requested) return fail("NO_CANCEL_REQUEST", "고객의 취소 요청이 없는 신청입니다.");
      if (row.delivered_at) return fail("LOCKED", "납품이 끝난 신청은 취소·거절할 수 없습니다.");
      // 입금이 확인된 신청: 환불액 = 입금액 - 취소 수수료 (거절은 수수료 0). 환불은 대표가 직접 이체한 뒤 '환불 완료'
      const paid = row.payment_status === "confirmed" ? (row.paid_amount ?? 0) : null;
      // feat/confirm-flow: 고객이 확정할 때 동의한 수수료가 있으면, 대표가 금액을 넣지 않은 취소(시트 등)는 그 금액으로
      // 세금 별도로 동의한 금액이면 세금을 더한 금액을 받는다 (대표의 답: 20,000엔은 세금 별도)
      if (to === "cancelled" && feeAmount === null && row.cancel_fee && row.confirm_terms) {
        const { taxRatePercent } = await loadPrices(tx);
        feeAmount = taxIncludedFee(row.confirm_terms.cancelFeeYen, row.confirm_terms.feeTaxExcluded ?? false, taxRatePercent);
      }
      if (paid !== null && to === "cancelled" && feeAmount === null) {
        return fail("INVALID", meta.via === "sheet" ? "입금이 확인된 신청의 취소는 관리 화면에서 수수료를 넣어 승인해 주세요." : "취소 수수료(엔)를 넣어 주세요. 없으면 0.");
      }
      const fee = to === "cancelled" ? feeAmount : null;
      const refund = paid === null ? null : Math.max(0, paid - (fee ?? 0));
      const payTo: PaymentStatus =
        refund !== null ? (refund > 0 ? "refund_pending" : row.payment_status) : row.payment_status === "awaiting" ? "none" : row.payment_status;
      await tx.query(
        `update applications set status = $2, cancel_requested = false, version = version + 1, admin_attention = false,
           cancelled_at = case when $2 = 'cancelled' then $3::timestamptz else cancelled_at end,
           rejected_at = case when $2 = 'rejected' then $3::timestamptz else rejected_at end,
           reject_comment = coalesce($4, reject_comment), updated_at = $3,
           cancel_fee_amount = coalesce($5::integer, cancel_fee_amount), refund_amount = coalesce($6::integer, refund_amount), payment_status = $7
         where id = $1`,
        [id, to, now, comment, fee, refund, payTo],
      );
      await this.log(tx, id, now, "admin", to === "cancelled" ? "cancel_approved" : "rejected", {
        previousStatus: row.status,
        ...(to === "cancelled" ? { fee: row.cancel_fee } : {}),
        ...(fee !== null ? { feeAmount: fee } : {}),
        ...(refund !== null ? { refundAmount: refund } : {}),
        ...(comment ? { comment } : {}),
        ...(meta.via === "sheet" ? { via: "sheet" } : {}),
      });
      return { ok: true };
    });
    if (!res.ok) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return { ok: true };
  }

  /** 새 링크를 만든다. id 가 이상하거나 없으면 null */
  async reissueToken(id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;
    const token = newToken();
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      // 카카오·안내 문구의 보기 링크(서명)도 함께 무효로 (access_epoch + 1)
      const rows = await tx.query("update applications set token_hash = $2, access_epoch = access_epoch + 1 where id = $1 returning id", [id, hashToken(token)]);
      if (rows.length === 0) return null;
      await this.log(tx, id, now, "admin", "link_reissued", {});
      return token;
    });
  }

  /** 대표의 "다시 반영": 이미 맞다고 기록되어 있어도 한 번 더 보낸다 */
  async retryCalendar(id: string): Promise<void> {
    if (!UUID.test(id)) return;
    await this.syncCalendar(id, { force: true });
  }

  /**
   * 스프레드시트에서 고친 것을 넣지 못했을 때(겹침·규칙 위반) 기록을 남기고 관리 목록 위로 올린다.
   * 신청의 내용·version 은 바꾸지 않는다.
   */
  async recordSheetIssue(id: string, detail: { code: string; column: string; message: string }): Promise<void> {
    if (!UUID.test(id)) return;
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const rows = await tx.query("update applications set admin_attention = true where id = $1 returning id", [id]);
      if (rows.length === 0) return;
      await this.log(tx, id, now, "system", "sheet_rejected", detail);
    });
  }

  // ───────── 견적 ─────────

  /** 가격 설정과 고객이 고른 항목으로 만든 초안 (저장하지 않는다) */
  async draftEstimateFor(id: string): Promise<{ tier: Tier; lines: EstimateLine[]; taxRate: number } | null> {
    const v = await this.getForAdmin(id);
    if (!v) return null;
    const [prices, partners] = await Promise.all([loadPrices(this.db), partnerNames(this.db)]);
    return { ...draftEstimate(v.data, this.opts, prices, partners), taxRate: prices.taxRatePercent };
  }

  /**
   * 대표가 견적을 보낸다 (처음 또는 고침). 고치면 version + 1 이고 고객의 동의는 다시 받는다.
   * @param expectedVersion 대표가 본 견적의 version (처음이면 0). 다르면 ESTIMATE_CONFLICT
   */
  async saveEstimate(id: string, expectedVersion: number, input: EstimateInput): Promise<{ ok: true; version: number } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const v = validateEstimateInput(input);
    if (!v.ok) return fail("INVALID", v.message);
    if (v.lines.some((l) => l.check)) return fail("INVALID", "'확인 필요' 표시가 남은 줄이 있습니다. 금액을 확인하고 표시를 끈 뒤 보내 주세요.");
    const now = this.clock.now();
    const prices = await loadPrices(this.db);
    const t = totalsOf(v.lines, prices.taxRatePercent);
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; version: number } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (isClosed(row.status)) return fail("CLOSED", row.status === "cancelled" ? "취소된 신청입니다." : "거절한 신청입니다.");
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "고객이 취소를 요청한 신청입니다.");
      if (row.status !== "pending") return fail("NOT_PENDING", "승인된 신청의 견적은 고칠 수 없습니다. 고객이 내용을 바꾸면 다시 고칠 수 있습니다.");
      // 견적의 렌탈 기간: 신청에 기간이 있으면 그 기간만 (1년 신청에 2년 견적이 섞이지 않게). 예전 신청은 설정의 기간이면 된다
      if (input.term !== undefined) {
        const appTerm = withDataDefaults(row.data).rentalTerm;
        const knownApp = !!appTerm && this.opts.rentalTerms.some((t) => t.id === appTerm);
        if (!this.opts.rentalTerms.some((t) => t.id === input.term)) return fail("INVALID", "렌탈 기간을 골라 주세요.");
        if (knownApp && input.term !== appTerm) return fail("INVALID", "신청의 렌탈 기간과 다른 기간으로는 견적을 보낼 수 없습니다. 새로고침한 뒤 다시 해 주세요.");
      }
      const cur = row.estimate?.version ?? 0;
      if (cur !== expectedVersion) return fail("ESTIMATE_CONFLICT", "그사이 견적이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
      const next = cur + 1;
      await tx.query(
        `insert into application_estimates (application_id, version, tier, lines, tax_rate, subtotal, tax, total, stale, issued_at, agreed_version, agreed_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, false, $9, null, null)
         on conflict (application_id) do update set version = excluded.version, tier = excluded.tier, lines = excluded.lines,
           tax_rate = excluded.tax_rate, subtotal = excluded.subtotal, tax = excluded.tax, total = excluded.total,
           stale = false, issued_at = excluded.issued_at, agreed_version = null, agreed_at = null`,
        [id, next, v.tier, JSON.stringify(v.lines), prices.taxRatePercent, t.subtotal, t.tax, t.total, now],
      );
      // 견적이 바뀌면 고른 배송일(제안)도 거둔다 (고객이 새 견적에 동의한 뒤 다시 고른다)
      await tx.query("update applications set updated_at = $2, date_proposal = null where id = $1", [id, now]);
      await this.log(tx, id, now, "admin", "estimate_issued", { estimateVersion: next, total: t.total, agreementReset: !!row.estimate?.agreedVersion });
      return { ok: true, version: next };
    });
    if (res.ok) this.changed(id);
    return res;
  }

  /** 고객이 견적에 동의한다. estimateVersion = 고객이 본 견적 (그사이 대표가 고쳤으면 거절) */
  async agreeEstimate(token: string, estimateVersion: number): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const r = await this.agreeWhere("token_hash = $1", hashToken(token), estimateVersion, "web");
    return r.ok ? { ok: true } : r;
  }

  /**
   * 카카오(또는 보기 링크)에서의 동의. 신청은 호출한 쪽이 연결·서명으로 확인한 id.
   * 규칙은 웹과 같다: 끝난 신청·취소 요청 중·다시 보는 중(stale)·version 이 다름 → 거절.
   * 이미 이 version 에 동의했으면 같은 답 (already = true, 두 번 눌러도 기록이 두 번 남지 않는다)
   */
  async agreeEstimateById(id: string, estimateVersion: number, via: "kakao" | "link"): Promise<{ ok: true; already: boolean; total: number; version: number } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    return this.agreeWhere("id = $1", id, estimateVersion, via);
  }

  private async agreeWhere(
    where: string,
    key: string,
    estimateVersion: number,
    via: "web" | "kakao" | "link",
  ): Promise<{ ok: true; already: boolean; total: number; version: number } | Fail> {
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; already: boolean; total: number; version: number; who?: Who } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where ${where} for update`, [key]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "취소를 요청한 신청입니다.");
      const e = row.estimate;
      if (!e || e.stale) return fail("ESTIMATE_CONFLICT", "대표가 견적을 다시 확인하고 있습니다. 새 견적이 오면 다시 동의해 주세요.");
      if (!Number.isInteger(estimateVersion) || e.version !== estimateVersion) {
        return fail("ESTIMATE_CONFLICT", "견적이 바뀌었습니다. 새 견적을 다시 확인해 주세요.");
      }
      if (e.agreedVersion === e.version) {
        if (via === "web") return fail("ESTIMATE_CONFLICT", "이미 이 견적에 동의하셨습니다.");
        return { ok: true, id: row.id, already: true, total: e.total, version: e.version };
      }
      await tx.query("update application_estimates set agreed_version = version, agreed_at = $2 where application_id = $1", [row.id, now]);
      await tx.query("update applications set admin_attention = true, updated_at = $2 where id = $1", [row.id, now]);
      await this.log(tx, row.id, now, "customer", "estimate_agreed", { estimateVersion: e.version, total: e.total, ...(via !== "web" ? { via } : {}) });
      return { ok: true, id: row.id, already: false, total: e.total, version: e.version, who: whoOf(row) };
    });
    if (!res.ok) return res;
    if (!res.already) {
      this.changed(res.id);
      if (res.who) this.customerEvent({ kind: "estimate_agreed", applicationId: res.id, ...res.who, via });
    }
    return { ok: true, already: res.already, total: res.total, version: res.version };
  }

  // ───────── 입금·납품·거래 완료 (대표만. 관리 화면에서만: 시트에서는 바꾸지 않는다) ─────────

  /**
   * 입금 확인. 승인됨 + 입금 대기일 때만. 금액이 청구액과 다르면 메모가 필요하다 (모자람·많음을 남긴다).
   * 이미 확인한 신청에 다시 누르면 아무것도 하지 않는다 (already). 계좌 번호는 기록에 남기지 않는다.
   */
  async confirmPayment(id: string, input: ConfirmPaymentInput): Promise<{ ok: true; already: boolean } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const note = stripControl(String(input.note ?? ""), { multiline: true }).trim();
    if (!isMoney(input.amount)) return fail("INVALID", "입금액은 0 이상의 정수(엔)로 적어 주세요.");
    if (!isIsoDate(input.paidOn)) return fail("INVALID", "입금일을 골라 주세요.");
    if (note.length > 500) return fail("INVALID", "메모는 500자 이내로 적어 주세요.");
    const now = this.clock.now();
    if (input.paidOn > todayIn(this.opts.delivery.timeZone, now)) return fail("INVALID", "입금일이 오늘보다 뒤입니다.");
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; already: boolean } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (row.status === "approved" && row.payment_status === "confirmed") return { ok: true, already: true };
      if (row.status !== "approved" || row.payment_status !== "awaiting") return fail("NOT_AWAITING_PAYMENT", "입금 대기 중인 신청이 아닙니다.");
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "고객이 취소를 요청한 신청입니다. 취소 요청을 먼저 처리해 주세요.");
      if (row.version !== input.expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 신청이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
      const billed = row.payment_amount ?? 0;
      const diffYen = input.amount - billed;
      if (diffYen !== 0 && !note) return fail("INVALID", `청구액(${yen(billed)})과 ${diffYen > 0 ? "많이" : "적게"} 들어왔습니다 (차액 ${yen(Math.abs(diffYen))}). 메모를 적어 주세요.`);
      await tx.query(
        `update applications set payment_status = 'confirmed', paid_amount = $2, paid_on = $3, paid_note = $4, payment_confirmed_at = $5,
           version = version + 1, admin_attention = false, updated_at = $5 where id = $1`,
        [id, input.amount, input.paidOn, note, now],
      );
      await this.log(tx, id, now, "admin", "payment_confirmed", { amount: input.amount, paidOn: input.paidOn, billed, diff: diffYen, ...(note ? { note } : {}) });
      return { ok: true, already: false };
    });
    if (!res.ok || res.already) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 납품 완료. 입금 확인 뒤에만 (오너 결정: 선불만) */
  async markDelivered(id: string, expectedVersion: number): Promise<{ ok: true } | Fail> {
    return this.adminStep(id, expectedVersion, "delivered", (row) => {
      if (row.status !== "approved") return fail("NOT_PAID", "승인된 신청이 아닙니다.");
      if (row.delivered_at) return fail("INVALID", "이미 납품 완료로 했습니다.");
      if (row.cancel_requested) return fail("CANCEL_REQUESTED", "고객이 취소를 요청한 신청입니다.");
      if (row.payment_status !== "confirmed") return fail("NOT_PAID", "입금 확인 전에는 납품 완료로 할 수 없습니다 (선불).");
      return null;
    }, "delivered_at = $2");
  }

  /** 거래 완료 (대표가 누른다). 납품 완료 뒤에만 */
  async markCompleted(id: string, expectedVersion: number): Promise<{ ok: true } | Fail> {
    return this.adminStep(id, expectedVersion, "completed", (row) => {
      if (row.status !== "approved" || !row.delivered_at) return fail("NOT_DELIVERED", "납품 완료 뒤에 거래 완료로 할 수 있습니다.");
      return null;
    }, "status = 'completed', completed_at = $2");
  }

  /** 환불 완료 (대표가 직접 이체한 뒤). 환불 대기일 때만 */
  /**
   * 회수일을 대표가 넣는다 (대표의 답). null(빈 칸)이면 지워서 '배송일 + 렌탈 기간' 의 어림으로 되돌린다.
   * 끝난(취소·거절) 신청은 안 된다. 확정된 배송일이 있으면 그 뒤의 날만. 캘린더 설명·/my·시트에 나간다
   */
  async setPickupDate(id: string, expectedVersion: number, date: string | null): Promise<{ ok: true; changed: boolean } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    if (date !== null && !isIsoDate(date)) return fail("INVALID", "회수일을 골라 주세요.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; changed: boolean } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (row.status === "cancelled" || row.status === "rejected") return fail("CLOSED", "취소·거절된 신청입니다.");
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 신청이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
      if (date !== null && row.approved_delivery_date && date <= row.approved_delivery_date) {
        return fail("INVALID", `회수일은 배송일(${row.approved_delivery_date}) 뒤로 골라 주세요.`);
      }
      if ((row.pickup_date ?? null) === date) return { ok: true, changed: false };
      await tx.query("update applications set pickup_date = $2, version = version + 1, updated_at = $3 where id = $1", [id, date, now]);
      await this.log(tx, id, now, "admin", "pickup_date_set", { from: row.pickup_date, to: date });
      return { ok: true, changed: true };
    });
    if (!res.ok || !res.changed) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 고객이 /my 에서 종료 선택을 저장한다 (회수·연장·구매·운반). 대표 승인 전까지는 다시 바꿀 수 있다 */
  async chooseRentalEnd(token: string, raw: Record<string, unknown>): Promise<{ ok: true; choice: RentalEndChoiceView } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const checked = validateRentalEndInput(raw);
    if (!checked.ok) return fail("INVALID", checked.message);
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; choice: RentalEndChoiceView; who: Who } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (row.status === "cancelled" || row.status === "rejected" || row.status === "completed") return fail("CLOSED", CLOSED_MSG[row.status]);
      if (!row.delivered_at) return fail("INVALID", "납품이 끝난 뒤에 종료 선택을 할 수 있습니다.");
      const current = parseRentalEndChoice(row.end_choice);
      if (current?.status === "approved") return fail("INVALID", "대표가 확정한 선택입니다. 바꾸려면 카카오톡으로 알려 주세요.");
      const seq = row.end_choice_seq + 1;
      const choice: RentalEndChoiceView = {
        seq,
        status: "requested",
        choice: checked.value.choice,
        note: checked.value.note,
        move: checked.value.move,
        requestedAt: now,
        decidedAt: null,
        decisionNote: "",
      };
      await tx.query("update applications set end_choice = $2, end_choice_seq = $3, admin_attention = true, updated_at = $4 where id = $1", [
        row.id,
        JSON.stringify(choice),
        seq,
        now,
      ]);
      await this.log(tx, row.id, now, "customer", "rental_end_chosen", { seq, choice: choice.choice });
      return { ok: true, id: row.id, choice, who: whoOf(row) };
    });
    if (!res.ok) return res;
    this.changed(res.id);
    this.customerEvent({ kind: "rental_end_chosen", applicationId: res.id, ...res.who });
    return { ok: true, choice: res.choice };
  }

  /** 대표가 고객의 종료 선택을 확정하거나 되돌려 다시 고르게 한다 */
  async decideRentalEnd(id: string, expectedVersion: number, decision: "approve" | "decline", note = ""): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 신청이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
      const current = parseRentalEndChoice(row.end_choice);
      if (!current || current.status !== "requested") return fail("INVALID", "확인할 종료 선택이 없습니다.");
      const choice: RentalEndChoiceView = {
        ...current,
        status: decision === "approve" ? "approved" : "declined",
        decidedAt: now,
        decisionNote: stripControl(note, { multiline: true }).trim().slice(0, 500),
      };
      await tx.query("update applications set end_choice = $2, version = version + 1, admin_attention = false, updated_at = $3 where id = $1", [
        row.id,
        JSON.stringify(choice),
        now,
      ]);
      await this.log(tx, row.id, now, "admin", decision === "approve" ? "rental_end_approved" : "rental_end_declined", { seq: current.seq, choice: current.choice, note: choice.decisionNote });
      return { ok: true };
    });
    if (!res.ok) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 11개월 알림을 보냈다는 기록. 같은 버튼으로 지울 수도 있다 */
  async markRentalEndContacted(id: string, expectedVersion: number, contacted: boolean): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    return this.adminStep(
      id,
      expectedVersion,
      contacted ? "rental_end_contacted" : "rental_end_contact_cleared",
      () => null,
      contacted ? "end_contacted_at = $2" : "end_contacted_at = null",
    );
  }

  async markRefunded(id: string, expectedVersion: number): Promise<{ ok: true } | Fail> {
    return this.adminStep(id, expectedVersion, "refunded", (row) => {
      if (row.payment_status !== "refund_pending") return fail("NOT_REFUND_PENDING", "환불 대기 중인 신청이 아닙니다.");
      return null;
    }, "payment_status = 'refunded', refunded_at = $2");
  }

  private async adminStep(
    id: string,
    expectedVersion: number,
    action: string,
    check: (row: Row) => Fail | null,
    set: string,
  ): Promise<{ ok: true } | Fail> {
    if (!UUID.test(id)) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where id = $1 for update`, [id]);
      if (!row) return fail("NOT_FOUND", "신청을 찾을 수 없습니다.");
      const bad = check(row);
      if (bad) return bad;
      if (row.version !== expectedVersion) return fail("VERSION_CONFLICT", "보는 사이에 신청이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
      await tx.query(`update applications set ${set}, version = version + 1, admin_attention = false, updated_at = $2 where id = $1`, [id, now]);
      await this.log(tx, id, now, "admin", action, {});
      return { ok: true };
    });
    if (!res.ok) return res;
    await this.syncCalendar(id);
    this.changed(id);
    return res;
  }

  /** 신청 번호로 (관리 화면의 찾기·보기 링크) */
  async getByRefNo(refNo: string): Promise<ApplicationView | null> {
    if (!/^CC[0-9A-Z]{6}$/.test(refNo)) return null;
    const [row] = await this.db.query<Row>(`select ${COLS} from applications where ref_no = $1`, [refNo]);
    return row ? toView(row) : null;
  }

  /**
   * 번호·연락처 복구 전용. 원래 고객 token 은 hash 로만 저장되어 되살릴 수 없고,
   * 연락처 확인이 끝난 caller 에 view 만 돌린다. contactMatches 는 저장 데이터만 본다.
   */
  async getForRecovery(db: Db, refNo: string, contactMatches: (data: ApplicationData) => boolean): Promise<ApplicationView | null> {
    if (!/^CC[0-9A-Z]{6}$/.test(refNo)) return null;
    const [row] = await db.query<Row>(`select ${COLS} from applications where ref_no = $1`, [refNo]);
    return row && contactMatches(withDataDefaults(row.data)) ? toView(row) : null;
  }

  /** 카카오 사용자(해시)에 이어진 신청 (최근 것부터 10건) */
  async listForKakaoUser(userHash: string): Promise<ApplicationView[]> {
    const rows = await this.db.query<Row>(
      `select ${COLS} from applications where id in (select application_id from kakao_links where user_hash = $1) order by created_at desc limit 10`,
      [userHash],
    );
    return rows.map(toView);
  }

  /**
   * 카카오 사용자가 사람을 찾았을 때의 소식. 손님 글은 저장하지 않고, 이어진 최근 신청에
   * "새 소식" 표시와 정해진 한 줄만 남긴다. 같은 신청에는 12시간에 한 번만.
   * 대표의 카카오 알림(human_requested)도 같은 때에 한 통. 이어진 (닫히지 않은) 신청이 없으면 "신청 없음" 으로
   * (같은 사용자에는 12시간에 한 번, 프로세스의 메모리로만 센다). utterance 는 알림에만 (앞 60자는 받는 쪽이 자른다).
   * userHash 가 null 이면 (연결 키가 없음) 사용자를 가릴 수 없으므로 "신청 없음" 으로 보내기만 한다.
   */
  async notifyHumanRequestedForKakaoUser(userHash: string | null, utterance = ""): Promise<boolean> {
    if (userHash === "") return false;
    const now = this.clock.now();
    const since = new Date(now.getTime() - HUMAN_NOTICE_MS);
    const text = utterance.slice(0, 200);
    if (userHash === null) {
      this.customerEvent({ kind: "human_requested", applicationId: "", refNo: "", name: "", text });
      return false;
    }
    const [row] = await this.db.query<{ id: string }>(
      `select a.id
       from applications a
       join kakao_links l on l.application_id = a.id
       where l.user_hash = $1
         and a.status not in ('cancelled', 'rejected')
         and not exists (
           select 1 from application_history h
           where h.application_id = a.id
             and h.action = 'kakao_human_requested'
             and h.at > $2
         )
       order by a.created_at desc, a.id desc
       limit 1`,
      [userHash, since],
    );
    if (!row) {
      // 이어진 신청이 있는데 12시간 안에 이미 알렸으면 여기서 끝. 하나도 없으면 "신청 없음" 으로 대표에게만
      const [live] = await this.db.query<{ id: string }>(
        `select a.id from applications a join kakao_links l on l.application_id = a.id
         where l.user_hash = $1 and a.status not in ('cancelled', 'rejected') limit 1`,
        [userHash],
      );
      if (!live && this.unlinkedHumanNoticeDue(userHash, now)) {
        this.customerEvent({ kind: "human_requested", applicationId: "", refNo: "", name: "", text, groupKey: userHash });
      }
      return false;
    }
    let who: Who | null = null;
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<Pick<Row, "ref_no" | "data">>(
        "update applications set admin_attention = true, updated_at = $2 where id = $1 returning ref_no, data",
        [row.id, now],
      );
      if (rows.length === 0) return;
      await this.log(tx, row.id, now, "system", "kakao_human_requested", {});
      who = { refNo: rows[0].ref_no ?? "", name: withDataDefaults(rows[0].data).name };
    });
    if (!who) return false;
    this.changed(row.id);
    this.customerEvent({ kind: "human_requested", applicationId: row.id, ...(who as Who), text });
    return true;
  }

  /** 신청이 없는 카카오 사용자의 상담원 요청: 같은 사용자에는 12시간에 한 번 (메모리. 오래된 것은 지우고, 너무 많으면 비운다) */
  private readonly unlinkedHumanNotices = new Map<string, number>();
  private unlinkedHumanNoticeDue(userHash: string, now: Date): boolean {
    const t = now.getTime();
    for (const [k, at] of this.unlinkedHumanNotices) if (t - at >= HUMAN_NOTICE_MS) this.unlinkedHumanNotices.delete(k);
    const last = this.unlinkedHumanNotices.get(userHash);
    if (last !== undefined && t - last < HUMAN_NOTICE_MS) return false;
    if (this.unlinkedHumanNotices.size >= 10_000) this.unlinkedHumanNotices.clear();
    this.unlinkedHumanNotices.set(userHash, t);
    return true;
  }

  /** 기록 남기기 (카카오 연결·해제 등 다른 모듈이 쓴다) */
  async logEvent(id: string, actor: HistoryEntry["actor"], action: string, detail: object): Promise<void> {
    await this.log(this.db, id, this.clock.now(), actor, action, detail);
    this.changed(id);
  }

  /** 고객이 견적에 문의를 남긴다 (대표는 카카오톡으로 답한다). 한 신청에 하루 10건까지 */
  async inquireEstimate(token: string, message: string): Promise<{ ok: true } | Fail> {
    if (!looksLikeToken(token)) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
    const text = stripControl(message, { multiline: true }).trim();
    if (!text) return fail("INVALID", "문의 내용을 적어 주세요.");
    if (text.length > 1000) return fail("INVALID", "문의는 1000자 이내로 적어 주세요.");
    const now = this.clock.now();
    const res = await this.db.transaction(async (tx): Promise<{ ok: true; id: string; event: CustomerEvent } | Fail> => {
      const [row] = await tx.query<Row>(`select ${COLS} from applications where token_hash = $1 for update`, [hashToken(token)]);
      if (!row) return fail("NOT_FOUND", "링크가 올바르지 않습니다.");
      if (isClosed(row.status)) return fail("CLOSED", CLOSED_MSG[row.status]);
      if (!row.estimate) return fail("INVALID", "아직 견적이 없습니다.");
      const [{ n }] = await tx.query<{ n: number }>("select count(*)::int as n from estimate_inquiries where application_id = $1 and at > $2", [
        row.id,
        new Date(now.getTime() - 24 * 3600_000),
      ]);
      if (n >= 10) return fail("RATE_LIMITED", "문의가 많습니다. 카카오톡으로 연락해 주세요.");
      await tx.query("insert into estimate_inquiries (application_id, at, estimate_version, message) values ($1, $2, $3, $4)", [row.id, now, row.estimate.version, text]);
      await tx.query("update applications set admin_attention = true where id = $1", [row.id]);
      // 기록에는 내용을 넣지 않는다 (문의 목록에만)
      await this.log(tx, row.id, now, "customer", "estimate_inquiry", { estimateVersion: row.estimate.version });
      return { ok: true, id: row.id, event: { kind: "inquiry", applicationId: row.id, ...whoOf(row), text } };
    });
    if (!res.ok) return res;
    this.changed(res.id);
    this.customerEvent(res.event);
    return { ok: true };
  }

  async estimateInquiries(id: string): Promise<{ at: Date; estimateVersion: number | null; message: string }[]> {
    if (!UUID.test(id)) return [];
    const rows = await this.db.query<{ at: Date; estimate_version: number | null; message: string }>(
      "select at, estimate_version, message from estimate_inquiries where application_id = $1 order by id",
      [id],
    );
    return rows.map((r) => ({ at: r.at, estimateVersion: r.estimate_version, message: r.message }));
  }

  /** 고객 화면용: 자기 신청의 문의 */
  async estimateInquiriesForCustomer(token: string): Promise<{ at: Date; message: string }[]> {
    const v = await this.getForCustomer(token);
    if (!v) return [];
    return (await this.estimateInquiries(v.id)).map((x) => ({ at: x.at, message: x.message }));
  }

  async history(id: string): Promise<HistoryEntry[]> {
    if (!UUID.test(id)) return [];
    return this.db.query<HistoryEntry>("select at, actor, action, detail from application_history where application_id = $1 order by id", [id]);
  }

  /**
   * L-r2-4: 예전 시간대 id 가 남은 신청을 지금의 am/pm 으로 옮긴다 (서버 시작 때 한 번, 몇 번 돌려도 같음).
   * 옮긴 신청은 version 을 올리고(열려 있던 승인 화면은 다시 확인하게), 진행 중이면 확인 표시를 켜고, 기록을 남기고, 캘린더를 다시 맞춘다.
   * 여러 프로세스가 동시에 돌려도 한 신청은 한 번만 옮겨진다.
   */
  async migrateLegacyTimeSlots(): Promise<{ moved: number; cleared: number }> {
    const current = this.opts.timeSlots.map((t) => t.id);
    const rows = await this.db.query<{ id: string; approved_time_slot: string }>(
      "select id, approved_time_slot from applications where approved_time_slot is not null and not (approved_time_slot = any($1))",
      [current],
    );
    let moved = 0;
    let cleared = 0;
    const now = this.clock.now();
    for (const r of rows) {
      const start = LEGACY_SLOT_STARTS[r.approved_time_slot];
      const to = start ? (start < "13:00" ? "am" : "pm") : null;
      if (to !== null && !current.includes(to)) continue;
      // L-r3-3: 옛 값이 그대로일 때만 바꾼다 → 다른 프로세스가 먼저 옮겼으면 0행이라 건너뛴다 (기록·version 이 두 번 생기지 않음).
      // 확인 표시는 아직 진행 중인 신청(승인 대기·승인됨)에만 켠다. 취소·거절로 끝난 신청은 조용히 값만 고친다.
      const done = await this.db.transaction(async (tx) => {
        const updated = await tx.query(
          `update applications set approved_time_slot = $2, version = version + 1, updated_at = $4,
             admin_attention = case when status in ('pending', 'approved') then true else admin_attention end
           where id = $1 and approved_time_slot = $3 returning id`,
          [r.id, to, r.approved_time_slot, now],
        );
        if (updated.length === 0) return false;
        await this.log(tx, r.id, now, "system", "time_slot_migrated", { from: r.approved_time_slot, to });
        return true;
      });
      if (!done) continue;
      if (to) moved++;
      else cleared++;
      await this.syncCalendar(r.id);
      this.changed(r.id);
    }
    return { moved, cleared };
  }

  // ───────── 보관 기간 ─────────

  /**
   * 보관 기간이 지난 신청을 행째 지운다 (처리 기록은 on delete cascade 로 함께). 설정이 없으면 아무것도 하지 않는다.
   * - 배송 완료: status = approved, 취소 요청 없음, 배송일 <= 오늘 - doneDays  (= 배송일 + N일 이 되는 날부터)
   * - 거절·취소: 거절/취소한 시각의 일본 날짜 <= 오늘 - closedDays
   * "오늘"·"날짜"는 delivery.timeZone(Asia/Tokyo) 기준. 지운 건수만 retention_purges 에 남긴다.
   * 캘린더 일정은 건드리지 않는다 (지운 뒤에는 이 신청의 반영도 일어나지 않는다).
   */
  async purgeExpired(): Promise<{ done: number; closed: number; keptCalendarNotRemoved: number }> {
    const { doneDays, closedDays } = this.retention;
    if (doneDays === null && closedDays === null) return { done: 0, closed: 0, keptCalendarNotRemoved: 0 };
    const now = this.clock.now();
    const tz = this.opts.delivery.timeZone;
    const today = todayIn(tz, now);
    const result = await this.db.transaction(async (tx) => {
      let done = 0;
      let closed = 0;
      let keptCalendarNotRemoved = 0;
      if (doneDays !== null) {
        // 입금 흐름 전의 승인(payment_status = none): 배송일 기준 (전과 같다).
        // 입금 흐름의 신청: 거래 완료한 날 기준 (거래 완료 전·환불 대기는 지우지 않는다)
        const rows = await tx.query(
          `delete from applications
           where (status = 'approved' and payment_status = 'none' and not cancel_requested and approved_delivery_date <= $1::date)
              or (status = 'completed' and payment_status <> 'refund_pending' and (completed_at at time zone $2)::date <= $1::date)
           returning id`,
          [addDays(today, -doneDays), tz],
        );
        done = rows.length;
        if (done > 0) await tx.query("insert into retention_purges (at, kind, days, count) values ($1, 'done', $2, $3)", [now, doneDays, done]);
      }
      if (closedDays !== null) {
        const cutoff = addDays(today, -closedDays);
        const expired = `status in ('cancelled', 'rejected') and payment_status <> 'refund_pending'
             and ((case when status = 'cancelled' then cancelled_at else rejected_at end) at time zone $2)::date <= $1::date`;
        // REVIEW-pg L1: 승인된 적이 있는데 일정 삭제가 끝났다고 기록되지 않은 신청(캘린더 반영 실패 등)은 지우지 않는다.
        // 지우면 Google 에 주소가 든 일정이 남고, "캘린더 다시 반영" 도 더는 할 수 없기 때문. 대표가 다시 반영하면 다음 번에 지운다.
        const calendarClear = `(approved_delivery_date is null or (calendar_status = 'synced' and calendar_version = version))`;
        const rows = await tx.query(`delete from applications where ${expired} and ${calendarClear} returning id`, [cutoff, tz]);
        closed = rows.length;
        const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from applications where ${expired} and not ${calendarClear}`, [cutoff, tz]);
        keptCalendarNotRemoved = n;
        if (closed > 0) await tx.query("insert into retention_purges (at, kind, days, count) values ($1, 'closed', $2, $3)", [now, closedDays, closed]);
      }
      return { done, closed, keptCalendarNotRemoved };
    });
    if (result.done || result.closed) this.changed(null);
    return result;
  }

  // ───────── 캘린더 ─────────

  /**
   * DB 의 지금 상태에서 "있어야 할 캘린더 모습"을 계산해 맞춘다 (멱등).
   * 겹침 대책 (M1):
   *  1) 같은 프로세스 안에서는 신청별로 한 줄로 세운다.
   *  2) 반영이 끝난 뒤, 읽었던 version 이 그대로일 때만 결과를 기록한다.
   *     그 사이 다른 곳(다른 프로세스 포함)이 상태를 바꿨으면 다시 읽어 다시 맞춘다.
   *     → 늦게 끝난 오래된 upsert 가 일정을 되살려도, 마지막에 최신 상태로 덮인다.
   */
  private syncCalendar(id: string, opts: { force?: boolean } = {}): Promise<void> {
    const prev = this.syncChains.get(id) ?? Promise.resolve();
    const next = prev.then(() => this.syncUntilStable(id, opts.force ?? false));
    const tail = next.catch(() => {});
    this.syncChains.set(id, tail);
    void tail.then(() => {
      if (this.syncChains.get(id) === tail) this.syncChains.delete(id);
    });
    return next;
  }

  private async syncUntilStable(id: string, force: boolean): Promise<void> {
    for (let round = 0; round < MAX_SYNC_ROUNDS; round++) {
      const [row] = await this.db.query<Row>(`select ${COLS} from applications where id = $1`, [id]);
      if (!row) return;
      // 앞 줄의 반영이 이미 이 version 을 맞춰 두었으면 다시 보내지 않는다 (Google 호출을 아낀다).
      // 단 첫 바퀴에서만: 두 번째 바퀴부터는 방금 우리가 오래된 내용으로 덮어썼을 수 있으므로 반드시 다시 보낸다.
      if (!force && round === 0 && row.calendar_status === "synced" && row.calendar_version === row.version) return;
      const view = toView(row);
      let status: CalendarStatus = view.calendarStatus;
      let error: string | null = null;
      try {
        if (!view.approved) {
          // 한 번도 승인되지 않음 → 일정 없음
        } else if (removesEvent(view.status)) {
          await this.calendar.remove(view.id);
          await this.calendar.remove(endEventKey(view.id));
          status = "synced";
        } else {
          await this.calendar.upsert(this.buildEvent(view));
          if (view.pickup) await this.calendar.upsert(this.buildEndEvent(view));
          else await this.calendar.remove(endEventKey(view.id));
          status = "synced";
        }
      } catch (e) {
        status = "error";
        error = e instanceof CalendarUnavailableError ? e.code : "CALENDAR_ERROR";
      }
      const written = await this.db.query(
        "update applications set calendar_status = $2, calendar_error = $3, calendar_version = $4 where id = $1 and version = $4 returning id",
        [id, status, error, view.version],
      );
      if (written.length === 1) {
        if (error) await this.log(this.db, id, this.clock.now(), "system", "calendar_error", { code: error });
        return;
      }
      // 반영하는 사이에 상태가 바뀜 → 다시 읽고 다시 맞춘다
    }
    await this.db.query("update applications set calendar_status = 'error', calendar_error = 'SYNC_UNSTABLE' where id = $1", [id]);
    await this.log(this.db, id, this.clock.now(), "system", "calendar_error", { code: "SYNC_UNSTABLE" });
  }

  /**
   * 캘린더 일정 (feat/confirm-flow: 배송 담당자가 이 일정을 보고 현장에 간다).
   * 설명은 현장에서 필요한 순서로: 표시(취소 요청 등) → 시간 → 고객·연락처 → 배송지 → 물품 → 회수 예정 → 입금 → 메모 → 번호·관리 화면.
   * 연락처(이름·전화·카카오톡 ID)는 ② 캘린더 동의 v2 이상으로 동의한 신청만 넣는다 (v1 은 "들어가지 않는 것: 이름, 연락처" 였다).
   * 계좌·내 신청 링크·이용 부동산·입국 형태는 넣지 않는다. Google 의 설명 길이(8,192자) 안으로 자른다.
   */
  buildEvent(view: ApplicationView): CalendarEvent {
    const a = view.approved!;
    const d = view.data;
    const o = this.opts;
    const slot = o.timeSlots.find((s) => s.id === a.timeSlotId) ?? null;
    const labels = (ids: string[], list: { id: string; label: string }[]) => ids.map((x) => labelOf(list, x)).join(", ") || "-";
    // [미입금]: 입금 대기 중 (입금 확인으로 걷힌다. 오너 결정)
    const unpaid = view.status === "approved" && view.payment.status === "awaiting" ? `${UNPAID_MARK} ` : "";
    const mark = (view.cancelRequested ? `${CANCEL_MARK} ` : view.changeRequested ? `${CHANGE_MARK} ` : "") + unpaid;
    const no = view.id.slice(0, 8);
    const contactOk = calendarTemplateOf(view.consent.calendar?.version) >= CALENDAR_CONTACT_TEMPLATE;
    // 현관 비밀번호는 ② v3 (그 항목을 적은 판) 이상으로 동의한 신청만
    const doorOk = calendarTemplateOf(view.consent.calendar?.version) >= CALENDAR_DOOR_TEMPLATE;
    // 제목: 번호·시간대 + (② v2 이상이면) 이름·지역 (대표의 답). 길면 자른다
    const who = contactOk ? [clip(d.name, 20), areaOf(d.addressJa)].filter(Boolean).join(" · ") : "";
    const title = clip(`${mark}입주 배송 #${no} ${slot?.short ?? "종일"}${who ? ` · ${who}` : ""}`, CALENDAR_TITLE_MAX);
    const base = (process.env.APP_BASE_URL ?? "").replace(/\/+$/, "");
    const p = view.proposal;
    const pickup = view.pickup;
    const extra = groupCellText(d, o, "extraAppliances");
    const furniture = groupCellText(d, o, "rentalFurniture");
    const pay = view.payment;
    const payLine =
      pay.status === "awaiting"
        ? `입금: 대기 (기한 ${pay.dueDate ?? "-"}, 청구 ${yen(pay.amount ?? 0)}) — 아직 미입금`
        : pay.status === "confirmed" && pay.paid
          ? `입금: 확인 (${pay.paid.on}, ${yen(pay.paid.amount)})`
          : pay.status === "refund_pending"
            ? "입금: 환불 대기"
            : pay.status === "refunded"
              ? "입금: 환불 완료"
              : "입금: - (입금 흐름 전의 신청)";
    const lines: (string | null)[] = [
      view.cancelRequested ? "※ 고객이 취소를 요청했습니다. 관리 화면에서 취소를 승인하면 이 일정은 지워집니다." : null,
      view.cancelRequested && view.cancelFee ? `※ ${CANCEL_FEE_NOTICE.admin}` : null,
      !view.cancelRequested && view.changeRequested ? "※ 고객이 확정 후 내용을 바꿨습니다. 관리 화면에서 배송일을 다시 정해 고객 확정을 받아 주세요." : null,
      p && !p.declined ? `※ 날짜 변경을 고객에게 제안 중: ${p.deliveryDate} ${labelOf(o.timeSlots, p.timeSlotId)} (고객이 확정하기 전까지는 이 일정 그대로)` : null,
      p && p.declined ? "※ 날짜 변경 제안을 고객이 받지 않았습니다 (이 일정 그대로)" : null,
      `■ 시간: ${a.deliveryDate} ${slot ? `${slot.label}` : "종일"}`,
      "■ 고객",
      contactOk ? `이름: ${d.name}` : "이름·연락처: 관리 화면에서 (캘린더 기록 동의 v2 전의 신청)",
      contactOk ? `전화: ${d.phone || "-"}` : null,
      contactOk && d.kakaoId ? `카카오톡 ID: ${d.kakaoId}` : null,
      contactOk && !d.kakaoId && d.contact ? `연락처: ${d.contact}` : null,
      `인원: ${d.residentsCount}명 / 입주일: ${d.moveInDate}`,
      "■ 배송지",
      `주소: ${d.postalCode ? `〒${d.postalCode} ` : ""}${d.addressJa}`,
      `맨션·호실: ${d.buildingNameJa} ${d.roomNumber}`,
      d.floor ? `층: ${d.floor}` : null,
      `엘리베이터: ${d.elevator ? "있음" : "없음"}`,
      d.autoLock ? `오토록: ${autoLockText(d.autoLock)}` : null,
      d.doorCode && doorOk ? `현관 비밀번호: ${d.doorCode}` : null,
      d.parking || d.parkingNote ? `주차: ${[d.parking ? PARKING_LABEL[d.parking] : "", d.parkingNote].filter(Boolean).join(" · ")}` : null,
      "■ 물품",
      `서비스: ${labelOf(o.serviceTypes, d.serviceType)}`,
      // 예전 신청(기간 없음)은 줄을 넣지 않는다
      d.rentalTerm ? `렌탈 기간: ${labelOf(o.rentalTerms, d.rentalTerm)}` : null,
      `기본 가전: ${labels(d.basicAppliances, o.basicAppliances.options)}`,
      `희망 가전: ${labels(d.desiredAppliances, o.desiredAppliances.options)}`,
      extra ? `추가 가전: ${extra}` : null,
      furniture ? `렌탈 가구: ${furniture}` : null,
      `바닥 보호 시트: ${labelOf(o.floorSheet, d.floorSheet)}`,
      `자전거: ${d.bicycle ? "O" : "X"}`,
      d.otherExtras ? `기타: ${d.otherExtras}` : null,
      `할인 적용: ${a.discountApplied ? "적용" : "미적용"} / 용량 업: ${a.upgradeApplied ? "적용" : "미적용"}`,
      pickup
        ? pickup.manual
          ? `■ 회수일: ${pickup.date}`
          : `■ 회수 예정: ${pickup.date} 무렵 (배송일 + 렌탈 ${labelOf(o.rentalTerms, d.rentalTerm)}. 날짜는 따로 연락)`
        : null,
      `■ ${payLine}`,
      // 고객이 동의한 견적의 합계
      view.estimate && view.estimate.agreedVersion === view.estimate.version
        ? `견적 합계: ${yen(view.estimate.total)} (세금 포함, 세전 ${yen(view.estimate.subtotal)}, 견적 v${view.estimate.version})`
        : null,
      view.deliveredAt ? "납품 완료" : null,
      view.status === "completed" ? "거래 완료" : null,
      a.adminNote ? `■ 메모: ${a.adminNote}` : null,
      `■ 신청 ${view.refNo || `#${no}`} (관리 화면: ${base}/admin/${view.id})`,
    ];
    let description = lines.filter((x): x is string => x !== null).join("\n");
    if (description.length > CALENDAR_DESCRIPTION_MAX) description = `${description.slice(0, CALENDAR_DESCRIPTION_MAX - 20)}\n…(관리 화면에서 확인)`;
    return {
      key: view.id,
      title,
      description,
      date: a.deliveryDate,
      start: slot?.start ?? null,
      end: slot?.end ?? null,
      timeZone: o.delivery.timeZone,
    };
  }

  /** 대표용 회수 준비 일정. 고객에게 보내는 배송 일정은 buildEvent() 그대로 둔다 */
  buildEndEvent(view: ApplicationView): CalendarEvent {
    const pickup = view.pickup!;
    const no = view.id.slice(0, 8);
    const choice = view.endChoice;
    const lines = [
      `■ 회수 예정: ${pickup.date}${pickup.manual ? "" : " 무렵"}`,
      `■ 신청 ${view.refNo || `#${no}`} (관리 화면: ${(process.env.APP_BASE_URL ?? "").replace(/\/+$/, "")}/admin/${view.id})`,
      choice ? `■ 고객 선택: ${choice.choice} (${choice.status})` : "■ 고객 선택: 아직 없음 — 30~45일 전에 알림 문구를 보내 주세요",
      view.endContactedAt ? "■ 알림 문구를 보냈습니다" : "■ 알림 문구 아직",
    ];
    return {
      key: endEventKey(view.id),
      title: clip(`회수 준비 #${no} ${view.data.name}`, CALENDAR_TITLE_MAX),
      description: lines.join("\n"),
      date: addDays(pickup.date, -30),
      start: null,
      end: null,
      timeZone: this.opts.delivery.timeZone,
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
