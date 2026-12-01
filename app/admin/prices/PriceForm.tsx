"use client";

import { useActionState } from "react";
import { savePricesAction } from "./actions";

type F = { key: string; label: string; group: string; optional: boolean; value: string; unit: string };

export function PriceForm({ fields }: { fields: F[] }) {
  const [st, action, pending] = useActionState(savePricesAction, { seq: 0, ok: false });
  const groups = [...new Set(fields.map((f) => f.group))];
  return (
    <form action={action} className="form price-form">
      {st.message && (
        <p className={`banner ${st.ok ? "banner-ok" : "banner-error"}`} role={st.ok ? "status" : "alert"}>
          {st.message}
        </p>
      )}
      {groups.map((g) => (
        <fieldset key={g}>
          <legend>{g}</legend>
          {fields
            .filter((f) => f.group === g)
            .map((f) => (
              <div className="field price-row" key={f.key}>
                <label htmlFor={`price-${f.key}`}>{f.label}</label>
                <div className="price-input">
                  <input
                    id={`price-${f.key}`}
                    name={f.key}
                    inputMode="numeric"
                    defaultValue={f.value}
                    required={!f.optional}
                    placeholder={f.optional ? "가격표에 없음" : undefined}
                  />
                  <span>{f.unit}</span>
                </div>
              </div>
            ))}
        </fieldset>
      ))}
      <button type="submit" className="primary" disabled={pending}>
        저장
      </button>
    </form>
  );
}
