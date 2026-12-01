import Link from "next/link";
import { ctx, requireAdminOrRedirect, type SheetsInfo } from "@/src/lib/server";
import { labelOf, loadOptions } from "@/src/lib/config";
import { realEstateText } from "@/src/lib/display";
import { AdminShell } from "./AdminShell";
import { CalendarBadge, StatusBadge } from "./StatusBadge";

export const dynamic = "force-dynamic";

export default async function AdminList() {
  await requireAdminOrRedirect();
  const { svc, sheets } = await ctx();
  const apps = await svc.list();
  const o = loadOptions();
  const attention = apps.filter((a) => a.adminAttention).length;

  return (
    <AdminShell current="list">
      <h1>렌탈 신청</h1>
      <p className="muted">
        {apps.length === 0 ? "아직 신청이 없습니다. 고객에게 /apply 링크를 보내 주세요." : `전체 ${apps.length}건, 확인할 것 ${attention}건`}
      </p>
      <SheetStatus sheets={sheets} />
      {apps.length > 0 && (
        <table className="apps">
          <thead>
            <tr>
              <th scope="col">상태</th>
              <th scope="col">이름</th>
              <th scope="col">우편번호·맨션·호실</th>
              <th scope="col">이용 부동산</th>
              <th scope="col">희망 기간</th>
              <th scope="col">배송일</th>
              <th scope="col">캘린더</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.id} className={a.adminAttention ? "attention" : undefined}>
                <td data-label="상태">
                  {a.adminAttention && <span className="dot" aria-label="새 소식" />}
                  <StatusBadge app={a} />
                </td>
                <td data-label="이름">
                  <Link href={`/admin/${a.id}`}>{a.data.name}</Link>
                  <span className="sub">{labelOf(o.serviceTypes, a.data.serviceType)}</span>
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
