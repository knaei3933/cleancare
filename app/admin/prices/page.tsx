import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { loadOptions } from "@/src/lib/config";
import { loadPrices, priceFields, readPriceField } from "@/src/lib/estimate";
import { AdminShell } from "../AdminShell";
import { PriceForm } from "./PriceForm";

export const dynamic = "force-dynamic";

export default async function PricesPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const p = await loadPrices(db);
  const fields = priceFields(loadOptions()).map((f) => {
    const v = readPriceField(p, f.key);
    return { key: f.key, label: f.label, group: f.group, optional: f.optional, value: v === null ? "" : String(v), unit: f.key === "taxRatePercent" ? "%" : "엔 (세금 별도)", placeholder: f.key.startsWith("addon.") ? "상담" : undefined };
  });
  return (
    <AdminShell current="prices">
      <h1>견적 가격</h1>
      <p className="note">
        견적 초안을 자동으로 채울 때 쓰는 값입니다. 고객이 고른 렌탈 기간의 값을 씁니다. 기간의 칸을 비워 두면 &lsquo;가격표에 없음&rsquo;으로 보고, 견적에서 0엔·&lsquo;확인 필요&rsquo;로 표시합니다. 바닥 보호 시트·자전거처럼 크기마다 다른 것은 처음 값만 넣고 &lsquo;확인 필요&rsquo;로 표시합니다. 추가 렌탈·렌탈 가구는 1개(1세트) 값이며, 신청서에서 고객에게 이 값을 보여 주고 고른 수량만큼 견적 초안에 넣습니다 (렌탈 기간과 상관없이 같은 값). 비우면 &lsquo;상담&rsquo;으로 보여 주고 견적은 0엔·&lsquo;확인 필요&rsquo;. 희망 가전(무료)에서도 고른 품목(청소기·선풍기·히터·전기포트·드라이기·멀티탭)을 추가로 또 고르면 2개째로 보고, 기본 가전과 겹치는 오븐·토스터는 1대 더인지 알 수 없어, 둘 다 1개 값을 넣고 &lsquo;확인 필요&rsquo;로 표시합니다 (0엔이 아닙니다. 무료 칸 대신이었으면 대표가 지웁니다). 전기담요·의자 방석을 침대·책상 없이 고른 때도 값을 넣고 &lsquo;확인 필요&rsquo;. 고객이 글로 적은 것은 견적에서 직접 넣습니다.
      </p>
      <p className="note">
        2년의 제휴＋후기·용량 업처럼 가격표에 아직 없는 값은 &lsquo;렌탈 2년&rsquo; 칸에 숫자(엔, 세금 별도)를 넣고 저장하면 다음 견적 초안부터 쓰고, 견적을 고칠 때의 기본 요금 목록에도 나옵니다. 정하기 전이라도 견적 화면에서 줄의 금액을 직접 넣어 보낼 수 있습니다.
      </p>
      <PriceForm fields={fields} />
    </AdminShell>
  );
}
