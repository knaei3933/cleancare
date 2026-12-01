"use client";

import { useActionState } from "react";
import { saveTermsAction } from "../actions";

/** 배송일 확정 때 고객이 동의하는 취소·변경 조건 (수수료 + 한 줄에 하나) */
export function TermsForm({ fee, taxExcluded, lines, maxLines, maxChars }: { fee: number; taxExcluded: boolean; lines: string[]; maxLines: number; maxChars: number }) {
  const [state, action, pending] = useActionState(saveTermsAction, { seq: 0, ok: false });
  return (
    <form action={action} className="form sheet terms-form">
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <div className="field">
        <label htmlFor="cancelFeeYen">확정 후 고객 사정으로 취소할 때의 취소 수수료 (엔)</label>
        <input id="cancelFeeYen" name="cancelFeeYen" inputMode="numeric" pattern="[0-9,]*" defaultValue={String(fee)} required autoComplete="off" />
        <p className="hint">0 이면 &lsquo;취소 수수료 없음&rsquo;. 이 금액이 조건의 첫 줄이 되고, 취소 승인 칸에는 세금을 더한 금액이 처음 값으로 들어갑니다.</p>
      </div>
      <label className="check">
        <input type="checkbox" name="feeTaxExcluded" value="yes" defaultChecked={taxExcluded} />
        <span>세금 별도 (고객에게 &lsquo;20,000엔 (세금 별도)&rsquo; 처럼 보입니다)</span>
      </label>
      <div className="field">
        <label htmlFor="termsLines">그 밖의 조건 (한 줄에 하나, {maxLines}줄·한 줄 {maxChars}자까지)</label>
        <textarea id="termsLines" name="lines" rows={8} defaultValue={lines.join("\n")} />
        <p className="hint">고치면 조건의 판이 바뀝니다. 이미 확정한 고객은 그때 동의한 조건 그대로이고, 확정 화면을 열어 둔 고객은 다시 읽고 동의해야 합니다.</p>
      </div>
      <button type="submit" className="primary big" disabled={pending}>
        {pending ? "저장하는 중…" : "조건 저장"}
      </button>
    </form>
  );
}
