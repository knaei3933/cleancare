import { loadOptions } from "@/src/lib/config";
import { addDays, todayIn } from "@/src/lib/dates";
import { ctx } from "@/src/lib/server";
import { listAgencies } from "@/src/lib/agencies";
import { formPricingOf } from "@/src/lib/form-pricing";
import { loadPrices } from "@/src/lib/estimate";
import { withAddonPrices } from "@/src/lib/addons";
import { MyClient } from "./MyClient";

export const dynamic = "force-dynamic";

export default async function MyPage() {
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
        <h1>내 렌탈 신청</h1>
      </header>
      <MyClient options={options} consent={consent} earliest={earliest} agencies={agencies} pricing={pricing} />
    </main>
  );
}
