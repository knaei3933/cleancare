import { ctx, customerOrigin, requireAdminOrRedirect } from "@/src/lib/server";
import { loadOptions } from "@/src/lib/config";
import { customerLinkOrigin } from "@/src/lib/public-entry.mjs";
import { isIsoDate, todayIn } from "@/src/lib/dates";
import { linkKeyFromEnv, signViewToken } from "@/src/lib/kakao-link";
import { plannedWindows } from "@/src/lib/delivery-routes/eta";
import { routeKakaoText } from "@/src/lib/delivery-routes/kakao";
import { DeliveryRouteService } from "@/src/lib/delivery-routes/service";
import { AdminShell } from "../AdminShell";
import { RouteEditor } from "./RouteEditor";
import { RouteDateTabs } from "./RouteDateTabs";

export const dynamic = "force-dynamic";

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export default async function DeliveryRoutesPage({ searchParams }: { searchParams: Promise<{ date?: string | string[]; team?: string | string[] }> }) {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const options = loadOptions();
  const now = new Date();
  const today = todayIn(options.delivery.timeZone, now);
  const params = await searchParams;
  const raw = Array.isArray(params.date) ? params.date[0] : params.date;
  const rawTeam = Array.isArray(params.team) ? params.team[0] : params.team;
  const date = raw && isIsoDate(raw) ? raw : today;
  const service = new DeliveryRouteService(db, options.timeSlots);
  const day = await service.getDay(date, rawTeam);
  const key = linkKeyFromEnv(process.env).key;
  const origin = customerOrigin();
  const planned = plannedWindows(
    day.stops.map((s) => ({ stopId: s.stopId, approvedTimeSlotId: s.approvedTimeSlotId, serviceMinutes: s.serviceMinutes })),
    options.timeSlots,
    { travelMinutes: day.route?.travelMinutes ?? 30 },
  );
  const mismatchByStop = new Map([...planned.entries()].map(([id, p]) => [id, p.slotMismatch]));
  const noticeItems = day.notices.map((n) => {
    const viewUrl = key && origin ? `${origin}/my#v=${signViewToken(key, n.refNo, day.stops.find((s) => s.stopId === n.stopId)?.accessEpoch ?? 0, new Date(now.getTime() + 7 * 86_400_000))}` : "";
    return {
      ...n,
      text: routeKakaoText({
        refNo: n.refNo,
        routeDate: date,
        windowStart: n.windowStart ?? "00:00",
        windowEnd: n.windowEnd ?? "00:00",
        timeSlotId: n.approvedTimeSlotId,
        timeSlots: options.timeSlots,
        viewUrl,
      }),
      slotMismatch: mismatchByStop.get(n.stopId) ?? false,
    };
  });
  const quick = [-7, -3, -1, 0, 1].map((n) => addDays(today, n));

  return (
    <AdminShell current="route">
      <div className="route-admin">
        <header className="sheet route-header">
          <h1>{date} 루트</h1>
          <RouteDateTabs quick={quick} today={today} date={date} />
          <form action="/admin/delivery-routes" className="route-date-form">
            <label htmlFor="route-date">날짜</label>
            <input id="route-date" name="date" type="date" defaultValue={date} />
            <button type="submit">보기</button>
          </form>
        </header>
        <RouteEditor
          key={day.route?.id ?? day.selectedTeamId ?? "new"}
          day={day}
          timeSlots={options.timeSlots}
          noticeItems={noticeItems}
          publicOrigin={customerLinkOrigin(process.env)}
        />
      </div>
    </AdminShell>
  );
}
