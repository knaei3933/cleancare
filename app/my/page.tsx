import { loadOptions } from "@/src/lib/config";
import { addDays, todayIn } from "@/src/lib/dates";
import { ctx } from "@/src/lib/server";
import { agencyNames } from "@/src/lib/agencies";
import { loadPrices } from "@/src/lib/estimate";
import { withAddonPrices } from "@/src/lib/addons";
import { MyClient } from "./MyClient";

export const dynamic = "force-dynamic";

export default async function MyPage() {
  const { consent, db } = await ctx();
  const [agencies, prices] = await Promise.all([agencyNames(db), loadPrices(db)]);
  // 추가 렌탈·렌탈 가구의 1개 값을 신청서에 보여 준다 (/admin/prices 의 값)
  const options = withAddonPrices(loadOptions(), prices.addons);
  const earliest = addDays(todayIn(options.delivery.timeZone, new Date()), options.delivery.minStartOffsetDays);
  return (
    <main className="page">
      <header className="masthead">
        <p className="brand">클린케어</p>
        <h1>내 렌탈 신청</h1>
      </header>
      <MyClient options={options} consent={consent} earliest={earliest} agencies={agencies} />
    </main>
  );
}
