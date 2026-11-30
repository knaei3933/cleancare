import Link from "next/link";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { labelOf, loadOptions } from "@/src/lib/config";
import { realEstateText } from "@/src/lib/display";
import { AdminShell } from "./AdminShell";
import { CalendarBadge, StatusBadge } from "./StatusBadge";

export const dynamic = "force-dynamic";

export default async function AdminList() {
  await requireAdminOrRedirect();
  const { svc } = await ctx();
  const apps = await svc.list();
  const o = loadOptions();
  const attention = apps.filter((a) => a.adminAttention).length;

  return (
    <AdminShell current="list">
      <h1>렌탈 신청</h1>
      <p className="muted">
        {apps.length === 0 ? "아직 신청이 없습니다. 고객에게 /apply 링크를 보내 주세요." : `전체 ${apps.length}건, 확인할 것 ${attention}건`}
      </p>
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
