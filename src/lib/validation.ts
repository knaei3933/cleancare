import type { IntakeOptions, MultiSelect, Option } from "./config";
import { addDays, inclusiveDays, isIsoDate, todayIn } from "./dates";

/** 폼에서 온 그대로의 값 (FormData → 객체) */
export type RawForm = Record<string, string | string[] | undefined>;

export type ApplicationData = {
  moveInDate: string;
  name: string;
  addressJa: string;
  buildingNameJa: string;
  roomNumber: string;
  elevator: boolean;
  contact: string;
  realEstateAgency: string;
  residentsCount: number;
  entryType: string;
  serviceType: string;
  basicAppliances: string[];
  desiredAppliances: string[];
  extraAppliances: string;
  rentalFurniture: string;
  floorSheet: string;
  bicycle: boolean;
  otherExtras: string;
  wantsDiscount: boolean;
  wantsUpgrade: boolean;
  rangeStart: string;
  rangeEnd: string;
};

export type FieldErrors = Partial<Record<keyof ApplicationData | "privacyConsent" | "calendarConsent", string>>;
export type ValidationResult = { ok: true; value: ApplicationData } | { ok: false; errors: FieldErrors };

const MAX_SHORT = 200;
const MAX_LONG = 1000;

function str(v: RawForm[string]): string {
  return (Array.isArray(v) ? (v[0] ?? "") : (v ?? "")).trim();
}
function list(v: RawForm[string]): string[] {
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => x.trim()).filter(Boolean);
}
function yesNo(v: RawForm[string]): boolean | null {
  const s = str(v);
  if (s === "yes") return true;
  if (s === "no") return false;
  return null;
}

/**
 * 신청 폼 검사.
 * @param previousRange 수정일 때 기존 범위. 범위를 바꾸지 않았으면 '오늘 이후' 검사를 하지 않는다.
 */
export function validateApplication(
  raw: RawForm,
  opts: IntakeOptions,
  now: Date,
  previousRange?: { rangeStart: string; rangeEnd: string },
): ValidationResult {
  const e: FieldErrors = {};

  const required = (key: keyof ApplicationData, max = MAX_SHORT): string => {
    const s = str(raw[key]);
    if (!s) e[key] = "필수 항목입니다.";
    else if (s.length > max) e[key] = `${max}자 이내로 적어 주세요.`;
    return s;
  };
  const optional = (key: keyof ApplicationData, max = MAX_LONG): string => {
    const s = str(raw[key]);
    if (s.length > max) e[key] = `${max}자 이내로 적어 주세요.`;
    return s;
  };
  const choice = (key: keyof ApplicationData, options: Option[]): string => {
    const s = str(raw[key]);
    if (!options.some((o) => o.id === s)) e[key] = "목록에서 골라 주세요.";
    return s;
  };
  const multi = (key: keyof ApplicationData, m: MultiSelect): string[] => {
    const vals = [...new Set(list(raw[key]))];
    if (vals.some((v) => !m.options.some((o) => o.id === v))) e[key] = "목록에 없는 항목이 있습니다.";
    else if (vals.length < m.min || vals.length > m.max) e[key] = `${m.min}~${m.max}개 골라 주세요.`;
    return vals;
  };
  const bool = (key: keyof ApplicationData): boolean => {
    const b = yesNo(raw[key]);
    if (b === null) e[key] = "골라 주세요.";
    return b ?? false;
  };

  const today = todayIn(opts.delivery.timeZone, now);
  const moveInDate = str(raw.moveInDate);
  if (!isIsoDate(moveInDate)) e.moveInDate = "입주일을 골라 주세요.";
  else if (moveInDate < addDays(today, -opts.moveIn.maxPastDays) || moveInDate > addDays(today, opts.moveIn.maxFutureDays)) {
    e.moveInDate = `입주일은 ${addDays(today, -opts.moveIn.maxPastDays)} ~ ${addDays(today, opts.moveIn.maxFutureDays)} 사이로 골라 주세요.`;
  }

  const residentsRaw = str(raw.residentsCount);
  const residentsCount = Number(residentsRaw);
  if (!/^\d+$/.test(residentsRaw) || residentsCount < 1 || residentsCount > opts.residentsMax) {
    e.residentsCount = `1~${opts.residentsMax}명으로 적어 주세요.`;
  }

  const value: ApplicationData = {
    moveInDate,
    name: required("name"),
    addressJa: required("addressJa", 300),
    buildingNameJa: required("buildingNameJa"),
    roomNumber: required("roomNumber", 50),
    elevator: bool("elevator"),
    contact: required("contact"),
    realEstateAgency: optional("realEstateAgency", MAX_SHORT),
    residentsCount,
    entryType: choice("entryType", opts.entryTypes),
    serviceType: choice("serviceType", opts.serviceTypes),
    basicAppliances: multi("basicAppliances", opts.basicAppliances),
    desiredAppliances: multi("desiredAppliances", opts.desiredAppliances),
    extraAppliances: optional("extraAppliances"),
    rentalFurniture: optional("rentalFurniture"),
    floorSheet: choice("floorSheet", opts.floorSheet),
    bicycle: bool("bicycle"),
    otherExtras: optional("otherExtras"),
    wantsDiscount: bool("wantsDiscount"),
    wantsUpgrade: bool("wantsUpgrade"),
    rangeStart: str(raw.rangeStart),
    rangeEnd: str(raw.rangeEnd),
  };

  // 배송 희망 범위
  const { minRangeDays, maxRangeDays, minStartOffsetDays, maxFutureDays } = opts.delivery;
  const { rangeStart, rangeEnd } = value;
  if (!isIsoDate(rangeStart)) e.rangeStart = "시작일을 골라 주세요.";
  if (!isIsoDate(rangeEnd)) e.rangeEnd = "마지막 날을 골라 주세요.";
  if (!e.rangeStart && !e.rangeEnd) {
    const unchanged = previousRange && previousRange.rangeStart === rangeStart && previousRange.rangeEnd === rangeEnd;
    const earliest = addDays(today, minStartOffsetDays);
    const latest = addDays(today, maxFutureDays);
    const days = inclusiveDays(rangeStart, rangeEnd);
    if (!unchanged && rangeStart < earliest) {
      e.rangeStart = `시작일은 ${earliest} 이후로 골라 주세요.`;
    } else if (!unchanged && rangeStart > latest) {
      e.rangeStart = `시작일은 ${latest} 이전으로 골라 주세요.`;
    } else if (!e.moveInDate && rangeStart < moveInDate) {
      e.rangeStart = `배송은 입주일(${moveInDate}) 이후에만 할 수 있습니다. 시작일을 입주일과 같거나 뒤로 골라 주세요.`;
    } else if (days < 1) {
      e.rangeEnd = "마지막 날은 시작일보다 뒤여야 합니다.";
    } else if (days < minRangeDays) {
      e.rangeEnd = `희망 기간은 최소 ${minRangeDays}일 이상으로 넉넉히 잡아 주세요. (지금 ${days}일)`;
    } else if (days > maxRangeDays) {
      e.rangeEnd = `희망 기간은 ${maxRangeDays}일 이내로 골라 주세요.`;
    }
  }

  // 동의는 둘 다 필수 (① 개인정보 수집·이용 ② Google 캘린더 기록). 문구의 판은 서비스가 확인한다.
  if (str(raw.privacyConsent) !== "yes") e.privacyConsent = "개인정보 수집·이용에 동의해 주세요.";
  if (str(raw.calendarConsent) !== "yes") e.calendarConsent = "Google 캘린더에 배송 일정을 기록하는 것에 동의해 주세요.";

  return Object.keys(e).length > 0 ? { ok: false, errors: e } : { ok: true, value };
}
