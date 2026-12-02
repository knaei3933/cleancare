"use client";

import { useActionState, useState, useTransition } from "react";
import { decideRentalEndAction, toggleRentalEndContact, type StepState } from "../actions";
import { RENTAL_END_LABELS, type RentalEndChoiceKind } from "@/src/lib/rental-end";

type Props = {
  id: string;
  version: number;
  choice: RentalEndChoiceKind;
  status: "requested" | "approved" | "declined";
  requestedAt: string;
  decidedAt: string | null;
  decisionNote: string;
  contactedAt: string | null;
  hasChoice: boolean;
};

export function RentalEndControls({ id, version, choice, status, requestedAt, decidedAt, decisionNote, contactedAt, hasChoice }: Props) {
  const [state, action, pending] = useActionState(decideRentalEndAction, { seq: 0, ok: false } satisfies StepState);
  const [contactState, setContactState] = useState<string | null>(null);
  const [savingContact, startContact] = useTransition();

  return (
    <div className="end-controls">
      <p>
        선택: {hasChoice ? <b>{RENTAL_END_LABELS[choice]}</b> : "아직 없음"}
        {hasChoice && (
          <>
            {" · "}
            {status === "requested" ? `대표 확인 대기 (${requestedAt})` : `${status === "approved" ? "확정" : "되돌림"} (${decidedAt ?? "-"})`}
          </>
        )}
        {decisionNote && <span className="sub">{decisionNote}</span>}
      </p>
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      {contactState && <p className="banner banner-ok" role="status">{contactState}</p>}
      <div className="actions">
        <button
          type="button"
          disabled={savingContact || pending}
          onClick={() =>
            startContact(async () => {
              const r = await toggleRentalEndContact(id, version, !contactedAt);
              setContactState(r.message);
            })
          }
        >
          {contactedAt ? `알림 기록 지우기 (${contactedAt})` : "알림 문구 보냄"}
        </button>
      </div>
      {hasChoice && status === "requested" && (
        <form action={action} className="form end-decision">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          <div className="field">
            <label htmlFor={`note-${id}`}>대표 메모 (되돌릴 때 고객 화면에 보임)</label>
            <input id={`note-${id}`} name="note" maxLength={500} placeholder="예: 재고 확인 뒤 금액 안내" />
          </div>
          <div className="actions">
            <button type="submit" name="decision" value="approve" className="primary" disabled={pending}>
              선택 확정
            </button>
            <button type="submit" name="decision" value="decline" disabled={pending}>
              다시 고르게 하기
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
