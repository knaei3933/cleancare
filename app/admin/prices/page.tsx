import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { loadPrices, PRICE_FIELDS, readPriceField } from "@/src/lib/estimate";
import { AdminShell } from "../AdminShell";
import { PriceForm } from "./PriceForm";

export const dynamic = "force-dynamic";

export default async function PricesPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const p = await loadPrices(db);
  const fields = PRICE_FIELDS.map((f) => ({ key: f.key, label: f.label, value: readPriceField(p, f.key), unit: f.key === "taxRatePercent" ? "%" : "엔 (세금 별도)" }));
  return (
    <AdminShell current="prices">
      <h1>견적 가격</h1>
      <p className="note">
        견적 초안을 자동으로 채울 때 쓰는 값입니다. 바닥 보호 시트·자전거처럼 크기마다 다른 것은 처음 값만 넣고, 견적에서 &lsquo;확인 필요&rsquo;로 표시합니다. 추가 가전·렌탈 가구는 고객이 글로 적으므로 견적에서 직접 넣습니다.
      </p>
      <PriceForm fields={fields} />
    </AdminShell>
  );
}
