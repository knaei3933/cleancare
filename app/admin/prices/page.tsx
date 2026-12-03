import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { loadOptions } from "@/src/lib/config";
import { loadPrices, priceFields, readPriceField } from "@/src/lib/estimate";
import { AdminShell } from "../AdminShell";
import { PriceForm } from "./PriceForm";
import { PriceIntro } from "./PriceIntro";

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
      <PriceIntro />
      <PriceForm fields={fields} />
    </AdminShell>
  );
}
