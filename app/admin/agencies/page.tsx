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
      <p className="note">
        <strong>제휴</strong> 표시가 있는 부동산은 신청서에서 &lsquo;제휴 부동산&rsquo; 묶음에, 없는 부동산은 &lsquo;그 밖의 부동산&rsquo; 묶음에 나옵니다. 제휴 부동산을 고른 신청은 견적 초안의 기본 요금이 제휴(후기 할인을 희망하면 제휴＋후기)이고, 기타·직접 신청·비제휴 부동산은 비제휴입니다. 금액은 가격 설정의 값이며, 초안은 견적 화면에서 고칠 수 있습니다. 표시를 바꿔도 이미 보낸 견적은 그대로입니다.
      </p>
      <AgencyForms agencies={agencies} max={AGENCY_NAME_MAX} />
    </AdminShell>
  );
}
