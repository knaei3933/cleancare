import { estimateStage, type ApplicationView } from "@/src/lib/applications";

type S = Pick<ApplicationView, "status" | "changeRequested" | "cancelRequested" | "estimate" | "estimateRequired"> & Partial<Pick<ApplicationView, "stage" | "payment">>;

export function statusInfo(a: S) {
  if (a.status === "cancelled") return { cls: "st-cancelled", text: a.payment?.status === "refund_pending" ? "취소 확정 · 환불 대기" : "취소 확정" };
  if (a.status === "rejected") return { cls: "st-rejected", text: a.payment?.status === "refund_pending" ? "거절함 · 환불 대기" : "거절함" };
  if (a.status === "completed") return { cls: "st-approved", text: "거래 완료" };
  if (a.cancelRequested) return { cls: "st-cancelreq", text: "취소 요청 (확인 필요)" };
  if (a.status === "approved") {
    // 입금 흐름 (feat/kakao-flow). 예전 승인(입금 흐름 전)은 '승인됨' 그대로
    if (a.stage === "payment_awaiting") return { cls: "st-approved st-payment", text: "입금 대기" };
    if (a.stage === "paid") return { cls: "st-approved", text: "입금 확인 · 배송 대기" };
    if (a.stage === "delivered") return { cls: "st-approved", text: "납품 완료" };
    return { cls: "st-approved", text: "승인됨" };
  }
  // feat/confirm-flow: 대표가 고른 배송일이 고객의 확정을 기다림 / 고객이 다른 날을 바람
  if (a.stage === "date_proposed") return { cls: "st-estimate st-proposed", text: "고객 확정 대기" };
  if (a.stage === "date_declined") return { cls: "st-changed st-declined", text: "고객이 다른 날 희망" };
  const stage = estimateStage(a);
  if (stage === "draft") return { cls: "st-estimate", text: a.estimate ? "견적 다시 작성 (고객 변경)" : "견적 작성 대기" };
  if (stage === "awaiting") return { cls: "st-estimate", text: "견적 확인 대기 (고객)" };
  if (a.changeRequested) return { cls: "st-changed", text: "재승인 대기 (변경 요청)" };
  return { cls: "st-pending", text: "승인 대기" };
}

export function StatusBadge({ app }: { app: S }) {
  const s = statusInfo(app);
  return <span className={`status-pill ${s.cls}`}>{s.text}</span>;
}

export function CalendarBadge({ app }: { app: S & Pick<ApplicationView, "calendarStatus" | "approved"> }) {
  if (app.calendarStatus === "error") return <span className="cal cal-error">캘린더 반영 실패</span>;
  if (!app.approved) return <span className="cal cal-none">일정 없음</span>;
  if (app.status === "cancelled" || app.status === "rejected") return <span className="cal cal-none">일정 삭제됨</span>;
  if (app.status === "completed") return <span className="cal cal-ok">캘린더 (기록)</span>;
  if (app.cancelRequested) return <span className="cal cal-warn">일정에 취소 요청 표시</span>;
  if (app.changeRequested) return <span className="cal cal-warn">일정에 변경 요청 표시</span>;
  return <span className="cal cal-ok">캘린더 등록됨</span>;
}
