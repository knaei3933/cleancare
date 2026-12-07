import Link from "next/link";
import { logout } from "./actions";

export function AdminShell({ children, current }: { children: React.ReactNode; current: "list" | "route" | "calendar" | "detail" | "reply" | "agencies" | "prices" | "settings" | "rental-end" | "kakao-notify" }) {
  return (
    <div className="admin">
      <nav className="admin-nav">
        <span className="brand">클린케어 관리</span>
        <Link href="/admin" aria-current={current === "list" ? "page" : undefined}>
          신청 목록
        </Link>
        <Link href="/admin/delivery-routes" aria-current={current === "route" ? "page" : undefined}>
          배송 루트
        </Link>
        <Link href="/admin/rental-end" aria-current={current === "rental-end" ? "page" : undefined}>
          끝이 가까움
        </Link>
        <Link href="/admin/reply-draft" aria-current={current === "reply" ? "page" : undefined}>
          AI 답변 초안
        </Link>
        <Link href="/admin/agencies" aria-current={current === "agencies" ? "page" : undefined}>
          부동산 목록
        </Link>
        <Link href="/admin/prices" aria-current={current === "prices" ? "page" : undefined}>
          견적 가격
        </Link>
        <Link href="/admin/settings" aria-current={current === "settings" ? "page" : undefined}>
          입금 계좌
        </Link>
        <Link href="/admin/kakao-notify" aria-current={current === "kakao-notify" ? "page" : undefined}>
          카카오 알림 연결
        </Link>
        <Link href="/admin/calendar" aria-current={current === "calendar" ? "page" : undefined}>
          캘린더 (개발용)
        </Link>
        <form action={logout}>
          <button type="submit" className="link-button">
            로그아웃
          </button>
        </form>
      </nav>
      <main className="admin-main">{children}</main>
    </div>
  );
}
