"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { IntakeOptions, Option } from "@/src/lib/config";
import type { FormState } from "@/src/lib/form";
import type { ConsentDoc, ConsentDocs } from "@/src/lib/consent";
import type { RawForm } from "@/src/lib/validation";
import { RangeStrip } from "./RangeStrip";

type Props = {
  options: IntakeOptions;
  /** 동의 문구 두 가지 (서버가 설정으로 만든 것. 판도 함께 보낸다) */
  consent: ConsentDocs;
  earliest: string;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  initial?: RawForm;
  hidden?: Record<string, string>;
  submitLabel: string;
  onDone?: (state: FormState) => ReactNode;
  /** 저장에 성공했을 때 한 번 불린다 */
  onSaved?: (state: FormState) => void;
};

const s = (v: RawForm[string]) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const arr = (v: RawForm[string]) => (Array.isArray(v) ? v : v ? [v] : []);

export function ApplicationForm({ options: o, consent, earliest, action, initial = {}, hidden = {}, submitLabel, onDone, onSaved }: Props) {
  const [state, formAction, pending] = useActionState(action, { seq: 0, ok: false });
  const values = state.values ?? initial;
  const err = state.errors ?? {};
  const [range, setRange] = useState({ start: s(values.rangeStart), end: s(values.rangeEnd) });
  const [moveIn, setMoveIn] = useState(s(values.moveInDate));
  // 배송은 입주일 이후만 (서버도 같은 검사를 한다)
  const startMin = moveIn && moveIn > earliest ? moveIn : earliest;

  useEffect(() => {
    if (state.ok && state.seq > 0) onSaved?.(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.seq]);

  if (state.ok && onDone) {
    const done = onDone(state);
    if (done) return <>{done}</>;
  }

  const version = state.version !== undefined ? String(state.version) : hidden.$version;

  return (
    <form action={formAction} key={state.seq} className="form" noValidate>
      {Object.entries({ ...hidden, ...(version ? { $version: version } : {}) }).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}

      {state.message && !state.ok && (
        <p className="banner banner-error" role="alert">
          {state.message}
        </p>
      )}
      {state.message && state.ok && (
        <p className="banner banner-ok" role="status">
          {state.message}
        </p>
      )}

      <fieldset>
        <legend>입주하실 곳</legend>
        <Field label="입주일" name="moveInDate" error={err.moveInDate}>
          <input type="date" name="moveInDate" id="moveInDate" defaultValue={s(values.moveInDate)} onChange={(e) => setMoveIn(e.target.value)} required />
        </Field>
        <Field label="이름" name="name" error={err.name}>
          <input name="name" id="name" autoComplete="name" defaultValue={s(values.name)} required />
        </Field>
        <Field label="주소 (일본어로)" name="addressJa" error={err.addressJa} hint="예: 東京都新宿区西新宿2-8-1">
          <input name="addressJa" id="addressJa" lang="ja" defaultValue={s(values.addressJa)} required />
        </Field>
        <div className="row">
          <Field label="맨션 이름 (일본어로)" name="buildingNameJa" error={err.buildingNameJa}>
            <input name="buildingNameJa" id="buildingNameJa" lang="ja" defaultValue={s(values.buildingNameJa)} required />
          </Field>
          <Field label="호실" name="roomNumber" error={err.roomNumber} narrow>
            <input name="roomNumber" id="roomNumber" inputMode="text" defaultValue={s(values.roomNumber)} required />
          </Field>
        </div>
        <YesNo label="엘리베이터" name="elevator" value={s(values.elevator)} error={err.elevator} yes="있음" no="없음" />
        <Field label="이용 부동산" name="realEstateAgency" error={err.realEstateAgency} hint="제휴 부동산이 아니어도 적어 주세요.">
          <input name="realEstateAgency" id="realEstateAgency" defaultValue={s(values.realEstateAgency)} />
        </Field>
      </fieldset>

      <fieldset>
        <legend>연락처와 입국 정보</legend>
        <Field label="연락처" name="contact" error={err.contact} hint="카카오톡 ID 등 연락받으실 곳">
          <input name="contact" id="contact" defaultValue={s(values.contact)} required />
        </Field>
        <div className="row">
          <Field label="입주 인원" name="residentsCount" error={err.residentsCount} narrow>
            <input type="number" name="residentsCount" id="residentsCount" min={1} max={o.residentsMax} inputMode="numeric" defaultValue={s(values.residentsCount) || "1"} />
          </Field>
          <Field label="입국 형태" name="entryType" error={err.entryType}>
            <Select name="entryType" options={o.entryTypes} value={s(values.entryType)} />
          </Field>
        </div>
      </fieldset>

      <fieldset>
        <legend>필요한 물품</legend>
        <Field label="서비스 이용 종류" name="serviceType" error={err.serviceType}>
          <Select name="serviceType" options={o.serviceTypes} value={s(values.serviceType)} />
        </Field>
        <Checks label="기본 가전" name="basicAppliances" spec={o.basicAppliances} values={arr(values.basicAppliances)} error={err.basicAppliances} />
        <Checks label="희망 가전" name="desiredAppliances" spec={o.desiredAppliances} values={arr(values.desiredAppliances)} error={err.desiredAppliances} />
        <Field label="추가 가전" name="extraAppliances" error={err.extraAppliances}>
          <textarea name="extraAppliances" id="extraAppliances" rows={2} defaultValue={s(values.extraAppliances)} />
        </Field>
        <Field label="렌탈 가구" name="rentalFurniture" error={err.rentalFurniture}>
          <textarea name="rentalFurniture" id="rentalFurniture" rows={2} defaultValue={s(values.rentalFurniture)} />
        </Field>
        <Field label="바닥 보호 시트 렌탈" name="floorSheet" error={err.floorSheet}>
          <Select name="floorSheet" options={o.floorSheet} value={s(values.floorSheet) || o.floorSheet[0].id} />
        </Field>
        <YesNo label="자전거 렌탈" name="bicycle" value={s(values.bicycle)} error={err.bicycle} yes="O (빌려요)" no="X (필요 없어요)" />
        <Field label="기타 추가" name="otherExtras" error={err.otherExtras} hint="냉장고 시트 등">
          <textarea name="otherExtras" id="otherExtras" rows={2} defaultValue={s(values.otherExtras)} />
        </Field>
      </fieldset>

      <fieldset>
        <legend>할인·이벤트 적용 희망</legend>
        <p className="note">적용 여부는 대표가 확인한 뒤 정합니다.</p>
        <YesNo label={o.discountLabel} name="wantsDiscount" value={s(values.wantsDiscount)} error={err.wantsDiscount} yes="희망해요" no="아니요" />
        <YesNo label={o.upgradeLabel} name="wantsUpgrade" value={s(values.wantsUpgrade)} error={err.wantsUpgrade} yes="희망해요" no="아니요" />
      </fieldset>

      <fieldset className="range-set">
        <legend>배송 희망 기간</legend>
        <p className="note">
          이 기간 안에서 대표가 배송일과 시간대(오전·오후)를 정해 연락드립니다. {o.delivery.minRangeDays}일 이상 넉넉히 잡아 주세요. 입주일보다 앞선 날은 고를 수 없습니다.
        </p>
        <div className="row">
          <Field label="이 날부터" name="rangeStart" error={err.rangeStart}>
            <input type="date" name="rangeStart" id="rangeStart" min={startMin} defaultValue={range.start} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
          </Field>
          <Field label="이 날까지" name="rangeEnd" error={err.rangeEnd}>
            <input type="date" name="rangeEnd" id="rangeEnd" min={range.start || startMin} defaultValue={range.end} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
          </Field>
        </div>
        <RangeStrip start={range.start} end={range.end} minDays={o.delivery.minRangeDays} maxDays={o.delivery.maxRangeDays} />
      </fieldset>

      <fieldset className="consent">
        <legend>동의 (둘 다 필수)</legend>
        <ConsentBox doc={consent.privacy} name="privacyConsent" versionName="consentPrivacyVersion" checked={s(values.privacyConsent) === "yes"} error={err.privacyConsent} />
        <ConsentBox doc={consent.calendar} name="calendarConsent" versionName="consentCalendarVersion" checked={s(values.calendarConsent) === "yes"} error={err.calendarConsent} />
      </fieldset>

      <button type="submit" className="primary" disabled={pending}>
        {pending ? "보내는 중…" : submitLabel}
      </button>
    </form>
  );
}

function ConsentBox({ doc, name, versionName, checked, error }: { doc: ConsentDoc; name: string; versionName: string; checked: boolean; error?: string }) {
  return (
    <div className={`consent-item${error ? " has-error" : ""}`}>
      <input type="hidden" name={versionName} value={doc.version} />
      <details className="consent-doc">
        <summary>{doc.title} — 전문 보기</summary>
        {doc.sections.map((sec) => (
          <section key={sec.heading}>
            <h3>{sec.heading}</h3>
            {sec.lines.length === 1 ? (
              <p>{sec.lines[0]}</p>
            ) : (
              <ul>
                {sec.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </details>
      <label className="check">
        <input type="checkbox" name={name} value="yes" defaultChecked={checked} aria-describedby={error ? `${name}-error` : undefined} />
        <span>{doc.checkboxLabel}</span>
      </label>
      {error && (
        <p className="error" id={`${name}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function Field({ label, name, error, hint, narrow, children }: { label: string; name: string; error?: string; hint?: string; narrow?: boolean; children: ReactNode }) {
  return (
    <div className={`field${narrow ? " narrow" : ""}${error ? " has-error" : ""}`}>
      <label htmlFor={name}>{label}</label>
      {children}
      {hint && !error && <p className="hint">{hint}</p>}
      {error && (
        <p className="error" id={`${name}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function Select({ name, options, value }: { name: string; options: Option[]; value: string }) {
  return (
    <select name={name} id={name} defaultValue={value}>
      {!value && <option value="">골라 주세요</option>}
      {options.map((x) => (
        <option key={x.id} value={x.id}>
          {x.label}
        </option>
      ))}
    </select>
  );
}

function YesNo({ label, name, value, error, yes, no }: { label: string; name: string; value: string; error?: string; yes: string; no: string }) {
  return (
    <div className={`field${error ? " has-error" : ""}`} role="radiogroup" aria-labelledby={`${name}-label`}>
      <span className="label" id={`${name}-label`}>
        {label}
      </span>
      <div className="segmented">
        <label>
          <input type="radio" name={name} value="yes" defaultChecked={value === "yes"} />
          <span>{yes}</span>
        </label>
        <label>
          <input type="radio" name={name} value="no" defaultChecked={value === "no"} />
          <span>{no}</span>
        </label>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function Checks({ label, name, spec, values, error }: { label: string; name: string; spec: IntakeOptions["basicAppliances"]; values: string[]; error?: string }) {
  const range = spec.min === spec.max ? `${spec.max}개` : spec.min === 0 ? `최대 ${spec.max}개` : `${spec.min}~${spec.max}개`;
  return (
    <div className={`field${error ? " has-error" : ""}`} role="group" aria-labelledby={`${name}-label`}>
      <span className="label" id={`${name}-label`}>
        {label} <span className="muted">({range})</span>
      </span>
      <div className="chips">
        {spec.options.map((x) => (
          <label key={x.id} className="chip">
            <input type="checkbox" name={name} value={x.id} defaultChecked={values.includes(x.id)} />
            <span>{x.label}</span>
          </label>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
