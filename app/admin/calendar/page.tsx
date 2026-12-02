import Link from "next/link";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { CANCEL_MARK, CHANGE_MARK } from "@/src/lib/applications";
import { AdminShell } from "../AdminShell";

export const dynamic = "force-dynamic";

/** 개발용: 가짜 캘린더에 들어간 일정. 실제 Google 캘린더에 연결하면 Google 쪽에서 보면 된다. */
export default async function DevCalendarPage() {
  await requireAdminOrRedirect();
  const { devCalendar } = await ctx();
  if (!devCalendar) {
    return (
      <AdminShell current="calendar">
        <h1>캘린더</h1>
        <p>Google 캘린더에 연결되어 있습니다. 일정은 Google 캘린더 앱에서 보세요.</p>
      </AdminShell>
    );
  }
  const events = await devCalendar.list();
  return (
    <AdminShell current="calendar">
      <h1>캘린더 (개발용 가짜)</h1>
      <p className="muted">아직 Google 캘린더에 연결하지 않았습니다. 승인하면 여기에 일정이 들어갑니다. 연결 방법은 README를 보세요.</p>
      {events.length === 0 ? (
        <p>들어간 일정이 없습니다.</p>
      ) : (
        <ol className="cal-list">
          {events.map((e) => (
            <li key={e.key} className={e.title.startsWith(CHANGE_MARK) || e.title.startsWith(CANCEL_MARK) ? "flagged" : undefined}>
              <div className="cal-when">
                <span className="cal-date">{e.date}</span>
                <span className="muted">{e.start ? `${e.start}~${e.end}` : "종일"}</span>
              </div>
              <div>
                <p className="cal-title">
                  <Link href={`/admin/${e.key.split(":")[0]}`}>{e.title}</Link>
                </p>
                <pre className="cal-desc">{e.description}</pre>
              </div>
            </li>
          ))}
        </ol>
      )}
    </AdminShell>
  );
}
