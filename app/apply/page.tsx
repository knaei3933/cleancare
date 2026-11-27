import { loadOptions } from "@/src/lib/config";
import { addDays, todayIn } from "@/src/lib/dates";
import { ctx } from "@/src/lib/server";
import { ApplyClient } from "./ApplyClient";

export const dynamic = "force-dynamic";

export default async function ApplyPage() {
  const { consent } = await ctx();
  const options = loadOptions();
  const earliest = addDays(todayIn(options.delivery.timeZone, new Date()), options.delivery.minStartOffsetDays);
  return (
    <main className="page">
      <header className="masthead">
        <p className="brand">클린케어</p>
        <h1>입주 물품 신청서</h1>
        <p className="lede">필요한 가전·가구와 배송 받을 수 있는 기간을 알려 주세요. 대표가 확인한 뒤 배송일을 정해 카카오톡으로 연락드립니다.</p>
      </header>
      <ApplyClient options={options} consent={consent} earliest={earliest} />
    </main>
  );
}
