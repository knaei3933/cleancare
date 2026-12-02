import { estimateStage, type ApplicationView } from "./applications";

/** 대표 화면에서 "지금 무엇을 하면 되는지" 한 줄로 보여 주는 값 */
export function nextActionFor(
  a: Pick<ApplicationView, "status" | "cancelRequested" | "changeRequested" | "stage" | "payment" | "deliveredAt" | "completedAt" | "estimate" | "estimateRequired"> & { overdue?: boolean },
): string {
  if (a.status === "completed") return "거래 기록 확인";
  if (a.status === "cancelled" || a.status === "rejected") {
    return a.payment.status === "refund_pending" ? "환불 처리 확인" : "종결된 신청 확인";
  }
  if (a.cancelRequested) return "취소 요청 확인";
  if (a.status === "approved") {
    if (a.stage === "payment_awaiting") return a.overdue ? "입금 기한 확인·고객 연락" : "입금 확인 입력";
    if (a.stage === "paid") return "납품 완료 입력";
    if (a.stage === "delivered") return "거래 완료 입력";
    if (a.stage === "approved_legacy") return "예전 신청 상태 확인";
    return "신청 상태 확인";
  }
  if (a.stage === "date_proposed") return "고객의 배송일 확정 기다리기";
  if (a.stage === "date_declined") return "다른 배송일 다시 제안";
  if (a.stage === "estimate_draft") return "견적을 만들어 보내기";
  if (a.stage === "estimate_awaiting") return "고객의 견적 동의 기다리기";
  if (a.stage === "agreed") return "배송일을 골라 확정 요청";
  if (a.changeRequested) return "바뀐 내용 확인 후 재승인";
  const stage = estimateStage(a);
  if (stage === "draft") return "견적을 만들어 보내기";
  if (stage === "awaiting") return "고객의 견적 동의 기다리기";
  if (stage === "agreed") return "배송일을 골라 확정 요청";
  return "신청 승인 여부 확인";
}

/** 다음 행동을 큰 그룹으로 묶는다. 목록 위의 칸에서 오늘 볼 곳을 좁히는 데 쓴다 */
export type AdminBucket = "owner" | "customer" | "payment" | "issue" | "closed";

export function adminBucketFor(a: Pick<ApplicationView, "status" | "cancelRequested" | "stage" | "payment" | "deliveredAt" | "completedAt" | "estimate" | "estimateRequired">): AdminBucket {
  if (a.status === "completed") return "closed";
  if (a.status === "cancelled" || a.status === "rejected") return a.payment.status === "refund_pending" ? "owner" : "closed";
  if (a.cancelRequested || a.stage === "date_declined") return "issue";
  if (a.status === "approved" && (a.stage === "payment_awaiting" || a.stage === "paid" || a.stage === "delivered" || a.stage === "approved_legacy")) return "payment";
  if (a.status === "approved") return "owner";
  if (a.stage === "estimate_awaiting" || a.stage === "date_proposed") return "customer";
  return "owner";
}

export const ADMIN_BUCKET_LABELS: Record<AdminBucket | "all", string> = {
  all: "전체",
  owner: "대표가 할 일",
  customer: "고객 응답 대기",
  payment: "입금·마무리",
  issue: "문제 확인",
  closed: "종결",
};

/** 목록·상세에서 같은 분류를 쓰게 한다 */
export function adminTodoOf(a: Parameters<typeof adminBucketFor>[0]): AdminBucket {
  return adminBucketFor(a);
}

/** Kakao 화면에는 닉네임이 오지 않는다. 대표가 손으로 확인할 수 있는 입력값만 모은다 */
export function kakaoMatchHint(a: Pick<ApplicationView, "data" | "refNo" | "kakaoLinked">): string {
  const parts = [a.data.kakaoId, a.data.phone].filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  if (a.kakaoLinked) return `1:1 채팅방에서 ${a.refNo} 를 다시 확인한 뒤 안내문을 붙여 주세요.`;
  if (parts.length === 0) return `연결되어 있지 않습니다. 고객에게 ${a.refNo} 로 답장해 달라고 안내한 뒤 /my 의 6자리 코드로 연결하세요.`;
  return `연결되어 있지 않습니다. Kakao 1:1 채팅에서 ${a.refNo} 와 ${parts.join(" · ")} 를 확인한 뒤 /my 의 6자리 코드로 연결하세요.`;
}
