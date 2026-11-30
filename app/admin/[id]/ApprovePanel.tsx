"use client";

import { useActionState, useState } from "react";
import type { TimeSlot } from "@/src/lib/config";
import { RangeStrip } from "../../components/RangeStrip";
import { approve } from "../actions";
import { preferredSlotText } from "@/src/lib/display";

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
        <RangeStrip start={p.rangeStart} end={p.rangeEnd} minDays={p.minDays} maxDays={p.maxDays} pick={date} />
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
          <input type="checkbox" name="discountApplied" value="yes" defaultChecked={p.previous?.discountApplied ?? false} />
          <span>
            {p.discountLabel} 적용 <span className="muted">(고객 {p.wantsDiscount ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" name="upgradeApplied" value="yes" defaultChecked={p.previous?.upgradeApplied ?? false} />
          <span>
            {p.upgradeLabel} 적용 <span className="muted">(고객 {p.wantsUpgrade ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <div className="field">
          <label htmlFor="adminNote">메모 (캘린더에 들어갑니다)</label>
          <textarea id="adminNote" name="adminNote" rows={2} defaultValue={p.previous?.adminNote ?? ""} />
        </div>
        <button type="submit" className="primary" disabled={pending || !date || !slot}>
          {pending ? "승인하는 중…" : "승인하고 캘린더에 넣기"}
        </button>
      </form>
    </section>
  );
}
