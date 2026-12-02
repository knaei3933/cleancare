import { loadOptions } from "@/src/lib/config";
import { addDays, todayIn } from "@/src/lib/dates";
import { ctx } from "@/src/lib/server";
import { listAgencies } from "@/src/lib/agencies";
import { formPricingOf } from "@/src/lib/form-pricing";
import { loadPrices } from "@/src/lib/estimate";
import { withAddonPrices } from "@/src/lib/addons";
import { ApplyClient } from "./ApplyClient";

export const dynamic = "force-dynamic";

export default async function ApplyPage() {
  const { consent, db } = await ctx();
  const [list, prices] = await Promise.all([listAgencies(db), loadPrices(db)]);
  const agencies = list.map((a) => a.name);
  // 추가 렌탈·렌탈 가구의 1개 값을 신청서에 보여 준다 (/admin/prices 의 값)
  const options = withAddonPrices(loadOptions(), prices.addons);
  // 기본 요금의 안내: 제휴 부동산의 이름과 기간마다의 기본 요금 (견적 초안과 같은 값)
  const pricing = formPricingOf(list, prices, options);
  const earliest = addDays(todayIn(options.delivery.timeZone, new Date()), options.delivery.minStartOffsetDays);
  return (
    <main className="page">
      <header className="masthead">
        <p className="brand">클린케어</p>
        <h1>렌탈 신청</h1>
        <p className="lede">입주하실 곳, 필요한 가전·가구, 배송 받을 수 있는 기간과 시간대를 한 번에 알려 주세요. 대표가 확인한 뒤 배송일을 정해 카카오톡으로 연락드립니다.</p>
      </header>
      <ApplyClient options={options} consent={consent} earliest={earliest} agencies={agencies} pricing={pricing} />
    </main>
  );
}
