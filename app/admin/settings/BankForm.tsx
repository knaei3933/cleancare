"use client";

import { useActionState } from "react";
import { saveBankAction } from "../actions";
import type { BankAccount } from "@/src/lib/bank";

export function BankForm({ initial, fields }: { initial: BankAccount; fields: { key: keyof BankAccount; label: string }[] }) {
  const [state, action, pending] = useActionState(saveBankAction, { seq: 0, ok: false });
  return (
    <form action={action} className="form sheet bank-form">
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      {fields.map((f) => (
        <div className="field" key={f.key}>
          <label htmlFor={`bank-${f.key}`}>{f.label}</label>
          <input
            id={`bank-${f.key}`}
            name={f.key}
            defaultValue={initial[f.key]}
            maxLength={60}
            autoComplete="off"
            inputMode={f.key === "accountNumber" ? "numeric" : undefined}
          />
        </div>
      ))}
      <button type="submit" className="primary big" disabled={pending}>
        {pending ? "저장하는 중…" : "저장"}
      </button>
    </form>
  );
}
