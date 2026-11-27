import type { ApplicationView } from "@/src/lib/applications";

type S = Pick<ApplicationView, "status" | "changeRequested" | "cancelRequested">;

export function statusInfo(a: S) {
  if (a.status === "cancelled") return { cls: "st-cancelled", text: "취소 확정" };
  if (a.status === "rejected") return { cls: "st-rejected", text: "거절함" };
  if (a.cancelRequested) return { cls: "st-cancelreq", text: "취소 요청 (확인 필요)" };
  if (a.status === "approved") return { cls: "st-approved", text: "승인됨" };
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
  if (app.cancelRequested) return <span className="cal cal-warn">일정에 취소 요청 표시</span>;
  if (app.changeRequested) return <span className="cal cal-warn">일정에 변경 요청 표시</span>;
  return <span className="cal cal-ok">캘린더 등록됨</span>;
}
