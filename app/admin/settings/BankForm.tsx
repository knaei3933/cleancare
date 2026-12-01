"use client";

import { useActionState } from "react";
import { saveBankAction } from "../actions";
import type { BankAccount, BankField } from "@/src/lib/bank";

type F = { key: BankField; label: string; hint?: string; max: number };

export function BankForm({ initial, domestic, overseas }: { initial: BankAccount; domestic: F[]; overseas: F[] }) {
  const [state, action, pending] = useActionState(saveBankAction, { seq: 0, ok: false });
  const row = (f: F) => (
    <div className="field" key={f.key}>
      <label htmlFor={`bank-${f.key}`}>{f.label}</label>
      <input
        id={`bank-${f.key}`}
        name={f.key}
        defaultValue={initial[f.key]}
        maxLength={f.max}
        autoComplete="off"
        spellCheck={false}
        inputMode={f.key === "accountNumber" || f.key === "branchCode" ? "numeric" : f.key === "holderPhone" ? "tel" : undefined}
        aria-describedby={f.hint ? `bank-${f.key}-hint` : undefined}
      />
      {f.hint && (
        <p className="hint" id={`bank-${f.key}-hint`}>
          {f.hint}
        </p>
      )}
    </div>
  );
  return (
    <form action={action} className="form sheet bank-form">
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      <fieldset>
        <legend>일본 계좌에서 이체</legend>
        {domestic.map(row)}
      </fieldset>
      <fieldset>
        <legend>해외 송금 시 (한국 등의 은행에서)</legend>
        <p className="hint">은행 영문 이름·SWIFT·지점 번호를 넣으면 고객에게 &lsquo;해외 송금 시&rsquo; 안내가 나갑니다. 모두 비우면 나가지 않습니다. 그 밖의 칸은 비우면 그 줄만 나가지 않습니다.</p>
        {overseas.map(row)}
      </fieldset>
      <button type="submit" className="primary big" disabled={pending}>
        {pending ? "저장하는 중…" : "저장"}
      </button>
    </form>
  );
}
