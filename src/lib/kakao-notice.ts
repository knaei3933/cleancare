import type { ApplicationView } from "./applications";
import { bankLine, overseasLines, overseasRemit, OVERSEAS_NOTES, type BankAccount } from "./bank";
import { yen } from "./estimate";
import { labelOf, type IntakeOptions } from "./config";

/**
 * 대표가 '복사'로 카카오 1:1 채팅에 붙이는 안내 문구 (feat/kakao-flow S2, 한국어).
 * - 단계마다 정해진 글. 머리에 신청 번호와 이름의 첫 글자만 (다른 방에 잘못 붙여도 알아보게, 이름 전체는 넣지 않는다)
 * - 넣는 링크는 보기 링크(/my#v=, 서명·7일·보기와 견적 동의만)뿐. /my 의 원래 링크(#t=)·연결 코드는 넣지 않는다
 * - 계좌는 입금 안내에만 (설정이 비면 "계좌는 별도 안내")
 * - 해외 송금(한국의 은행 → 일본 계좌)은 설정에 영문 은행 이름·SWIFT·지점 번호가 있을 때만, '해외 송금 시' 문구로 따로 (한 통이 길어지지 않게)
 * - 카카오 말풍선의 1000자 안
 */
export type NoticeKind =
  | "estimate_issued"
  | "estimate_reissued"
  | "agreed"
  | "payment_request"
  | "payment_overseas"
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
  payment_request: "배송일 확정·입금 안내",
  payment_overseas: "해외 송금 안내",
  payment_reminder: "입금 기한 안내",
  payment_confirmed: "입금 확인",
  delivered: "납품 완료",
  completed: "거래 완료",
  cancelled: "취소 처리 완료",
  refunded: "환불 완료",
  rejected: "접수 불가 안내",
};

export const NOTICE_MAX_CHARS = 1000;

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

/** 지금 단계에 맞는 문구들 (앞의 것이 지금 보낼 것) */
export function noticesFor(v: ApplicationView, o: { bank: BankAccount; viewUrl: string | null; options: IntakeOptions }): Notice[] {
  const kinds: NoticeKind[] = [];
  switch (v.stage) {
    case "estimate_awaiting":
      kinds.push(v.estimate && v.estimate.version > 1 ? "estimate_reissued" : "estimate_issued");
      break;
    case "agreed":
      kinds.push("agreed");
      break;
    case "payment_awaiting":
      kinds.push("payment_request", ...(overseasRemit(o.bank) ? (["payment_overseas"] as const) : []), "payment_reminder");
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

export function noticeText(kind: NoticeKind, v: ApplicationView, o: { bank: BankAccount; viewUrl: string | null; options: IntakeOptions }): string {
  const head = `[클린케어] 신청 ${v.refNo} (${maskedName(v.data.name)} 님)`;
  const e = v.estimate;
  const a = v.approved;
  const slot = a ? labelOf(o.options.timeSlots, a.timeSlotId) : "";
  const pay = v.payment;
  const payLines = [
    `· 입금액: ${yen(pay.amount ?? e?.total ?? 0)} (세금 포함)`,
    `· 입금 기한: ${md(pay.dueDate)}까지`,
    `· 계좌: ${bankLine(o.bank)}`,
    `· 입금자명: ${v.refNo} 성함 (예: ${v.refNo} 홍길동)`,
    "· 이체 수수료는 고객님 부담입니다.",
  ];
  const remit = overseasRemit(o.bank);
  // 해외 송금 안내가 있으면 입금 안내 끝에 한 줄로 가리킨다 (자세한 값은 따로 보내는 '해외 송금 시' 문구에)
  const overseasHint = remit ? ["· 한국 등 해외의 은행에서 보내실 때는 [해외 송금 시] 안내를 봐 주세요."] : [];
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
    case "payment_request":
      body = [`배송일이 ${a ? `${md(a.deliveryDate)} ${slot}` : "-"}으로 확정되었습니다.`, "아래 계좌로 입금해 주시면 확인 후 배송을 준비합니다 (선불).", ...payLines, ...overseasHint];
      break;
    case "payment_reminder":
      body = [`입금 기한(${md(pay.dueDate)})이 다가왔습니다. 아직 입금 전이시면 아래로 입금해 주세요. 이미 입금하셨다면 이 안내는 넘겨 주세요.`, ...payLines, ...overseasHint];
      break;
    case "payment_overseas":
      body = remit
        ? [
            "[해외 송금 시] 한국의 은행에서 보내실 때",
            `· 송금액: ${yen(pay.amount ?? e?.total ?? 0)} (JPY)`,
            `· 입금 기한: ${md(pay.dueDate)}까지`,
            ...overseasLines(remit, v.refNo),
            ...OVERSEAS_NOTES.map((n) => `※ ${n}`),
          ]
        : [`· 계좌: ${bankLine(o.bank)}`];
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
