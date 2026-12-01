"use client";

import { useActionState } from "react";
import { savePickupAction } from "../actions";

/** 회수일 (대표가 넣는다). 비어 있으면 '배송일 + 렌탈 기간' 의 어림이 캘린더·고객 화면·시트에 나간다 */
export function PickupPanel({ id, version, manual, estimate, deliveryDate }: { id: string; version: number; manual: string; estimate: string | null; deliveryDate: string | null }) {
  const [state, action, pending] = useActionState(savePickupAction, { seq: 0, ok: false });
  return (
    <section className="sheet pickup-panel" aria-labelledby="pickup-title">
      <h2 id="pickup-title">회수일</h2>
      <p className="hint">
        {manual ? `넣은 회수일: ${manual}` : estimate ? `지금은 어림: ${estimate} 무렵 (배송일 + 렌탈 기간)` : "배송일이 확정되면 '배송일 + 렌탈 기간' 의 어림이 나갑니다."}
      </p>
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <form action={action} className="form">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <div className="field">
          <label htmlFor="pickupDate">회수일 (비우면 어림)</label>
          <input type="date" id="pickupDate" name="pickupDate" defaultValue={manual} min={deliveryDate ?? undefined} />
        </div>
        <div className="actions">
          <button type="submit" className="primary" disabled={pending}>
            {pending ? "저장하는 중…" : "회수일 저장"}
          </button>
          {manual && (
            <button type="submit" name="clear" value="yes" disabled={pending}>
              지우기 (어림으로)
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
