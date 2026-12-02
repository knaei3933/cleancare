"use client";

import { useState } from "react";
import type { FormPricing } from "@/src/lib/form-pricing";
import { baseTierOf } from "@/src/lib/partner-agencies";
import { oneYearExtensionPrice, RENTAL_END_LABELS, type RentalEndChoiceKind } from "@/src/lib/rental-end";
import { yen } from "@/src/lib/estimate";
import { chooseRentalEndMine, type MyView } from "./actions";

type Props = { token: string; view: MyView; pricing: FormPricing; onSaved: () => Promise<void> };
type MoveForm = NonNullable<NonNullable<MyView["endChoice"]>["move"]>;

export function RentalEndCard({ token, view, pricing, onSaved }: Props) {
  const current = view.endChoice;
  const editable = !current || current.status === "requested" || current.status === "declined";
  const [choice, setChoice] = useState<RentalEndChoiceKind>((current?.choice as RentalEndChoiceKind) ?? "pickup");
  const [note, setNote] = useState(current?.note ?? "");
  const [move, setMove] = useState<Partial<MoveForm>>(current?.move ?? {});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const tier = baseTierOf({ realEstateVia: String(view.values.realEstateVia ?? ""), realEstateAgency: String(view.values.realEstateAgency ?? ""), wantsDiscount: view.values.wantsDiscount === "yes" }, pricing.partners);
  const price = oneYearExtensionPrice(pricing.base["1y"]?.[tier] ?? null);
  if (!editable && current?.status === "approved") {
    return (
      <section className="estimate-card end-card" aria-labelledby="end-title">
        <h2 id="end-title">렌탈 종료 선택 (확정)</h2>
        <p>
          {RENTAL_END_LABELS[current.choice as RentalEndChoiceKind]}을 대표가 확정했습니다. 바꾸려면 카카오톡으로 알려 주세요.
          {current.decidedAt && <span className="muted"> ({current.decidedAt})</span>}
        </p>
        {current.note && <p className="muted">고객 메모: {current.note}</p>}
      </section>
    );
  }
  return (
    <section className="estimate-card end-card" aria-labelledby="end-title">
      <h2 id="end-title">렌탈 종료 선택</h2>
      <p>
        회수 예정 {view.pickup?.date ?? "미정"} 무렵입니다. <b>회수 · 연장 · 구매 · 운반</b> 중 하나를 골라 주세요. 대표가 확인하고 확정합니다.
      </p>
      {message && (
        <p className={`banner ${message.ok ? "banner-ok" : "banner-error"}`} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
      {current?.status === "requested" && (
        <p className="banner banner-warn" role="status">
          보낸 선택: {RENTAL_END_LABELS[current.choice as RentalEndChoiceKind]} ({current.requestedAt}). 아래에서 다시 고를 수 있습니다.
        </p>
      )}
      {current?.status === "declined" && (
        <p className="banner banner-warn" role="alert">
          대표가 이 선택을 확정하지 않았습니다. 다른 방법을 골라 주세요.
          {current.decisionNote && <span> {current.decisionNote}</span>}
        </p>
      )}
      <div className="choice-grid" role="radiogroup" aria-labelledby="end-title">
        {(Object.keys(RENTAL_END_LABELS) as RentalEndChoiceKind[]).map((k) => (
          <label key={k} className="chip chip-s">
            <input type="radio" name="rentalEndChoice" value={k} checked={choice === k} onChange={() => setChoice(k)} disabled={busy} />
            <span>{RENTAL_END_LABELS[k]}</span>
          </label>
        ))}
      </div>
      <p className="hint">
        연장을 고르면 1년 연장 기준 {price === null ? "요금을 확인한 뒤 안내합니다" : `${yen(price)} (세금 별도)`}입니다. 회수·구매·운반의 세부 날짜와 금액은 대표가 확인합니다.
      </p>
      <div className="field">
        <label htmlFor="rentalEndNote">메모 (원하는 날·상황)</label>
        <textarea id="rentalEndNote" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      </div>
      {choice === "move" && (
        <fieldset className="move-fields">
          <legend>옮기기 전 주소</legend>
          <label htmlFor="moveFromAddress">주소</label>
          <input id="moveFromAddress" value={move.fromAddress ?? ""} onChange={(e) => setMove((v) => ({ ...v, fromAddress: e.target.value }))} required disabled={busy} />
          <label htmlFor="moveFromBuilding">맨션·건물</label>
          <input id="moveFromBuilding" value={move.fromBuilding ?? ""} onChange={(e) => setMove((v) => ({ ...v, fromBuilding: e.target.value }))} disabled={busy} />
          <label htmlFor="moveFromRoom">호실</label>
          <input id="moveFromRoom" value={move.fromRoom ?? ""} onChange={(e) => setMove((v) => ({ ...v, fromRoom: e.target.value }))} disabled={busy} />
          <legend>옮길 주소</legend>
          <label htmlFor="moveToAddress">주소</label>
          <input id="moveToAddress" value={move.toAddress ?? ""} onChange={(e) => setMove((v) => ({ ...v, toAddress: e.target.value }))} required disabled={busy} />
          <label htmlFor="moveToBuilding">맨션·건물</label>
          <input id="moveToBuilding" value={move.toBuilding ?? ""} onChange={(e) => setMove((v) => ({ ...v, toBuilding: e.target.value }))} required disabled={busy} />
          <label htmlFor="moveToRoom">호실</label>
          <input id="moveToRoom" value={move.toRoom ?? ""} onChange={(e) => setMove((v) => ({ ...v, toRoom: e.target.value }))} required disabled={busy} />
        </fieldset>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={busy || (choice === "move" && (!move.fromAddress || !move.toAddress || !move.toBuilding || !move.toRoom))}
          onClick={async () => {
            setBusy(true);
            setMessage(null);
            const r = await chooseRentalEndMine(token, {
              choice,
              note,
              fromAddress: move.fromAddress ?? "",
              fromBuilding: move.fromBuilding ?? "",
              fromRoom: move.fromRoom ?? "",
              toAddress: move.toAddress ?? "",
              toBuilding: move.toBuilding ?? "",
              toRoom: move.toRoom ?? "",
            });
            setMessage({ ok: r.ok, text: r.message });
            if (r.ok) await onSaved();
            setBusy(false);
          }}
        >
          선택 보내기
        </button>
      </div>
    </section>
  );
}
