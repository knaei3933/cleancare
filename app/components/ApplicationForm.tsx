"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { IntakeOptions, Option } from "@/src/lib/config";
import type { FormState } from "@/src/lib/form";
import type { ConsentDoc, ConsentDocs } from "@/src/lib/consent";
import { CANDIDATE_FIELD, parseCandidates, type LegacyOptional, type RawForm } from "@/src/lib/validation";
import { CandidatePicker } from "./CandidatePicker";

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
  /** 예전 신청을 고칠 때 비워 둬도 되는 칸 (새 신청이면 없음) */
  legacy?: LegacyOptional;
};

const s = (v: RawForm[string]) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const arr = (v: RawForm[string]) => (Array.isArray(v) ? v : v ? [v] : []);

export function ApplicationForm({ options: o, consent, earliest, action, initial = {}, hidden = {}, submitLabel, onDone, onSaved, legacy }: Props) {
  const [state, formAction, pending] = useActionState(action, { seq: 0, ok: false });
  const values = state.values ?? initial;
  const err = state.errors ?? {};
  const [range, setRange] = useState({ start: s(values.rangeStart), end: s(values.rangeEnd) });
  const [moveIn, setMoveIn] = useState(s(values.moveInDate));
  const [via, setVia] = useState(s(values.realEstateVia));
  // 후보일: 기간을 바꿔도 고른 것을 기억해 둔다 (기간 밖이 된 날은 보내지 않는다)
  const [candidates, setCandidates] = useState(() => parseCandidates(arr(values[CANDIDATE_FIELD]), o).list);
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
        <Field label="우편번호" name="postalCode" error={err.postalCode} hint={legacy?.postalCode ? "123-4567 또는 1234567. 예전 신청이라 비워 둬도 저장됩니다" : "123-4567 또는 1234567"} narrow>
          <input
            name="postalCode"
            id="postalCode"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            placeholder="000-0000"
            defaultValue={s(values.postalCode)}
            required
            aria-describedby={err.postalCode ? "postalCode-error" : undefined}
          />
        </Field>
        <Field label="주소 (일본어로)" name="addressJa" error={err.addressJa} hint="우편번호 다음부터. 예: 大阪府大阪市北区梅田1-2-3">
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
        <RealEstate via={via} setVia={setVia} agency={s(values.realEstateAgency)} viaError={err.realEstateVia} agencyError={err.realEstateAgency} optional={legacy?.realEstate} />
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
        <legend>배송 희망 기간과 시간대</legend>
        <p className="note">
          먼저 기간을 {o.delivery.minRangeDays}일 이상 넉넉히 잡고, 그 안에서 받을 수 있는 날과 시간대를 골라 주세요. 대표가 그중에서 배송일을 정해 연락드립니다. 입주일보다 앞선 날은 고를 수 없습니다.
        </p>
        <div className="row">
          <Field label="이 날부터" name="rangeStart" error={err.rangeStart}>
            <input type="date" name="rangeStart" id="rangeStart" min={startMin} defaultValue={range.start} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
          </Field>
          <Field label="이 날까지" name="rangeEnd" error={err.rangeEnd}>
            <input type="date" name="rangeEnd" id="rangeEnd" min={range.start || startMin} defaultValue={range.end} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
          </Field>
        </div>
        <CandidatePicker
          start={range.start}
          end={range.end}
          min={startMin}
          minDays={o.delivery.minRangeDays}
          maxDays={o.delivery.maxRangeDays}
          max={o.delivery.maxCandidates}
          slots={o.timeSlots}
          value={candidates}
          onChange={setCandidates}
          error={err.deliveryCandidates}
          optional={legacy?.candidates}
        />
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

/** 이용 부동산 (필수): 부동산을 통해 왔으면 이름을 적고, 아니면 "부동산 없이 직접 신청" */
function RealEstate({
  via,
  setVia,
  agency,
  viaError,
  agencyError,
  optional,
}: {
  via: string;
  setVia: (v: string) => void;
  agency: string;
  viaError?: string;
  agencyError?: string;
  optional?: boolean;
}) {
  return (
    <div className={`field${viaError || agencyError ? " has-error" : ""}`} role="radiogroup" aria-labelledby="realEstateVia-label">
      <span className="label" id="realEstateVia-label">
        이용 부동산
      </span>
      <div className="segmented">
        <label>
          <input type="radio" name="realEstateVia" value="agency" checked={via === "agency"} onChange={() => setVia("agency")} />
          <span>부동산을 통해 왔어요</span>
        </label>
        <label>
          <input type="radio" name="realEstateVia" value="direct" checked={via === "direct"} onChange={() => setVia("direct")} />
          <span>부동산 없이 직접 신청</span>
        </label>
      </div>
      {viaError && <p className="error">{viaError}</p>}
      {optional && !via && <p className="hint">예전 신청이라 고르지 않아도 저장됩니다.</p>}
      {via === "agency" && (
        <div className="sub-field">
          <label htmlFor="realEstateAgency">부동산 이름</label>
          <input name="realEstateAgency" id="realEstateAgency" defaultValue={agency} required aria-describedby={agencyError ? "realEstateAgency-error" : undefined} />
          {agencyError ? (
            <p className="error" id="realEstateAgency-error">
              {agencyError}
            </p>
          ) : (
            <p className="hint">제휴 부동산이 아니어도 적어 주세요.</p>
          )}
        </div>
      )}
    </div>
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
