import Link from "next/link";
import { ctx, requireAdminOrRedirect, type SheetsInfo } from "@/src/lib/server";
import { labelOf, loadOptions } from "@/src/lib/config";
import { realEstateText } from "@/src/lib/display";
import { ADMIN_BUCKET_LABELS, adminBucketFor, nextActionFor, type AdminBucket } from "@/src/lib/admin-actions";
import { AdminShell } from "./AdminShell";
import { CalendarBadge, StatusBadge } from "./StatusBadge";
import { todayIn } from "@/src/lib/dates";
import { yen } from "@/src/lib/estimate";

export const dynamic = "force-dynamic";

export default async function AdminList({ searchParams }: { searchParams: Promise<{ q?: string | string[]; todo?: string | string[] }> }) {
  await requireAdminOrRedirect();
  const { svc, sheets } = await ctx();
  const all = await svc.list();
  const o = loadOptions();
  const attention = all.filter((a) => a.adminAttention).length;
  // 찾기: 신청 번호(통장의 입금자명) 또는 이름의 일부
  const rawQ = (await searchParams).q;
  const q = (Array.isArray(rawQ) ? rawQ[0] : (rawQ ?? "")).trim().slice(0, 40);
  const qRef = q.replace(/[\s-]/g, "").toUpperCase();
  const rawTodo = (await searchParams).todo;
  const todoValue = (Array.isArray(rawTodo) ? rawTodo[0] : (rawTodo ?? "")).trim();
  const todo: AdminBucket | "all" = todoValue && Object.hasOwn(ADMIN_BUCKET_LABELS, todoValue) ? (todoValue as AdminBucket | "all") : "all";
  const apps = q
    ? all.filter(
        (a) =>
          (qRef.length >= 3 && a.refNo.includes(qRef)) ||
          a.data.name.includes(q) ||
          (!!a.data.phone && a.data.phone.includes(q)) ||
          (!!a.data.kakaoId && a.data.kakaoId.includes(q)),
      )
    : all;
  const bucketApps = todo === "all" ? apps : apps.filter((a) => adminBucketFor(a) === todo);
  const counts = Object.fromEntries(
    (["all", "owner", "customer", "payment", "issue", "closed"] as const).map((k) => [k, k === "all" ? apps.length : apps.filter((a) => adminBucketFor(a) === k).length]),
  );
  const tabHref = (k: AdminBucket | "all") => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (k !== "all") params.set("todo", k);
    const s = params.toString();
    return s ? `/admin?${s}` : "/admin";
  };
  const today = todayIn(o.delivery.timeZone, new Date());
  const overdue = all.filter((a) => a.stage === "payment_awaiting" && a.payment.dueDate && a.payment.dueDate < today);

  return (
    <AdminShell current="list">
      <h1>렌탈 신청</h1>
      <p className="muted">
        {all.length === 0 ? "아직 신청이 없습니다. 고객에게 /apply 링크를 보내 주세요." : `전체 ${all.length}건, 확인할 것 ${attention}건${q ? ` · 찾은 것 ${apps.length}건` : ""}`}
      </p>
      {overdue.length > 0 && (
        <div className="banner banner-error overdue-list" role="alert">
          <p>
            <b>입금 기한 지남 {overdue.length}건</b> (자동으로 취소하지 않습니다)
          </p>
          <ul>
            {overdue.map((a) => (
              <li key={a.id}>
                <Link href={`/admin/${a.id}`}>
                  {a.refNo} {a.data.name}
                </Link>{" "}
                · 기한 {a.payment.dueDate} · {yen(a.payment.amount ?? 0)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="search-row" role="search" action="/admin">
        <label htmlFor="q" className="visually-hidden">
          신청 번호·이름으로 찾기
        </label>
        <input id="q" name="q" type="search" defaultValue={q} placeholder="신청 번호(CC…)·이름·전화·카톡 ID" autoComplete="off" />
        <button type="submit">찾기</button>
        {q && <Link href="/admin">모두 보기</Link>}
        {todo !== "all" && <input type="hidden" name="todo" value={todo} />}
      </form>
      <nav className="todo-tabs" aria-label="처리 상태별 목록">
        {(["all", "owner", "customer", "payment", "issue", "closed"] as const).map((k) => (
          <Link key={k} href={tabHref(k)} aria-current={todo === k ? "page" : undefined}>
            {ADMIN_BUCKET_LABELS[k]} <b>{counts[k]}</b>
          </Link>
        ))}
      </nav>
      <SheetStatus sheets={sheets} />
      {bucketApps.length === 0 && <p className="muted">{q ? "찾는 신청이 없습니다." : "이 칸에 남은 신청이 없습니다."}</p>}
      {bucketApps.length > 0 && (
        <table className="apps">
          <thead>
            <tr>
              <th scope="col">상태·다음</th>
              <th scope="col">이름</th>
              <th scope="col">우편번호·맨션·호실</th>
              <th scope="col">이용 부동산</th>
              <th scope="col">희망 기간</th>
              <th scope="col">배송일</th>
              <th scope="col">캘린더</th>
            </tr>
          </thead>
          <tbody>
            {bucketApps.map((a) => (
              <tr key={a.id} className={a.adminAttention ? "attention" : undefined}>
                <td data-label="상태·다음">
                  {a.adminAttention && <span className="dot" aria-label="새 소식" />}
                  <StatusBadge app={a} />
                  <span className="next-action">
                    {nextActionFor({ ...a, overdue: a.stage === "payment_awaiting" && !!a.payment.dueDate && a.payment.dueDate < today })}
                  </span>
                  <span className="sub ref">{a.refNo}</span>
                  {a.stage === "payment_awaiting" && a.payment.dueDate && a.payment.dueDate < today && <span className="sub overdue">입금 기한 지남</span>}
                </td>
                <td data-label="이름">
                  <Link href={`/admin/${a.id}`}>{a.data.name}</Link>
                  <span className="sub">{labelOf(o.serviceTypes, a.data.serviceType)}</span>
                  <span className="sub">{a.data.phone || "전화 없음"}</span>
                  <span className="sub">{a.data.kakaoId ? `카톡 ID ${a.data.kakaoId}` : "카톡 ID 없음"}</span>
                  <span className={`sub ${a.kakaoLinked ? "linked" : "unlinked"}`}>{a.kakaoLinked ? "카카오 연결됨" : "카카오 미연결"}</span>
                </td>
                <td data-label="우편번호·맨션·호실" lang="ja">
                  {a.data.postalCode && <span className="sub">〒{a.data.postalCode}</span>}
                  {a.data.buildingNameJa} {a.data.roomNumber}
                </td>
                <td data-label="이용 부동산">{realEstateText(a.data)}</td>
                <td data-label="희망 기간">
                  {a.data.rangeStart.slice(5)} ~ {a.data.rangeEnd.slice(5)}
                  {a.data.deliveryCandidates.length > 0 && <span className="sub">후보 {a.data.deliveryCandidates.length}일</span>}
                </td>
                <td data-label="배송일">{a.approved && a.status !== "cancelled" ? a.approved.deliveryDate.slice(5) : "-"}</td>
                <td data-label="캘린더">
                  <CalendarBadge app={a} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </AdminShell>
  );
}

const jst = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** 스프레드시트 동기화의 상태. 서비스 계정 이메일 = 대표가 시트를 "편집자"로 공유할 곳 */
function SheetStatus({ sheets }: { sheets: SheetsInfo }) {
  if (!sheets.sync) return <p className="sheet-status">스프레드시트 동기화: 꺼짐</p>;
  const st = sheets.sync.status;
  const hint: Record<string, string> = {
    SHEETS_403: "시트가 아래 서비스 계정에 공유되지 않았습니다 (편집자로 공유해 주세요)",
    SHEETS_404: "시트를 찾을 수 없습니다 (SHEETS_SPREADSHEET_ID 확인)",
    SHEETS_NO_TAB: "시트 탭(gid)을 찾을 수 없습니다 (SHEETS_SHEET_GID 확인)",
    SHEETS_HEADER_MISMATCH: "시트 1행의 머리글이 맞지 않아 이번에는 읽지도 쓰지도 않았습니다. 이 앱의 머리글(✎ 포함)을 지우거나 이름을 바꾸지 말아 주세요 (열을 옮기거나 새 열을 넣는 것은 괜찮습니다)",
    SHEETS_AUTH: "서비스 계정 키로 토큰을 받지 못했습니다",
  };
  return (
    <p className={`sheet-status${st.lastError ? " bad" : ""}`}>
      스프레드시트 동기화: {sheets.intervalSeconds / 60}분마다.{" "}
      {st.lastError
        ? `실패 (${st.lastError}${hint[st.lastError] ? ` — ${hint[st.lastError]}` : ""}${st.lastErrorDetail ? `. ${st.lastErrorDetail}` : ""}).`
        : st.lastOkAt
          ? `마지막 성공 ${jst(st.lastOkAt)}.`
          : "아직 한 번도 돌지 않았습니다."}{" "}
      공유할 서비스 계정: <code>{sheets.serviceAccountEmail}</code>
    </p>
  );
}
