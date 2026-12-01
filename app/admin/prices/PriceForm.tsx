"use client";

import { useActionState } from "react";
import { savePricesAction } from "./actions";

export function PriceForm({ fields }: { fields: { key: string; label: string; value: number; unit: string }[] }) {
  const [st, action, pending] = useActionState(savePricesAction, { seq: 0, ok: false });
  return (
    <form action={action} className="form price-form">
      {st.message && (
        <p className={`banner ${st.ok ? "banner-ok" : "banner-error"}`} role={st.ok ? "status" : "alert"}>
          {st.message}
        </p>
      )}
      {fields.map((f) => (
        <div className="field price-row" key={f.key}>
          <label htmlFor={`price-${f.key}`}>{f.label}</label>
          <div className="price-input">
            <input id={`price-${f.key}`} name={f.key} inputMode="numeric" defaultValue={String(f.value)} required />
            <span>{f.unit}</span>
          </div>
        </div>
      ))}
      <button type="submit" className="primary" disabled={pending}>
        저장
      </button>
    </form>
  );
}
