"use client";

import { useActionState, useState } from "react";
import type { TimeSlot } from "@/src/lib/config";
import { RangeStrip } from "../../components/RangeStrip";
import { approve } from "../actions";
import { candidateText, preferredSlotText } from "@/src/lib/display";
import type { DeliveryCandidate } from "@/src/lib/validation";

type Props = {
  id: string;
  version: number;
  rangeStart: string;
  rangeEnd: string;
  moveInDate: string;
  timeSlots: TimeSlot[];
  wantsDiscount: boolean;
  wantsUpgrade: boolean;
  discountLabel: string;
  upgradeLabel: string;
  minDays: number;
  maxDays: number;
  /** 고객의 희망 시간대 (timeSlots 의 id · "any" · 예전 신청은 "") */
  preferredTimeSlot: string;
  previous: { deliveryDate: string; timeSlotId: string | null; discountApplied: boolean; upgradeApplied: boolean; adminNote: string } | null;
  /** 고객의 후보일 (예전 신청은 []) */
  candidates: DeliveryCandidate[];
  /** 지금의 대표 메모 (승인 전에 시트에서 적었을 수도 있다) */
  adminNote: string;
  /** 견적 동의가 없어 승인할 수 없을 때의 이유 (있으면 승인 버튼을 끈다. 서버도 같은 검사를 한다) */
  blocked?: string;
  /** 동의한 견적에서 정한 할인·용량 업 (처음 체크 값) */
  estimateDefaults?: { discount: boolean; upgrade: boolean };
};

export function ApprovePanel(p: Props) {
  const [state, action, pending] = useActionState(approve, { seq: 0, ok: false });
  const prevInRange = p.previous && p.previous.deliveryDate >= p.rangeStart && p.previous.deliveryDate <= p.rangeEnd;
  const earliest = p.moveInDate > p.rangeStart ? p.moveInDate : p.rangeStart;
  const [date, setDate] = useState(prevInRange && p.previous!.deliveryDate >= earliest ? p.previous!.deliveryDate : "");
  const [slot, setSlot] = useState(p.previous?.timeSlotId && p.timeSlots.some((s) => s.id === p.previous!.timeSlotId) ? p.previous.timeSlotId : "");

  return (
    <section className="sheet approve">
      <h2>{p.previous ? "다시 승인" : "배송일 정하고 승인"}</h2>
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <form action={action} className="form">
        <input type="hidden" name="id" value={p.id} />
        <input type="hidden" name="version" value={p.version} />
        {p.candidates.length > 0 && (
          <div className="field" role="group" aria-labelledby="cand-pick-label">
            <span className="label" id="cand-pick-label">
              고객의 후보 (누르면 아래에 들어갑니다)
            </span>
            <div className="cand-pick">
              {p.candidates.flatMap((c) =>
                c.slots.map((sid) => {
                  const on = date === c.date && slot === sid;
                  const tooEarly = c.date < earliest || c.date > p.rangeEnd;
                  return (
                    <button
                      key={`${c.date}|${sid}`}
                      type="button"
                      aria-pressed={on}
                      disabled={tooEarly}
                      onClick={() => {
                        setDate(c.date);
                        setSlot(sid);
                      }}
                    >
                      {candidateText({ date: c.date, slots: [sid] }, p.timeSlots)}
                    </button>
                  );
                }),
              )}
            </div>
            <p className="hint">후보 밖의 날도 아래에서 고를 수 있습니다 (희망 기간 안).</p>
          </div>
        )}
        <RangeStrip start={p.rangeStart} end={p.rangeEnd} minDays={p.minDays} maxDays={p.maxDays} pick={date} marks={p.candidates.map((c) => c.date)} />
        <div className="field">
          <label htmlFor="deliveryDate">배송일 (고객 희망 기간 안, 입주일 {p.moveInDate} 이후)</label>
          <input type="date" id="deliveryDate" name="deliveryDate" min={earliest} max={p.rangeEnd} value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
        <div className="field" role="radiogroup" aria-labelledby="slot-label">
          <span className="label" id="slot-label">
            시간대 (필수)
          </span>
          {p.preferredTimeSlot && <p className="hint">고객: {preferredSlotText(p.timeSlots, p.preferredTimeSlot)}</p>}
          <div className="segmented">
            {p.timeSlots.map((s) => (
              <label key={s.id}>
                <input type="radio" name="timeSlotId" value={s.id} required checked={slot === s.id} onChange={() => setSlot(s.id)} />
                <span>{s.label}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="check">
          <input type="checkbox" name="discountApplied" value="yes" defaultChecked={p.previous?.discountApplied ?? p.estimateDefaults?.discount ?? false} />
          <span>
            {p.discountLabel} 적용 <span className="muted">(고객 {p.wantsDiscount ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" name="upgradeApplied" value="yes" defaultChecked={p.previous?.upgradeApplied ?? p.estimateDefaults?.upgrade ?? false} />
          <span>
            {p.upgradeLabel} 적용 <span className="muted">(고객 {p.wantsUpgrade ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <div className="field">
          <label htmlFor="adminNote">메모 (캘린더에 들어갑니다)</label>
          <textarea id="adminNote" name="adminNote" rows={2} defaultValue={p.adminNote} />
        </div>
        {p.blocked && (
          <p className="banner banner-warn estimate-block" role="note">
            {p.blocked}
          </p>
        )}
        <button type="submit" className="primary" disabled={pending || !date || !slot || !!p.blocked}>
          {pending ? "승인하는 중…" : "승인하고 캘린더에 넣기"}
        </button>
      </form>
    </section>
  );
}
