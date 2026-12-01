"use client";

import { useActionState, useState } from "react";
import { confirmPaymentAction, stepAction } from "../actions";

type Props = {
  id: string;
  version: number;
  stage: string;
  stageLabel: string;
  refNo: string;
  /** 청구액 (승인 때의 견적 합계) */
  amount: number | null;
  dueDate: string | null;
  overdue: boolean;
  today: string;
  paid: null | { amount: number; on: string; note: string };
  refundAmount: number | null;
  refundPending: boolean;
  cancelRequested: boolean;
};

const yen = (n: number) => `${n.toLocaleString("ja-JP")}엔`;

/** 승인 뒤의 흐름: 입금 확인 → 납품 완료 → 거래 완료 (· 환불 완료). 서버도 같은 순서를 지킨다 */
export function FlowPanel(p: Props) {
  const [payState, payAction, paying] = useActionState(confirmPaymentAction, { seq: 0, ok: false });
  const [stepState, step, stepping] = useActionState(stepAction, { seq: 0, ok: false });
  const [amount, setAmount] = useState(p.amount !== null ? String(p.amount) : "");
  const amountNum = /^\d{1,8}$/.test(amount.replace(/[,\s]/g, "")) ? Number(amount.replace(/[,\s]/g, "")) : null;
  const diff = amountNum !== null && p.amount !== null ? amountNum - p.amount : 0;
  const msg = payState.message ? payState : stepState;

  return (
    <section className="sheet flow" aria-labelledby="flow-title">
      <h2 id="flow-title">
        입금·납품 <span className="ref-chip">{p.refNo}</span>
      </h2>
      {msg.message && (
        <p className={`banner ${msg.ok ? "banner-ok" : "banner-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.message}
        </p>
      )}
      <ol className="flow-steps" aria-label="진행 단계">
        {["입금 대기", "입금 확인", "납품 완료", "거래 완료"].map((s) => (
          <li key={s} aria-current={s === p.stageLabel ? "step" : undefined}>
            {s}
          </li>
        ))}
      </ol>
      <dl>
        <dt>청구액</dt>
        <dd>{p.amount !== null ? yen(p.amount) : "-"}</dd>
        {p.paid ? (
          <>
            <dt>입금</dt>
            <dd>
              {p.paid.on} · {yen(p.paid.amount)}
              {p.paid.note && <span className="sub">{p.paid.note}</span>}
            </dd>
          </>
        ) : (
          <>
            <dt>입금 기한</dt>
            <dd className={p.overdue ? "overdue" : undefined}>
              {p.dueDate ?? "-"}
              {p.overdue && <b> · 기한 지남</b>}
            </dd>
          </>
        )}
        {p.refundAmount !== null && (
          <>
            <dt>환불</dt>
            <dd>
              {yen(p.refundAmount)} {p.refundPending ? "(대기)" : "(완료)"}
            </dd>
          </>
        )}
      </dl>

      {p.stage === "payment_awaiting" && !p.cancelRequested && (
        <form action={payAction} className="form pay-form">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="version" value={p.version} />
          <div className="field">
            <label htmlFor="pay-amount">입금액 (엔)</label>
            <input id="pay-amount" name="amount" inputMode="numeric" pattern="[0-9,]*" required value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
            {diff !== 0 && amountNum !== null && (
              <p className="hint warn">
                청구액과 차액 {diff > 0 ? "+" : "−"}
                {yen(Math.abs(diff))} ({diff > 0 ? "많이" : "적게"} 들어옴). 메모를 꼭 적어 주세요.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="pay-date">입금일</label>
            <input id="pay-date" name="paidOn" type="date" required defaultValue={p.today} max={p.today} />
          </div>
          <div className="field">
            <label htmlFor="pay-note">메모 {diff !== 0 ? "(필수)" : "(선택)"}</label>
            <input id="pay-note" name="note" maxLength={500} required={diff !== 0} placeholder="예: 통장 명의 CC… 김" autoComplete="off" />
          </div>
          <button type="submit" className="primary big" disabled={paying || amountNum === null}>
            {paying ? "확인하는 중…" : "입금 확인"}
          </button>
        </form>
      )}

      {p.stage === "paid" && !p.cancelRequested && <StepButton id={p.id} version={p.version} step="delivered" label="납품 완료" action={step} busy={stepping} primary />}
      {p.stage === "delivered" && <StepButton id={p.id} version={p.version} step="completed" label="거래 완료" action={step} busy={stepping} primary />}
      {p.refundPending && <StepButton id={p.id} version={p.version} step="refunded" label="환불 완료 (이체함)" action={step} busy={stepping} />}
      {p.stage === "payment_awaiting" && <p className="hint">입금 확인 전에는 납품 완료로 할 수 없습니다 (선불).</p>}
    </section>
  );
}

/** 한 단계 버튼 = 폼 하나 (어느 단계인지는 숨은 칸으로 보낸다) */
function StepButton(b: { id: string; version: number; step: string; label: string; action: (fd: FormData) => void; busy: boolean; primary?: boolean }) {
  return (
    <form action={b.action} className="step-form">
      <input type="hidden" name="id" value={b.id} />
      <input type="hidden" name="version" value={b.version} />
      <input type="hidden" name="step" value={b.step} />
      <button type="submit" className={b.primary ? "primary big" : "big"} disabled={b.busy}>
        {b.label}
      </button>
    </form>
  );
}
