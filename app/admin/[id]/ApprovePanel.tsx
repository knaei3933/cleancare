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
  /** propose = 처음 고르기 / reschedule = 확정된 날을 바꾸기 (둘 다 고객이 확정해야 확정) */
  mode?: "propose" | "reschedule";
  /** 지금 고객에게 보낸 제안 (다시 고를 때 처음 값) */
  proposal?: { deliveryDate: string; timeSlotId: string; discountApplied: boolean; upgradeApplied: boolean } | null;
};

export function ApprovePanel(p: Props) {
  const [state, action, pending] = useActionState(approve, { seq: 0, ok: false });
  const base = p.proposal ?? p.previous;
  const prevInRange = base && base.deliveryDate >= p.rangeStart && base.deliveryDate <= p.rangeEnd;
  const earliest = p.moveInDate > p.rangeStart ? p.moveInDate : p.rangeStart;
  const [date, setDate] = useState(prevInRange && base!.deliveryDate >= earliest ? base!.deliveryDate : "");
  const [slot, setSlot] = useState(base?.timeSlotId && p.timeSlots.some((s) => s.id === base!.timeSlotId) ? base.timeSlotId : "");
  const reschedule = p.mode === "reschedule";
  // 후보와 맞는가 (고객 화면에도 같은 표시가 나간다. 서버가 다시 계산한다)
  const cand = p.candidates.find((c) => c.date === date);
  const fit = !date || !slot || p.candidates.length === 0 ? null : !cand ? "outside" : cand.slots.includes(slot) ? "in" : "date_only";

  return (
    <section className={`sheet approve${reschedule ? " reschedule" : ""}`}>
      <h2>{reschedule ? "배송일 바꾸기 (고객 확정 필요)" : p.proposal ? "배송일 다시 고르기" : p.previous ? "배송일 다시 정하기" : "배송일 고르기"}</h2>
      <p className="hint">
        고른 날은 고객이 내 신청 화면에서 취소·변경 조건에 동의하고 [이 일정으로 확정합니다] 를 눌러야 확정됩니다. 그때 캘린더에 들어갑니다.
        {reschedule ? " 고객이 새 날을 확정할 때까지 지금 확정된 일정은 그대로입니다." : ""}
      </p>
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
          <input type="checkbox" name="discountApplied" value="yes" defaultChecked={base?.discountApplied ?? p.estimateDefaults?.discount ?? false} />
          <span>
            {p.discountLabel} 적용 <span className="muted">(고객 {p.wantsDiscount ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" name="upgradeApplied" value="yes" defaultChecked={base?.upgradeApplied ?? p.estimateDefaults?.upgrade ?? false} />
          <span>
            {p.upgradeLabel} 적용 <span className="muted">(고객 {p.wantsUpgrade ? "희망" : "희망 안 함"})</span>
          </span>
        </label>
        <div className="field">
          <label htmlFor="adminNote">메모 (캘린더에 들어갑니다)</label>
          <textarea id="adminNote" name="adminNote" rows={2} defaultValue={p.adminNote} />
        </div>
        {fit === "outside" && (
          <p className="banner banner-warn fit-note" role="note">
            고객의 후보일이 아닌 날입니다 (희망 기간 안). 고객 화면과 안내 문구에 &lsquo;후보일이 아닌 날&rsquo;로 나갑니다.
          </p>
        )}
        {fit === "date_only" && (
          <p className="banner banner-warn fit-note" role="note">
            고객의 후보일이지만 고객이 고르지 않은 시간대입니다. 고객 화면에 그렇게 나갑니다.
          </p>
        )}
        {p.blocked && (
          <p className="banner banner-warn estimate-block" role="note">
            {p.blocked}
          </p>
        )}
        <button type="submit" className="primary" disabled={pending || !date || !slot || !!p.blocked}>
          {pending ? "저장하는 중…" : "이 날로 고객에게 확정 요청"}
        </button>
      </form>
    </section>
  );
}
