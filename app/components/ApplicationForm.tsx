"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { IntakeOptions, Option } from "@/src/lib/config";
import type { FormState } from "@/src/lib/form";
import type { ConsentDoc, ConsentDocs } from "@/src/lib/consent";
import { CANDIDATE_FIELD, hasStreetNumber, PARKING, PARKING_LABEL, PICK_DIRECT, PICK_OTHER, normalizePostalCode, parseCandidates, type FieldErrors, type LegacyOptional, type RawForm } from "@/src/lib/validation";
import { orderedErrors } from "@/src/lib/field-labels";
import { baseTierOf } from "@/src/lib/partner-agencies";
import { AGENCY_NAME_MAX, cleanAgencyName } from "@/src/lib/agencies";
import { TIER_LABEL } from "@/src/lib/estimate";
import type { FormPricing } from "@/src/lib/form-pricing";
import { lookupPostalCode } from "../apply/actions";
import { CandidatePicker } from "./CandidatePicker";
import { ADDON_FIELD, addonQtyField, addonTermPercent, percentRateText, qtyMaxOf, type AddonGroup } from "@/src/lib/addons";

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
  /** 이용 부동산 드롭다운의 목록 (대표가 관리 화면에서 정한 이름). 비어 있으면 기타·직접 신청만 */
  agencies: string[];
  /** 제휴 부동산의 이름과 기간마다의 기본 요금 (견적 초안과 같은 값). 없으면 묶음은 하나·요금 안내 없음 */
  pricing?: FormPricing;
};

const s = (v: RawForm[string]) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const arr = (v: RawForm[string]) => (Array.isArray(v) ? v : v ? [v] : []);

/** 저장된 값(또는 보낸 값)에서 드롭다운의 처음 값 */
function initialPick(values: RawForm, agencies: string[]): string {
  if (values.realEstatePick !== undefined) return s(values.realEstatePick);
  const via = s(values.realEstateVia);
  const name = s(values.realEstateAgency);
  if (via === "direct") return PICK_DIRECT;
  if (via === "agency") return agencies.includes(name) ? name : PICK_OTHER;
  return "";
}

/** 칸 안의 처음 입력 요소로 (스크롤은 따로) */
function focusIn(el: Element) {
  const target = el.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), select, textarea, button:not([disabled])");
  target?.focus({ preventScroll: true });
}

function scrollToField(el: Element) {
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  focusIn(el);
}

export function ApplicationForm({ options: o, consent, earliest, action, initial = {}, hidden = {}, submitLabel, onDone, onSaved, legacy, agencies, pricing }: Props) {
  const [state, formAction, pending] = useActionState(action, { seq: 0, ok: false });
  const values = state.values ?? initial;
  const err = state.errors ?? {};
  const formRef = useRef<HTMLFormElement>(null);
  const [range, setRange] = useState({ start: s(values.rangeStart), end: s(values.rangeEnd) });
  const [moveIn, setMoveIn] = useState(s(values.moveInDate));
  // fix/ai-items2: 고른 렌탈 기간 (추가 렌탈·렌탈 가구의 값을 그 기간의 값으로 보여 준다. 2년 = 1년 × 1.5)
  const [termPick, setTermPick] = useState(s(values.rentalTerm));
  const [pick, setPick] = useState(() => initialPick(values, agencies));
  // fix/partner-agents: 후기 할인 희망 (기본 요금 안내에 쓴다)
  const [wantsDiscount, setWantsDiscount] = useState(s(values.wantsDiscount));
  // 기타로 적은 이름 (기본 요금 안내: 목록의 제휴 부동산과 같은 이름이면 견적 초안처럼 제휴로 본다)
  const [otherTyped, setOtherTyped] = useState(s(values.realEstateAgency));
  // 후보일: 기간을 바꿔도 고른 것을 기억해 둔다 (기간 밖이 된 날은 보내지 않는다)
  const [candidates, setCandidates] = useState(() => parseCandidates(arr(values[CANDIDATE_FIELD]), o).list);
  // 배송은 입주일 이후만 (서버도 같은 검사를 한다)
  const startMin = moveIn && moveIn > earliest ? moveIn : earliest;

  useEffect(() => {
    if (state.ok && state.seq > 0) onSaved?.(state);
    // 고칠 곳이 있으면 화면에서 가장 위의 칸으로 옮긴다 (스마트폰에서 찾지 않아도 되게)
    if (!state.ok && state.errors && Object.keys(state.errors).length > 0) {
      const first = formRef.current?.querySelector(".has-error");
      if (first) scrollToField(first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.seq]);

  const jumpTo = (key: string) => {
    const el = formRef.current?.querySelector(`[data-field="${key}"]`);
    if (el) scrollToField(el);
  };
  const errorList = orderedErrors(err as FieldErrors);

  if (state.ok && onDone) {
    const done = onDone(state);
    if (done) return <>{done}</>;
  }

  const version = state.version !== undefined ? String(state.version) : hidden.$version;

  return (
    <form action={formAction} key={state.seq} className="form" noValidate ref={formRef}>
      {Object.entries({ ...hidden, ...(version ? { $version: version } : {}) }).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}

      {state.message && !state.ok && errorList.length < 2 && (
        <p className="banner banner-error" role="alert">
          {state.message}
        </p>
      )}
      {!state.ok && errorList.length >= 2 && <ErrorSummary items={errorList} onJump={jumpTo} />}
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
        <PostalAndAddress
          postal={s(values.postalCode)}
          address={s(values.addressJa)}
          postalError={err.postalCode}
          addressError={err.addressJa}
          postalOptional={legacy?.postalCode}
          needsNumberHint={Boolean(legacy && !hasStreetNumber(s(values.addressJa)))}
        />
        <div className="row date-row">
          <Field label="맨션 이름 (일본어로)" name="buildingNameJa" error={err.buildingNameJa}>
            <input name="buildingNameJa" id="buildingNameJa" lang="ja" defaultValue={s(values.buildingNameJa)} required />
          </Field>
          <Field label="호실" name="roomNumber" error={err.roomNumber} narrow>
            <input name="roomNumber" id="roomNumber" inputMode="text" defaultValue={s(values.roomNumber)} required />
          </Field>
        </div>
        <YesNo label="엘리베이터" name="elevator" value={s(values.elevator)} error={err.elevator} yes="있음" no="없음" />
        <AutoLock value={s(values.autoLock)} error={err.autoLock} optional={legacy?.autoLock} />
        <div className="site-info" role="group" aria-labelledby="site-info-title">
          <p className="label" id="site-info-title">
            배송 현장 정보 <span className="muted">(모두 선택 · 배송 담당자가 찾아갈 때 씁니다)</span>
          </p>
          <div className="row">
            <Field label="층 (선택)" name="floor" error={err.floor} hint="예: 3, B1" narrow>
              <input name="floor" id="floor" maxLength={10} autoComplete="off" defaultValue={s(values.floor)} />
            </Field>
            <Field label="주차 (선택)" name="parking" error={err.parking}>
              <select name="parking" id="parking" defaultValue={s(values.parking)}>
                <option value="">고르지 않음</option>
                {PARKING.map((p) => (
                  <option key={p} value={p}>
                    {PARKING_LABEL[p]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="주차 메모 (선택)" name="parkingNote" error={err.parkingNote} hint="예: 건물 앞에 10분까지 세울 수 있어요">
            <input name="parkingNote" id="parkingNote" maxLength={200} autoComplete="off" defaultValue={s(values.parkingNote)} />
          </Field>
          <Field
            label="현관(오토록) 비밀번호 (선택)"
            name="doorCode"
            error={err.doorCode}
            hint="배송 날 담당자가 들어갈 때만 씁니다. 카카오톡 안내 등 다른 곳에는 나가지 않아요. 모르면 비워 두세요."
          >
            <input name="doorCode" id="doorCode" maxLength={30} autoComplete="off" autoCapitalize="none" spellCheck={false} defaultValue={s(values.doorCode)} />
          </Field>
        </div>
        <RealEstate
          agencies={agencies}
          partners={pricing?.partners}
          pick={pick}
          setPick={setPick}
          otherName={pick === PICK_OTHER ? s(values.realEstateAgency) : ""}
          onOtherName={setOtherTyped}
          pickError={err.realEstateVia}
          nameError={err.realEstateAgency}
          optional={legacy?.realEstate}
        />
      </fieldset>

      <fieldset>
        <legend>연락처와 입국 정보</legend>
        <Field
          label="카카오톡 ID"
          name="kakaoId"
          error={err.kakaoId}
          hint={
            legacy?.kakaoId
              ? "카카오톡 > 설정 > 프로필 관리 > 카카오톡 ID 에서 확인할 수 있어요. 예전 신청이라 비워 둬도 저장됩니다."
              : "카카오톡 > 설정 > 프로필 관리 > 카카오톡 ID 에서 확인할 수 있어요. 대표가 이 ID 로 연락드립니다."
          }
        >
          <input
            name="kakaoId"
            id="kakaoId"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            defaultValue={s(values.kakaoId)}
            required={!legacy?.kakaoId}
            aria-describedby={err.kakaoId ? "kakaoId-error" : "kakaoId-hint"}
          />
        </Field>
        {legacy?.kakaoId !== undefined && s(values.contact) && (
          <p className="hint legacy-contact">
            예전에 적으신 연락처: <span>{s(values.contact)}</span> (그대로 남습니다)
          </p>
        )}
        <Field label="전화번호 (선택)" name="phone" error={err.phone} hint="일본 전화번호가 아직 없으면 비워 두세요." narrow>
          <input
            type="tel"
            name="phone"
            id="phone"
            inputMode="tel"
            autoComplete="tel"
            maxLength={30}
            placeholder="090-0000-0000"
            defaultValue={s(values.phone)}
            aria-describedby={err.phone ? "phone-error" : "phone-hint"}
          />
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
        <RentalTerm terms={o.rentalTerms} value={s(values.rentalTerm)} error={err.rentalTerm} optional={legacy?.rentalTerm} onPick={setTermPick} />
        <Checks label="기본 가전" name="basicAppliances" spec={o.basicAppliances} values={values.basicAppliances === undefined ? (o.basicAppliances.defaults ?? []) : arr(values.basicAppliances)} error={err.basicAppliances} />
        <Checks label="희망 가전" name="desiredAppliances" spec={o.desiredAppliances} values={arr(values.desiredAppliances)} error={err.desiredAppliances} />
        <div data-field="addons" className={err.addons ? "has-error" : undefined}>
          <p className="note">{o.addonsNote}</p>
          {err.addons && <p className="error">{err.addons}</p>}
        </div>
        {o.addonGroups.map((g) => (
          <AddonChecks key={g.id} group={g} picked={arr(values[ADDON_FIELD])} values={values} term={termPick} terms={o.rentalTerms} />
        ))}
        <Field label="그 밖의 추가 가전 (목록에 없으면 글로)" name="extraAppliances" error={err.extraAppliances} hint="금액은 대표가 확인해 견적에 적습니다.">
          <textarea name="extraAppliances" id="extraAppliances" rows={2} defaultValue={s(values.extraAppliances)} />
        </Field>
        <Field label="그 밖의 렌탈 가구 (목록에 없으면 글로)" name="rentalFurniture" error={err.rentalFurniture}>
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

      <fieldset
        onChange={(e) => {
          const t = e.target as HTMLInputElement;
          if (t.name === "wantsDiscount" && t.checked) setWantsDiscount(t.value);
        }}
      >
        <legend>할인·용량 업 희망</legend>
        <p className="note">적용 여부는 대표가 확인한 뒤 정합니다. 용량 업은 유료이며, 금액은 고른 렌탈 기간에 맞춰 견적에 따로 적습니다.</p>
        <YesNo label={o.discountLabel} name="wantsDiscount" value={s(values.wantsDiscount)} error={err.wantsDiscount} yes="희망해요" no="아니요" />
        {pricing && <BasePriceHint pricing={pricing} pick={pick} otherName={otherTyped} term={termPick} wantsDiscount={wantsDiscount === "yes"} terms={o.rentalTerms} />}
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
        <div data-field="deliveryCandidates">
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
        </div>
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

/** 고칠 곳이 둘 이상일 때 폼 위에 모아 보여 준다. 누르면 그 칸으로 */
function ErrorSummary({ items, onJump }: { items: { key: string; label: string; message: string }[]; onJump: (key: string) => void }) {
  return (
    <div className="error-summary" role="alert" aria-labelledby="error-summary-title">
      <p className="error-summary-title" id="error-summary-title">
        고칠 곳이 {items.length}군데 있습니다
      </p>
      <ol>
        {items.map((it) => (
          <li key={it.key}>
            <button type="button" className="error-jump" data-jump={it.key} onClick={() => onJump(it.key)}>
              <b>{it.label}</b>
              <span>{it.message}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

type PostalNote = { kind: "idle" | "busy" | "ok" | "fail"; text: string };
type Addr = { prefecture: string; city: string; town: string };
const joinAddr = (a: Addr) => `${a.prefecture}${a.city}${a.town}`;

/**
 * 우편번호 → 주소 자동 입력. 7자리가 되면 서버에 묻는다 (서버가 zipcloud 에 숫자만 보낸다).
 * 주소 칸이 비었거나 전에 자동으로 넣은 값이면 바꿔 넣는다 (뒤에 적은 번지는 남긴다). 고객이 직접 적은 주소는 덮지 않고 "넣기" 버튼을 보인다.
 * 못 찾거나 실패해도 주소는 직접 적을 수 있다.
 */
export function PostalAndAddress({
  postal,
  address,
  postalError,
  addressError,
  postalOptional,
  needsNumberHint,
}: {
  postal: string;
  address: string;
  postalError?: string;
  addressError?: string;
  postalOptional?: boolean;
  /** 예전 신청의 저장된 주소에 번지가 없을 때: 어디에 무엇을 더할지 고객에게 알린다 */
  needsNumberHint?: boolean;
}) {
  const addressRef = useRef<HTMLInputElement>(null);
  const lastAuto = useRef("");
  const asked = useRef(normalizePostalCode(postal) ?? "");
  const seq = useRef(0);
  const [note, setNote] = useState<PostalNote>({ kind: "idle", text: "" });
  const [offer, setOffer] = useState<Addr[]>([]);

  const put = (a: Addr) => {
    const el = addressRef.current;
    if (!el) return;
    const base = joinAddr(a);
    const cur = el.value.trim();
    const prev = lastAuto.current;
    if (!cur || cur === prev) el.value = base;
    else if (prev && cur.startsWith(prev)) el.value = base + cur.slice(prev.length);
    else el.value = base;
    lastAuto.current = base;
    setOffer([]);
    setNote({ kind: "ok", text: "주소를 넣었습니다. 번지·건물 번호를 이어서 적어 주세요. 틀리면 직접 고쳐도 됩니다." });
  };

  const find = async (raw: string, force = false) => {
    const code = normalizePostalCode(raw);
    if (!code) {
      if (force) setNote({ kind: "fail", text: "우편번호 7자리를 적은 뒤 눌러 주세요." });
      return;
    }
    if (!force && code === asked.current) return;
    asked.current = code;
    const my = ++seq.current;
    setNote({ kind: "busy", text: "주소를 찾는 중…" });
    let r: Awaited<ReturnType<typeof lookupPostalCode>>;
    try {
      r = await lookupPostalCode(code);
    } catch {
      r = { ok: false, reason: "UNAVAILABLE" };
    }
    if (my !== seq.current) return; // 그사이 다른 번호를 적었다
    if (!r.ok) {
      setOffer([]);
      const text =
        r.reason === "NOT_FOUND"
          ? "이 우편번호로 주소를 찾지 못했습니다. 번호를 확인하거나 주소를 직접 적어 주세요."
          : r.reason === "RATE_LIMITED"
            ? "잠시 뒤에 다시 찾을 수 있습니다. 주소를 직접 적어도 됩니다."
            : "지금은 주소를 자동으로 찾을 수 없습니다. 주소를 직접 적어 주세요.";
      setNote({ kind: "fail", text });
      return;
    }
    const el = addressRef.current;
    const cur = el?.value.trim() ?? "";
    const mine = cur && cur !== lastAuto.current && !(lastAuto.current && cur.startsWith(lastAuto.current));
    if (r.addresses.length === 1 && !mine) return put(r.addresses[0]);
    setOffer(r.addresses);
    setNote({
      kind: "ok",
      text: r.addresses.length > 1 ? "이 우편번호에는 동네가 여러 곳 있습니다. 맞는 곳을 골라 주세요." : "찾은 주소를 주소 칸에 넣으려면 눌러 주세요 (적어 둔 주소를 바꿉니다).",
    });
  };

  return (
    <>
      <div className={`field narrow${postalError ? " has-error" : ""}`} data-field="postalCode">
        <label htmlFor="postalCode">우편번호</label>
        <div className="postal-row">
          <input
            name="postalCode"
            id="postalCode"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            placeholder="000-0000"
            defaultValue={postal}
            required={!postalOptional}
            onChange={(e) => void find(e.target.value)}
            aria-describedby={[postalError ? "postalCode-error" : "postalCode-hint", "postalCode-status"].join(" ")}
          />
          <button type="button" className="postal-find" onClick={() => void find((document.getElementById("postalCode") as HTMLInputElement | null)?.value ?? "", true)}>
            주소 찾기
          </button>
        </div>
        {!postalError && (
          <p className="hint" id="postalCode-hint">
            {postalOptional ? "123-4567 또는 1234567. 예전 신청이라 비워 둬도 저장됩니다" : "7자리를 넣으면 주소가 자동으로 들어갑니다 (123-4567 또는 1234567)"}
          </p>
        )}
        {postalError && (
          <p className="error" id="postalCode-error">
            {postalError}
          </p>
        )}
        <p className={`postal-status postal-${note.kind}`} id="postalCode-status" role="status" aria-live="polite">
          {note.text}
        </p>
        {offer.length > 0 && (
          <div className="postal-offer">
            {offer.map((a) => (
              <button type="button" key={joinAddr(a)} lang="ja" onClick={() => put(a)}>
                {joinAddr(a)}
              </button>
            ))}
          </div>
        )}
      </div>
      {needsNumberHint && !hasStreetNumber(address) && (
        <p className="hint address-number-hint">
          지금 저장된 주소에는 번지·건물 번호가 없습니다. 이 주소 칸 끝에 이어서 적어 주세요. 예: 大阪府大阪市北区梅田1-2-3
        </p>
      )}
      <Field label="주소 (일본어로)" name="addressJa" error={addressError} hint="도·시·동네 다음에 번지까지 적어 주세요. 예: 大阪府大阪市北区梅田1-2-3">
        <input name="addressJa" id="addressJa" lang="ja" defaultValue={address} required ref={addressRef} />
      </Field>
    </>
  );
}

/** 오토록 (일본 맨션의 공동현관 자동 잠금). 한국에는 드물어 설명을 함께 */
/** 렌탈 기간 (필수). 스마트폰에서 한 번에 누를 수 있게 큰 버튼으로 */
function RentalTerm({ terms, value, error, optional, onPick }: { terms: Option[]; value: string; error?: string; optional?: boolean; onPick?: (id: string) => void }) {
  return (
    <div className={`field${error ? " has-error" : ""}`} role="radiogroup" aria-labelledby="rentalTerm-label" aria-describedby="rentalTerm-hint" data-field="rentalTerm">
      <span className="label" id="rentalTerm-label">
        렌탈 기간
      </span>
      <div className={`segmented term-pick${terms.length === 3 ? " three" : ""}`}>
        {terms.map((t) => (
          <label key={t.id}>
            <input type="radio" name="rentalTerm" value={t.id} defaultChecked={value === t.id} required={!optional} onChange={(e) => e.target.checked && onPick?.(t.id)} />
            <span>{t.label}</span>
          </label>
        ))}
      </div>
      <p className="hint" id="rentalTerm-hint">
        요금은 기간에 따라 다릅니다. 고른 기간의 요금으로 견적을 보내 드려요.
      </p>
      {error && (
        <p className="error" id="rentalTerm-error">
          {error}
        </p>
      )}
      {optional && !value && <p className="hint">예전 신청이라 고르지 않아도 저장됩니다. 고르면 그 기간으로 견적을 다시 확인합니다.</p>}
    </div>
  );
}

function AutoLock({ value, error, optional }: { value: string; error?: string; optional?: boolean }) {
  return (
    <div className={`field${error ? " has-error" : ""}`} role="radiogroup" aria-labelledby="autoLock-label" aria-describedby="autoLock-hint" data-field="autoLock">
      <span className="label" id="autoLock-label">
        오토록 (공동현관 자동 잠금)
      </span>
      <p className="hint" id="autoLock-hint">
        건물 1층 입구 문이 늘 잠겨 있어서, 열쇠·카드키를 대거나 방에서 인터폰으로 열어 줘야 들어갈 수 있는 구조예요. 배송 기사가 들어가는 방법을 미리 알기 위해 여쭙니다.
      </p>
      <div className="segmented three">
        <label>
          <input type="radio" name="autoLock" value="yes" defaultChecked={value === "yes"} />
          <span>있어요</span>
        </label>
        <label>
          <input type="radio" name="autoLock" value="no" defaultChecked={value === "no"} />
          <span>없어요</span>
        </label>
        <label>
          <input type="radio" name="autoLock" value="unknown" defaultChecked={value === "unknown"} />
          <span>잘 모르겠어요</span>
        </label>
      </div>
      {error && (
        <p className="error" id="autoLock-error">
          {error}
        </p>
      )}
      {optional && !value && <p className="hint">예전 신청이라 고르지 않아도 저장됩니다.</p>}
    </div>
  );
}

/**
 * 이용 부동산 (필수): 목록에서 고르기 / 기타(이름을 적음) / 부동산 없이 직접 신청.
 * 목록은 제휴 표시가 있는 부동산("제휴 부동산")과 없는 부동산("그 밖의 부동산")의 두 묶음 (각각 대표의 순서). partners 가 없으면 한 묶음 "부동산"
 */
export function RealEstate({
  agencies,
  partners,
  pick,
  setPick,
  otherName,
  onOtherName,
  pickError,
  nameError,
  optional,
}: {
  agencies: string[];
  partners?: string[];
  pick: string;
  setPick: (v: string) => void;
  otherName: string;
  /** 기타의 이름 칸을 고칠 때마다 (기본 요금 안내가 쓴다) */
  onOtherName?: (v: string) => void;
  pickError?: string;
  nameError?: string;
  optional?: boolean;
}) {
  const groups = partners
    ? [
        { label: "제휴 부동산", names: agencies.filter((a) => partners.includes(a)) },
        { label: "그 밖의 부동산", names: agencies.filter((a) => !partners.includes(a)) },
      ]
    : [{ label: "부동산", names: agencies }];
  return (
    <div className={`field${pickError ? " has-error" : ""}`} data-field="realEstateVia">
      <label htmlFor="realEstatePick">이용 부동산</label>
      <select
        name="realEstatePick"
        id="realEstatePick"
        value={pick}
        onChange={(e) => setPick(e.target.value)}
        aria-describedby={pickError ? "realEstateVia-error" : undefined}
      >
        <option value="">골라 주세요</option>
        {groups.map(
          (g) =>
            g.names.length > 0 && (
              <optgroup key={g.label} label={g.label}>
                {g.names.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </optgroup>
            ),
        )}
        <option value={PICK_OTHER}>기타 (직접 입력)</option>
        <option value={PICK_DIRECT}>부동산 없이 직접 신청</option>
      </select>
      {pickError && (
        <p className="error" id="realEstateVia-error">
          {pickError}
        </p>
      )}
      {optional && !pick && <p className="hint">예전 신청이라 고르지 않아도 저장됩니다.</p>}
      {pick === PICK_OTHER && (
        <div className={`sub-field${nameError ? " has-error" : ""}`} data-field="realEstateAgency">
          <label htmlFor="realEstateAgency">부동산 이름</label>
          <input name="realEstateAgency" id="realEstateAgency" defaultValue={otherName} maxLength={AGENCY_NAME_MAX} required onChange={(e) => onOtherName?.(e.target.value)} aria-describedby={nameError ? "realEstateAgency-error" : undefined} />
          {nameError ? (
            <p className="error" id="realEstateAgency-error">
              {nameError}
            </p>
          ) : (
            <p className="hint">제휴 부동산이 아니어도 적어 주세요.</p>
          )}
        </div>
      )}
    </div>
  );
}

const yenText = (n: number | null | undefined) => (n == null ? "상담" : `${n.toLocaleString("ja-JP")}엔`);

/**
 * 가전렌탈 기본 요금의 안내 (fix/partner-agents, 대표의 결정 2026-12-02). 견적 초안과 같은 종류(baseTierOf)·같은 값(가격 설정).
 * 제휴 부동산을 고르면 제휴 (후기 할인 희망이면 제휴＋후기), 기타·직접·그 밖의 부동산은 비제휴 (후기 할인 없음).
 * 기간을 고르기 전에는 1년 값. 기타로 적은 이름은 보지 않는다 (목록에서 고른 것만 제휴로 안내)
 */
export function BasePriceHint({
  pricing,
  pick,
  otherName = "",
  term,
  wantsDiscount,
  terms,
}: {
  pricing: FormPricing;
  pick: string;
  /** 기타로 적은 이름 */
  otherName?: string;
  term: string;
  wantsDiscount: boolean;
  terms: Option[];
}) {
  const termId = term && pricing.base[term] ? term : terms[0]?.id ?? "";
  const base = pricing.base[termId];
  if (!base) return null;
  const termLabel = terms.find((t) => t.id === termId)?.label ?? termId;
  // 서버가 저장하는 모양과 같게: 목록에서 고른 이름 / 기타로 적은 이름(서버와 같이 정리) / 직접 → 견적 초안과 같은 baseTierOf
  const via = pick === PICK_DIRECT || pick === "" ? "" : "agency";
  const name = pick === PICK_OTHER ? cleanAgencyName(otherName) : pick;
  const tier = baseTierOf({ realEstateVia: via, realEstateAgency: name, wantsDiscount }, pricing.partners);
  const otherIsPartner = pick === PICK_OTHER && tier !== "non_affiliate";
  return (
    <div className="hint base-price" data-tier={pick ? tier : "none"} aria-live="polite">
      {pick ? (
        <p>
          가전렌탈 기본 요금 ({termLabel}, 세금 별도): <b>{TIER_LABEL[tier]} {yenText(base[tier])}</b>
        </p>
      ) : (
        <p>
          가전렌탈 기본 요금 ({termLabel}, 세금 별도): 비제휴 {yenText(base.non_affiliate)}, 제휴 부동산 {yenText(base.affiliate)}, 제휴 부동산＋후기 {yenText(base.affiliate_review)}
        </p>
      )}
      {otherIsPartner && <p>적으신 이름이 목록의 제휴 부동산과 같아 제휴 요금으로 안내합니다 (목록에서 골라도 같습니다).</p>}
      <p>제휴 부동산을 고르시면 제휴 요금입니다. 후기 할인은 제휴 부동산 이용 고객만 받을 수 있습니다. 최종 금액은 견적으로 안내드립니다.</p>
      {pick && tier === "non_affiliate" && wantsDiscount && <p>지금 고른 부동산은 제휴 부동산이 아니어서 후기 할인이 적용되지 않습니다.</p>}
    </div>
  );
}

/** 동의 문구 전문 (접어 둔다). 신청서와 /my 의 '카카오톡 연결'이 함께 쓴다 */
export function ConsentDocDetails({ doc, open }: { doc: ConsentDoc; open?: boolean }) {
  return (
    <details className="consent-doc" open={open}>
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
  );
}

function ConsentBox({ doc, name, versionName, checked, error }: { doc: ConsentDoc; name: string; versionName: string; checked: boolean; error?: string }) {
  return (
    <div className={`consent-item${error ? " has-error" : ""}`} data-field={name}>
      <input type="hidden" name={versionName} value={doc.version} />
      <ConsentDocDetails doc={doc} />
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
    <div className={`field${narrow ? " narrow" : ""}${error ? " has-error" : ""}`} data-field={name}>
      <label htmlFor={name}>{label}</label>
      {children}
      {hint && !error && (
        <p className="hint" id={`${name}-hint`}>
          {hint}
        </p>
      )}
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
    <div className={`field${error ? " has-error" : ""}`} role="radiogroup" aria-labelledby={`${name}-label`} data-field={name}>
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

/** 칸 아래의 안내 (대표의 문구) */
function Notes({ id, notes }: { id: string; notes?: string[] }) {
  if (!notes?.length) return null;
  return (
    <ul className="field-notes" id={id}>
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/**
 * 여러 개 고르기. oneOf(예: 청소기·선풍기·히터 중 1택)는 맨 앞에 하나 고르기(라디오, '필요 없음' 포함)로 보여 준다.
 * 라디오와 체크박스가 같은 name 으로 보내므로 서버는 그대로 여러 값으로 받는다 ('필요 없음'은 빈 값 → 버린다).
 */
function Checks({ label, name, spec, values, error }: { label: string; name: string; spec: IntakeOptions["basicAppliances"]; values: string[]; error?: string }) {
  const range = spec.min === spec.max ? `${spec.max}개` : spec.min === 0 ? `최대 ${spec.max}개` : `${spec.min}~${spec.max}개`;
  const one = spec.oneOf;
  // 하나 고르기(oneOf)는 그 첫 품목의 자리에 (기본 가전: 세탁기 → 냉장고/40L → 전자레인지 …)
  const at = one ? spec.options.findIndex((x) => one.ids.includes(x.id)) : -1;
  const before = at < 0 ? [] : spec.options.slice(0, at).filter((x) => !one?.ids.includes(x.id));
  const rest = spec.options.filter((x) => !one?.ids.includes(x.id) && !before.includes(x));
  const chip = (x: Option) => (
    <label key={x.id} className="chip">
      <input type="checkbox" name={name} value={x.id} defaultChecked={values.includes(x.id)} />
      <span>{x.label}</span>
    </label>
  );
  const onePicked = one ? (values.find((v) => one.ids.includes(v)) ?? "") : "";
  return (
    <div className={`field${error ? " has-error" : ""}`} role="group" aria-labelledby={`${name}-label`} aria-describedby={spec.notes?.length ? `${name}-notes` : undefined} data-field={name}>
      <span className="label" id={`${name}-label`}>
        {label} <span className="muted">({range}, 기본 요금에 포함)</span>
      </span>
      {before.length > 0 && <div className="chips one-of-before">{before.map(chip)}</div>}
      {one && (
        <div className="one-of" role="radiogroup" aria-label={one.label}>
          <span className="one-of-label">{one.label}</span>
          <div className="chips">
            {one.ids.map((id) => (
              <label key={id} className="chip">
                <input type="radio" name={name} value={id} defaultChecked={onePicked === id} />
                <span>{spec.options.find((x) => x.id === id)?.label ?? id}</span>
              </label>
            ))}
            <label className="chip">
              <input type="radio" name={name} value="" defaultChecked={onePicked === ""} />
              <span>필요 없음</span>
            </label>
          </div>
        </div>
      )}
      <div className="chips">{rest.map(chip)}</div>
      <Notes id={`${name}-notes`} notes={spec.notes} />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

const priceText = (p: number | null | undefined) => (p === null ? "상담" : p === undefined ? "" : `+${p.toLocaleString("ja-JP")}엔`);

/**
 * 추가 렌탈·렌탈 가구: 품목마다 한 줄 (스마트폰에서 줄 전체를 눌러 고른다). 1개 값(세금 별도)을 오른쪽에.
 * 2개 이상 고를 수 있는 품목은 고른 뒤 수량을 고른다. 기본·희망 가전과 겹치는 품목은 그 안내를 줄 아래에.
 */
function AddonChecks({ group, picked, values, term, terms }: { group: AddonGroup; picked: string[]; values: RawForm; term: string; terms: Option[] }) {
  // 고른 기간의 값 (기간을 아직 고르지 않았으면 1년 값). 2년 = 1년 × 1.5 (addons.ts addonPriceForTerm, 서버가 붙인 priceByTerm)
  const shown = (it: AddonGroup["items"][number]) => (term && it.priceByTerm && Object.hasOwn(it.priceByTerm, term) ? it.priceByTerm[term] : it.price);
  const termLabel = terms.find((t) => t.id === term)?.label;
  const pct = addonTermPercent(term);
  const [on, setOn] = useState(() => new Set(picked.filter((id) => group.items.some((it) => it.id === id))));
  const toggle = (id: string, checked: boolean) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <div className="field" role="group" aria-labelledby={`addon-${group.id}-label`} data-field={`addon-${group.id}`}>
      <span className="label" id={`addon-${group.id}-label`}>
        {group.label} <span className="muted">(필요한 것만)</span>
      </span>
      <Notes id={`addon-${group.id}-notes`} notes={group.notes} />
      <p className="hint addon-term" data-addon-term={term || "none"}>
        {term && termLabel
          ? pct !== 100
            ? `${termLabel} 렌탈의 1개 값입니다 (1년 값의 ${pct / 100}배, ${pct}%).`
            : `${termLabel} 렌탈의 1개 값입니다.`
          : ["1년 렌탈의 1개 값입니다.", ...terms.filter((t) => addonTermPercent(t.id) !== 100).map((t) => `${t.label} 렌탈은 1년 값의 ${percentRateText(addonTermPercent(t.id))}입니다.`)].join(" ")}
      </p>
      <ul className="addon-list">
        {group.items.map((it) => {
          const checked = on.has(it.id);
          const max = qtyMaxOf(it);
          const qty = s(values[addonQtyField(it.id)]) || "1";
          return (
            <li key={it.id} className={`addon-row${checked ? " is-on" : ""}`}>
              <label className="addon-pick">
                <input type="checkbox" name={ADDON_FIELD} value={it.id} defaultChecked={checked} onChange={(e) => toggle(it.id, e.target.checked)} aria-describedby={it.overlap || it.requires ? `addon-${it.id}-note` : undefined} />
                <span className="addon-name">{it.label}</span>
                <span className={`addon-price${shown(it) === null ? " is-consult" : ""}`}>{priceText(shown(it))}</span>
              </label>
              {(it.overlap || it.requires) && (
                <p className="addon-note" id={`addon-${it.id}-note`}>
                  {it.overlap?.note ?? it.requires?.note}
                </p>
              )}
              {checked && max > 1 && (
                <div className="addon-qty">
                  <label htmlFor={`qty-${it.id}`}>수량</label>
                  <select id={`qty-${it.id}`} name={addonQtyField(it.id)} defaultValue={Number(qty) >= 1 && Number(qty) <= max ? qty : "1"}>
                    {Array.from({ length: max }, (_, i) => (
                      <option key={i + 1} value={String(i + 1)}>
                        {i + 1}개
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
