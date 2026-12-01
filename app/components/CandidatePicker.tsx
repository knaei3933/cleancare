"use client";

import type { TimeSlot } from "@/src/lib/config";
import { addDays, inclusiveDays, isIsoDate } from "@/src/lib/dates";
import { CANDIDATE_FIELD, type DeliveryCandidate } from "@/src/lib/validation";

const WD = ["일", "월", "화", "수", "목", "금", "토"];
const wd = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
export const dayLabel = (d: string) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 (${WD[wd(d)]})`;

type Props = {
  start: string;
  end: string;
  /** 이 날보다 앞은 고를 수 없다 (내일·입주일 중 늦은 날) */
  min: string;
  minDays: number;
  maxDays: number;
  max: number;
  slots: TimeSlot[];
  /** 고른 후보 (폼이 갖고 있다: 기간을 바꿔도 잊지 않게) */
  value: DeliveryCandidate[];
  onChange: (next: DeliveryCandidate[]) => void;
  error?: string;
  /** 예전 신청을 고칠 때: 비워 둬도 저장된다 */
  optional?: boolean;
};

/**
 * 희망 기간 안의 날을 달력처럼 늘어놓고, 탭해서 후보일을 고른다 (처음엔 오전·오후 둘 다).
 * 고른 날마다 시간대를 켜고 끈다. 둘 다 끄면 그 날은 빠진다.
 * 서버에는 "YYYY-MM-DD|am" 을 같은 이름으로 여러 개 보낸다 (서버가 다시 검사한다).
 */
export function CandidatePicker({ start, end, min, minDays, maxDays, max, slots, value: picked, onChange, error, optional }: Props) {
  const setPicked = (f: (p: DeliveryCandidate[]) => DeliveryCandidate[]) => onChange(f(picked));
  const allSlots = slots.map((s) => s.id);

  if (!isIsoDate(start) || !isIsoDate(end)) {
    return (
      <div className={`field cand${error ? " has-error" : ""}`}>
        <span className="label">배송 받을 수 있는 날</span>
        <p className="strip-empty">먼저 위에서 기간(이 날부터 · 이 날까지)을 고르면, 그 안의 날이 여기에 달력으로 나옵니다.</p>
        {error && <p className="error" id="deliveryCandidates-error">{error}</p>}
      </div>
    );
  }
  const days = inclusiveDays(start, end);
  if (days < 1) return <p className="strip-msg bad">마지막 날이 시작일보다 앞입니다.</p>;
  const rangeOk = days >= minDays && days <= maxDays;
  const shownDays = Math.min(days, maxDays);
  const cells = Array.from({ length: shownDays }, (_, i) => addDays(start, i));
  const selectable = (d: string) => d >= min && d >= start && d <= end;
  // 기간이 바뀌어 밖으로 나간 후보는 보내지 않는다
  const valid = picked.filter((c) => selectable(c.date) && c.slots.length > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  const isPicked = (d: string) => valid.some((c) => c.date === d);
  const full = valid.length >= max;

  const toggleDay = (d: string) =>
    setPicked((p) => (p.some((c) => c.date === d) ? p.filter((c) => c.date !== d) : [...p.filter((c) => selectable(c.date)), { date: d, slots: allSlots }]));
  const toggleSlot = (d: string, s: string) =>
    setPicked((p) =>
      p
        .map((c) => (c.date !== d ? c : { ...c, slots: c.slots.includes(s) ? c.slots.filter((x) => x !== s) : allSlots.filter((x) => x === s || c.slots.includes(x)) }))
        .filter((c) => c.slots.length > 0),
    );

  const lead = wd(start);
  return (
    <div className={`field cand${error ? " has-error" : ""}`} role="group" aria-labelledby="cand-label" aria-describedby={error ? "deliveryCandidates-error" : undefined}>
      {valid.flatMap((c) => c.slots.map((s) => <input key={`${c.date}|${s}`} type="hidden" name={CANDIDATE_FIELD} value={`${c.date}|${s}`} />))}
      <span className="label" id="cand-label">
        배송 받을 수 있는 날 <span className="muted">(1~{max}일{optional ? ", 예전 신청이라 비워 둬도 저장됩니다" : ""})</span>
      </span>
      <p className={`strip-msg ${rangeOk ? "good" : "bad"}`}>
        {rangeOk
          ? `기간 ${days}일. 이 중에서 받을 수 있는 날을 눌러 주세요.`
          : days < minDays
            ? `기간 ${days}일, ${minDays - days}일 더 넓혀 주세요`
            : `기간 ${days}일, 최대 ${maxDays}일까지 고를 수 있어요`}
      </p>
      <div className="cal" role="grid" aria-label="후보일 달력">
        {WD.map((w, i) => (
          <span key={w} className={`cal-wd${i === 0 || i === 6 ? " weekend" : ""}`} aria-hidden="true">
            {w}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`pad${i}`} className="cal-pad" aria-hidden="true" />
        ))}
        {cells.map((d, i) => {
          const on = isPicked(d);
          const can = selectable(d) && (on || !full);
          const c = valid.find((x) => x.date === d);
          const showMonth = i === 0 || d.endsWith("-01");
          return (
            <button
              key={d}
              type="button"
              className={`cal-day${on ? " on" : ""}${wd(d) === 0 || wd(d) === 6 ? " weekend" : ""}`}
              aria-pressed={on}
              aria-label={`${dayLabel(d)}${on ? ", 고름" : ""}`}
              disabled={!can}
              onClick={() => toggleDay(d)}
            >
              {showMonth && <span className="cal-m">{Number(d.slice(5, 7))}월</span>}
              <span className="cal-d">{Number(d.slice(8))}</span>
              {c && <span className="cal-s">{c.slots.length === slots.length ? "종일" : (slots.find((x) => x.id === c.slots[0])?.short ?? "")}</span>}
            </button>
          );
        })}
      </div>
      {days > shownDays && <p className="hint">달력에는 앞의 {shownDays}일만 보입니다.</p>}
      {full && <p className="hint">후보일은 {max}일까지 고를 수 있습니다. 바꾸려면 고른 날을 빼 주세요.</p>}

      {valid.length > 0 ? (
        <ol className="cand-list" aria-label="고른 날과 시간대">
          {valid.map((c) => (
            <li key={c.date}>
              <span className="cand-date">{dayLabel(c.date)}</span>
              <span className="cand-slots">
                {slots.map((s) => (
                  <label key={s.id} className="chip chip-s">
                    <input type="checkbox" checked={c.slots.includes(s.id)} onChange={() => toggleSlot(c.date, s.id)} aria-label={`${dayLabel(c.date)} ${s.short} ${s.start}~${s.end}`} />
                    <span>
                      {s.short} {s.start}~{s.end}
                    </span>
                  </label>
                ))}
              </span>
              <button type="button" className="cand-remove" onClick={() => toggleDay(c.date)} aria-label={`${dayLabel(c.date)} 빼기`}>
                빼기
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="hint">날을 누르면 오전·오후 둘 다 고른 것으로 들어갑니다. 한쪽만 되면 아래에서 끄세요.</p>
      )}
      {error && (
        <p className="error" id="deliveryCandidates-error">
          {error}
        </p>
      )}
    </div>
  );
}
