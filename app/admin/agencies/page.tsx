import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { AGENCY_NAME_MAX, listAgencies } from "@/src/lib/agencies";
import { AdminShell } from "../AdminShell";
import { AgencyForms } from "./AgencyForms";

export const dynamic = "force-dynamic";

export default async function AgenciesPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const agencies = await listAgencies(db);
  return (
    <AdminShell current="agencies">
      <h1>부동산 목록</h1>
      <p className="note">
        신청서의 &lsquo;이용 부동산&rsquo; 드롭다운에 나오는 부동산입니다. 목록에 없는 곳은 고객이 &lsquo;기타&rsquo;를 골라 이름을 직접 적습니다. 지워도 이미 들어온 신청의 이름은 그대로 남습니다.
      </p>
      <AgencyForms agencies={agencies} max={AGENCY_NAME_MAX} />
    </AdminShell>
  );
}
