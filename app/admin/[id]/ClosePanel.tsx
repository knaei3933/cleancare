"use client";

import { useActionState, useState } from "react";
import { approveCancel, reject } from "../actions";
import { CANCEL_FEE_NOTICE } from "@/src/lib/cancel-fee";

/** 고객의 취소 요청 승인 (승인 후의 요청이면 수수료 안내를 함께 보인다) */
export function CancelRequestPanel({ id, version, requestedAt, hasEvent, fee }: { id: string; version: number; requestedAt: string; hasEvent: boolean; fee: boolean }) {
  const [state, action, pending] = useActionState(approveCancel, { seq: 0, ok: false });
  return (
    <section className="sheet cancel-req">
      <h2>고객의 취소 요청</h2>
      <p>
        고객이 {requestedAt}에 취소를 요청했습니다. 승인하면 취소가 확정되고{hasEvent ? ", 캘린더 일정이 지워집니다" : " (아직 일정은 없습니다)"}.
      </p>
      {fee && (
        <p className="banner banner-warn cancel-fee" role="note">
          {CANCEL_FEE_NOTICE.admin}
        </p>
      )}
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <form action={action}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <button type="submit" className="danger" disabled={pending}>
          {pending ? "처리하는 중…" : "취소 승인"}
        </button>
      </form>
    </section>
  );
}

/** 거절: 코멘트 필수. 고객의 링크 화면에 그대로 보인다. */
export function RejectPanel({ id, version, hasEvent }: { id: string; version: number; hasEvent: boolean }) {
  const [state, action, pending] = useActionState(reject, { seq: 0, ok: false });
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");
  if (!open) {
    return (
      <section className="sheet">
        <h2>거절</h2>
        <p className="muted">받을 수 없는 신청이면 이유를 적어 거절합니다. 고객의 링크 화면에 이유가 보입니다.</p>
        <button type="button" className="danger-quiet" onClick={() => setOpen(true)}>
          이 신청 거절하기
        </button>
      </section>
    );
  }
  return (
    <section className="sheet reject">
      <h2>거절</h2>
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <form action={action} className="form">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <div className="field">
          <label htmlFor="comment">고객에게 보일 이유 (필수)</label>
          <textarea id="comment" name="comment" rows={3} required maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
          <p className="hint">카카오톡으로 자동 발송되지는 않습니다. 고객이 자기 링크를 열면 보입니다.{hasEvent ? " 캘린더 일정은 지워집니다." : ""}</p>
        </div>
        <div className="actions">
          <button type="submit" className="danger" disabled={pending || comment.trim() === ""}>
            {pending ? "처리하는 중…" : "거절하기"}
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            그만두기
          </button>
        </div>
      </form>
    </section>
  );
}
