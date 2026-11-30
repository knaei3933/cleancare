import type { IntakeOptions, MultiSelect, Option } from "./config";
import { addDays, inclusiveDays, isIsoDate, todayIn } from "./dates";

/** 폼에서 온 그대로의 값 (FormData → 객체) */
export type RawForm = Record<string, string | string[] | undefined>;

export type ApplicationData = {
  moveInDate: string;
  name: string;
  /** 일본 우편번호 7자리, "123-4567" 꼴로 저장. 예전 신청(이 칸이 생기기 전)은 "" */
  postalCode: string;
  addressJa: string;
  buildingNameJa: string;
  roomNumber: string;
  elevator: boolean;
  contact: string;
  /** 어떻게 왔는지: 부동산을 통해(agency) / 부동산 없이 직접(direct). 예전 신청(이 칸이 생기기 전)은 "" */
  realEstateVia: RealEstateVia | "";
  /** 이용 부동산의 이름. direct 이면 "" */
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
  /** 희망 시간대: 설정 timeSlots 의 id 또는 "any"(어느 쪽이든). 예전 신청(이 칸이 생기기 전)은 "" */
  preferredTimeSlot: string;
};

/** 희망 시간대에서 "어느 쪽이든 괜찮아요" */
export const ANY_TIME_SLOT = "any";

export const REAL_ESTATE_VIA = ["agency", "direct"] as const;
export type RealEstateVia = (typeof REAL_ESTATE_VIA)[number];

/**
 * 우편번호를 "123-4567" 꼴로. 전각 숫자·여러 가지 하이픈·〒·빈칸은 받아 준다. 7자리가 아니면 null.
 */
export function normalizePostalCode(input: string): string | null {
  const half = input
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[〒\s\-－ー‐‑–—−]/g, "");
  return /^\d{7}$/.test(half) ? `${half.slice(0, 3)}-${half.slice(3)}` : null;
}

/**
 * DB 에서 읽은 data 에 새 칸의 기본값을 채운다 (이 칸이 생기기 전의 신청은 jsonb 에 키가 없다. 저장된 값은 바꾸지 않는다).
 * 예전 신청의 이용 부동산: 이름이 있으면 agency, 없으면 "" (기록 없음).
 */
export function withDataDefaults(d: ApplicationData): ApplicationData {
  const old = d as Partial<ApplicationData>;
  return {
    ...d,
    postalCode: old.postalCode ?? "",
    realEstateAgency: old.realEstateAgency ?? "",
    realEstateVia: old.realEstateVia ?? (old.realEstateAgency ? "agency" : ""),
    preferredTimeSlot: old.preferredTimeSlot ?? "",
  };
}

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

  const postalRaw = str(raw.postalCode);
  const postalCode = normalizePostalCode(postalRaw);
  if (!postalRaw) e.postalCode = "필수 항목입니다.";
  else if (!postalCode) e.postalCode = "우편번호 7자리를 적어 주세요. (예: 123-4567)";

  // 이용 부동산은 필수: 부동산 이름을 적거나, 부동산 없이 직접 신청을 고른다
  const viaRaw = str(raw.realEstateVia);
  const realEstateVia = (REAL_ESTATE_VIA as readonly string[]).includes(viaRaw) ? (viaRaw as RealEstateVia) : "";
  if (!realEstateVia) e.realEstateVia = "골라 주세요.";
  let realEstateAgency = "";
  if (realEstateVia === "agency") {
    realEstateAgency = str(raw.realEstateAgency);
    if (!realEstateAgency) e.realEstateAgency = "이용하신 부동산의 이름을 적어 주세요.";
    else if (realEstateAgency.length > MAX_SHORT) e.realEstateAgency = `${MAX_SHORT}자 이내로 적어 주세요.`;
  }

  const value: ApplicationData = {
    moveInDate,
    name: required("name"),
    postalCode: postalCode ?? postalRaw,
    addressJa: required("addressJa", 300),
    buildingNameJa: required("buildingNameJa"),
    roomNumber: required("roomNumber", 50),
    elevator: bool("elevator"),
    contact: required("contact"),
    realEstateVia,
    realEstateAgency,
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
    preferredTimeSlot: str(raw.preferredTimeSlot),
  };
  if (value.preferredTimeSlot !== ANY_TIME_SLOT && !opts.timeSlots.some((t) => t.id === value.preferredTimeSlot)) {
    e.preferredTimeSlot = "희망 시간대를 골라 주세요.";
  }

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
