import { addDays, inclusiveDays, isIsoDate } from "@/src/lib/dates";

const WD = ["일", "월", "화", "수", "목", "금", "토"];

/** 희망 기간을 날짜 칸으로 보여 준다. pick 이 있으면 그 날을 강조, marks(고객의 후보일)에는 밑줄 (대표 화면). */
export function RangeStrip({ start, end, minDays, maxDays, pick, marks = [] }: { start: string; end: string; minDays: number; maxDays: number; pick?: string; marks?: string[] }) {
  if (!isIsoDate(start) || !isIsoDate(end)) {
    return <p className="strip-empty">시작일과 마지막 날을 고르면 기간이 여기에 보입니다.</p>;
  }
  const days = inclusiveDays(start, end);
  if (days < 1) return <p className="strip-msg bad">마지막 날이 시작일보다 앞입니다.</p>;
  const ok = days >= minDays && days <= maxDays;
  const shown = Math.min(days, 31);
  const cells = Array.from({ length: shown }, (_, i) => addDays(start, i));
  return (
    <div className="strip-wrap">
      <ol className={`strip ${ok ? "ok" : "short"}`} aria-label={`희망 기간 ${days}일`}>
        {cells.map((d) => {
          const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
          return (
            <li key={d} className={`${wd === 0 || wd === 6 ? "weekend" : ""}${marks.includes(d) ? " cand" : ""}${d === pick ? " picked" : ""}`} title={d}>
              <span className="wd">{WD[wd]}</span>
              <span className="dd">{Number(d.slice(8))}</span>
            </li>
          );
        })}
        {days > shown && <li className="more">+{days - shown}</li>}
      </ol>
      <p className={`strip-msg ${ok ? "good" : "bad"}`}>
        {ok ? `${days}일 동안 받을 수 있어요` : days < minDays ? `${days}일, ${minDays - days}일 더 넓혀 주세요` : `${days}일, 최대 ${maxDays}일까지 고를 수 있어요`}
      </p>
    </div>
  );
}
