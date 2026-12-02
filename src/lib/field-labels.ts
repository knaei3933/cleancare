import type { ApplicationData, FieldErrors } from "./validation";

/** 칸의 이름 (관리 화면의 변경 내역·신청서의 오류 목록이 함께 쓴다) */
export const FIELD_LABELS: Record<keyof ApplicationData, string> = {
  moveInDate: "입주일",
  name: "이름",
  postalCode: "우편번호",
  addressJa: "주소",
  buildingNameJa: "맨션",
  roomNumber: "호실",
  elevator: "엘리베이터",
  autoLock: "오토록",
  floor: "층",
  doorCode: "현관 비밀번호",
  parking: "주차",
  parkingNote: "주차 메모",
  contact: "연락처 (예전)",
  kakaoId: "카카오톡 ID",
  phone: "전화번호",
  realEstateVia: "이용 부동산",
  realEstateAgency: "부동산 이름",
  residentsCount: "입주 인원",
  entryType: "입국 형태",
  serviceType: "서비스 종류",
  rentalTerm: "렌탈 기간",
  basicAppliances: "기본 가전",
  desiredAppliances: "희망 가전",
  extraAppliances: "추가 가전",
  rentalFurniture: "렌탈 가구",
  addons: "추가 렌탈·렌탈 가구 (고른 품목)",
  addonPricing: "추가 렌탈·렌탈 가구의 값 규칙",
  floorSheet: "바닥 보호 시트",
  bicycle: "자전거",
  otherExtras: "기타 추가",
  wantsDiscount: "할인 희망",
  wantsUpgrade: "용량 업 희망",
  rangeStart: "희망 시작일",
  rangeEnd: "희망 마지막 날",
  preferredTimeSlot: "희망 시간대",
  deliveryCandidates: "배송 후보일",
};

export type ErrorKey = keyof FieldErrors;

/** 신청서 위에서부터의 순서 (오류 목록을 화면 순서로 보여 주기 위해) */
export const FORM_ORDER: ErrorKey[] = [
  "moveInDate",
  "name",
  "postalCode",
  "addressJa",
  "buildingNameJa",
  "roomNumber",
  "elevator",
  "autoLock",
  "floor",
  "doorCode",
  "parking",
  "parkingNote",
  "realEstateVia",
  "realEstateAgency",
  "kakaoId",
  "phone",
  "contact",
  "residentsCount",
  "entryType",
  "serviceType",
  "rentalTerm",
  "basicAppliances",
  "desiredAppliances",
  "addons",
  "extraAppliances",
  "rentalFurniture",
  "floorSheet",
  "bicycle",
  "otherExtras",
  "wantsDiscount",
  "wantsUpgrade",
  "rangeStart",
  "rangeEnd",
  "preferredTimeSlot",
  "deliveryCandidates",
  "privacyConsent",
  "calendarConsent",
];

const EXTRA_LABELS: Record<string, string> = {
  privacyConsent: "개인정보 수집·이용 동의",
  calendarConsent: "Google 캘린더 기록 동의",
};

export function errorLabel(k: string): string {
  return (FIELD_LABELS as Record<string, string>)[k] ?? EXTRA_LABELS[k] ?? k;
}

/** 오류를 화면 순서로 (목록에 없는 키는 뒤에) */
export function orderedErrors(errors: FieldErrors): { key: string; label: string; message: string }[] {
  const keys = Object.keys(errors).filter((k) => errors[k as ErrorKey]);
  const rank = (k: string) => {
    const i = FORM_ORDER.indexOf(k as ErrorKey);
    return i < 0 ? FORM_ORDER.length : i;
  };
  return keys.sort((a, b) => rank(a) - rank(b)).map((k) => ({ key: k, label: errorLabel(k), message: errors[k as ErrorKey]! }));
}
