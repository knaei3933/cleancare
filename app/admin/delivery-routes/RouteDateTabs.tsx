import Link from "next/link";

/** 좁은 화면에서도 오른쪽 화살표로 가로로 넘길 수 있다는 것을 보인다. */
export function RouteDateTabs({ quick, today, date }: { quick: string[]; today: string; date: string }) {
  return (
    <div className="date-tabs-wrap">
      <nav className="date-tabs" aria-label="날짜로 이동">
        {quick.map((d) => (
          <Link key={d} href={`/admin/delivery-routes?date=${d}`} aria-current={d === date ? "page" : undefined}>
            {d === today ? `오늘 ${d}` : d}
          </Link>
        ))}
      </nav>
      <span className="date-tabs-hint" aria-hidden="true">
        →
      </span>
    </div>
  );
}

/** 검수 M1: 좁은 화면에서도 날짜 label 과 보기 button 을 한 줄로 유지한다. */
export function RouteDateForm({ date }: { date: string }) {
  return (
    <form action="/admin/delivery-routes" className="route-date-form">
      <label htmlFor="route-date">날짜</label>
      <input id="route-date" name="date" type="date" defaultValue={date} />
      <button type="submit">보기</button>
    </form>
  );
}
