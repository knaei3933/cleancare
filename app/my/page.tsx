import { loadOptions } from "@/src/lib/config";
import { addDays, todayIn } from "@/src/lib/dates";
import { ctx } from "@/src/lib/server";
import { agencyNames } from "@/src/lib/agencies";
import { MyClient } from "./MyClient";

export const dynamic = "force-dynamic";

export default async function MyPage() {
  const { consent, db } = await ctx();
  const agencies = await agencyNames(db);
  const options = loadOptions();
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
