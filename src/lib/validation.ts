import type { IntakeOptions, MultiSelect, Option } from "./config";
import { addDays, inclusiveDays, isIsoDate, todayIn } from "./dates";
import { stripControl } from "./text";
import { ADDON_FIELD, ADDON_PRICING_TERM, addonQtyField, allAddonItems, qtyMaxOf, type AddonPick } from "./addons";
import { AGENCY_NAME_MAX, cleanAgencyName } from "./agencies";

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
  /**
   * 오토록(공동현관 자동 잠금): yes 있음 / no 없음 / unknown 잘 모름. 예전 신청(이 칸이 생기기 전)은 ""
   */
  autoLock: AutoLock | "";
  /**
   * feat/confirm-flow (대표의 답): 배송 현장용, 모두 선택. 예전 신청은 "".
   * floor = 층 (예: "3", "B1"), doorCode = 현관(오토록) 비밀번호 — 비밀 값: 기록·카카오 문구·AI 에 넣지 않는다 (관리 화면·캘린더에만),
   * parking = 주차 (PARKING 의 id), parkingNote = 주차 메모
   */
  floor: string;
  doorCode: string;
  parking: Parking | "";
  parkingNote: string;
  /**
   * 예전의 "연락처" 한 칸 (form-v3 전의 신청). 새 신청은 "" (카카오톡 ID·전화번호로 나눠 받는다).
   * 예전 신청을 고쳐도 이 값은 그대로 남는다.
   */
  contact: string;
  /** 카카오톡 ID (새 신청은 필수). 예전 신청은 "" */
  kakaoId: string;
  /** 전화번호 (선택, 일본 번호가 없는 사람도 있다). 비면 "" */
  phone: string;
  /** 어떻게 왔는지: 부동산을 통해(agency) / 부동산 없이 직접(direct). 예전 신청(이 칸이 생기기 전)은 "" */
  realEstateVia: RealEstateVia | "";
  /** 이용 부동산의 이름. direct 이면 "" */
  realEstateAgency: string;
  residentsCount: number;
  entryType: string;
  serviceType: string;
  /**
   * 렌탈 기간: 설정 rentalTerms 의 id (예: "1y"). 새 신청은 필수.
   * 예전 신청(이 칸이 생기기 전)은 "" — 1년으로 바꿔 넣지 않는다 (고객이 고른 적이 없으므로). 견적 초안은 1년 요금 + 확인 필요로 채운다.
   */
  rentalTerm: string;
  basicAppliances: string[];
  desiredAppliances: string[];
  extraAppliances: string;
  rentalFurniture: string;
  /**
   * 추가 렌탈·렌탈 가구에서 고른 품목과 수량 (설정 addonGroups 의 id, 설정 순).
   * 이 칸이 생기기 전의 신청은 [] (jsonb 에 키가 없다). 견적 초안은 지금처럼 글 칸만 확인 필요로.
   */
  addons: AddonPick[];
  /**
   * fix/ai-items2 (대표 12/02): 2년의 값을 따로 보여 준 신청서로 보낸·고친 신청은 "term". 그 전의 신청은 없음 (addons.ts ADDON_PRICING_TERM).
   * 값은 둘 다 지금의 규칙 (2년 = 1년 × 1.5, fix/term-pricing). 없는 신청의 2년 견적에는 알리는 줄이 붙는다 (estimate.ts termNoticeLine).
   * 고객이 바꾼 내용으로 치지 않는다 (applications.ts diff 가 보지 않는다)
   */
  addonPricing?: typeof ADDON_PRICING_TERM;
  floorSheet: string;
  bicycle: boolean;
  otherExtras: string;
  wantsDiscount: boolean;
  wantsUpgrade: boolean;
  rangeStart: string;
  rangeEnd: string;
  /**
   * 희망 시간대: 설정 timeSlots 의 id 또는 "any"(어느 쪽이든). 예전 신청(이 칸이 생기기 전)은 "".
   * feat/schedule-sheet 부터 폼에서는 묻지 않는다 (후보일마다 시간대를 고른다). 저장된 값은 그대로 둔다.
   */
  preferredTimeSlot: string;
  /**
   * 배송 후보일과 그 날의 시간대 (희망 기간 안, 날짜 순, 시간대는 설정 순).
   * 이 칸이 생기기 전의 신청은 [] (jsonb 에 키가 없다).
   */
  deliveryCandidates: DeliveryCandidate[];
};

export type DeliveryCandidate = { date: string; slots: string[] };

/** 기본 가전이 4개 고정이던 때의 4개 (예전 신청을 읽을 때) */
export const LEGACY_BASIC = ["washer", "fridge", "microwave", "rice_cooker"] as const;

/** 폼에서 후보 하나를 보내는 모양: "YYYY-MM-DD|am" (날짜와 시간대 id). 여러 개를 같은 이름으로 보낸다. */
export const CANDIDATE_FIELD = "deliveryCandidates";
export function encodeCandidates(list: DeliveryCandidate[]): string[] {
  return list.flatMap((c) => c.slots.map((s) => `${c.date}|${s}`));
}

/** 희망 시간대에서 "어느 쪽이든 괜찮아요" */
export const ANY_TIME_SLOT = "any";

export const REAL_ESTATE_VIA = ["agency", "direct"] as const;

export const AUTO_LOCK = ["yes", "no", "unknown"] as const;
/** 주차: 건물에 세울 수 있음 / 근처 유료 주차장 / 없음 / 잘 모름 */
export const PARKING = ["yes", "paid_nearby", "no", "unknown"] as const;
export type Parking = (typeof PARKING)[number];
export const PARKING_LABEL: Record<Parking, string> = { yes: "건물에 세울 수 있음", paid_nearby: "근처 유료 주차장", no: "세울 곳 없음", unknown: "잘 모름" };
/** 번지·건물 번호로 인정하는 숫자 (반각·전각). 유료 geocoding 없이 입력에서만 확인한다. */
const STREET_NUMBER_RE = /[0-9０-９]/;
/** 한자 숫자는 지명의 千·六 같은 글자와 구별하기 위해 丁目·番·番地·号 앞에서만 번지로 본다. */
const KANJI_STREET_NUMBER_RE = /[〇一二三四五六七八九十百千]+(?:丁目|番地?|号)/;

/** 일본 주소의 번지·건물 번호가 있을 가능성을 입력 값만으로 본다. */
export function hasStreetNumber(address: string): boolean {
  const value = address.replace(/\s+/g, "");
  return STREET_NUMBER_RE.test(value) || KANJI_STREET_NUMBER_RE.test(value);
}
/** 현관 비밀번호를 기록·변경 내역에 남길 때의 표시 */
export const SECRET_MASK = "***";
export type AutoLock = (typeof AUTO_LOCK)[number];

/**
 * 이용 부동산 드롭다운의 값 (폼의 realEstatePick). 목록의 부동산은 그 이름 그대로 보낸다.
 * 기타 = 목록에 없는 부동산 (이름은 realEstateAgency 칸에 적는다)
 */
export const PICK_OTHER = "__other__";
export const PICK_DIRECT = "__direct__";

/** 카카오톡 ID: 영문·숫자·. _ - (앞뒤 빈칸은 뗀다) */
export const KAKAO_ID_RE = /^[A-Za-z0-9._-]{2,30}$/;

/**
 * 전화번호: 전각 숫자·전각 +·－ 는 반각으로, 빈칸은 하나로. 숫자·+·-·()·빈칸만, 숫자는 9~15개. 아니면 null.
 */
export function normalizePhone(input: string): string | null {
  const half = input
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－‐−–]/g, "-")
    .replace(/＋/g, "+")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/\s+/g, " ");
  if (!/^\+?[0-9() -]+$/.test(half)) return null;
  const digits = half.replace(/\D/g, "").length;
  return digits >= 9 && digits <= 15 ? half : null;
}
export type RealEstateVia = (typeof REAL_ESTATE_VIA)[number];

/**
 * 우편번호를 "123-4567" 꼴로. 받는 모양은 "123-4567" 과 "1234567" 둘뿐 (앞뒤 빈칸은 뗀다).
 * 전각 숫자(０-９)와 전각 하이픈(－)은 반각으로 바꾼 뒤 본다. 〒·가운데 빈칸·다른 줄표(ー 등)는 받지 않는다. 아니면 null.
 */
export function normalizePostalCode(input: string): string | null {
  const half = input
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/－/g, "-");
  const m = /^(\d{3})-?(\d{4})$/.exec(half);
  return m ? `${m[1]}-${m[2]}` : null;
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
    autoLock: old.autoLock ?? "",
    floor: typeof old.floor === "string" ? old.floor : "",
    doorCode: typeof old.doorCode === "string" ? old.doorCode : "",
    parking: old.parking ?? "",
    parkingNote: typeof old.parkingNote === "string" ? old.parkingNote : "",
    contact: old.contact ?? "",
    kakaoId: old.kakaoId ?? "",
    phone: old.phone ?? "",
    realEstateAgency: old.realEstateAgency ?? "",
    realEstateVia: old.realEstateVia ?? (old.realEstateAgency ? "agency" : ""),
    preferredTimeSlot: old.preferredTimeSlot ?? "",
    rentalTerm: typeof old.rentalTerm === "string" ? old.rentalTerm : "",
    deliveryCandidates: Array.isArray(old.deliveryCandidates) ? old.deliveryCandidates : [],
    addons: Array.isArray(old.addons) ? old.addons : [],
    // 기본 가전이 없는 아주 예전 모양은 4개 고정이던 때의 4개로 읽는다 (저장된 값이 있으면 그대로)
    basicAppliances: Array.isArray(old.basicAppliances) ? old.basicAppliances : [...LEGACY_BASIC],
  };
}

/**
 * 예전 신청(이 칸이 생기기 전)을 고칠 때 비어 있어도 되는 칸. 고객이 처음 보는 칸 때문에 저장을 못 하는 일이 없게 한다.
 * 비워 두면 예전처럼 빈 값으로 남고, 채우면 새 신청과 같이 검사한다.
 */
export type LegacyOptional = { postalCode: boolean; realEstate: boolean; candidates: boolean; autoLock: boolean; kakaoId: boolean; rentalTerm: boolean };
export function legacyOptional(previous: ApplicationData | undefined): LegacyOptional {
  return {
    postalCode: !!previous && !previous.postalCode,
    realEstate: !!previous && !previous.realEstateVia,
    candidates: !!previous && previous.deliveryCandidates.length === 0,
    autoLock: !!previous && !previous.autoLock,
    // 예전 연락처(한 칸)가 있는 신청만. 카카오톡 ID 를 한 번 적은 뒤에는 다시 필수
    kakaoId: !!previous && !previous.kakaoId && !!previous.contact,
    // 렌탈 기간이 생기기 전의 신청. 한 번 고른 뒤에는 다시 필수
    rentalTerm: !!previous && !previous.rentalTerm,
  };
}

export type FieldErrors = Partial<Record<keyof ApplicationData | "privacyConsent" | "calendarConsent", string>>;
export type ValidationResult = { ok: true; value: ApplicationData } | { ok: false; errors: FieldErrors };

const MAX_SHORT = 200;
const MAX_LONG = 1000;

/** 글자 칸: 제어 문자를 빼고 앞뒤 빈칸을 뗀다. multiline 이면 줄바꿈은 남긴다. */
function str(v: RawForm[string], multiline = false): string {
  return stripControl(Array.isArray(v) ? (v[0] ?? "") : (v ?? ""), { multiline }).trim();
}
function list(v: RawForm[string]): string[] {
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => stripControl(x).trim()).filter(Boolean);
}
function yesNo(v: RawForm[string]): boolean | null {
  const s = str(v);
  if (s === "yes") return true;
  if (s === "no") return false;
  return null;
}

/**
 * 신청 폼 검사.
 * @param previous 수정일 때 지금 저장된 값 (withDataDefaults 를 거친 것).
 *   범위·후보를 바꾸지 않았으면 '오늘 이후' 검사를 하지 않는다. 예전 신청의 새 칸은 비워 둬도 된다 (legacyOptional).
 */
export function validateApplication(
  raw: RawForm,
  opts: IntakeOptions,
  now: Date,
  previous?: ApplicationData,
  /** 대표가 관리 화면에서 정한 부동산 목록 (이름). 드롭다운에서 고른 이름은 이 안에 있어야 한다 */
  agencies: readonly string[] = [],
): ValidationResult {
  const e: FieldErrors = {};
  const legacy = legacyOptional(previous);

  const required = (key: keyof ApplicationData, max = MAX_SHORT): string => {
    const s = str(raw[key]);
    if (!s) e[key] = "필수 항목입니다.";
    else if (s.length > max) e[key] = `${max}자 이내로 적어 주세요.`;
    return s;
  };
  /** 여러 줄 칸 (줄바꿈은 남긴다) */
  const optional = (key: keyof ApplicationData, max = MAX_LONG): string => {
    const s = str(raw[key], true);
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
    else if (m.oneOf && vals.filter((v) => m.oneOf?.ids.includes(v)).length > 1) e[key] = `${m.oneOf.label}: 하나만 골라 주세요.`;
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
  if (!postalRaw) {
    if (!legacy.postalCode) e.postalCode = "필수 항목입니다.";
  } else if (!postalCode) e.postalCode = "우편번호 7자리를 123-4567 또는 1234567 로 적어 주세요.";

  // 이용 부동산은 필수: 목록에서 고르거나, 기타(이름을 적음), 또는 부동산 없이 직접 신청.
  // realEstatePick 이 없으면 예전 폼(라디오 + 이름 칸)으로 본다 (배포 사이에 열어 둔 화면).
  let realEstateVia: RealEstateVia | "" = "";
  let realEstateAgency = "";
  let needName = false;
  if (raw.realEstatePick !== undefined) {
    const pick = str(raw.realEstatePick);
    if (pick === PICK_DIRECT) realEstateVia = "direct";
    else if (pick === PICK_OTHER) {
      realEstateVia = "agency";
      needName = true;
    } else if (pick) {
      if (agencies.includes(pick)) {
        realEstateVia = "agency";
        realEstateAgency = pick;
      } else e.realEstateVia = "목록이 바뀌었습니다. 부동산을 다시 골라 주세요.";
    }
  } else {
    const viaRaw = str(raw.realEstateVia);
    realEstateVia = (REAL_ESTATE_VIA as readonly string[]).includes(viaRaw) ? (viaRaw as RealEstateVia) : "";
    needName = realEstateVia === "agency";
  }
  if (!realEstateVia && !e.realEstateVia && !legacy.realEstate) e.realEstateVia = "이용하신 부동산을 골라 주세요.";
  if (needName) {
    // 목록의 이름과 같게 정리한다 (보이지 않는 글자만이면 빈 이름). 길이도 목록과 같이 AGENCY_NAME_MAX.
    // 예전 신청의 그대로인 이름은 정리하지 않고 그대로 둔다 (/my 에서 다시 저장해도 저장된 이름이 바뀌지 않게. REVIEW2 L3)
    const typed = str(raw.realEstateAgency);
    realEstateAgency = previous && typed === previous.realEstateAgency ? typed : cleanAgencyName(typed);
    if (!realEstateAgency) e.realEstateAgency = "이용하신 부동산의 이름을 적어 주세요.";
    else if (realEstateAgency.length > AGENCY_NAME_MAX && realEstateAgency !== previous?.realEstateAgency) e.realEstateAgency = `${AGENCY_NAME_MAX}자 이내로 적어 주세요.`;
  }

  // 오토록 (있음 / 없음 / 잘 모름)
  const autoLockRaw = str(raw.autoLock);
  const autoLock = (AUTO_LOCK as readonly string[]).includes(autoLockRaw) ? (autoLockRaw as AutoLock) : "";
  if (!autoLock && !legacy.autoLock) e.autoLock = "오토록이 있는지 골라 주세요. 모르면 '잘 모르겠어요'를 골라 주세요.";

  // 연락처: 카카오톡 ID (필수) + 전화번호 (선택). 예전의 한 칸 연락처는 고객이 고칠 수 없고 그대로 남는다
  const kakaoId = str(raw.kakaoId);
  if (!kakaoId) {
    if (!legacy.kakaoId) e.kakaoId = "카카오톡 ID 를 적어 주세요. 대표가 이 ID 로 연락드립니다.";
  } else if (!KAKAO_ID_RE.test(kakaoId)) e.kakaoId = "카카오톡 ID 는 영문·숫자·마침표(.)·밑줄(_)·하이픈(-)으로 2~30자입니다. 이름이나 전화번호가 아닌 ID 를 적어 주세요.";
  const phoneRaw = str(raw.phone);
  const phone = phoneRaw ? normalizePhone(phoneRaw) : "";
  if (phone === null) e.phone = "전화번호는 숫자와 -, + 만으로 적어 주세요 (예: 090-1234-5678). 없으면 비워 두세요.";

  // 배송 현장용 (모두 선택). 층: 전각 숫자는 반각으로, 10자까지. 현관 비밀번호: 30자까지 (비밀 값)
  const floor = str(raw.floor).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (floor.length > 10) e.floor = "층은 10자 이내로 적어 주세요 (예: 3, B1).";
  const doorCode = str(raw.doorCode);
  if (doorCode.length > 30) e.doorCode = "현관 비밀번호는 30자 이내로 적어 주세요.";
  const parkingRaw = str(raw.parking);
  const parking = (PARKING as readonly string[]).includes(parkingRaw) ? (parkingRaw as Parking) : "";
  if (parkingRaw && !parking) e.parking = "주차를 목록에서 골라 주세요.";
  const parkingNote = str(raw.parkingNote);
  if (parkingNote.length > MAX_SHORT) e.parkingNote = `${MAX_SHORT}자 이내로 적어 주세요.`;
  const addressJa = str(raw.addressJa);
  // 예전 신청에서 이미 저장된 주소를 고객이 그대로 두면 새 규칙으로 막지 않는다 (다른 칸만 고치게).
  const unchangedLegacyAddress = previous !== undefined && addressJa === previous.addressJa;
  if (!e.addressJa && !hasStreetNumber(addressJa) && !unchangedLegacyAddress) {
    e.addressJa = "번지·건물 번호까지 입력해 주세요.";
  }

  const value: ApplicationData = {
    moveInDate,
    name: required("name"),
    postalCode: postalCode ?? postalRaw,
    addressJa: required("addressJa", 300),
    buildingNameJa: required("buildingNameJa"),
    roomNumber: required("roomNumber", 50),
    elevator: bool("elevator"),
    autoLock,
    floor,
    doorCode,
    parking,
    parkingNote,
    contact: previous?.contact ?? "",
    kakaoId,
    phone: phone ?? phoneRaw,
    realEstateVia,
    realEstateAgency,
    residentsCount,
    entryType: choice("entryType", opts.entryTypes),
    serviceType: choice("serviceType", opts.serviceTypes),
    rentalTerm: "",
    // 기본 가전: 1~4개 고른다 (fix/faq-prices, 대표의 답 2026-12-01). 냉장고 대신 원도어 소형 냉장고(40L) — 둘 다는 안 된다 (oneOf).
    // 몇 개를 골라도 기본 요금은 같다. 예전 신청(4개 고정)은 저장된 4개 그대로 읽는다
    basicAppliances: multi("basicAppliances", opts.basicAppliances),
    desiredAppliances: multi("desiredAppliances", opts.desiredAppliances),
    extraAppliances: optional("extraAppliances"),
    rentalFurniture: optional("rentalFurniture"),
    addons: addonPicks(raw, opts, e),
    addonPricing: ADDON_PRICING_TERM,
    floorSheet: choice("floorSheet", opts.floorSheet),
    bicycle: bool("bicycle"),
    otherExtras: optional("otherExtras"),
    wantsDiscount: bool("wantsDiscount"),
    wantsUpgrade: bool("wantsUpgrade"),
    rangeStart: str(raw.rangeStart),
    rangeEnd: str(raw.rangeEnd),
    // 폼에서 더는 묻지 않는다. 보내지 않으면 저장된 값을 그대로 (예전 신청의 값이 "바뀐 것"으로 잡히지 않게)
    preferredTimeSlot: raw.preferredTimeSlot === undefined ? (previous?.preferredTimeSlot ?? "") : str(raw.preferredTimeSlot),
    deliveryCandidates: [],
  };
  // 렌탈 기간: 설정의 id 만 (서버에서도 검사). 예전 신청은 비워 둘 수 있다
  const termRaw = str(raw.rentalTerm);
  if (termRaw) {
    if (opts.rentalTerms.some((t) => t.id === termRaw)) value.rentalTerm = termRaw;
    else e.rentalTerm = "렌탈 기간을 목록에서 골라 주세요.";
  } else if (!legacy.rentalTerm) e.rentalTerm = "렌탈 기간을 골라 주세요.";

  if (value.preferredTimeSlot && value.preferredTimeSlot !== ANY_TIME_SLOT && !opts.timeSlots.some((t) => t.id === value.preferredTimeSlot)) {
    e.preferredTimeSlot = "희망 시간대를 골라 주세요.";
  }

  // 배송 희망 범위
  const { minRangeDays, maxRangeDays, minStartOffsetDays, maxFutureDays } = opts.delivery;
  const { rangeStart, rangeEnd } = value;
  const earliest = addDays(today, minStartOffsetDays);
  if (!isIsoDate(rangeStart)) e.rangeStart = "시작일을 골라 주세요.";
  if (!isIsoDate(rangeEnd)) e.rangeEnd = "마지막 날을 골라 주세요.";
  if (!e.rangeStart && !e.rangeEnd) {
    const unchanged = previous && previous.rangeStart === rangeStart && previous.rangeEnd === rangeEnd;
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

  // 배송 후보일과 시간대 (희망 기간 안에서 1개 이상, 최대 maxCandidates 일)
  const cand = parseCandidates(raw[CANDIDATE_FIELD], opts);
  value.deliveryCandidates = cand.list;
  if (cand.error) e.deliveryCandidates = cand.error;
  else if (cand.list.length === 0) {
    if (!legacy.candidates) e.deliveryCandidates = "배송 받을 수 있는 날을 1개 이상 골라 주세요.";
  } else if (cand.list.length > opts.delivery.maxCandidates) {
    e.deliveryCandidates = `후보일은 ${opts.delivery.maxCandidates}개까지 고를 수 있습니다. (지금 ${cand.list.length}개)`;
  } else if (!e.rangeStart && !e.rangeEnd) {
    const same = previous && JSON.stringify(previous.deliveryCandidates) === JSON.stringify(cand.list);
    const outside = cand.list.find((c) => c.date < rangeStart || c.date > rangeEnd);
    const beforeMoveIn = !e.moveInDate ? cand.list.find((c) => c.date < moveInDate) : undefined;
    const tooSoon = !same ? cand.list.find((c) => c.date < earliest) : undefined;
    if (outside) e.deliveryCandidates = `후보일 ${outside.date} 이 희망 기간(${rangeStart} ~ ${rangeEnd}) 밖입니다. 기간 안의 날로 골라 주세요.`;
    else if (beforeMoveIn) e.deliveryCandidates = `후보일 ${beforeMoveIn.date} 이 입주일(${moveInDate})보다 앞입니다.`;
    else if (tooSoon) e.deliveryCandidates = `후보일은 ${earliest} 이후로 골라 주세요.`;
  }

  // 동의는 둘 다 필수 (① 개인정보 수집·이용 ② Google 캘린더 기록). 문구의 판은 서비스가 확인한다.
  if (str(raw.privacyConsent) !== "yes") e.privacyConsent = "개인정보 수집·이용에 동의해 주세요.";
  if (str(raw.calendarConsent) !== "yes") e.calendarConsent = "Google 캘린더에 배송 일정을 기록하는 것에 동의해 주세요.";

  return Object.keys(e).length > 0 ? { ok: false, errors: e } : { ok: true, value };
}

/** "YYYY-MM-DD|am" 목록 → 날짜 순 후보 (같은 날은 하나로, 시간대는 설정 순). 모양이 틀린 것이 하나라도 있으면 error. */
export function parseCandidates(v: RawForm[string], opts: IntakeOptions): { list: DeliveryCandidate[]; error?: string } {
  const items = list(v);
  // 아주 많이 보내도 일을 많이 하지 않게 (날짜 × 시간대의 최대보다 넉넉히)
  if (items.length > opts.delivery.maxCandidates * opts.timeSlots.length + 20) return { list: [], error: "후보가 너무 많습니다." };
  const byDate = new Map<string, Set<string>>();
  for (const it of items) {
    const m = /^(\d{4}-\d{2}-\d{2})\|([A-Za-z0-9_-]{1,20})$/.exec(it);
    if (!m || !isIsoDate(m[1]) || !opts.timeSlots.some((t) => t.id === m[2])) {
      return { list: [], error: "후보 날짜·시간대를 목록에서 다시 골라 주세요." };
    }
    const set = byDate.get(m[1]) ?? new Set<string>();
    set.add(m[2]);
    byDate.set(m[1], set);
  }
  const order = opts.timeSlots.map((t) => t.id);
  const out = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, set]) => ({ date, slots: order.filter((id) => set.has(id)) }));
  return { list: out };
}

/**
 * 추가 렌탈·렌탈 가구의 체크박스 (addons = 품목 id 여러 개) + 수량 (addonQty_<id>, 1~qtyMax. 없거나 비면 1).
 * 설정에 없는 id·범위 밖의 수량은 오류 (고객이 고른 것을 몰래 버리지 않는다).
 */
function addonPicks(raw: RawForm, opts: IntakeOptions, e: FieldErrors): AddonPick[] {
  const ids = new Set(list(raw[ADDON_FIELD]));
  const out: AddonPick[] = [];
  const known = allAddonItems(opts);
  if ([...ids].some((id) => !known.some((k) => k.item.id === id))) {
    e.addons = "목록이 바뀌었습니다. 추가 렌탈·렌탈 가구를 다시 골라 주세요.";
    return [];
  }
  for (const { item } of known) {
    if (!ids.has(item.id)) continue;
    const q = str(raw[addonQtyField(item.id)]);
    const qty = q === "" ? 1 : /^\d{1,2}$/.test(q) ? Number(q) : NaN;
    if (!(qty >= 1 && qty <= qtyMaxOf(item))) {
      e.addons = `${item.label}의 수량은 1~${qtyMaxOf(item)}개로 골라 주세요.`;
      continue;
    }
    out.push({ id: item.id, qty });
  }
  return out;
}
