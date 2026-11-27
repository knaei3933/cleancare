"use client";

import { useActionState, useState } from "react";
import type { TimeSlot } from "@/src/lib/config";
import { RangeStrip } from "../../components/RangeStrip";
import { approve } from "../actions";

type Props = {
  id: string;
  version: number;
  rangeStart: string;
  rangeEnd: string;
  timeSlots: TimeSlot[];
  wantsDiscount: boolean;
  wantsUpgrade: boolean;
  discountLabel: string;
  upgradeLabel: string;
  minDays: number;
  maxDays: number;
  previous: { deliveryDate: string; timeSlotId: string | null; discountApplied: boolean; upgradeApplied: boolean; adminNote: string } | null;
};

export function ApprovePanel(p: Props) {
  const [state, action, pending] = useActionState(approve, { seq: 0, ok: false });
  const prevInRange = p.previous && p.previous.deliveryDate >= p.rangeStart && p.previous.deliveryDate <= p.rangeEnd;
  const [date, setDate] = useState(prevInRange ? p.previous!.deliveryDate : "");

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
          <label htmlFor="deliveryDate">배송일 (고객 희망 기간 안)</label>
          <input type="date" id="deliveryDate" name="deliveryDate" min={p.rangeStart} max={p.rangeEnd} value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="timeSlotId">시간대</label>
          <select id="timeSlotId" name="timeSlotId" defaultValue={p.previous?.timeSlotId ?? ""}>
            <option value="">정하지 않음 (종일 일정)</option>
            {p.timeSlots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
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
        <button type="submit" className="primary" disabled={pending || !date}>
          {pending ? "승인하는 중…" : "승인하고 캘린더에 넣기"}
        </button>
      </form>
    </section>
  );
}
