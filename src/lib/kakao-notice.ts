import type { ApplicationView } from "./applications";
import { bankLine, overseasLines, overseasRemit, OVERSEAS_NOTES, type BankAccount } from "./bank";
import { yen } from "./estimate";
import { labelOf, type IntakeOptions } from "./config";
import { addDays } from "./dates";
import { feeText } from "./cancel-fee";

/**
 * 대표가 '복사'로 카카오 1:1 채팅에 붙이는 안내 문구 (feat/kakao-flow S2, 한국어).
 * - 단계마다 정해진 글. 머리에 신청 번호와 이름의 첫 글자만 (다른 방에 잘못 붙여도 알아보게, 이름 전체는 넣지 않는다)
 * - 넣는 링크는 보기 링크(/my#v=, 서명·7일·보기와 견적 동의만)뿐. /my 의 원래 링크(#t=)·연결 코드는 넣지 않는다
 * - 계좌는 입금 안내에만 (설정이 비면 "계좌는 별도 안내")
 * - feat/confirm-flow: 한 장면에 한 통. 복사 한 번으로 끝나게.
 *   · 배송일 확인 요청(date_proposal): 대표가 날을 고른 뒤. 고객이 링크에서 조건에 동의하고 확정
 *   · 배송일 확정·입금 안내(payment_request): 배송일 + 일본 계좌 이체 + (설정이 있으면) 해외 송금을 소제목으로 나눠 한 통에
 *   · 입금 기한 안내(payment_reminder): 기한이 가까운데(REMINDER_DAYS_BEFORE 일 전부터) 아직 입금이 없을 때만, 확정·입금 안내 대신
 * - 카카오 말풍선의 NOTICE_MAX_CHARS 안
 */
export type NoticeKind =
  | "estimate_issued"
  | "estimate_reissued"
  | "agreed"
  | "date_proposal"
  | "payment_request"
  | "payment_reminder"
  | "payment_confirmed"
  | "delivered"
  | "completed"
  | "cancelled"
  | "refunded"
  | "rejected";

export const NOTICE_TITLE: Record<NoticeKind, string> = {
  estimate_issued: "견적 발행",
  estimate_reissued: "견적 다시 발행",
  agreed: "견적 동의 확인",
  date_proposal: "배송일 확인 요청",
  payment_request: "배송일 확정·입금 안내",
  payment_reminder: "입금 기한 안내",
  payment_confirmed: "입금 확인",
  delivered: "납품 완료",
  completed: "거래 완료",
  cancelled: "취소 처리 완료",
  refunded: "환불 완료",
  rejected: "접수 불가 안내",
};

export const NOTICE_MAX_CHARS = 1000;
/** 입금 기한 안내는 기한의 이 일수 전부터 (아직 입금 전일 때만) */
export const REMINDER_DAYS_BEFORE = 1;

export type NoticeOptions = {
  bank: BankAccount;
  viewUrl: string | null;
  options: IntakeOptions;
  /** 오늘 (Asia/Tokyo, YYYY-MM-DD). 입금 기한 안내를 낼지 정한다. 없으면 기한 안내를 내지 않는다 */
  today?: string;
  /** 확정 후 취소 수수료 (배송일 확인 요청에 한 줄) */
  cancelFeeYen?: number;
  /** 그 수수료가 세금 별도인가 (기본: 세금 별도. 대표의 답) */
  feeTaxExcluded?: boolean;
};

export type Notice = { kind: NoticeKind; title: string; text: string };

/** 이름의 첫 글자 + ○○ (예: 김○○). 비면 "고객" */
export function maskedName(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? `${first}○○` : "고객";
}

function md(iso: string | null): string {
  if (!iso) return "-";
  const [, m, d] = iso.split("-");
  return `${Number(m)}월 ${Number(d)}일`;
}

/** 입금 기한 안내를 낼 때인가 (입금 대기 + 기한의 REMINDER_DAYS_BEFORE 일 전부터) */
export function reminderDue(v: Pick<ApplicationView, "stage" | "payment">, today: string | undefined): boolean {
  return !!today && v.stage === "payment_awaiting" && !!v.payment.dueDate && today >= addDays(v.payment.dueDate, -REMINDER_DAYS_BEFORE);
}

/** 지금 장면의 문구 (한 통. 보낼 것이 없는 단계는 빈 배열) */
export function noticesFor(v: ApplicationView, o: NoticeOptions): Notice[] {
  const kinds: NoticeKind[] = [];
  const openProposal = v.proposal && !v.proposal.declined && v.status !== "cancelled" && v.status !== "rejected" && v.status !== "completed" && !v.cancelRequested;
  if (openProposal) kinds.push("date_proposal");
  else switch (v.stage) {
    case "estimate_awaiting":
      kinds.push(v.estimate && v.estimate.version > 1 ? "estimate_reissued" : "estimate_issued");
      break;
    case "agreed":
      kinds.push("agreed");
      break;
    case "payment_awaiting":
      kinds.push(reminderDue(v, o.today) ? "payment_reminder" : "payment_request");
      break;
    case "paid":
      kinds.push("payment_confirmed");
      break;
    case "delivered":
      kinds.push("delivered");
      break;
    case "completed":
      kinds.push("completed");
      break;
    case "cancelled":
      kinds.push(v.payment.status === "refunded" ? "refunded" : "cancelled");
      break;
    case "rejected":
      kinds.push(v.payment.status === "refunded" ? "refunded" : "rejected");
      break;
    default:
      break;
  }
  return kinds.map((k) => ({ kind: k, title: NOTICE_TITLE[k], text: noticeText(k, v, o) }));
}

const WD = ["일", "월", "화", "수", "목", "금", "토"];
function mdw(iso: string): string {
  return `${md(iso)}(${WD[new Date(`${iso}T00:00:00Z`).getUTCDay()]})`;
}

export function noticeText(kind: NoticeKind, v: ApplicationView, o: NoticeOptions): string {
  const head = `[클린케어] 신청 ${v.refNo} (${maskedName(v.data.name)} 님)`;
  const e = v.estimate;
  const a = v.approved;
  const slot = a ? labelOf(o.options.timeSlots, a.timeSlotId) : "";
  const pay = v.payment;
  const amount = yen(pay.amount ?? e?.total ?? 0);
  const remit = overseasRemit(o.bank);
  // 입금: 공통 → 일본 계좌 → 해외 송금 (설정이 있을 때만) 을 소제목으로 나눈다
  const payBlock = [
    "■ 입금",
    `· 입금액: ${amount} (세금 포함)`,
    `· 입금 기한: ${md(pay.dueDate)}까지`,
    `· 입금자명: ${v.refNo} 성함 (예: ${v.refNo} 홍길동)`,
    "",
    "■ 일본의 은행에서",
    `· 계좌: ${bankLine(o.bank)}`,
    "· 이체 수수료는 고객님 부담입니다.",
    ...(remit ? ["", "■ 해외(한국 등)의 은행에서", `· 송금액: ${amount} (JPY)`, ...overseasLines(remit, v.refNo), ...OVERSEAS_NOTES.map((n) => `※ ${n}`)] : []),
  ];
  let body: string[];
  switch (kind) {
    case "estimate_issued":
    case "estimate_reissued":
      body = [
        kind === "estimate_reissued" ? `바뀐 견적(v${e?.version ?? 1}, 합계 ${yen(e?.total ?? 0)})을 다시 보냈습니다.` : `견적(v${e?.version ?? 1}, 합계 ${yen(e?.total ?? 0)})을 보냈습니다.`,
        "아래 링크나 채팅방 메뉴의 [내 신청] → [견적 확인] 에서 내용을 보고 [동의합니다] 를 눌러 주세요.",
      ];
      break;
    case "agreed":
      body = [`견적(v${e?.version ?? 1})에 동의해 주셔서 감사합니다. 배송일을 정해 다시 연락드리겠습니다.`];
      break;
    case "date_proposal": {
      const p = v.proposal!;
      const ps = labelOf(o.options.timeSlots, p.timeSlotId);
      body = [
        a ? "배송일을 아래로 바꾸고 싶습니다." : "배송일을 아래로 잡았습니다.",
        `· 배송일: ${mdw(p.deliveryDate)} ${ps}`,
        p.fit === "outside" ? "※ 고르신 후보일이 아닌 날입니다 (희망 기간 안)." : p.fit === "date_only" ? "※ 고르신 날이지만 다른 시간대입니다." : null,
        a ? `· 지금 확정된 날(${md(a.deliveryDate)} ${slot})은 새 날을 확정하실 때까지 그대로입니다.` : null,
        "",
        "아래 링크에서 취소·변경 조건을 확인하고 [이 일정으로 확정합니다] 를 눌러 주세요. 눌러 주셔야 예약이 확정됩니다.",
        o.cancelFeeYen !== undefined && o.cancelFeeYen > 0 ? `· 확정 후 고객 사정으로 취소하시면 취소 수수료 ${feeText(o.cancelFeeYen, o.feeTaxExcluded ?? true)}이 듭니다.` : null,
        "어려우시면 같은 화면에서 바라는 날을 적어 보내 주세요.",
      ].filter((x): x is string => x !== null);
      break;
    }
    case "payment_request":
      body = [`배송일이 ${a ? `${mdw(a.deliveryDate)} ${slot}` : "-"}으로 확정되었습니다.`, "입금을 확인하면 배송을 준비합니다 (선불).", "", ...payBlock];
      break;
    case "payment_reminder":
      body = [
        `입금 기한(${md(pay.dueDate)})이 다가왔습니다. 아직 입금 전이시면 아래로 입금해 주세요. 이미 입금하셨다면 이 안내는 넘겨 주세요.`,
        `(배송일 ${a ? `${mdw(a.deliveryDate)} ${slot}` : "-"})`,
        "",
        ...payBlock,
      ];
      break;
    case "payment_confirmed":
      body = [`${pay.paid ? `${yen(pay.paid.amount)} ` : ""}입금을 확인했습니다. 감사합니다.`, `배송일 ${a ? `${md(a.deliveryDate)} ${slot}` : "-"}에 찾아뵙겠습니다.`];
      break;
    case "delivered":
      body = ["납품을 마쳤습니다. 이용 중 불편한 점이 있으면 이 채팅으로 알려 주세요."];
      break;
    case "completed":
      body = ["거래가 모두 끝났습니다. 이용해 주셔서 감사합니다."];
      break;
    case "cancelled":
      body = [
        "취소 처리를 마쳤습니다.",
        v.cancelFeeAmount !== null && v.cancelFeeAmount > 0 ? `· 취소 수수료: ${yen(v.cancelFeeAmount)}` : null,
        pay.status === "refund_pending" && pay.refundAmount !== null ? `· 환불액: ${yen(pay.refundAmount)} (대표가 이체해 드립니다. 받으실 계좌를 이 채팅으로 알려 주세요)` : null,
      ].filter((x): x is string => x !== null);
      break;
    case "refunded":
      body = [`환불(${yen(pay.refundAmount ?? 0)}) 이체를 마쳤습니다. 확인 부탁드립니다.`];
      break;
    case "rejected":
      body = [
        "죄송하지만 이번 신청은 받을 수 없게 되었습니다. 자세한 이유는 아래 링크에서 볼 수 있습니다.",
        pay.status === "refund_pending" && pay.refundAmount !== null ? `· 환불액: ${yen(pay.refundAmount)} (받으실 계좌를 이 채팅으로 알려 주세요)` : null,
      ].filter((x): x is string => x !== null);
      break;
  }
  const tail = o.viewUrl ? [`자세히 보기: ${o.viewUrl}`, "(링크는 7일 동안 열립니다. 그 뒤에는 채팅방 메뉴의 [내 신청] 을 눌러 주세요)"] : ["채팅방 메뉴의 [내 신청] 에서도 볼 수 있습니다."];
  const text = [head, "", ...body, "", ...tail].join("\n");
  return text.length <= NOTICE_MAX_CHARS ? text : text.slice(0, NOTICE_MAX_CHARS);
}
